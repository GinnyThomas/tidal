// lib/snapshotComparison.ts
//
// Compares a snapshot (GET /api/v1/snapshots/{id}) with the live plan and
// account balances.
//
// It uses lib/cashFlow.ts for the live side (what counts as income, which
// months are over), so the figures here match the Annual view.
//
// Amounts in different currencies are never added or compared. A category
// whose group moved to another currency since the snapshot is shown twice:
// the original plan in the old currency, the current plan in the new one.

import { GROUP_ORDER, defaultGroupCurrency } from './budgetGroups'
import { aggregateByCategory, incomeCategoryIds, showsActuals } from './cashFlow'
import type { AnnualPlan } from './planTypes'

export type SnapshotCategory = {
    category_id: string
    name: string
    parent_name: string | null
    group: string | null
    is_income: boolean
    planned: string[]   // index 0 = January
}

export type SnapshotAccount = {
    account_id: string
    name: string
    account_type: string
    currency: string
    balance: string
}

export type SnapshotData = {
    version: number
    categories: SnapshotCategory[]
    opening_balances: { group: string; opening_balance: string; currency: string }[]
    accounts: SnapshotAccount[]
}

export type SnapshotSummary = {
    id: string
    label: string | null
    year: number
    taken_at: string
}

export type Snapshot = SnapshotSummary & { data: SnapshotData }

/** The parts of GET /api/v1/accounts used here. */
export type LiveAccount = {
    id: string
    name: string
    account_type: string
    currency: string
    calculated_balance: string
}

// --- Plan ---

export type PlanFigures = { original: number; now: number; actual: number }

export type PlanComparisonRow = PlanFigures & {
    key: string
    name: string
    parentName: string | null
    group: string
    currency: string
    isIncome: boolean
}

export type PlanComparisonSection = {
    group: string
    currency: string
    expenses: PlanComparisonRow[]
    income: PlanComparisonRow[]
    expensesTotal: PlanFigures
    incomeTotal: PlanFigures
    net: PlanFigures   // income − expenses
}

// Sums in pence: floating point would show 0.1 + 0.2 as 0.30000000000000004.
const pence = (amount: string | number) => Math.round(Number(amount) * 100)
const roundMoney = (n: number) => pence(n) / 100
const sumMonths = (amounts: string[], months: number[]) =>
    months.reduce((total, i) => total + pence(amounts[i]), 0) / 100

/** A group's currency: its opening balance's, else the group's default. */
function currencyOf(group: string, balances: { group: string; currency: string }[]): string {
    return balances.find(b => b.group === group)?.currency ?? defaultGroupCurrency(group)
}

/**
 * The snapshot's plan against the plan now and what was actually spent, by
 * budget group.
 *
 * @param months  the months to add up (0 = January)
 */
export function comparePlans(
    snapshot: SnapshotData,
    live: AnnualPlan,
    months: number[],
): PlanComparisonSection[] {
    const rows = new Map<string, PlanComparisonRow>()

    const liveCategories = aggregateByCategory(live)
    const incomeIds = incomeCategoryIds(liveCategories)
    // A group can come from a budget or schedule alone, so deleting that leaves
    // the live category without one. Its group in the snapshot is then the best
    // answer: 'General' could show euros spent as pounds.
    const snapshotGroups = new Map(snapshot.categories.map(c => [c.category_id, c.group]))
    for (const [id, c] of liveCategories) {
        const group = c.group ?? snapshotGroups.get(id) ?? 'General'
        const currency = currencyOf(group, live.opening_balances)
        const isIncome = incomeIds.has(id)
        const key = `${id}|${currency}|${isIncome}`
        rows.set(key, {
            key, group, currency, isIncome,
            name: c.name,
            parentName: (c.parentId !== null && liveCategories.get(c.parentId)?.name) || null,
            original: 0,
            now: sumMonths(c.amounts, months),
            actual: sumMonths(c.actuals, months),
        })
    }

    for (const c of snapshot.categories) {
        const group = c.group ?? 'General'
        const currency = currencyOf(group, snapshot.opening_balances)
        const key = `${c.category_id}|${currency}|${c.is_income}`
        const original = sumMonths(c.planned, months)
        const match = rows.get(key)
        if (match) {
            match.original = original
        } else {
            rows.set(key, {
                key, group, currency, original,
                isIncome: c.is_income, name: c.name, parentName: c.parent_name, now: 0, actual: 0,
            })
        }
    }

    const sections = new Map<string, PlanComparisonRow[]>()
    for (const r of rows.values()) {
        if (r.original === 0 && r.now === 0 && r.actual === 0) continue
        const key = `${r.group}|${r.currency}`
        sections.set(key, [...(sections.get(key) ?? []), r])
    }
    return [...sections.values()].map(toSection).sort(byGroupOrder)
}

