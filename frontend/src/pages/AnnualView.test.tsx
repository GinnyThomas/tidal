// pages/AnnualView.test.tsx
//
// Purpose: Tests for AnnualView — the annual budget spreadsheet.
//
// Test strategy:
//   Loading state, error state, empty state (no planned amounts across the year),
//   12 month column headers, category amounts, "—" for zero amounts,
//   year navigation, group sections with separate expense/income subtotals,
//   cash flow (on by default), and carrying the previous year's closing
//   balance forward as the opening balance.
//
// One axios.get call on mount: GET /api/v1/plan/{year}
// Returns an AnnualPlan: { year, months: MonthlyPlan[12] }

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { vi } from 'vitest'
import axios from 'axios'
import AnnualView from './AnnualView'
import { annualPlanCache } from '../lib/annualPlanCache'
import { getApiBaseUrl } from '../lib/api'

vi.mock('axios')

// --- Factories ---

const makePlanRow = (overrides: object = {}) => ({
    category_id: 'cat-001',
    category_name: 'Bills',
    parent_category_id: null,
    planned: '100.00',
    actual: '0.00',
    remaining: '100.00',
    pending: '0.00',
    group: null,
    is_income: false,
    ...overrides,
})

// Build a full 12-month AnnualPlan.
// rowsByMonth is 0-indexed: { 0: [rows for Jan], 3: [rows for Apr], ... }
// Months not specified get empty rows.
function makeAnnualPlan(
    year = 2026,
    rowsByMonth: Record<number, ReturnType<typeof makePlanRow>[]> = {},
    openingBalances: object[] = [],
) {
    return {
        year,
        months: Array.from({ length: 12 }, (_, i) => ({
            year,
            month: i + 1,
            rows: rowsByMonth[i] ?? [],
            total_planned: (rowsByMonth[i] ?? [])
                .reduce((sum: number, r: ReturnType<typeof makePlanRow>) => sum + parseFloat(r.planned), 0)
                .toFixed(2),
            total_actual: '0.00',
            total_remaining: '0.00',
            total_pending: '0.00',
        })),
        opening_balances: openingBalances,
    }
}

