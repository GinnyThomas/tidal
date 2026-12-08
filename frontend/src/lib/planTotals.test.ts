// lib/planTotals.test.ts

import { describe, it, expect } from 'vitest'
import { monthTotals, totalsByCurrency } from './planTotals'

const row = (overrides: Partial<{
    category_id: string
    parent_category_id: string | null
    is_income: boolean
    planned: string
    actual: string
    pending: string
    group: string | null
}> = {}) => ({
    category_id: 'cat-1',
    parent_category_id: null,
    group: null,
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

describe('totalsByCurrency', () => {
    const currencyOf = (g: string) => (g === 'España' ? 'EUR' : 'GBP')

    it('never adds pounds to euros', () => {
        const totals = totalsByCurrency([
            row({ category_id: 'uk-food', group: 'UK', planned: '100.00' }),
            row({ category_id: 'general', group: null, planned: '20.00' }),
            row({ category_id: 'es-food', group: 'España', planned: '80.00' }),
            row({ category_id: 'es-pay', group: 'España', is_income: true, planned: '500.00' }),
        ], currencyOf)

        expect([...totals.keys()]).toEqual(['GBP', 'EUR'])
        expect(totals.get('GBP')!.expenses.planned).toBe(120)
        expect(totals.get('GBP')!.hasIncome).toBe(false)
        expect(totals.get('EUR')!.expenses.planned).toBe(80)
        expect(totals.get('EUR')!.net.planned).toBe(420)
    })

    it('finds an income parent in another currency', () => {
        // Parent has no group (GBP); its child is España (EUR) and inherits income
        const totals = totalsByCurrency([
            row({ category_id: 'work', is_income: true }),
            row({ category_id: 'es-work', parent_category_id: 'work', group: 'España', planned: '300.00' }),
        ], currencyOf)

        expect(totals.get('EUR')!.income.planned).toBe(300)
    })

    it("counts a child with no group in its parent's group, where the page shows it", () => {
        const totals = totalsByCurrency([
            row({ category_id: 'casa', group: 'España' }),
            row({ category_id: 'agua', parent_category_id: 'casa', group: null, planned: '40.00' }),
        ], currencyOf)

        expect([...totals.keys()]).toEqual(['EUR'])
        expect(totals.get('EUR')!.expenses.planned).toBe(40)
    })

    it('counts a parent with no group in the one group its children are in', () => {
        const totals = totalsByCurrency([
            row({ category_id: 'household', group: null, planned: '50.00' }),
            row({ category_id: 'es-bills', parent_category_id: 'household', group: 'España', planned: '10.00' }),
        ], currencyOf)

        expect([...totals.keys()]).toEqual(['EUR'])
        expect(totals.get('EUR')!.expenses.planned).toBe(60)
    })

    it("counts a parent with no group under General when its children span groups", () => {
        const totals = totalsByCurrency([
            row({ category_id: 'household', group: null, planned: '50.00' }),
            row({ category_id: 'uk-bills', parent_category_id: 'household', group: 'UK', planned: '10.00' }),
            row({ category_id: 'es-bills', parent_category_id: 'household', group: 'España', planned: '20.00' }),
        ], currencyOf)

        expect(totals.get('GBP')!.expenses.planned).toBe(60)
        expect(totals.get('EUR')!.expenses.planned).toBe(20)
    })

    it('lists currencies in group order, whatever order the rows come in', () => {
        const totals = totalsByCurrency([
            row({ category_id: 'b', group: 'España', planned: '1.00' }),
            row({ category_id: 'a', group: 'UK', planned: '1.00' }),
        ], currencyOf)

        expect([...totals.keys()]).toEqual(['GBP', 'EUR'])
    })
})
