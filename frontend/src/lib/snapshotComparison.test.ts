// lib/snapshotComparison.test.ts

import { balanceTotals, compareBalances, comparePlans, finishedMonths } from './snapshotComparison'
import type { LiveAccount, SnapshotAccount, SnapshotCategory, SnapshotData } from './snapshotComparison'
import type { AnnualPlan, PlanRow } from './planTypes'

const ALL_MONTHS = Array.from({ length: 12 }, (_, i) => i)

const category = (overrides: Partial<SnapshotCategory> = {}): SnapshotCategory => ({
    category_id: 'food', name: 'Food', parent_name: null, group: 'UK', is_income: false,
    planned: Array(12).fill('100.00'),
    ...overrides,
})

const data = (overrides: Partial<SnapshotData> = {}): SnapshotData => ({
    version: 1, categories: [], opening_balances: [], accounts: [], ...overrides,
})

const row = (overrides: Partial<PlanRow> = {}): PlanRow => ({
    category_id: 'food', category_name: 'Food', parent_category_id: null,
    planned: '100.00', actual: '0.00', remaining: '0.00', pending: '0.00',
    group: 'UK', is_income: false, ...overrides,
})

/** A live plan with the same rows every month. */
const plan = (rows: PlanRow[], overrides: Partial<AnnualPlan> = {}): AnnualPlan => ({
    year: 2027,
    months: ALL_MONTHS.map(i => ({
        year: 2027, month: i + 1, rows,
        total_planned: '0', total_actual: '0', total_remaining: '0', total_pending: '0',
    })),
    opening_balances: [],
    ...overrides,
})

describe('comparePlans', () => {
    it('puts the original plan, the plan now and the actuals side by side', () => {
        const [section] = comparePlans(
            data({ categories: [category()] }),
            plan([row({ planned: '120.00', actual: '90.10' })]),
            ALL_MONTHS,
        )
        expect(section.group).toBe('UK')
        expect(section.expenses).toEqual([
            expect.objectContaining({ name: 'Food', original: 1200, now: 1440, actual: 1081.2 }),
        ])
    })

    it('only counts the chosen months', () => {
        const planned = Array(12).fill('100.00')
        planned[1] = '250.00'
        const [section] = comparePlans(
            data({ categories: [category({ planned })] }), plan([row({ actual: '10.00' })]), [0, 1],
        )
        expect(section.expenses[0]).toMatchObject({ original: 350, now: 200, actual: 20 })
    })

    it('keeps a category that has gone since, and one added since', () => {
        const [section] = comparePlans(
            data({ categories: [category({ category_id: 'old', name: 'Gym' })] }),
            plan([row({ category_id: 'new', category_name: 'Swimming', planned: '5.00' })]),
            ALL_MONTHS,
        )
        expect(section.expenses.map(r => [r.name, r.original, r.now])).toEqual([
            ['Gym', 1200, 0], ['Swimming', 0, 60],
        ])
    })

    it('shows the current name of a renamed category', () => {
        const [section] = comparePlans(
            data({ categories: [category()] }), plan([row({ category_name: 'Groceries' })]), ALL_MONTHS,
        )
        expect(section.expenses.map(r => r.name)).toEqual(['Groceries'])
    })

    it('leaves out rows with nothing in the chosen months', () => {
        expect(comparePlans(
            data({ categories: [category({ planned: ['5.00', ...Array(11).fill('0.00')] })] }),
            plan([row({ planned: '0.00' })]),
            [3],
        )).toEqual([])
    })

    it('separates income, inherited from a parent, and nets it against expenses', () => {
        const [section] = comparePlans(
            data({ categories: [category(), category({ category_id: 'pay', name: 'Pay', is_income: true })] }),
            plan([
                row(),
                row({ category_id: 'in', category_name: 'In', is_income: true, planned: '0.00', group: null }),
                row({ category_id: 'pay', category_name: 'Pay', parent_category_id: 'in', planned: '300.00' }),
            ]),
            [0],
        )
        expect(section.expenses.map(r => r.name)).toEqual(['Food'])
        expect(section.income.map(r => [r.name, r.parentName])).toEqual([['Pay', 'In']])
        expect(section.net).toMatchObject({ original: 0, now: 200 })
    })

    it('orders groups UK, España, General, with each in its own currency', () => {
        const sections = comparePlans(
            data({
                categories: [
                    category({ category_id: 'a', group: null }),
                    category({ category_id: 'b', group: 'España' }),
                    category({ category_id: 'c', group: 'UK' }),
                ],
                opening_balances: [{ group: 'General', opening_balance: '0.00', currency: 'USD' }],
            }),
            plan([]), ALL_MONTHS,
        )
        expect(sections.map(s => [s.group, s.currency])).toEqual([
            ['UK', 'GBP'], ['España', 'EUR'], ['General', 'USD'],
        ])
    })

    it('follows a category to its new group when the currency is the same', () => {
        const sections = comparePlans(
            data({ categories: [category({ group: null })] }), plan([row({ group: 'UK' })]), ALL_MONTHS,
        )
        expect(sections).toHaveLength(1)
        expect(sections[0].group).toBe('UK')
        expect(sections[0].expenses[0]).toMatchObject({ original: 1200, now: 1200 })
    })

    // Deleting the budget that gave a category its group leaves the live group null
    it.each([['España', 'EUR'], ['UK', 'GBP']])(
        'keeps a category in %s when its group has gone from the live plan', (group, currency) => {
            const sections = comparePlans(
                data({ categories: [category({ group })] }),
                plan([row({ group: null, planned: '0.00', actual: '90.00' })]),
                [0],
            )
            expect(sections.map(s => [s.group, s.currency])).toEqual([[group, currency]])
            expect(sections[0].expensesTotal).toEqual({ original: 100, now: 0, actual: 90 })
        },
    )

    it('never compares pounds with euros when a category changed currency', () => {
        const sections = comparePlans(
            data({ categories: [category({ group: 'UK' })] }),
            plan([row({ group: 'España', actual: '7.00' })]),
            [0],
        )
        expect(sections.map(s => [s.currency, s.expenses[0].original, s.expenses[0].now, s.expenses[0].actual]))
            .toEqual([['GBP', 100, 0, 0], ['EUR', 0, 100, 7]])
    })
})