describe('AnnualView', () => {
    beforeEach(() => {
        localStorage.setItem('access_token', 'fake-token')
        // Pin "today" to January 2026 so no month of 2026 is past: rows show
        // planned amounts unless a test sets its own date. Past months show
        // actuals, so without this the suite would depend on the real clock.
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(new Date('2026-01-15'))
    })

    afterEach(() => {
        vi.useRealTimers()
        localStorage.clear()
        vi.clearAllMocks()
        // Clear the module-level session cache so each test starts fresh
        annualPlanCache.clear()
    })

    // =========================================================================
    // Session cache
    // =========================================================================

    it('uses cached data and skips the API call when the year is already cached', async () => {
        // Pre-populate the cache with data for 2026
        const cachedPlan = makeAnnualPlan(2026, { 0: [makePlanRow({ category_name: 'Bills' })] })
        // Cache key format is "year:group" — empty group for default view
        annualPlanCache.set('2026:', cachedPlan)

        // The suite pins today to January 2026, so the component defaults to 2026
        render(<MemoryRouter><AnnualView /></MemoryRouter>)

        // The cached category should appear immediately — no loading state
        expect(await screen.findByText('Bills')).toBeInTheDocument()

        // axios.get should NOT have been called — data came from the cache
        expect(vi.mocked(axios.get)).not.toHaveBeenCalled()
    })

    // =========================================================================
    // Render states
    // =========================================================================

    it('shows a loading indicator while the fetch is in progress', () => {
        // Never resolves — component stays in loading state
        vi.mocked(axios.get).mockReturnValueOnce(new Promise<never>(() => {}))

        render(<MemoryRouter><AnnualView /></MemoryRouter>)

        expect(screen.getByText(/building your annual plan/i)).toBeInTheDocument()
    })

    it('shows an error message when the fetch fails', async () => {
        vi.mocked(axios.get).mockRejectedValueOnce(new Error('Network error'))

        render(<MemoryRouter><AnnualView /></MemoryRouter>)

        expect(await screen.findByText(/could not load/i)).toBeInTheDocument()
    })

    it('shows an empty state when no categories have planned amounts', async () => {
        // All 12 months have empty rows → no active categories → empty state
        vi.mocked(axios.get).mockResolvedValueOnce({ data: makeAnnualPlan() })

        render(<MemoryRouter><AnnualView /></MemoryRouter>)

        expect(await screen.findByText(/no scheduled amounts/i)).toBeInTheDocument()
    })

    // =========================================================================
    // Table structure
    // =========================================================================

    it('renders all 12 month column headers (Jan through Dec)', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({
            data: makeAnnualPlan(2026, { 0: [makePlanRow()] }),
        })

        render(<MemoryRouter><AnnualView /></MemoryRouter>)

        // Wait for the table to appear
        await screen.findByText('Bills')

        for (const month of ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
                              'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']) {
            expect(screen.getByText(month)).toBeInTheDocument()
        }
    })

    it('shows the correct planned amount for a category in its month', async () => {
        // Bills has 950.00 planned in January only
        vi.mocked(axios.get).mockResolvedValueOnce({
            data: makeAnnualPlan(2026, { 0: [makePlanRow({ planned: '950.00' })] }),
        })

        render(<MemoryRouter><AnnualView /></MemoryRouter>)

        await screen.findByText('Bills')
        // 950.00 appears in the Jan cell, the row total, the monthly total, and grand total
        expect(screen.getAllByText('950.00').length).toBeGreaterThan(0)
    })

    it('formats amounts >= 1000 with comma separators', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({
            data: makeAnnualPlan(2026, { 0: [makePlanRow({ planned: '1500.00' })] }),
        })

        render(<MemoryRouter><AnnualView /></MemoryRouter>)

        await screen.findByText('Bills')
        // 1500.00 should be formatted as "1,500.00" with comma separator
        expect(screen.getAllByText('1,500.00').length).toBeGreaterThan(0)
    })

    it('shows "—" for months where a category has zero planned amount', async () => {
        // Bills has a planned amount only in January; Feb–Dec should all show "—"
        vi.mocked(axios.get).mockResolvedValueOnce({
            data: makeAnnualPlan(2026, { 0: [makePlanRow({ planned: '100.00' })] }),
        })

        render(<MemoryRouter><AnnualView /></MemoryRouter>)

        await screen.findByText('Bills')
        // At minimum: 11 dashes for Feb–Dec in the category row
        const dashes = screen.getAllByText('—')
        expect(dashes.length).toBeGreaterThanOrEqual(11)
    })

    // =========================================================================
    // Year navigation
    // =========================================================================

    it('shows the current year (2026) as the page heading on initial load', async () => {
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(new Date('2026-06-15'))
        try {
            vi.mocked(axios.get).mockResolvedValueOnce({ data: makeAnnualPlan(2026) })

            render(<MemoryRouter><AnnualView /></MemoryRouter>)

            const heading = await screen.findByRole('heading', { level: 2 })
            expect(heading).toHaveTextContent('2026')
        } finally {
            vi.useRealTimers()
        }
    })

    it('fetches the previous year when < Prev is clicked', async () => {
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(new Date('2026-06-15'))
        try {
            vi.mocked(axios.get)
                .mockResolvedValueOnce({ data: makeAnnualPlan(2026) }) // initial load
                .mockResolvedValueOnce({ data: makeAnnualPlan(2025) }) // after prev

            render(<MemoryRouter><AnnualView /></MemoryRouter>)

            await screen.findByRole('heading', { level: 2 })
            await userEvent.click(screen.getByRole('button', { name: /prev/i }))

            await waitFor(() => {
                expect(vi.mocked(axios.get)).toHaveBeenCalledWith(
                    expect.stringContaining(`${getApiBaseUrl()}/api/v1/plan/2025`),
                    expect.anything()
                )
            })
        } finally {
            vi.useRealTimers()
        }
    })

    it('fetches the next year when Next > is clicked', async () => {
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(new Date('2026-06-15'))
        try {
            vi.mocked(axios.get)
                .mockResolvedValueOnce({ data: makeAnnualPlan(2026) }) // initial load
                .mockResolvedValueOnce({ data: makeAnnualPlan(2027) }) // after next

            render(<MemoryRouter><AnnualView /></MemoryRouter>)

            await screen.findByRole('heading', { level: 2 })
            await userEvent.click(screen.getByRole('button', { name: /next/i }))

            await waitFor(() => {
                expect(vi.mocked(axios.get)).toHaveBeenCalledWith(
                    expect.stringContaining(`${getApiBaseUrl()}/api/v1/plan/2027`),
                    expect.anything()
                )
            })
        } finally {
            vi.useRealTimers()
        }
    })

    // =========================================================================
    // Group sections
    // =========================================================================

    it('shows group section headers and separate expense subtotals when rows span multiple groups', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({
            data: makeAnnualPlan(2026, {
                0: [
                    makePlanRow({ category_id: 'cat-uk', category_name: 'Groceries UK', planned: '300.00', group: 'UK' }),
                    makePlanRow({ category_id: 'cat-es', category_name: 'Groceries España', planned: '200.00', group: 'España' }),
                ],
            }),
        })

        render(<MemoryRouter><AnnualView /></MemoryRouter>)

        await screen.findByText('Groceries UK')

        // Section headers
        expect(screen.getByText(/── UK ──/i)).toBeInTheDocument()
        expect(screen.getByText(/── España ──/i)).toBeInTheDocument()

        // Separate expense subtotal rows (not a combined "── UK Total")
        expect(screen.getByText('── UK Expenses Total ──')).toBeInTheDocument()
        expect(screen.getByText('── España Expenses Total ──')).toBeInTheDocument()

        // Verify UK expense subtotal Jan column shows 300.00
        const ukSubtotalRow = screen.getByText('── UK Expenses Total ──').closest('tr')!
        const ukCells = ukSubtotalRow.querySelectorAll('td')
        expect(ukCells[1].textContent).toBe('300.00') // Jan
        expect(ukCells[13].textContent).toBe('300.00') // Annual total

        // España expense subtotal: 200.00 in Jan only
        const esSubtotalRow = screen.getByText('── España Expenses Total ──').closest('tr')!
        const esCells = esSubtotalRow.querySelectorAll('td')
        expect(esCells[1].textContent).toBe('200.00')
    })

    it('does not show a group header when only one group exists', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({
            data: makeAnnualPlan(2026, {
                0: [makePlanRow({ group: 'UK' })],
            }),
        })

        render(<MemoryRouter><AnnualView /></MemoryRouter>)

        await screen.findByText('Bills')

        expect(screen.queryByText(/── UK ──/i)).not.toBeInTheDocument()
    })

    it('splits expenses and income with subtotals when only one group exists', async () => {
        // e.g. a future year where only UK has schedules/budgets yet
        vi.mocked(axios.get).mockResolvedValueOnce({
            data: makeAnnualPlan(2027, {
                0: [
                    makePlanRow({ category_id: 'cat-rent', category_name: 'Rent', planned: '1000.00', group: 'UK' }),
                    makePlanRow({ category_id: 'cat-salary', category_name: 'Salary', planned: '3000.00', group: 'UK', is_income: true }),
                ],
            }),
        })

        render(<MemoryRouter><AnnualView /></MemoryRouter>)
        await screen.findByText('Rent')

        const cellsOf = (label: string) => screen.getByText(label).closest('tr')!.querySelectorAll('td')
        expect(cellsOf('── UK Expenses Total ──')[1].textContent).toBe('1,000.00')
        expect(cellsOf('── UK Income Total ──')[1].textContent).toBe('3,000.00')
        // Expenses come before income
        const rows = [...document.querySelectorAll('tbody tr')].map((tr) => tr.textContent ?? '')
        const idx = (s: string) => rows.findIndex((t) => t.includes(s))
        expect(idx('Rent')).toBeLessThan(idx('UK Expenses Total'))
        expect(idx('UK Expenses Total')).toBeLessThan(idx('Salary'))
        expect(idx('Salary')).toBeLessThan(idx('UK Income Total'))
    })

    it("uses the one group's opening balance when only one group has rows", async () => {
        // 2027 with only UK planned: cash flow starts from UK's opening balance, not General's
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(new Date('2026-12-15'))
        try {
            vi.mocked(axios.get).mockResolvedValueOnce({
                data: makeAnnualPlan(2027, {
                    0: [makePlanRow({ category_id: 'cat-uk', category_name: 'Groceries UK', planned: '300.00', group: 'UK' })],
                }, [
                    { id: 'ob-uk', user_id: 'u-1', group: 'UK', year: 2027, opening_balance: '5000.00', currency: 'GBP', created_at: '', updated_at: '' },
                    { id: 'ob-gen', user_id: 'u-1', group: 'General', year: 2027, opening_balance: '100.00', currency: 'GBP', created_at: '', updated_at: '' },
                ]),
            })

            render(<MemoryRouter><AnnualView /></MemoryRouter>)
            await screen.findByText('Groceries UK')

            const closingJan = screen.getByText('Closing Balance').closest('tr')!.querySelectorAll('td')[1]
            expect(closingJan.textContent).toBe('4,700.00')
        } finally {
            vi.useRealTimers()
        }
    })

    // =========================================================================
    // Cash flow (on by default)
    // =========================================================================

    it('shows cash flow rows by default (no toggle needed)', async () => {
        // Use a date before 2026 so all months are future (use planned amounts)
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(new Date('2025-12-15'))
        try {
            vi.mocked(axios.get).mockResolvedValueOnce({
                data: makeAnnualPlan(2026, {
                    0: [
                        makePlanRow({ category_id: 'cat-uk', category_name: 'Groceries UK', planned: '300.00', group: 'UK' }),
                        makePlanRow({ category_id: 'cat-es', category_name: 'Groceries España', planned: '200.00', group: 'España' }),
                    ],
                }, [
                    { id: 'ob-1', user_id: 'u-1', group: 'UK', year: 2026, opening_balance: '5000.00', currency: 'GBP', created_at: '', updated_at: '' },
                ]),
            })

            render(<MemoryRouter><AnnualView /></MemoryRouter>)

            await screen.findByText('Groceries UK')

            // Cash flow rows visible by default (showCashFlow starts true)
            expect(screen.getAllByText('Opening Balance').length).toBeGreaterThanOrEqual(1)
            expect(screen.getAllByText('Closing Balance').length).toBeGreaterThanOrEqual(1)
            // UK opening balance value visible (may also appear in closing balance cells)
            expect(screen.getAllByText('5,000.00').length).toBeGreaterThanOrEqual(1)
        } finally {
            vi.useRealTimers()
        }
    })

    it('hides cash flow rows when "Show cash flow" is toggled off', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({
            data: makeAnnualPlan(2026, {
                0: [
                    makePlanRow({ category_id: 'cat-uk', category_name: 'Groceries UK', planned: '300.00', group: 'UK' }),
                    makePlanRow({ category_id: 'cat-es', category_name: 'Groceries España', planned: '200.00', group: 'España' }),
                ],
            }, [
                { id: 'ob-1', user_id: 'u-1', group: 'UK', year: 2026, opening_balance: '5000.00', currency: 'GBP', created_at: '', updated_at: '' },
            ]),
        })

        render(<MemoryRouter><AnnualView /></MemoryRouter>)

        await screen.findByText('Groceries UK')

        // Cash flow visible by default
        expect(screen.getAllByText('Opening Balance').length).toBeGreaterThanOrEqual(1)

        // Toggle off
        await userEvent.click(screen.getByLabelText(/show cash flow/i))

        // Cash flow rows should be gone
        expect(screen.queryByText('Opening Balance')).not.toBeInTheDocument()
        expect(screen.queryByText('Closing Balance')).not.toBeInTheDocument()
    })

    it('uses actual amounts for past months and planned for current/future in closing balance', async () => {
        // Fix date to March 2026 (month index 2) — Jan and Feb are past
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(new Date('2026-03-15'))
        try {
            // Expense category: planned 100/month, but actuals differ in Jan/Feb
            // Jan actual=80, Feb actual=120, Mar-Dec planned=100
            const rows = (monthIdx: number) => {
                const actual = monthIdx === 0 ? '80.00' : monthIdx === 1 ? '120.00' : '0.00'
                return [
                    makePlanRow({
                        category_id: 'cat-uk',
                        category_name: 'Rent',
                        planned: '100.00',
                        actual,
                        group: 'UK',
                        is_income: false,
                    }),
                    makePlanRow({
                        category_id: 'cat-uk-salary',
                        category_name: 'Salary',
                        planned: '500.00',
                        actual: monthIdx < 2 ? '500.00' : '0.00',
                        group: 'UK',
                        is_income: true,
                    }),
                    makePlanRow({
                        category_id: 'cat-es',
                        category_name: 'Groceries ES',
                        planned: '50.00',
                        actual: '0.00',
                        group: 'España',
                        is_income: false,
                    }),
                ]
            }
            const rowsByMonth: Record<number, ReturnType<typeof makePlanRow>[]> = {}
            for (let i = 0; i < 12; i++) rowsByMonth[i] = rows(i)

            vi.mocked(axios.get).mockResolvedValueOnce({
                data: makeAnnualPlan(2026, rowsByMonth, [
                    { id: 'ob-1', user_id: 'u-1', group: 'UK', year: 2026, opening_balance: '1000.00', currency: 'GBP', created_at: '', updated_at: '' },
                    { id: 'ob-2', user_id: 'u-1', group: 'España', year: 2026, opening_balance: '0.00', currency: 'EUR', created_at: '', updated_at: '' },
                ]),
            })

            render(<MemoryRouter><AnnualView /></MemoryRouter>)

            await screen.findByText('Rent')

            // Find the Closing Balance row for UK
            const closingRow = screen.getAllByText('Closing Balance')[0].closest('tr')!
            const cells = closingRow.querySelectorAll('td')

            // Opening: 1000
            // Jan (past): income actual=500, expense actual=80 → 1000 + 500 - 80 = 1420
            expect(cells[1].textContent).toBe('1,420.00')

            // Feb (past): income actual=500, expense actual=120 → 1420 + 500 - 120 = 1800
            expect(cells[2].textContent).toBe('1,800.00')

            // Mar (current month, not past): uses planned → 1800 + 500 - 100 = 2200
            expect(cells[3].textContent).toBe('2,200.00')
        } finally {
            vi.useRealTimers()
        }
    })

    it('closing balance includes actual spend from categories with no planned amount', async () => {
        // Fix date to Feb 2026 — Jan is past
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(new Date('2026-02-15'))
        try {
            // Two groups so grouped sections render.
            // "Surprise" has zero planned but £200 actual in Jan (past month).
            // This unplanned spend should reduce UK closing balance.
            const rowsByMonth: Record<number, ReturnType<typeof makePlanRow>[]> = {}
            for (let i = 0; i < 12; i++) {
                rowsByMonth[i] = [
                    makePlanRow({
                        category_id: 'cat-uk-rent',
                        category_name: 'Rent',
                        planned: '500.00',
                        actual: i === 0 ? '500.00' : '0.00',
                        group: 'UK',
                        is_income: false,
                    }),
                    makePlanRow({
                        category_id: 'cat-uk-surprise',
                        category_name: 'Surprise',
                        planned: '0.00',
                        actual: i === 0 ? '200.00' : '0.00',
                        group: 'UK',
                        is_income: false,
                    }),
                    makePlanRow({
                        category_id: 'cat-es',
                        category_name: 'Groceries ES',
                        planned: '50.00',
                        actual: '0.00',
                        group: 'España',
                        is_income: false,
                    }),
                ]
            }

            vi.mocked(axios.get).mockResolvedValueOnce({
                data: makeAnnualPlan(2026, rowsByMonth, [
                    { id: 'ob-1', user_id: 'u-1', group: 'UK', year: 2026, opening_balance: '2000.00', currency: 'GBP', created_at: '', updated_at: '' },
                    { id: 'ob-2', user_id: 'u-1', group: 'España', year: 2026, opening_balance: '0.00', currency: 'EUR', created_at: '', updated_at: '' },
                ]),
            })

            render(<MemoryRouter><AnnualView /></MemoryRouter>)

            await screen.findByText('Rent')

            const closingRow = screen.getAllByText('Closing Balance')[0].closest('tr')!
            const cells = closingRow.querySelectorAll('td')

            // Jan (past): actual expense = 500 (Rent) + 200 (Surprise) = 700
            // Closing Jan = 2000 - 700 = 1300
            expect(cells[1].textContent).toBe('1,300.00')

            // Feb (current, not past): planned expense = 500 (Rent) + 0 (Surprise) = 500
            // Closing Feb = 1300 - 500 = 800
            expect(cells[2].textContent).toBe('800.00')
        } finally {
            vi.useRealTimers()
        }
    })

    // =========================================================================
    // Past months show actuals, so the rows add up to the closing balance
    // =========================================================================

    describe('past months show actual amounts', () => {
        // Today: 15 March 2026 → Jan and Feb are past, March is current
        const rentRows = () => {
            const rowsByMonth: Record<number, ReturnType<typeof makePlanRow>[]> = {}
            for (let i = 0; i < 12; i++) {
                rowsByMonth[i] = [
                    makePlanRow({
                        category_id: 'cat-rent',
                        category_name: 'Rent',
                        planned: '100.00',
                        actual: i === 0 ? '80.00' : i === 1 ? '120.00' : '0.00',
                    }),
                    makePlanRow({
                        category_id: 'cat-surprise',
                        category_name: 'Surprise',
                        planned: '0.00',
                        actual: i === 1 ? '35.00' : '0.00',
                    }),
                ]
            }
            return makeAnnualPlan(2026, rowsByMonth)
        }

        beforeEach(() => {
            vi.setSystemTime(new Date('2026-03-15'))
        })

        it('shows actuals in past months and planned from the current month on', async () => {
            vi.mocked(axios.get).mockResolvedValueOnce({ data: rentRows() })

            render(<MemoryRouter><AnnualView /></MemoryRouter>)

            const cells = (await screen.findByText('Rent')).closest('tr')!.querySelectorAll('td')
            expect(cells[1].textContent).toBe('80.00')    // Jan actual
            expect(cells[2].textContent).toBe('120.00')   // Feb actual
            expect(cells[3].textContent).toBe('100.00')   // Mar planned (current)
            expect(cells[13].textContent).toBe('1,200.00') // 80 + 120 + 10 × 100
        })

        it('shows a category that has actual spend but nothing planned', async () => {
            vi.mocked(axios.get).mockResolvedValueOnce({ data: rentRows() })

            render(<MemoryRouter><AnnualView /></MemoryRouter>)

            const cells = (await screen.findByText('Surprise')).closest('tr')!.querySelectorAll('td')
            expect(cells[2].textContent).toBe('35.00')
        })

        it('the net row uses the shown amounts, matching the closing balance', async () => {
            vi.mocked(axios.get).mockResolvedValueOnce({ data: rentRows() })

            render(<MemoryRouter><AnnualView /></MemoryRouter>)

            await screen.findByText('Rent')
            const netCells = screen.getByText(/^Net/, { selector: 'td' }).closest('tr')!.querySelectorAll('td')
            expect(netCells[2].textContent).toBe('-155.00') // Feb: -(120 + 35)

            const closingCells = screen.getByText('Closing Balance').closest('tr')!.querySelectorAll('td')
            expect(closingCells[2].textContent).toBe('-235.00') // -(80) - (155)
        })

        it('marks past month columns as actual', async () => {
            vi.mocked(axios.get).mockResolvedValueOnce({ data: rentRows() })

            render(<MemoryRouter><AnnualView /></MemoryRouter>)

            await screen.findByText('Rent')
            expect(screen.getByRole('columnheader', { name: /Jan.*actual/i })).toBeInTheDocument()
            expect(screen.getByRole('columnheader', { name: /Feb.*actual/i })).toBeInTheDocument()
            expect(screen.getByRole('columnheader', { name: 'Mar' })).toBeInTheDocument()
        })

        it('months before the tracking start show planned, not actual', async () => {
            const plan = { ...rentRows(), tracking_start_date: '2026-02-01' }
            vi.mocked(axios.get).mockResolvedValueOnce({ data: plan })

            render(<MemoryRouter><AnnualView /></MemoryRouter>)

            const cells = (await screen.findByText('Rent')).closest('tr')!.querySelectorAll('td')
            expect(cells[1].textContent).toBe('100.00')  // Jan: before tracking → planned
            expect(cells[2].textContent).toBe('120.00')  // Feb: tracked and over → actual
            expect(screen.getByRole('columnheader', { name: 'Jan' })).toBeInTheDocument()
            expect(screen.getByRole('columnheader', { name: /Feb.*actual/i })).toBeInTheDocument()
        })

        it('saves a new tracking start date and reloads the plan', async () => {
            vi.mocked(axios.get).mockResolvedValue({ data: rentRows() })
            vi.mocked(axios.put).mockResolvedValueOnce({ data: { tracking_start_date: '2026-02-01' } })

            render(<MemoryRouter><AnnualView /></MemoryRouter>)
            await screen.findByText('Rent')

            const input = screen.getByLabelText(/tracking started/i)
            // Mid-typing changes don't save — only leaving the field does
            fireEvent.change(input, { target: { value: '0002-02-01' } })
            fireEvent.change(input, { target: { value: '2026-02-01' } })
            expect(vi.mocked(axios.put)).not.toHaveBeenCalled()
            fireEvent.blur(input)

            await waitFor(() => expect(vi.mocked(axios.put)).toHaveBeenCalledWith(
                `${getApiBaseUrl()}/api/v1/plan/tracking-start`,
                { tracking_start_date: '2026-02-01' },
                expect.anything(),
            ))
            await waitFor(() => expect(vi.mocked(axios.get)).toHaveBeenCalledTimes(2))
        })

        it('leaving the tracking start field unchanged does not save', async () => {
            vi.mocked(axios.get).mockResolvedValue({ data: { ...rentRows(), tracking_start_date: '2026-02-01' } })

            render(<MemoryRouter><AnnualView /></MemoryRouter>)
            await screen.findByText('Rent')

            const input = screen.getByLabelText(/tracking started/i)
            fireEvent.focus(input)
            fireEvent.blur(input)

            expect(vi.mocked(axios.put)).not.toHaveBeenCalled()
        })

        it('clearing the tracking start date sends null', async () => {
            vi.mocked(axios.get).mockResolvedValue({ data: { ...rentRows(), tracking_start_date: '2026-02-01' } })
            vi.mocked(axios.put).mockResolvedValueOnce({ data: { tracking_start_date: null } })

            render(<MemoryRouter><AnnualView /></MemoryRouter>)
            await screen.findByText('Rent')

            const input = screen.getByLabelText(/tracking started/i)
            expect(input).toHaveValue('2026-02-01')
            fireEvent.change(input, { target: { value: '' } })
            fireEvent.blur(input)

            await waitFor(() => expect(vi.mocked(axios.put)).toHaveBeenCalledWith(
                `${getApiBaseUrl()}/api/v1/plan/tracking-start`,
                { tracking_start_date: null },
                expect.anything(),
            ))
        })

        it('a half-edited date (browser reports it as empty) does not clear the saved one', async () => {
            vi.mocked(axios.get).mockResolvedValue({ data: { ...rentRows(), tracking_start_date: '2026-02-01' } })

            render(<MemoryRouter><AnnualView /></MemoryRouter>)
            await screen.findByText('Rent')

            const input = screen.getByLabelText(/tracking started/i)
            // A native date input with one segment cleared has value '' and badInput
            Object.defineProperty(input, 'validity', { value: { badInput: true }, configurable: true })
            fireEvent.change(input, { target: { value: '' } })
            fireEvent.blur(input)

            expect(vi.mocked(axios.put)).not.toHaveBeenCalled()
            expect(input).toHaveValue('2026-02-01')
        })

        it('rejects an implausible year instead of saving it', async () => {
            vi.mocked(axios.get).mockResolvedValue({ data: rentRows() })

            render(<MemoryRouter><AnnualView /></MemoryRouter>)
            await screen.findByText('Rent')

            const input = screen.getByLabelText(/tracking started/i)
            fireEvent.change(input, { target: { value: '0020-02-01' } })
            fireEvent.blur(input)

            expect(vi.mocked(axios.put)).not.toHaveBeenCalled()
            expect(screen.getByText(/between 2000 and 2100/i)).toBeInTheDocument()
        })

        it("links an actual amount to that category's transactions for the month", async () => {
            vi.mocked(axios.get).mockResolvedValueOnce({ data: rentRows() })

            render(<MemoryRouter><AnnualView /></MemoryRouter>)

            await screen.findByText('Rent')
            const link = screen.getByRole('link', { name: '120.00' })
            const params = new URLSearchParams(link.getAttribute('href')!.split('?')[1])
            expect(link.getAttribute('href')!.startsWith('/transactions?')).toBe(true)
            expect(params.get('category_id')).toBe('cat-rent')
            expect(params.get('date_from')).toBe('2026-02-01')
            expect(params.get('date_to')).toBe('2026-02-28')
        })
    })

    it('shows separate income subtotal when a group has income rows', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({
            data: makeAnnualPlan(2026, {
                0: [
                    makePlanRow({ category_id: 'cat-rent', category_name: 'Rent', planned: '1000.00', group: 'UK', is_income: false }),
                    makePlanRow({ category_id: 'cat-salary', category_name: 'Salary', planned: '3000.00', group: 'UK', is_income: true }),
                    makePlanRow({ category_id: 'cat-es', category_name: 'Groceries ES', planned: '200.00', group: 'España', is_income: false }),
                ],
            }),
        })

        render(<MemoryRouter><AnnualView /></MemoryRouter>)

        await screen.findByText('Rent')

        // Both expense and income subtotal rows for UK
        expect(screen.getByText('── UK Expenses Total ──')).toBeInTheDocument()
        expect(screen.getByText('── UK Income Total ──')).toBeInTheDocument()

        // España only has expenses — no income total
        expect(screen.getByText('── España Expenses Total ──')).toBeInTheDocument()
        expect(screen.queryByText('── España Income Total ──')).not.toBeInTheDocument()
    })

    it('splits a mixed parent: expense children under Expenses, income children under Income', async () => {
        // "Property" (not income) has Mortgage (expense) and Rent received (income).
        // Each child sits in the section matching how the closing balance counts it.
        const rows = [
            makePlanRow({ category_id: 'cat-property', category_name: 'Property', planned: '0.00', group: 'UK' }),
            makePlanRow({ category_id: 'cat-mortgage', category_name: 'Mortgage', parent_category_id: 'cat-property', planned: '900.00', group: 'UK' }),
            makePlanRow({ category_id: 'cat-rent-in', category_name: 'Rent received', parent_category_id: 'cat-property', planned: '1200.00', group: 'UK', is_income: true }),
            makePlanRow({ category_id: 'cat-es', category_name: 'Groceries ES', planned: '200.00', group: 'España' }),
        ]
        vi.mocked(axios.get).mockResolvedValueOnce({ data: makeAnnualPlan(2026, { 0: rows }) })

        render(<MemoryRouter><AnnualView /></MemoryRouter>)
        await screen.findByText('Mortgage')

        const totalOf = (label: string) =>
            screen.getByText(label).closest('tr')!.querySelectorAll('td')[1].textContent
        expect(totalOf('── UK Expenses Total ──')).toBe('900.00')
        expect(totalOf('── UK Income Total ──')).toBe('1,200.00')
        // The parent heads both halves of its block
        expect(screen.getAllByText('Property')).toHaveLength(2)
    })

    it('keeps a budget for a month that is over visible even when nothing was spent', async () => {
        // Today: September 2026. July had a £600 Holiday budget, nothing spent.
        vi.setSystemTime(new Date('2026-09-15'))
        vi.mocked(axios.get).mockResolvedValueOnce({
            data: makeAnnualPlan(2026, {
                6: [makePlanRow({ category_id: 'cat-holiday', category_name: 'Holiday', planned: '600.00', actual: '0.00' })],
            }),
        })

        render(<MemoryRouter><AnnualView /></MemoryRouter>)

        const cells = (await screen.findByText('Holiday')).closest('tr')!.querySelectorAll('td')
        expect(cells[7].textContent).toBe('—') // July shows the (zero) actual
    })

    it('row totals that include actuals are plain text, not links to schedules', async () => {
        vi.setSystemTime(new Date('2026-03-15'))
        vi.mocked(axios.get).mockResolvedValueOnce({
            data: makeAnnualPlan(2026, Object.fromEntries(Array.from({ length: 12 }, (_, i) => [i, [
                makePlanRow({ category_id: 'cat-rent', category_name: 'Rent', planned: '100.00', actual: '80.00' }),
            ]]))),
        })

        render(<MemoryRouter><AnnualView /></MemoryRouter>)

        const cells = (await screen.findByText('Rent')).closest('tr')!.querySelectorAll('td')
        expect(cells[13].textContent).toBe('1,160.00') // 2 × 80 + 10 × 100
        expect(cells[13].querySelector('a')).toBeNull()
    })

    // =========================================================================
    // Planned amounts link to where they come from
    // =========================================================================

    describe('planned amount links', () => {
        const sched = (id: string, name: string, planned: string) =>
            ({ schedule_id: id, schedule_name: name, planned })

        // Every month the same Groceries row
        const everyMonth = (row: ReturnType<typeof makePlanRow>) =>
            makeAnnualPlan(2026, Object.fromEntries(Array.from({ length: 12 }, (_, i) => [i, [row]])))

        const groceries = (overrides: object) => makePlanRow({
            category_id: 'cat-groc', category_name: 'Groceries', ...overrides,
        })

        // Cells of the Groceries row: [0] name, [1..12] months, [13] total
        async function groceryCells() {
            render(<MemoryRouter><AnnualView /></MemoryRouter>)
            return (await screen.findByText('Groceries')).closest('tr')!.querySelectorAll('td')
        }

        it('a budget-only amount links to Budgets for the year on screen', async () => {
            vi.mocked(axios.get).mockResolvedValueOnce({ data: everyMonth(groceries({ planned: '300.00', budgeted: '300.00' })) })

            const cells = await groceryCells()

            expect(cells[3].querySelector('a')).toHaveAttribute('href', '/budgets?year=2026')
            expect(cells[13].querySelector('a')).toHaveAttribute('href', '/budgets?year=2026')
        })

        it("a schedule-only amount links to that category's schedules", async () => {
            vi.mocked(axios.get).mockResolvedValueOnce({
                data: everyMonth(groceries({ planned: '80.00', schedules: [sched('s1', 'Tesco delivery', '80.00')] })),
            })

            const cells = await groceryCells()

            expect(cells[3].querySelector('a')).toHaveAttribute('href', '/schedules?category_id=cat-groc')
        })

        it("a reallocation-only amount links to that month's plan, where reallocations are listed", async () => {
            vi.mocked(axios.get).mockResolvedValueOnce({
                data: makeAnnualPlan(2026, { 2: [groceries({ planned: '40.00', budgeted: '0.00' })] }),
            })

            const cells = await groceryCells()

            expect(cells[3].querySelector('a')).toHaveAttribute('href', '/plan?year=2026&month=3')
        })

        it('a mixed amount opens a breakdown of each source, with links', async () => {
            vi.mocked(axios.get).mockResolvedValueOnce({
                data: everyMonth(groceries({
                    planned: '360.00', budgeted: '300.00',
                    schedules: [sched('s1', 'Tesco delivery', '80.00')],
                })),
            })

            const cells = await groceryCells()
            const button = cells[3].querySelector('button')!
            expect(button).toHaveTextContent('360.00')
            expect(button).toHaveAttribute('aria-expanded', 'false')

            await userEvent.click(button)

            const dialog = screen.getByRole('dialog', { name: /groceries.*mar/i })
            expect(within(dialog).getByRole('link', { name: /tesco delivery/i }))
                .toHaveAttribute('href', '/schedules?category_id=cat-groc')
            expect(within(dialog).getByRole('link', { name: /^budget$/i }))
                .toHaveAttribute('href', '/budgets?year=2026')
            expect(within(dialog).getByRole('link', { name: /reallocations/i }))
                .toHaveAttribute('href', '/plan?year=2026&month=3')
            expect(dialog).toHaveTextContent('80.00')
            expect(dialog).toHaveTextContent('300.00')
            expect(dialog).toHaveTextContent('-20.00')
        })

        it("the row total's breakdown covers the whole year", async () => {
            vi.mocked(axios.get).mockResolvedValueOnce({
                data: everyMonth(groceries({ planned: '380.00', schedules: [sched('s1', 'Tesco delivery', '80.00')] })),
            })

            const cells = await groceryCells()
            await userEvent.click(cells[13].querySelector('button')!)

            const dialog = screen.getByRole('dialog', { name: /groceries.*2026/i })
            expect(dialog).toHaveTextContent('960.00')    // 12 × 80
            expect(dialog).toHaveTextContent('3,600.00')  // 12 × 300
            expect(within(dialog).getByRole('link', { name: /^budget$/i }))
                .toHaveAttribute('href', '/budgets?year=2026')
        })

        it('closes the breakdown with Escape', async () => {
            vi.mocked(axios.get).mockResolvedValueOnce({
                data: everyMonth(groceries({ planned: '380.00', schedules: [sched('s1', 'Tesco delivery', '80.00')] })),
            })

            const cells = await groceryCells()
            await userEvent.click(cells[3].querySelector('button')!)
            expect(screen.getByRole('dialog')).toBeInTheDocument()

            await userEvent.keyboard('{Escape}')

            expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
            expect(cells[3].querySelector('button')).toHaveFocus()
        })

        it('closes the breakdown on a click elsewhere', async () => {
            vi.mocked(axios.get).mockResolvedValueOnce({
                data: everyMonth(groceries({ planned: '380.00', schedules: [sched('s1', 'Tesco delivery', '80.00')] })),
            })

            const cells = await groceryCells()
            await userEvent.click(cells[3].querySelector('button')!)

            await userEvent.click(screen.getByText('Groceries'))

            expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
        })
    })

    // =========================================================================
    // Footer: net (income − expenses) per currency, never income + expenses
    // =========================================================================

    describe('net footer', () => {
        // UK (GBP): rent 1000, salary 3000. España (EUR): groceries 200.
        const twoCurrencies = () => makeAnnualPlan(2026, {
            0: [
                makePlanRow({ category_id: 'cat-rent', category_name: 'Rent', planned: '1000.00', group: 'UK' }),
                makePlanRow({ category_id: 'cat-salary', category_name: 'Salary', planned: '3000.00', group: 'UK', is_income: true }),
                makePlanRow({ category_id: 'cat-es', category_name: 'Groceries ES', planned: '200.00', group: 'España' }),
            ],
        })
        const netRow = (currency: string) =>
            screen.getByText(`Net (${currency})`, { selector: 'td' }).closest('tr')!.querySelectorAll('td')

        it('shows one net row per currency, income minus expenses', async () => {
            vi.mocked(axios.get).mockResolvedValueOnce({ data: twoCurrencies() })

            render(<MemoryRouter><AnnualView /></MemoryRouter>)
            await screen.findByText('Rent')

            expect(netRow('GBP')[1].textContent).toBe('2,000.00')   // 3000 - 1000
            expect(netRow('GBP')[13].textContent).toBe('2,000.00')  // year total
            expect(netRow('EUR')[1].textContent).toBe('-200.00')
            expect(screen.queryByText('Total', { selector: 'td' })).not.toBeInTheDocument()
        })

        // The running balance is the figure to read, so it's last and bold;
        // net is supporting detail.
        it('puts a bold closing balance below a regular-weight net (one group)', async () => {
            vi.mocked(axios.get).mockResolvedValueOnce({
                data: makeAnnualPlan(2026, {
                    0: [makePlanRow({ category_name: 'Rent', planned: '1000.00', group: 'UK' })],
                }),
            })

            render(<MemoryRouter><AnnualView /></MemoryRouter>)
            await screen.findByText('Rent')

            const rows = [...document.querySelectorAll('table tr')]
            const closing = screen.getByText('Closing Balance').closest('tr')!
            const net = screen.getByText('Net (GBP)').closest('tr')!
            expect(rows.at(-1)).toBe(closing)
            expect(rows.at(-2)).toBe(net)
            closing.querySelectorAll('td').forEach((td) => expect(td).toHaveClass('font-bold'))
            net.querySelectorAll('td').forEach((td) => expect(td).not.toHaveClass('font-bold'))
        })

        it('keeps each closing balance inside its own group when there are several', async () => {
            vi.mocked(axios.get).mockResolvedValueOnce({ data: twoCurrencies() })

            render(<MemoryRouter><AnnualView /></MemoryRouter>)
            await screen.findByText('Rent')

            const closings = screen.getAllByText('Closing Balance')
            expect(closings).toHaveLength(2)
            for (const label of closings) {
                expect(label.closest('tbody')).not.toBeNull()
                expect(label).toHaveClass('font-bold')
            }
        })

        it('uses the currency recorded on a group\'s opening balance', async () => {
            const plan = makeAnnualPlan(2026, {
                0: [makePlanRow({ category_name: 'Bills', planned: '50.00', group: 'UK' })],
            }, [{ id: 'ob-1', group: 'UK', year: 2026, opening_balance: '0.00', currency: 'USD' }])
            vi.mocked(axios.get).mockResolvedValueOnce({ data: plan })

            render(<MemoryRouter><AnnualView /></MemoryRouter>)
            await screen.findByText('Bills')

            expect(netRow('USD')[1].textContent).toBe('-50.00')
        })

        it('CSV export ends with the net rows instead of a total', async () => {
            vi.mocked(axios.get).mockResolvedValueOnce({ data: twoCurrencies() })
            let capturedCsv = ''
            const origBlob = globalThis.Blob
            globalThis.Blob = class MockBlob {
                constructor(parts: string[]) { capturedCsv = parts[0] }
            } as unknown as typeof Blob
            const origCreate = URL.createObjectURL
            URL.createObjectURL = () => 'blob:mock'
            const origRevoke = URL.revokeObjectURL
            URL.revokeObjectURL = () => {}
            try {
                render(<MemoryRouter><AnnualView /></MemoryRouter>)
                await screen.findByText('Rent')
                await userEvent.click(screen.getByRole('button', { name: /export csv/i }))

                expect(capturedCsv).toContain('"Net (GBP)","2000.00"')
                // escapeCsvCell's formula-injection guard prefixes a leading "-"
                expect(capturedCsv).toContain('"Net (EUR)"," -200.00"')
                expect(capturedCsv).not.toMatch(/^"Total"/m)
            } finally {
                globalThis.Blob = origBlob
                URL.createObjectURL = origCreate
                URL.revokeObjectURL = origRevoke
            }
        })
    })

    // =========================================================================
    // Export buttons
    // =========================================================================

    it('renders Download PDF and Export CSV buttons', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({
            data: makeAnnualPlan(2026, { 0: [makePlanRow()] }),
        })

        render(<MemoryRouter><AnnualView /></MemoryRouter>)

        await screen.findByText('Bills')

        expect(screen.getByRole('button', { name: /download pdf/i })).toBeInTheDocument()
        expect(screen.getByRole('button', { name: /export csv/i })).toBeInTheDocument()
    })

    it('CSV export generates correct header row', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({
            data: makeAnnualPlan(2026, { 0: [makePlanRow()] }),
        })

        // Mock the Blob constructor and URL.createObjectURL to capture CSV content
        let capturedCsv = ''
        const origBlob = globalThis.Blob
        globalThis.Blob = class MockBlob {
            constructor(parts: string[]) { capturedCsv = parts[0] }
        } as unknown as typeof Blob
        const origCreate = URL.createObjectURL
        URL.createObjectURL = () => 'blob:mock'
        const origRevoke = URL.revokeObjectURL
        URL.revokeObjectURL = () => {}

        try {
            render(<MemoryRouter><AnnualView /></MemoryRouter>)
            await screen.findByText('Bills')

            await userEvent.click(screen.getByRole('button', { name: /export csv/i }))

            const headerLine = capturedCsv.split('\n')[0]
            expect(headerLine).toContain('"Category"')
            expect(headerLine).toContain('"Jan"')
            expect(headerLine).toContain('"Dec"')
            expect(headerLine).toContain('"Total"')
        } finally {
            globalThis.Blob = origBlob
            URL.createObjectURL = origCreate
            URL.revokeObjectURL = origRevoke
        }
    })

    // =========================================================================
    // Carry forward previous year's closing balance
    // =========================================================================

    describe('carry forward opening balance', () => {
        // 2026: opening 1,000, rent actual 100/month → closes at -200.00
        const plan2026 = () => {
            const rowsByMonth: Record<number, ReturnType<typeof makePlanRow>[]> = {}
            for (let i = 0; i < 12; i++) {
                rowsByMonth[i] = [makePlanRow({ category_name: 'Rent', planned: '100.00', actual: '100.00' })]
            }
            return makeAnnualPlan(2026, rowsByMonth, [
                { id: 'ob-26', group: 'General', year: 2026, opening_balance: '1000.00', currency: 'GBP' },
            ])
        }
        const plan2027 = (openingBalances: object[] = []) =>
            makeAnnualPlan(2027, { 0: [makePlanRow({ category_name: 'Rent' })] }, openingBalances)

        // Route GETs by URL so call order doesn't matter
        function mockPlans(plans: Record<number, () => object>) {
            vi.mocked(axios.get).mockImplementation((url: string) => {
                const year = Number(url.split('/').pop())
                return Promise.resolve({ data: plans[year]() })
            })
        }

        afterEach(() => {
            vi.useRealTimers()
        })

        it('offers to use the previous year\'s closing when there is no opening balance', async () => {
            vi.useFakeTimers({ toFake: ['Date'] })
            vi.setSystemTime(new Date('2027-01-10'))
            mockPlans({ 2027: () => plan2027() })

            render(<MemoryRouter><AnnualView /></MemoryRouter>)

            expect(await screen.findByRole('button', { name: 'Use 2026 closing' })).toBeInTheDocument()
            // 2026 is over, so the figure is final — no estimate warning
            expect(screen.queryByText(/estimate/i)).not.toBeInTheDocument()
        })

        it('does not offer it once an opening balance is set', async () => {
            vi.useFakeTimers({ toFake: ['Date'] })
            vi.setSystemTime(new Date('2027-01-10'))
            mockPlans({
                2027: () => plan2027([
                    { id: 'ob-27', group: 'General', year: 2027, opening_balance: '50.00', currency: 'GBP' },
                ]),
            })

            render(<MemoryRouter><AnnualView /></MemoryRouter>)

            await screen.findByText('Rent')
            expect(screen.queryByRole('button', { name: /closing$/i })).not.toBeInTheDocument()
        })

        it("fetches the previous year, saves its December closing as this year's opening, and shows it", async () => {
            vi.useFakeTimers({ toFake: ['Date'] })
            vi.setSystemTime(new Date('2027-01-10'))
            let saved = false
            vi.mocked(axios.get).mockImplementation((url: string) => {
                if (url.endsWith('/2026')) return Promise.resolve({ data: plan2026() })
                return Promise.resolve({
                    data: plan2027(saved
                        ? [{ id: 'ob-27', group: 'General', year: 2027, opening_balance: '-200.00', currency: 'GBP' }]
                        : []),
                })
            })
            vi.mocked(axios.post).mockImplementation(() => {
                saved = true
                return Promise.resolve({ data: {} })
            })

            render(<MemoryRouter><AnnualView /></MemoryRouter>)

            await userEvent.click(await screen.findByRole('button', { name: 'Use 2026 closing' }))

            expect(axios.get).toHaveBeenCalledWith(
                `${getApiBaseUrl()}/api/v1/plan/2026`,
                expect.anything(),
            )
            expect(axios.post).toHaveBeenCalledWith(
                `${getApiBaseUrl()}/api/v1/opening-balances`,
                { group: 'General', year: 2027, opening_balance: '-200.00', currency: 'GBP' },
                expect.anything(),
            )
            expect(await screen.findByText('-200.00')).toBeInTheDocument()
            expect(screen.queryByRole('button', { name: 'Use 2026 closing' })).not.toBeInTheDocument()
        })

        it('warns that the figure is an estimate while the previous year is still running', async () => {
            vi.useFakeTimers({ toFake: ['Date'] })
            vi.setSystemTime(new Date('2026-11-15'))
            mockPlans({
                2026: () => plan2026(),
                2027: () => plan2027(),
            })

            render(<MemoryRouter><AnnualView /></MemoryRouter>)

            await screen.findByText('Rent')
            await userEvent.click(screen.getByRole('button', { name: /next/i }))

            expect(await screen.findByRole('button', { name: 'Use 2026 closing' })).toBeInTheDocument()
            expect(screen.getByText(/estimate/i)).toBeInTheDocument()
        })

        it('does not report a failed carry-forward when the save worked but the reload failed', async () => {
            // Saying "could not carry forward" here would invite a retry that
            // then 409s, because the opening balance now exists.
            vi.useFakeTimers({ toFake: ['Date'] })
            vi.setSystemTime(new Date('2027-01-10'))
            let saved = false
            vi.mocked(axios.get).mockImplementation((url: string) => {
                if (url.endsWith('/2026')) return Promise.resolve({ data: plan2026() })
                return saved
                    ? Promise.reject(new Error('Network error'))
                    : Promise.resolve({ data: plan2027() })
            })
            vi.mocked(axios.post).mockImplementation(() => {
                saved = true
                return Promise.resolve({ data: {} })
            })

            render(<MemoryRouter><AnnualView /></MemoryRouter>)

            await userEvent.click(await screen.findByRole('button', { name: 'Use 2026 closing' }))

            expect(await screen.findByText(/could not load annual plan/i)).toBeInTheDocument()
            expect(screen.queryByText(/could not carry forward/i)).not.toBeInTheDocument()
        })

        it('while filtered, carries forward only that group\'s money, from the unfiltered previous year', async () => {
            // /plan?group= only filters budgets — schedules and transactions
            // from every group still come back, so the client must filter.
            vi.useFakeTimers({ toFake: ['Date'] })
            vi.setSystemTime(new Date('2027-01-10'))
            const mixedPlan = (year: number) => {
                const rowsByMonth: Record<number, ReturnType<typeof makePlanRow>[]> = {}
                for (let i = 0; i < 12; i++) {
                    rowsByMonth[i] = [
                        makePlanRow({ category_id: 'uk', category_name: 'Rent', planned: '100.00', actual: '100.00', group: 'UK' }),
                        makePlanRow({ category_id: 'es', category_name: 'Mercado', planned: '50.00', actual: '50.00', group: 'España' }),
                    ]
                }
                return makeAnnualPlan(year, rowsByMonth)
            }
            vi.mocked(axios.get).mockImplementation((url: string) =>
                Promise.resolve({ data: mixedPlan(url.endsWith('/2026') ? 2026 : 2027) }),
            )
            vi.mocked(axios.post).mockResolvedValue({ data: {} })

            render(<MemoryRouter><AnnualView /></MemoryRouter>)

            await screen.findByText('Mercado')
            await userEvent.selectOptions(screen.getByLabelText('Budget group'), 'España')
            await userEvent.click(await screen.findByRole('button', { name: 'Use 2026 closing' }))

            expect(axios.get).toHaveBeenCalledWith(
                `${getApiBaseUrl()}/api/v1/plan/2026`,
                expect.objectContaining({ params: {} }),
            )
            expect(axios.post).toHaveBeenCalledWith(
                `${getApiBaseUrl()}/api/v1/opening-balances`,
                { group: 'España', year: 2027, opening_balance: '-600.00', currency: 'EUR' },
                expect.anything(),
            )
        })

        it("when only one group has rows, carries forward only that group's money", async () => {
            // 2027 has only UK planned so far, so the table is one flat UK section —
            // but 2026 also had España spending, which must not land in UK's opening
            vi.useFakeTimers({ toFake: ['Date'] })
            vi.setSystemTime(new Date('2027-01-10'))
            const ukRent = () => makePlanRow({ category_id: 'uk', category_name: 'Rent', planned: '100.00', actual: '100.00', group: 'UK' })
            const prevRows: Record<number, ReturnType<typeof makePlanRow>[]> = {}
            for (let i = 0; i < 12; i++) {
                prevRows[i] = [
                    ukRent(),
                    makePlanRow({ category_id: 'es', category_name: 'Mercado', planned: '50.00', actual: '50.00', group: 'España' }),
                ]
            }
            vi.mocked(axios.get).mockImplementation((url: string) =>
                Promise.resolve({
                    data: url.endsWith('/2026')
                        ? makeAnnualPlan(2026, prevRows, [
                            { id: 'ob-uk-26', group: 'UK', year: 2026, opening_balance: '5000.00', currency: 'GBP' },
                        ])
                        : makeAnnualPlan(2027, { 0: [ukRent()] }),
                }),
            )
            vi.mocked(axios.post).mockResolvedValue({ data: {} })

            render(<MemoryRouter><AnnualView /></MemoryRouter>)

            await userEvent.click(await screen.findByRole('button', { name: 'Use 2026 closing' }))

            // 5,000 − 12 × 100 rent; España's 600 stays out
            expect(axios.post).toHaveBeenCalledWith(
                `${getApiBaseUrl()}/api/v1/opening-balances`,
                { group: 'UK', year: 2027, opening_balance: '3800.00', currency: 'GBP' },
                expect.anything(),
            )
        })

        it('shows an error if the carry-forward fails', async () => {
            vi.useFakeTimers({ toFake: ['Date'] })
            vi.setSystemTime(new Date('2027-01-10'))
            vi.mocked(axios.get).mockImplementation((url: string) =>
                url.endsWith('/2026')
                    ? Promise.reject(new Error('Network error'))
                    : Promise.resolve({ data: plan2027() }),
            )

            render(<MemoryRouter><AnnualView /></MemoryRouter>)

            await userEvent.click(await screen.findByRole('button', { name: 'Use 2026 closing' }))

            expect(await screen.findByText(/could not carry forward/i)).toBeInTheDocument()
        })
    })

    // =========================================================================
    // Filtered cash flow + opening balance save robustness
    // =========================================================================

    it("filtered to one group, the closing balance counts only that group's rows", async () => {
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(new Date('2027-01-10'))
        try {
            // Server returns schedule rows from every group even when filtered
            const rows = [
                makePlanRow({ category_id: 'uk', category_name: 'Rent', planned: '100.00', group: 'UK' }),
                makePlanRow({ category_id: 'es', category_name: 'Mercado', planned: '50.00', group: 'España' }),
            ]
            vi.mocked(axios.get).mockResolvedValue({ data: makeAnnualPlan(2027, { 0: rows }) })

            render(<MemoryRouter><AnnualView /></MemoryRouter>)

            await screen.findByText('Mercado')
            await userEvent.selectOptions(screen.getByLabelText('Budget group'), 'España')

            await waitFor(() => {
                const closingRow = screen.getByText('Closing Balance').closest('tr')!
                expect(closingRow.querySelectorAll('td')[1].textContent).toBe('-50.00')
            })
        } finally {
            vi.useRealTimers()
        }
    })

    it("filtered to one group, shows only that group's rows, so the net footer adds up", async () => {
        // Server returns schedule rows from every group even when filtered
        const rows = [
            makePlanRow({ category_id: 'uk', category_name: 'Rent', planned: '100.00', group: 'UK' }),
            makePlanRow({ category_id: 'es', category_name: 'Mercado', planned: '50.00', group: 'España' }),
        ]
        vi.mocked(axios.get).mockResolvedValue({ data: makeAnnualPlan(2027, { 0: rows }) })

        render(<MemoryRouter><AnnualView /></MemoryRouter>)

        await screen.findByText('Mercado')
        await userEvent.selectOptions(screen.getByLabelText('Budget group'), 'España')

        await waitFor(() => expect(screen.queryByText('Rent')).not.toBeInTheDocument())
        expect(screen.getByText('Mercado')).toBeInTheDocument()
        const netCells = screen.getByText('Net (EUR)', { selector: 'td' }).closest('tr')!.querySelectorAll('td')
        expect(netCells[1].textContent).toBe('-50.00')
        expect(screen.queryByText('Net (GBP)', { selector: 'td' })).not.toBeInTheDocument()
    })

    it('filtered, keeps a parent from another group as the header of its in-group children', async () => {
        const rows = [
            makePlanRow({ category_id: 'home', category_name: 'Home', planned: '30.00', group: null }),
            makePlanRow({ category_id: 'es-rent', category_name: 'Alquiler', parent_category_id: 'home', planned: '50.00', group: 'España' }),
            makePlanRow({ category_id: 'uk-rent', category_name: 'UK Rent', parent_category_id: 'home', planned: '100.00', group: 'UK' }),
        ]
        vi.mocked(axios.get).mockResolvedValue({ data: makeAnnualPlan(2027, { 0: rows }) })

        render(<MemoryRouter><AnnualView /></MemoryRouter>)

        await screen.findByText('Alquiler')
        await userEvent.selectOptions(screen.getByLabelText('Budget group'), 'España')

        await waitFor(() => expect(screen.queryByText('UK Rent')).not.toBeInTheDocument())
        // Home's own 30.00 is General money: not counted, so not shown either
        const homeCells = screen.getByText('Home').closest('tr')!.querySelectorAll('td')
        expect(homeCells[1].textContent).toBe('—')
        expect(screen.getByText('Alquiler')).toBeInTheDocument()
        const netCells = screen.getByText('Net (EUR)', { selector: 'td' }).closest('tr')!.querySelectorAll('td')
        expect(netCells[1].textContent).toBe('-50.00')
    })

    it('does not get stuck loading when the reload after an inline opening balance save fails', async () => {
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(new Date('2027-01-10'))
        try {
            let saved = false
            vi.mocked(axios.get).mockImplementation(() => saved
                ? Promise.reject(new Error('Network error'))
                : Promise.resolve({ data: makeAnnualPlan(2027, { 0: [makePlanRow({ category_name: 'Rent' })] }) }))
            vi.mocked(axios.post).mockImplementation(() => {
                saved = true
                return Promise.resolve({ data: {} })
            })

            render(<MemoryRouter><AnnualView /></MemoryRouter>)

            await userEvent.click(await screen.findByText('Set opening balance'))
            await userEvent.type(screen.getByRole('spinbutton'), '100{Enter}')

            expect(await screen.findByText(/could not load annual plan/i)).toBeInTheDocument()
            expect(screen.queryByText(/building your annual plan/i)).not.toBeInTheDocument()
        } finally {
            vi.useRealTimers()
        }
    })
})
