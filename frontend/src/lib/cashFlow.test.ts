// lib/cashFlow.test.ts
//
// Tests for computeClosingBalances — the Annual view's cash flow maths,
// extracted so the previous year's closing can be computed for carry-forward.

import { describe, expect, it } from 'vitest'
import {
    aggregateByCategory,
    computeClosingBalances,
    incomeCategoryIds,
    netByCurrency,
    showsActuals,
    withActualsForPastMonths,
} from './cashFlow'
import type { AnnualPlan } from './planTypes'

type Row = AnnualPlan['months'][number]['rows'][number]

const row = (overrides: Partial<Row> = {}): Row => ({
    category_id: 'cat-001',
    category_name: 'Bills',
    parent_category_id: null,
    planned: '0.00',
    actual: '0.00',
    remaining: '0.00',
    pending: '0.00',
    group: null,
    is_income: false,
    ...overrides,
})

// Same row in every month
function plan(year: number, rows: Row[], openingBalances: { group: string; amount: string }[] = []): AnnualPlan {
    return {
        year,
        months: Array.from({ length: 12 }, (_, i) => ({
            year,
            month: i + 1,
            rows,
            total_planned: '0.00',
            total_actual: '0.00',
            total_remaining: '0.00',
            total_pending: '0.00',
        })),
        opening_balances: openingBalances.map((ob, i) => ({
            id: `ob-${i}`,
            group: ob.group,
            year,
            opening_balance: ob.amount,
            currency: 'GBP',
        })),
    }
}

const JUNE_15_2026 = new Date(2026, 5, 15)

describe('computeClosingBalances', () => {
    it('starts from the opening balance and runs income minus expenses month by month', () => {
        const p = plan(2027, [
            row({ category_id: 'salary', planned: '1000.00', is_income: true }),
            row({ category_id: 'rent', planned: '600.00' }),
        ], [{ group: 'General', amount: '500.00' }])

        const closing = computeClosingBalances(p, 'General', null, JUNE_15_2026)

        expect(closing).toHaveLength(12)
        expect(closing[0]).toBe(900)    // 500 + 1000 - 600
        expect(closing[11]).toBe(5300)  // 500 + 12 × 400
    })

    it('treats a missing opening balance as zero', () => {
        const p = plan(2027, [row({ planned: '100.00' })])

        expect(computeClosingBalances(p, 'General', null, JUNE_15_2026)[0]).toBe(-100)
    })

    it('uses actuals for a past year', () => {
        const p = plan(2025, [row({ planned: '100.00', actual: '40.00' })])

        expect(computeClosingBalances(p, 'General', null, JUNE_15_2026)[11]).toBe(-480)
    })

    it('in the current year, uses actuals before this month and planned from this month on', () => {
        const p = plan(2026, [row({ planned: '100.00', actual: '40.00' })])

        const closing = computeClosingBalances(p, 'General', null, JUNE_15_2026)

        expect(closing[4]).toBe(-200)          // Jan–May actual: 5 × 40
        expect(closing[5]).toBe(-300)          // June is current → planned
        expect(closing[11]).toBe(-200 - 700)   // Jun–Dec planned: 7 × 100
    })

    it('with rowsGroup set, only counts categories resolved to that group (null → General)', () => {
        const p = plan(2027, [
            row({ category_id: 'uk', planned: '100.00', group: 'UK' }),
            row({ category_id: 'es', planned: '50.00', group: 'España' }),
            row({ category_id: 'none', planned: '10.00', group: null }),
        ], [{ group: 'UK', amount: '1000.00' }])

        expect(computeClosingBalances(p, 'UK', 'UK', JUNE_15_2026)[0]).toBe(900)
        expect(computeClosingBalances(p, 'General', 'General', JUNE_15_2026)[0]).toBe(-10)
    })

    it("resolves a category's group from the first month that has one", () => {
        // Category has no group in January but is UK from February —
        // the Annual view treats it as UK for the whole year.
        const p = plan(2027, [])
        p.months[0].rows = [row({ planned: '100.00', group: null })]
        p.months[1].rows = [row({ planned: '100.00', group: 'UK' })]

        expect(computeClosingBalances(p, 'UK', 'UK', JUNE_15_2026)[1]).toBe(-200)
        expect(computeClosingBalances(p, 'General', 'General', JUNE_15_2026)[1]).toBe(0)
    })

    it("does not count a child as income just because a sibling is income", () => {
        // "Property" (not flagged) with Mortgage (expense) and Rent received
        // (income). The mortgage must still be subtracted.
        const p = plan(2027, [
            row({ category_id: 'property', category_name: 'Property' }),
            row({ category_id: 'mortgage', parent_category_id: 'property', planned: '900.00' }),
            row({ category_id: 'rent-in', parent_category_id: 'property', planned: '1200.00', is_income: true }),
        ])

        expect(computeClosingBalances(p, 'General', null, JUNE_15_2026)[0]).toBe(300)
    })

    it('counts a child as income when its parent is income', () => {
        const p = plan(2027, [
            row({ category_id: 'income', is_income: true }),
            row({ category_id: 'bonus', parent_category_id: 'income', planned: '500.00', is_income: false }),
        ])

        expect(computeClosingBalances(p, 'General', null, JUNE_15_2026)[0]).toBe(500)
    })
})

