// lib/plannedSources.test.ts
//
// Tests for plannedSources — splits an Annual view planned figure into the
// schedules behind it and the rest (budget + reallocations), so a click on
// the figure can go to the page that explains it.

import { describe, expect, it } from 'vitest'
import { plannedSources } from './plannedSources'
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
    it('a budget-only figure has no schedules, all of it is "other"', () => {
        const p = plan(() => [row({ planned: '300.00' })])

        expect(plannedSources(p, 'cat-001', 2)).toEqual({ schedules: [], other: 300 })
    })

    it('a schedule-only figure has nothing left over', () => {
        const p = plan(() => [row({ planned: '15.99', schedules: [sched('s1', 'Netflix', '15.99')] })])

        expect(plannedSources(p, 'cat-001', 0)).toEqual({
            schedules: [{ id: 's1', name: 'Netflix', amount: 15.99 }],
            other: 0,
        })
    })

    it('a mixed figure splits into each schedule plus the budget remainder', () => {
        const p = plan(() => [row({
            planned: '380.10',
            schedules: [sched('s2', 'Tesco delivery', '80.05'), sched('s1', 'Allotment', '0.05')],
        })])

        // Schedules sorted by name; remainder exact to the penny (no float drift)
        expect(plannedSources(p, 'cat-001', 5)).toEqual({
            schedules: [
                { id: 's1', name: 'Allotment', amount: 0.05 },
                { id: 's2', name: 'Tesco delivery', amount: 80.05 },
            ],
            other: 300,
        })
    })

    it('reallocations count in "other", and can make it negative', () => {
        // £50 scheduled, £20 reallocated away → planned £30
        const p = plan(() => [row({ planned: '30.00', schedules: [sched('s1', 'Gym', '50.00')] })])

        expect(plannedSources(p, 'cat-001', 0).other).toBe(-20)
    })

    it('null month sums the whole year, each schedule once', () => {
        // Gym every month; a quarterly fee in Jan/Apr/Jul/Oct; a £100 budget in December
        const p = plan(i => [row({
            planned: (50 + (i % 3 === 0 ? 30 : 0) + (i === 11 ? 100 : 0)).toFixed(2),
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
            other: 100,
        })
    })

    it('ignores other categories and copes with rows missing a schedules list', () => {
        const p = plan(() => [
            row({ category_id: 'cat-002', planned: '99.00', schedules: [sched('s9', 'Other', '99.00')] }),
            row({ planned: '10.00' }),   // no schedules key at all
        ])

        expect(plannedSources(p, 'cat-001', 0)).toEqual({ schedules: [], other: 10 })
    })

    it('leaves out schedules that contribute nothing', () => {
        const p = plan(() => [row({ planned: '10.00', schedules: [sched('s1', 'Paused', '0.00')] })])

        expect(plannedSources(p, 'cat-001', 0)).toEqual({ schedules: [], other: 10 })
    })
})
