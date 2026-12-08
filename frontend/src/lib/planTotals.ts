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
// Amounts are summed as given: rows in different currencies (e.g. UK and
// España groups) are still added together, as they were before.

import { incomeCategoryIds } from './cashFlow'

export type TotalsRowInput = {
    category_id: string
    parent_category_id: string | null
    is_income: boolean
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
    const incomeIds = incomeCategoryIds(
        new Map(rows.map(r => [r.category_id, { isIncome: r.is_income, parentId: r.parent_category_id }])),
    )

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
