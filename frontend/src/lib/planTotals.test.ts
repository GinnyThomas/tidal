// lib/planTotals.test.ts

import { describe, it, expect } from 'vitest'
import { monthTotals } from './planTotals'

const row = (overrides: Partial<{
    category_id: string
    parent_category_id: string | null
    is_income: boolean
    planned: string
    actual: string
    pending: string
}> = {}) => ({
    category_id: 'cat-1',
    parent_category_id: null,
    is_income: false,
    planned: '0.00',
    actual: '0.00',
    pending: '0.00',
    ...overrides,
})

describe('monthTotals', () => {
    it('keeps income apart from expenses and nets them', () => {
        const totals = monthTotals([
            row({ category_id: 'rent', planned: '1000.00', actual: '1000.00' }),
            row({ category_id: 'food', planned: '300.00', actual: '120.00', pending: '10.00' }),
            row({ category_id: 'salary', is_income: true, planned: '3000.00', actual: '2900.00', pending: '50.00' }),
        ])

        expect(totals.hasIncome).toBe(true)
        expect(totals.expenses).toEqual({ planned: 1300, actual: 1120, remaining: 180, pending: 10 })
        expect(totals.income).toEqual({ planned: 3000, actual: 2900, remaining: 100, pending: 50 })
        expect(totals.net).toEqual({ planned: 1700, actual: 1780, remaining: -80, pending: 40 })
    })

    it("counts a child of an income parent as income, but not a sibling's flag", () => {
        const totals = monthTotals([
            row({ category_id: 'work', is_income: true }),
            row({ category_id: 'bonus', parent_category_id: 'work', planned: '500.00' }),
            row({ category_id: 'property' }),
            row({ category_id: 'rent-in', parent_category_id: 'property', is_income: true, planned: '800.00' }),
            row({ category_id: 'mortgage', parent_category_id: 'property', planned: '600.00' }),
        ])

        expect(totals.income.planned).toBe(1300)
        expect(totals.expenses.planned).toBe(600)
    })

    it('reports no income when every row is an expense', () => {
        const totals = monthTotals([row({ planned: '50.00' })])

        expect(totals.hasIncome).toBe(false)
        expect(totals.expenses.planned).toBe(50)
        expect(totals.net.planned).toBe(-50)
    })
})
