// lib/cashFlow.ts
//
// Annual plan aggregation and cash flow maths for the Annual view:
// opening balance → closing balance for each month of a year.
//
// Shared by the Annual view's table and its carry-forward, so the previous
// year's closing balance is computed with exactly the same rules as the
// Closing Balance row shows.
//
// Rules:
//   - Months that are over use actual amounts; the current and future months
//     use planned amounts (actuals aren't final until the month is over).
//   - Except before the user's tracking start (plan.tracking_start_date):
//     those months use planned, since nothing was recorded then.
//   - A category is income if it or its parent is is_income (see
//     incomeCategoryIds) — the same rule the table uses to place rows in the
//     Income section. Income adds to the balance; everything else subtracts.
//   - A category's group is the first non-null group it has in any month,
//     falling back to 'General'.

import type { AnnualPlan } from './planTypes'

/** One category's figures across the 12 months of a plan. */
export type CategoryYear = {
    name: string
    parentId: string | null
    group: string | null
    isIncome: boolean
    amounts: string[]   // planned, index 0 = January
    actuals: string[]
}

/** Collapse a plan's 12 × N rows into one entry per category. */
export function aggregateByCategory(plan: AnnualPlan): Map<string, CategoryYear> {
    const byCategory = new Map<string, CategoryYear>()
    plan.months.forEach((monthPlan, monthIdx) => {
        for (const row of monthPlan.rows) {
            let entry = byCategory.get(row.category_id)
            if (!entry) {
                entry = {
                    name: row.category_name,
                    parentId: row.parent_category_id,
                    group: row.group ?? null,
                    isIncome: row.is_income ?? false,
                    amounts: Array(12).fill('0.00'),
                    actuals: Array(12).fill('0.00'),
                }
                byCategory.set(row.category_id, entry)
            }
            entry.amounts[monthIdx] = row.planned
            entry.actuals[monthIdx] = row.actual
            // First non-null group from any month wins
            if (row.group && !entry.group) entry.group = row.group
        }
    })
    return byCategory
}

/**
 * Ids of every category the Annual view (and the Dashboard's totals) treat as income.
 *
 * A category is income if it has is_income itself, or its parent does (a
 * child inherits from an income parent). A sibling's flag never counts: a
 * "Property" parent with Mortgage and Rent received children must still
 * subtract the mortgage.
 *
 * The table uses this same set to put each row in its Expenses or Income
 * section (a mixed parent heads both halves), so the closing balance adds
 * exactly what the table shows as income.
 */
export function incomeCategoryIds(
    categories: Map<string, { isIncome: boolean; parentId: string | null }>,
): Set<string> {
    const ids = new Set<string>()
    for (const [id, c] of categories) {
        const parent = c.parentId !== null ? categories.get(c.parentId) : undefined
        if (c.isIncome || parent?.isIncome) ids.add(id)
    }
    return ids
}

/**
 * Closing balance at the end of each month (index 0 = January).
 *
 * @param openingGroup  whose opening balance to start from (missing → 0)
 * @param rowsGroup     only count categories in this group; null counts all
 *                      (the Annual view's single, unfiltered table)
 * @param today         injectable clock, for deciding which months are past
 * @param categories    pass an existing aggregateByCategory(plan) to reuse it
 */
/**
 * Whether a month (index 0 = January) of `year` uses actual amounts: it is
 * over, and not before the month the user started tracking in.
 *
 * @param trackingStart  YYYY-MM-DD, or null for no cut-off. A start partway
 *                       through a month counts that whole month as tracked.
 */
export function showsActuals(
    year: number,
    monthIdx: number,
    today: Date = new Date(),
    trackingStart: string | null = null,
): boolean {
    const isOver = year < today.getFullYear() ||
        (year === today.getFullYear() && monthIdx < today.getMonth())
    if (!isOver) return false
    if (!trackingStart) return true
    // Parse the parts rather than new Date(str), which reads it as UTC
    const [startYear, startMonth] = trackingStart.split('-').map(Number)
    return year * 12 + monthIdx >= startYear * 12 + (startMonth - 1)
}

/**
 * The amounts the Annual view shows: actuals for months that are over
 * (see showsActuals), planned otherwise — the same figures the closing
 * balance counts, so the rows, totals and balance add up on screen.
 *
 * Returns copies with `amounts` replaced; `actuals` (and the input) are
 * untouched, so computeClosingBalances gives the same result for either map.
 */
export function withActualsForPastMonths(
    categories: Map<string, CategoryYear>,
    year: number,
    today: Date = new Date(),
    trackingStart: string | null = null,
): Map<string, CategoryYear> {
    const shown = new Map<string, CategoryYear>()
    for (const [id, c] of categories) {
        shown.set(id, {
            ...c,
            amounts: c.amounts.map((planned, i) => (showsActuals(year, i, today, trackingStart) ? c.actuals[i] : planned)),
        })
    }
    return shown
}

export function computeClosingBalances(
    plan: AnnualPlan,
    openingGroup: string,
    rowsGroup: string | null,
    today: Date = new Date(),
    categories: Map<string, CategoryYear> = aggregateByCategory(plan),
): number[] {
    const incomeIds = incomeCategoryIds(categories)
    const counted = [...categories.entries()]
        .filter(([, c]) => rowsGroup === null || (c.group ?? 'General') === rowsGroup)
        .map(([id, c]) => ({ ...c, isIncome: incomeIds.has(id) }))

    const ob = plan.opening_balances?.find((b) => b.group === openingGroup)
    let running = ob ? parseFloat(ob.opening_balance) : 0
    const useActual = Array.from({ length: 12 }, (_, i) =>
        showsActuals(plan.year, i, today, plan.tracking_start_date ?? null))
    const closing: number[] = []
    for (let i = 0; i < 12; i++) {
        for (const c of counted) {
            const amount = parseFloat(useActual[i] ? c.actuals[i] : c.amounts[i])
            running += c.isIncome ? amount : -amount
        }
        closing.push(running)
    }
    return closing
}

/**
 * Net (income − expenses) per month, one series per currency.
 *
 * Groups can be in different currencies (UK in £, España in €), so amounts
 * are never added across currencies. Each category counts in its group's
 * currency (group null → 'General'); income per incomeCategoryIds, so this
 * matches how the closing balance moves.
 *
 * @param categories  the amounts to count — pass the shown amounts
 *                    (withActualsForPastMonths) to match the table
 * @param currencyOf  a group's currency
 * @param rowsGroup   only count this group; null counts all
 */
export function netByCurrency(
    categories: Map<string, CategoryYear>,
    currencyOf: (group: string) => string,
    rowsGroup: string | null = null,
): Map<string, number[]> {
    const incomeIds = incomeCategoryIds(categories)
    const net = new Map<string, number[]>()
    for (const [id, c] of categories) {
        const group = c.group ?? 'General'
        if (rowsGroup !== null && group !== rowsGroup) continue
        const currency = currencyOf(group)
        const series = net.get(currency) ?? Array<number>(12).fill(0)
        c.amounts.forEach((a, i) => {
            series[i] += incomeIds.has(id) ? parseFloat(a) : -parseFloat(a)
        })
        net.set(currency, series)
    }
    // Round to pennies: summing many decimals as floats leaves 0.000000001s
    for (const [currency, series] of net) {
        net.set(currency, series.map((n) => Math.round(n * 100) / 100))
    }
    return net
}
