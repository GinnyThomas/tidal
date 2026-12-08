// lib/planTotals.ts
//
// Totals for one month's plan (the Dashboard footer and group subtotals).
//
// Income and expenses are summed apart, never into one figure: adding a
// salary to the grocery spend gives a number that means nothing. Net is
// income − expenses, column by column.
//
// Which rows are income follows incomeCategoryIds() in lib/cashFlow.ts (own
// is_income, or the parent's), so the Dashboard and the Annual view agree.
//
// Groups can be in different currencies (UK in £, España in €), so the
// overall totals come per currency (totalsByCurrency): a row counts in the
// currency of the group section the page shows it in (shownGroups), so the
// footer and the group subtotals never put one amount in two currencies. A
// group subtotal is one group, so one currency.

import { incomeCategoryIds } from './cashFlow'
import { GROUP_ORDER } from './budgetGroups'

export type TotalsRowInput = {
    category_id: string
    parent_category_id: string | null
    is_income: boolean
    group?: string | null
    planned: string
    actual: string
    pending: string
}

export type ColumnTotals = {
    planned: number
    actual: number
    remaining: number
    pending: number
}

export type MonthTotals = {
    expenses: ColumnTotals
    income: ColumnTotals
    net: ColumnTotals
    hasIncome: boolean
}

const zero = (): ColumnTotals => ({ planned: 0, actual: 0, remaining: 0, pending: 0 })

// Sums in pence: floating point would show 0.1 + 0.2 as 0.30000000000000004.
const pence = (amount: string) => Math.round(parseFloat(amount) * 100)

/**
 * @param rows  the rows to total. Parents are looked up among these rows, so
 *              pass the parent along with its children (the plan always does).
 */
export function monthTotals(rows: TotalsRowInput[]): MonthTotals {
    return sumRows(rows, incomeIdsOf(rows))
}

/**
 * monthTotals() per currency, never adding one currency to another. Keys come
 * in GROUP_ORDER's currencies first, then any others alphabetically.
 *
 * @param currencyOf  a group's currency ('General' for rows with no group)
 */
export function totalsByCurrency(
    rows: TotalsRowInput[],
    currencyOf: (group: string) => string,
): Map<string, MonthTotals> {
    // Income worked out across every row: a parent may be in another currency
    const incomeIds = incomeIdsOf(rows)
    const groups = shownGroups(rows)
    const byCurrency = new Map<string, TotalsRowInput[]>()
    for (const r of rows) {
        const currency = currencyOf(groups.get(r.category_id)!)
        byCurrency.set(currency, [...(byCurrency.get(currency) ?? []), r])
    }
    const preferred = [...new Set(GROUP_ORDER.map(currencyOf))]
    const order = [
        ...preferred.filter(c => byCurrency.has(c)),
        ...[...byCurrency.keys()].filter(c => !preferred.includes(c)).sort(),
    ]
    return new Map(order.map(c => [c, sumRows(byCurrency.get(c)!, incomeIds)]))
}

/**
 * The group each row's own amounts belong to, following the Dashboard's group
 * sections (MonthlyPlanView):
 *   - a row with a group → that group
 *   - a child with no group → its parent's group (or 'General' if the parent
 *     has none either)
 *   - a top-level row with no group → the one group all its children are in;
 *     'General' if it has no children or they span groups (the page then
 *     shows it as a header in each of their sections)
 */
export function shownGroups(rows: TotalsRowInput[]): Map<string, string> {
    const byId = new Map(rows.map(r => [r.category_id, r]))
    const isChild = (r: TotalsRowInput) => r.parent_category_id !== null && byId.has(r.parent_category_id)

    const groups = new Map<string, string>()
    for (const r of rows) {
        if (r.group) groups.set(r.category_id, r.group)
        else if (isChild(r)) groups.set(r.category_id, byId.get(r.parent_category_id!)!.group || 'General')
    }
    for (const r of rows) {
        if (groups.has(r.category_id)) continue
        const childGroups = new Set(
            rows.filter(c => c.parent_category_id === r.category_id).map(c => groups.get(c.category_id)!),
        )
        groups.set(r.category_id, childGroups.size === 1 ? [...childGroups][0] : 'General')
    }
    return groups
}

function incomeIdsOf(rows: TotalsRowInput[]): Set<string> {
    return incomeCategoryIds(
        new Map(rows.map(r => [r.category_id, { isIncome: r.is_income, parentId: r.parent_category_id }])),
    )
}

function sumRows(rows: TotalsRowInput[], incomeIds: Set<string>): MonthTotals {
    const sums = { expenses: zero(), income: zero() }
    let hasIncome = false
    for (const r of rows) {
        const isIncome = incomeIds.has(r.category_id)
        if (isIncome) hasIncome = true
        const target = isIncome ? sums.income : sums.expenses
        target.planned += pence(r.planned)
        target.actual += pence(r.actual)
        target.pending += pence(r.pending)
    }

    const finish = (t: ColumnTotals): ColumnTotals => ({
        planned: t.planned / 100,
        actual: t.actual / 100,
        remaining: (t.planned - t.actual) / 100,
        pending: t.pending / 100,
    })
    const expenses = finish(sums.expenses)
    const income = finish(sums.income)
    const net: ColumnTotals = {
        planned: (sums.income.planned - sums.expenses.planned) / 100,
        actual: (sums.income.actual - sums.expenses.actual) / 100,
        remaining: ((sums.income.planned - sums.income.actual) - (sums.expenses.planned - sums.expenses.actual)) / 100,
        pending: (sums.income.pending - sums.expenses.pending) / 100,
    }
    return { expenses, income, net, hasIncome }
}