describe('finishedMonths', () => {
    it('is the months that are over, from the tracking start', () => {
        const today = new Date(2027, 4, 10)
        expect(finishedMonths(plan([]), today)).toEqual([0, 1, 2, 3])
        expect(finishedMonths(plan([], { tracking_start_date: '2027-03-15' }), today)).toEqual([2, 3])
        expect(finishedMonths(plan([]), new Date(2027, 0, 1))).toEqual([])
    })
})

const then = (overrides: Partial<SnapshotAccount> = {}): SnapshotAccount => ({
    account_id: 'main', name: 'Main', account_type: 'checking', currency: 'GBP', balance: '100.00', ...overrides,
})
const now = (overrides: Partial<LiveAccount> = {}): LiveAccount => ({
    id: 'main', name: 'Main', account_type: 'checking', currency: 'GBP', calculated_balance: '150.00', ...overrides,
})

describe('compareBalances', () => {
    it('matches accounts by id, with null where one did not exist', () => {
        expect(compareBalances(
            [then(), then({ account_id: 'closed', name: 'Closed' })],
            [now({ name: 'Everyday' }), now({ id: 'new', name: 'New' })],
        ).map(r => [r.name, r.then, r.now])).toEqual([
            ['Closed', 100, null], ['Everyday', 100, 150], ['New', null, 150],
        ])
    })

    it('shows debts as money owed, whichever sign the account uses', () => {
        const rows = compareBalances([
            then({ account_id: 'card', account_type: 'credit_card', balance: '500.00' }),
            then({ account_id: 'loan', account_type: 'loan', balance: '-5000.00' }),
            then({ account_id: 'home', account_type: 'mortgage', balance: '-90000.00' }),
        ], [])
        expect(rows.every(r => r.isDebt)).toBe(true)
        expect(rows.map(r => r.then).sort((a, b) => a! - b!)).toEqual([500, 5000, 90000])
    })
})

describe('balanceTotals', () => {
    it('totals have, owe and net per currency, pounds first', () => {
        const rows = compareBalances(
            [
                then({ balance: '1000.10' }),
                then({ account_id: 'card', account_type: 'credit_card', balance: '400.00' }),
                then({ account_id: 'es', currency: 'EUR', balance: '20.00' }),
            ],
            [
                now({ calculated_balance: '900.00' }),
                now({ id: 'card', account_type: 'credit_card', calculated_balance: '100.00' }),
                now({ id: 'es', currency: 'EUR', calculated_balance: '25.00' }),
            ],
        )
        expect(balanceTotals(rows)).toEqual([
            {
                currency: 'GBP', have: { then: 1000.1, now: 900 }, owe: { then: 400, now: 100 },
                net: { then: 600.1, now: 800 },
            },
            { currency: 'EUR', have: { then: 20, now: 25 }, owe: { then: 0, now: 0 }, net: { then: 20, now: 25 } },
        ])
    })
})
