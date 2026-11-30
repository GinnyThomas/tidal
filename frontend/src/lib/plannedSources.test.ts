// lib/plannedSources.test.ts
//
// Tests for plannedSources — splits an Annual view planned figure into the
// schedules, budget and reallocations behind it, so a click on the figure can
// go to the page that explains it.

import { describe, expect, it } from 'vitest'
import { indexPlannedSources, plannedSources } from './plannedSources'
import type { AnnualPlan, PlanRow } from './planTypes'

const row = (overrides: Partial<PlanRow> = {}): PlanRow => ({
    category_id: 'cat-001',
    category_name: 'Bills',
    parent_category_id: null,
    planned: '0.00',
    actual: '0.00',
    remaining: '0.00',
    pending: '0.00',
    group: null,
    is_income: false,
    budgeted: '0.00',
    ...overrides,
})

// rowsForMonth(i) gives month i's rows (index 0 = January)
function plan(rowsForMonth: (monthIdx: number) => PlanRow[]): AnnualPlan {
    return {
        year: 2026,
        months: Array.from({ length: 12 }, (_, i) => ({
            year: 2026,
            month: i + 1,
            rows: rowsForMonth(i),
            total_planned: '0.00',
            total_actual: '0.00',
            total_remaining: '0.00',
            total_pending: '0.00',
        })),
        opening_balances: [],
    }
}

const sched = (id: string, name: string, planned: string) =>
    ({ schedule_id: id, schedule_name: name, planned })

describe('plannedSources', () => {
    it('a budget-only figure is all budget', () => {
        const p = plan(() => [row({ planned: '300.00', budgeted: '300.00' })])

        expect(plannedSources(p, 'cat-001', 2)).toEqual({ schedules: [], budget: 300, reallocations: [] })
    })

    it('a schedule-only figure has no budget or reallocations', () => {
        const p = plan(() => [row({ planned: '15.99', schedules: [sched('s1', 'Netflix', '15.99')] })])

        expect(plannedSources(p, 'cat-001', 0)).toEqual({
            schedules: [{ id: 's1', name: 'Netflix', amount: 15.99 }],
            budget: 0,
            reallocations: [],
        })
    })

    it('a mixed figure splits into each schedule plus the budget', () => {
        const p = plan(() => [row({
            planned: '380.10',
            budgeted: '300.00',
            schedules: [sched('s2', 'Tesco delivery', '80.05'), sched('s1', 'Allotment', '0.05')],
        })])

        // Schedules sorted by name
        expect(plannedSources(p, 'cat-001', 5)).toEqual({
            schedules: [
                { id: 's1', name: 'Allotment', amount: 0.05 },
                { id: 's2', name: 'Tesco delivery', amount: 80.05 },
            ],
            budget: 300,
            reallocations: [],
        })
    })

    it('what is neither schedule nor budget is a reallocation, in that month', () => {
        // £50 scheduled + £100 budget, £20 reallocated away in March → planned £130
        const p = plan(i => [row({
            planned: i === 2 ? '130.00' : '150.00',
            budgeted: '100.00',
            schedules: [sched('s1', 'Gym', '50.00')],
        })])

        expect(plannedSources(p, 'cat-001', 2)).toEqual({
            schedules: [{ id: 's1', name: 'Gym', amount: 50 }],
            budget: 100,
            reallocations: [{ month: 3, amount: -20 }],   // exact to the penny
        })
        expect(plannedSources(p, 'cat-001', 3).reallocations).toEqual([])
    })

    it('a reallocation-only figure has no schedules or budget', () => {
        const p = plan(() => [row({ planned: '40.00' })])

        expect(plannedSources(p, 'cat-001', 0)).toEqual({
            schedules: [], budget: 0, reallocations: [{ month: 1, amount: 40 }],
        })
    })

    it('null month sums the whole year, each schedule once, reallocations per month', () => {
        // Gym every month; a quarterly fee in Jan/Apr/Jul/Oct; a £100 budget in
        // December; £25 reallocated in from elsewhere in June
        const p = plan(i => [row({
            planned: (50 + (i % 3 === 0 ? 30 : 0) + (i === 11 ? 100 : 0) + (i === 5 ? 25 : 0)).toFixed(2),
            budgeted: i === 11 ? '100.00' : '0.00',
            schedules: [
                sched('s1', 'Gym', '50.00'),
                ...(i % 3 === 0 ? [sched('s2', 'Quarterly fee', '30.00')] : []),
            ],
        })])

        expect(plannedSources(p, 'cat-001', null)).toEqual({
            schedules: [
                { id: 's1', name: 'Gym', amount: 600 },
                { id: 's2', name: 'Quarterly fee', amount: 120 },
            ],
            budget: 100,
            reallocations: [{ month: 6, amount: 25 }],
        })
    })

    it('ignores other categories and copes with rows missing a schedules list', () => {
        const p = plan(() => [
            row({ category_id: 'cat-002', planned: '99.00', schedules: [sched('s9', 'Other', '99.00')] }),
            row({ planned: '10.00', budgeted: '10.00' }),   // no schedules key at all
        ])

        expect(plannedSources(p, 'cat-001', 0)).toEqual({ schedules: [], budget: 10, reallocations: [] })
    })

    it('without a budgeted figure (older cached plan), the rest counts as budget', () => {
        const old = row({ planned: '130.00', schedules: [sched('s1', 'Gym', '50.00')] })
        delete old.budgeted
        const p = plan(() => [old])

        expect(plannedSources(p, 'cat-001', 0)).toEqual({
            schedules: [{ id: 's1', name: 'Gym', amount: 50 }], budget: 80, reallocations: [],
        })
    })

    it('leaves out schedules that contribute nothing', () => {
        const p = plan(() => [row({ planned: '10.00', budgeted: '10.00', schedules: [sched('s1', 'Paused', '0.00')] })])

        expect(plannedSources(p, 'cat-001', 0)).toEqual({ schedules: [], budget: 10, reallocations: [] })
    })

    it('an index answers the same as a direct call, for a category with no rows too', () => {
        const p = plan(() => [row({ planned: '30.00', budgeted: '30.00' })])
        const lookup = indexPlannedSources(p)

        expect(lookup('cat-001', 4)).toEqual(plannedSources(p, 'cat-001', 4))
        expect(lookup('cat-001', null)).toEqual(plannedSources(p, 'cat-001', null))
        expect(lookup('cat-404', null)).toEqual({ schedules: [], budget: 0, reallocations: [] })
    })
})