function toSection(rows: PlanComparisonRow[]): PlanComparisonSection {
    const sorted = [...rows].sort((a, b) => a.name.localeCompare(b.name))
    const expenses = sorted.filter(r => !r.isIncome)
    const income = sorted.filter(r => r.isIncome)
    const expensesTotal = total(expenses)
    const incomeTotal = total(income)
    return {
        group: rows[0].group,
        currency: rows[0].currency,
        expenses, income, expensesTotal, incomeTotal,
        net: {
            original: roundMoney(incomeTotal.original - expensesTotal.original),
            now: roundMoney(incomeTotal.now - expensesTotal.now),
            actual: roundMoney(incomeTotal.actual - expensesTotal.actual),
        },
    }
}

function total(rows: PlanFigures[]): PlanFigures {
    const sum = (pick: (r: PlanFigures) => number) => rows.reduce((t, r) => t + pence(pick(r)), 0) / 100
    return { original: sum(r => r.original), now: sum(r => r.now), actual: sum(r => r.actual) }
}

function byGroupOrder(a: PlanComparisonSection, b: PlanComparisonSection): number {
    const order: readonly string[] = GROUP_ORDER
    const rank = (group: string) => (order.includes(group) ? order.indexOf(group) : order.length)
    return rank(a.group) - rank(b.group)
        || a.group.localeCompare(b.group)
        || a.currency.localeCompare(b.currency)
}

/**
 * The months whose actuals are final (0 = January): over, and not before the
 * user started tracking. Adding up only these compares like with like.
 */
export function finishedMonths(live: AnnualPlan, today: Date = new Date()): number[] {
    return Array.from({ length: 12 }, (_, i) => i)
        .filter(i => showsActuals(live.year, i, today, live.tracking_start_date ?? null))
}

// --- Balances ---

export type BalanceRow = {
    key: string
    name: string
    currency: string
    isDebt: boolean
    // For a debt, the amount owed. null = the account wasn't there.
    then: number | null
    now: number | null
}

type ThenNow = { then: number; now: number }
export type BalanceTotals = { currency: string; have: ThenNow; owe: ThenNow; net: ThenNow }

const DEBT_TYPES = ['credit_card', 'loan', 'mortgage']

/** What an account holds, or for a debt what's owed (positive = owed). */
function displayBalance(accountType: string, balance: string): number {
    const n = roundMoney(Number(balance))
    // Cards are already held as money owed; loans and mortgages as negatives
    return DEBT_TYPES.includes(accountType) && accountType !== 'credit_card' ? 0 - n : n
}

export function compareBalances(snapshot: SnapshotAccount[], live: LiveAccount[]): BalanceRow[] {
    const rows = new Map<string, BalanceRow>()
    const add = (id: string, a: Pick<LiveAccount, 'name' | 'account_type' | 'currency'>, figures: Partial<BalanceRow>) => {
        const isDebt = DEBT_TYPES.includes(a.account_type)
        // Currency and kind are in the key, so a changed one isn't compared
        const key = `${id}|${a.currency}|${isDebt}`
        const existing = rows.get(key) ?? { key, currency: a.currency, isDebt, then: null, now: null }
        rows.set(key, { ...existing, name: a.name, ...figures })
    }
    for (const a of snapshot) add(a.account_id, a, { then: displayBalance(a.account_type, a.balance) })
    for (const a of live) add(a.id, a, { now: displayBalance(a.account_type, a.calculated_balance) })
    return [...rows.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/** Have, owe and net (have − owe) per currency, in the same order as the plan's groups. */
export function balanceTotals(rows: BalanceRow[]): BalanceTotals[] {
    const sum = (subset: BalanceRow[]): ThenNow => ({
        then: subset.reduce((t, r) => t + pence(r.then ?? 0), 0) / 100,
        now: subset.reduce((t, r) => t + pence(r.now ?? 0), 0) / 100,
    })
    const order = GROUP_ORDER.map(defaultGroupCurrency)
    const rank = (c: string) => (order.includes(c) ? order.indexOf(c) : order.length)
    const currencies = [...new Set(rows.map(r => r.currency))]
        .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
    return currencies.map(currency => {
        const inCurrency = rows.filter(r => r.currency === currency)
        const have = sum(inCurrency.filter(r => !r.isDebt))
        const owe = sum(inCurrency.filter(r => r.isDebt))
        return {
            currency, have, owe,
            net: { then: roundMoney(have.then - owe.then), now: roundMoney(have.now - owe.now) },
        }
    })
}

// --- Display ---

const dateFormatter = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })

/** When a snapshot was taken, e.g. "1 Jan 2027" (the reader's own time zone). */
export const fmtSnapshotDate = (takenAt: string): string => dateFormatter.format(new Date(takenAt))

/** Its label, or a name made from its date. */
export const snapshotTitle = (s: SnapshotSummary): string => s.label ?? `Snapshot of ${fmtSnapshotDate(s.taken_at)}`