describe('incomeCategoryIds', () => {
    it('a category is income if it or its parent is flagged — never because of a sibling', () => {
        const p = plan(2027, [
            row({ category_id: 'salaries', is_income: true }),
            row({ category_id: 'bonus', parent_category_id: 'salaries' }),
            row({ category_id: 'property' }),
            row({ category_id: 'rent-in', parent_category_id: 'property', is_income: true }),
            row({ category_id: 'mortgage', parent_category_id: 'property' }),
            row({ category_id: 'transport' }),
            row({ category_id: 'car', parent_category_id: 'transport' }),
        ])

        expect(incomeCategoryIds(aggregateByCategory(p))).toEqual(new Set(['salaries', 'bonus', 'rent-in']))
    })

    it('a child whose parent is missing from the plan uses its own flag', () => {
        const p = plan(2027, [
            row({ category_id: 'orphan', parent_category_id: 'not-in-plan', is_income: true }),
            row({ category_id: 'other', parent_category_id: 'also-missing' }),
        ])

        expect(incomeCategoryIds(aggregateByCategory(p))).toEqual(new Set(['orphan']))
    })
})

describe('withActualsForPastMonths', () => {
    const shown = (year: number) => {
        const p = plan(year, [row({ planned: '100.00', actual: '40.00' })])
        return withActualsForPastMonths(aggregateByCategory(p), year, JUNE_15_2026).get('cat-001')!.amounts
    }

    it('shows actuals before the current month and planned from it on', () => {
        expect(shown(2026)).toEqual([...Array(5).fill('40.00'), ...Array(7).fill('100.00')])
    })

    it('shows actuals for every month of a past year', () => {
        expect(shown(2025)).toEqual(Array(12).fill('40.00'))
    })

    it('shows planned for every month of a future year', () => {
        expect(shown(2027)).toEqual(Array(12).fill('100.00'))
    })

    it('leaves planned and actual figures untouched for the closing balance', () => {
        const p = plan(2026, [row({ planned: '100.00', actual: '40.00' })])
        const categories = aggregateByCategory(p)
        const shownCategories = withActualsForPastMonths(categories, 2026, JUNE_15_2026)

        expect(computeClosingBalances(p, 'General', null, JUNE_15_2026, shownCategories))
            .toEqual(computeClosingBalances(p, 'General', null, JUNE_15_2026, categories))
        expect(categories.get('cat-001')!.amounts[0]).toBe('100.00')
    })
})

describe('tracking start date', () => {
    // Today: 15 June 2026. Tracking started 1 April 2026, so Jan–Mar have no
    // real actuals: they use planned even though they're over.
    const tracked = () => {
        const p = plan(2026, [row({ planned: '100.00', actual: '40.00' })])
        p.tracking_start_date = '2026-04-01'
        return p
    }

    it('closing balance uses planned before the tracking start month, actuals from it', () => {
        const closing = computeClosingBalances(tracked(), 'General', null, JUNE_15_2026)

        expect(closing[2]).toBe(-300)          // Jan–Mar planned: 3 × 100
        expect(closing[4]).toBe(-380)          // Apr–May actual: 2 × 40
        expect(closing[11]).toBe(-380 - 700)   // Jun–Dec planned (current/future)
    })

    it('shown amounts follow the same rule', () => {
        const p = tracked()

        expect(withActualsForPastMonths(aggregateByCategory(p), 2026, JUNE_15_2026, p.tracking_start_date)
            .get('cat-001')!.amounts)
            .toEqual(['100.00', '100.00', '100.00', '40.00', '40.00', ...Array(7).fill('100.00')])
    })

    it('a start partway through a month counts that whole month as tracked', () => {
        expect(showsActuals(2026, 3, JUNE_15_2026, '2026-04-15')).toBe(true)  // April
        expect(showsActuals(2026, 2, JUNE_15_2026, '2026-04-15')).toBe(false) // March
    })

    it('a whole year before the tracking start uses planned', () => {
        expect(showsActuals(2025, 11, JUNE_15_2026, '2026-04-01')).toBe(false)
    })

    it('without a tracking start, every month that is over shows actuals', () => {
        expect(showsActuals(2026, 0, JUNE_15_2026, null)).toBe(true)
        expect(showsActuals(2026, 5, JUNE_15_2026, null)).toBe(false) // current month
    })
})

describe('netByCurrency', () => {
    const currencyOf = (group: string) => (group === 'España' ? 'EUR' : 'GBP')

    it('nets income minus expenses per month, separately for each currency', () => {
        const p = plan(2027, [
            row({ category_id: 'rent', planned: '100.00', group: 'UK' }),
            row({ category_id: 'salary', planned: '300.00', group: 'UK', is_income: true }),
            row({ category_id: 'misc', planned: '10.00', group: null }),       // General → GBP
            row({ category_id: 'groceries-es', planned: '20.00', group: 'España' }),
        ])

        const net = netByCurrency(aggregateByCategory(p), currencyOf)

        expect(net.get('GBP')).toEqual(Array(12).fill(190))   // 300 - 100 - 10
        expect(net.get('EUR')).toEqual(Array(12).fill(-20))
    })

    it('with rowsGroup set, only counts that group', () => {
        const p = plan(2027, [
            row({ category_id: 'rent', planned: '100.00', group: 'UK' }),
            row({ category_id: 'groceries-es', planned: '20.00', group: 'España' }),
        ])

        const net = netByCurrency(aggregateByCategory(p), currencyOf, 'UK')

        expect([...net.keys()]).toEqual(['GBP'])
    })

    it('counts the amounts it is given, so shown actuals feed the net', () => {
        const p = plan(2026, [row({ planned: '100.00', actual: '40.00', group: 'UK' })])
        const shown = withActualsForPastMonths(aggregateByCategory(p), 2026, JUNE_15_2026)

        expect(netByCurrency(shown, currencyOf).get('GBP')![0]).toBe(-40)
    })
})
