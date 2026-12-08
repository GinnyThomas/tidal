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
// overall totals come per currency (totalsByCurrency): a row counts in its own
// group's currency (no group → 'General'), the same rule as the Annual view's
// per-currency Net. A group subtotal is one group, so one currency.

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
    const byCurrency = new Map<string, TotalsRowInput[]>()
    for (const r of rows) {
        const currency = currencyOf(r.group ?? 'General')
        byCurrency.set(currency, [...(byCurrency.get(currency) ?? []), r])
    }
    const preferred = [...new Set(GROUP_ORDER.map(currencyOf))]
    const order = [
        ...preferred.filter(c => byCurrency.has(c)),
        ...[...byCurrency.keys()].filter(c => !preferred.includes(c)).sort(),
    ]
    return new Map(order.map(c => [c, sumRows(byCurrency.get(c)!, incomeIds)]))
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
