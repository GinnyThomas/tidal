// pages/MonthlyPlanView.test.tsx
//
// Purpose: Tests for the MonthlyPlanView component.
//
// Test coverage:
//   - Loading state while fetch is in progress
//   - Error state when the fetch fails
//   - Empty state when the month has no rows
//   - Table renders categories with correct amounts
//   - Child categories are indented under their parents
//   - Remaining shown in green (positive), red (negative), grey (zero)
//   - "< Prev" button moves to the previous month
//   - "Next >" button moves to the next month
//   - Year boundary navigation (January - 1 = December previous year)
//
// Month heading is what we assert for navigation — it changes when the user
// clicks Prev or Next, so it is the easiest observable outcome.
//
// axios is mocked globally — no real HTTP requests made.

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { vi, beforeEach, afterEach, describe, it, expect } from 'vitest'
import axios from 'axios'
import MonthlyPlanView from './MonthlyPlanView'

vi.mock('axios')

// --- Helpers ---

const makeScheduleRow = (overrides: Record<string, unknown> = {}) => ({
    schedule_id: 'sched-1',
    schedule_name: 'Weekly Groceries',
    planned: '200.00',
    ...overrides,
})

const makeRow = (overrides: Record<string, unknown> = {}) => ({
    category_id: 'cat-1',
    category_name: 'Food & Drink',
    parent_category_id: null,
    planned: '200.00',
    actual: '150.00',
    remaining: '50.00',
    pending: '0.00',
    schedules: [],
    group: null,
    is_income: false,
    ...overrides,
})

const makePlan = (rowOverrides: Record<string, unknown>[] = [{}]) => ({
    year: 2026,
    month: 4,
    rows: rowOverrides.map(makeRow),
    total_planned: '200.00',
    total_actual: '150.00',
    total_remaining: '50.00',
    total_pending: '0.00',
})

const emptyPlan = {
    year: 2026,
    month: 4,
    rows: [],
    total_planned: '0.00',
    total_actual: '0.00',
    total_remaining: '0.00',
    total_pending: '0.00',
}


describe('MonthlyPlanView', () => {
    beforeEach(() => {
        localStorage.setItem('access_token', 'fake-token')
        // Default fallback: return empty array for any unmocked axios.get call.
        // The reallocations useEffect fires after the plan fetch and consumes
        // this default when no explicit mock is queued for it.
        vi.mocked(axios.get).mockResolvedValue({ data: [] })
    })

    afterEach(() => {
        localStorage.clear()
        vi.clearAllMocks()
    })

    // =========================================================================
    // Render states
    // =========================================================================

    it('shows a loading indicator while the fetch is in progress', () => {
        vi.mocked(axios.get).mockReturnValueOnce(new Promise<never>(() => {}))

        render(<MemoryRouter><MonthlyPlanView /></MemoryRouter>)

        expect(screen.getByText(/loading/i)).toBeInTheDocument()
    })

    it('shows an error message when the fetch fails', async () => {
        vi.mocked(axios.get).mockRejectedValueOnce(new Error('Network error'))

        render(<MemoryRouter><MonthlyPlanView /></MemoryRouter>)

        expect(await screen.findByText(/could not load plan/i)).toBeInTheDocument()
    })

    // A drill-down from the Annual view (e.g. to see a month's reallocations)
    it('opens on the year and month given in the URL', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({ data: emptyPlan })

        render(<MemoryRouter initialEntries={['/plan?year=2027&month=3']}><MonthlyPlanView /></MemoryRouter>)

        expect(await screen.findByText(/no activity this month/i)).toBeInTheDocument()
        expect(axios.get).toHaveBeenCalledWith(expect.stringMatching(/\/api\/v1\/plan\/2027\/3$/), expect.anything())
        expect(axios.get).toHaveBeenCalledWith(
            expect.stringMatching(/\/api\/v1\/reallocations$/),
            expect.objectContaining({ params: { year: 2027, month: 3 } }),
        )
    })

    it('ignores a month in the URL that is out of range', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({ data: emptyPlan })
        const now = new Date()

        render(<MemoryRouter initialEntries={['/plan?year=2027&month=13']}><MonthlyPlanView /></MemoryRouter>)

        expect(await screen.findByText(/no activity this month/i)).toBeInTheDocument()
        expect(axios.get).toHaveBeenCalledWith(
            expect.stringMatching(new RegExp(`/api/v1/plan/2027/${now.getMonth() + 1}$`)),
            expect.anything(),
        )
    })

    it('shows an empty-state message when the month has no rows', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({ data: emptyPlan })

        render(<MemoryRouter><MonthlyPlanView /></MemoryRouter>)

        expect(await screen.findByText(/no activity this month/i)).toBeInTheDocument()
    })

    // =========================================================================
    // Table content
    // =========================================================================

    it('renders category names and amounts in the table', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({
            data: makePlan([{ category_name: 'Food & Drink', planned: '200.00', actual: '150.00', remaining: '50.00' }]),
        })

        render(<MemoryRouter><MonthlyPlanView /></MemoryRouter>)

        expect(await screen.findByText('Food & Drink')).toBeInTheDocument()
        // 200.00 appears in both the data row and the totals footer — getAllByText is fine
        expect(screen.getAllByText('200.00').length).toBeGreaterThanOrEqual(1)
        expect(screen.getAllByText('150.00').length).toBeGreaterThanOrEqual(1)
    })

    it('formats amounts >= 1000 with comma separators', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({
            data: makePlan([{ category_name: 'Rent', planned: '1200.00', actual: '1200.00', remaining: '0.00' }]),
        })

        render(<MemoryRouter><MonthlyPlanView /></MemoryRouter>)

        await screen.findByText('Rent')
        // 1200.00 should be formatted as "1,200.00"
        expect(screen.getAllByText('1,200.00').length).toBeGreaterThanOrEqual(1)
    })

    it('indents child categories under their parent', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({
            data: {
                ...emptyPlan,
                rows: [
                    makeRow({ category_id: 'parent-1', category_name: 'Food & Drink', parent_category_id: null }),
                    makeRow({ category_id: 'child-1', category_name: 'Groceries', parent_category_id: 'parent-1' }),
                ],
            },
        })

        render(<MemoryRouter><MonthlyPlanView /></MemoryRouter>)

        await screen.findByText('Food & Drink')

        // The child cell should have a paddingLeft style applied
        const childCell = screen.getByText('Groceries').closest('td')
        expect(childCell).toHaveStyle({ paddingLeft: '2rem' })

        // The parent cell should NOT have paddingLeft
        const parentCell = screen.getByText('Food & Drink').closest('td')
        expect(parentCell).not.toHaveStyle({ paddingLeft: '2rem' })
    })

    it('colours remaining green when positive (under budget)', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({
            data: makePlan([{ remaining: '50.00' }]),
        })

        render(<MemoryRouter><MonthlyPlanView /></MemoryRouter>)

        await screen.findByText('Food & Drink')

        // The remaining cell text is "50.00" — find the td containing it
        // (there may be multiple "50.00" values; the remaining column is the 4th <td>)
        const rows = screen.getAllByRole('row')
        // The first data row is rows[1] (rows[0] is the header)
        const dataCells = rows[1].querySelectorAll('td')
        const remainingCell = dataCells[3] // 0=name, 1=planned, 2=actual, 3=remaining
        // jsdom converts CSS color keywords to rgb values
        expect(remainingCell).toHaveStyle({ color: 'rgb(0, 128, 0)' })
    })

    it('colours remaining red when negative (overspent)', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({
            data: makePlan([{ remaining: '-25.00' }]),
        })

        render(<MemoryRouter><MonthlyPlanView /></MemoryRouter>)

        await screen.findByText('Food & Drink')

        const rows = screen.getAllByRole('row')
        const dataCells = rows[1].querySelectorAll('td')
        const remainingCell = dataCells[3]
        // jsdom converts 'red' to rgb
        expect(remainingCell).toHaveStyle({ color: 'rgb(255, 0, 0)' })
    })

    it('colours remaining grey when zero (exactly on budget)', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({
            data: makePlan([{ remaining: '0.00' }]),
        })

        render(<MemoryRouter><MonthlyPlanView /></MemoryRouter>)

        await screen.findByText('Food & Drink')

        const rows = screen.getAllByRole('row')
        const dataCells = rows[1].querySelectorAll('td')
        const remainingCell = dataCells[3]
        // jsdom converts 'grey' to rgb(128, 128, 128)
        expect(remainingCell).toHaveStyle({ color: 'rgb(128, 128, 128)' })
    })

    // =========================================================================
    // Category drill-down links
    // =========================================================================

    it('renders non-zero actual amounts as links to the category transactions view', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({
            data: makePlan([{ category_id: 'cat-1', actual: '150.00' }]),
        })

        render(<MemoryRouter><MonthlyPlanView /></MemoryRouter>)

        await screen.findByText('Food & Drink')

        // The actual amount in the data row should be a clickable link filtered to cleared
        const link = screen.getByRole('link', { name: '150.00' })
        expect(link).toHaveAttribute('href', expect.stringContaining('/transactions?category_id=cat-1&status=cleared'))
    })

    it('renders zero actual amounts as plain text with no link', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({
            data: makePlan([{ category_id: 'cat-1', actual: '0.00' }]),
        })

        render(<MemoryRouter><MonthlyPlanView /></MemoryRouter>)

        await screen.findByText('Food & Drink')

        // actual column is cells[2] in the first data row (0=name, 1=planned, 2=actual)
        const rows = screen.getAllByRole('row')
        const actualCell = rows[1].querySelectorAll('td')[2]

        expect(actualCell).toHaveTextContent('0.00')
        // No <a> element inside the cell — zero amount does not drill down
        expect(actualCell.querySelector('a')).toBeNull()
    })

    it('renders non-zero pending amounts as links filtered to pending status', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({
            data: makePlan([{ category_id: 'cat-1', pending: '75.00' }]),
        })

        render(<MemoryRouter><MonthlyPlanView /></MemoryRouter>)

        await screen.findByText('Food & Drink')

        const link = screen.getByRole('link', { name: '75.00' })
        expect(link).toHaveAttribute('href', expect.stringContaining('/transactions?category_id=cat-1&status=pending'))
    })

    it('renders zero pending amounts as plain text with no link', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({
            data: makePlan([{ category_id: 'cat-1', pending: '0.00' }]),
        })

        render(<MemoryRouter><MonthlyPlanView /></MemoryRouter>)

        await screen.findByText('Food & Drink')

        // pending column is cells[4] (0=name, 1=planned, 2=actual, 3=remaining, 4=pending)
        const rows = screen.getAllByRole('row')
        const pendingCell = rows[1].querySelectorAll('td')[4]
        expect(pendingCell).toHaveTextContent('0.00')
        expect(pendingCell.querySelector('a')).toBeNull()
    })

    // =========================================================================
    // Schedule expand/collapse
    // =========================================================================

    it('shows schedule rows when a category with schedules is expanded (default)', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({
            data: makePlan([{
                category_id: 'cat-1',
                category_name: 'Food & Drink',
                schedules: [
                    makeScheduleRow({ schedule_name: 'Weekly Groceries', planned: '120.00' }),
                    makeScheduleRow({ schedule_id: 'sched-2', schedule_name: 'Coffee Subscription', planned: '80.00' }),
                ],
            }]),
        })

        render(<MemoryRouter><MonthlyPlanView /></MemoryRouter>)

        await screen.findByText('Food & Drink')

        // Categories with schedules are expanded by default — schedule names visible
        expect(screen.getByText('Weekly Groceries')).toBeInTheDocument()
        expect(screen.getByText('Coffee Subscription')).toBeInTheDocument()
    })

    it('hides schedule rows when a category is collapsed', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({
            data: makePlan([{
                category_id: 'cat-1',
                category_name: 'Food & Drink',
                schedules: [makeScheduleRow({ schedule_name: 'Weekly Groceries' })],
            }]),
        })

        render(<MemoryRouter><MonthlyPlanView /></MemoryRouter>)

        await screen.findByText('Food & Drink')

        // Schedule visible by default (expanded)
        expect(screen.getByText('Weekly Groceries')).toBeInTheDocument()

        // Click the collapse button
        await userEvent.click(screen.getByRole('button', { name: /collapse food/i }))

        // Schedule row should be hidden
        expect(screen.queryByText('Weekly Groceries')).not.toBeInTheDocument()
    })

    it('toggle button re-expands a collapsed category', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({
            data: makePlan([{
                category_id: 'cat-1',
                category_name: 'Food & Drink',
                schedules: [makeScheduleRow({ schedule_name: 'Weekly Groceries' })],
            }]),
        })

        render(<MemoryRouter><MonthlyPlanView /></MemoryRouter>)

        await screen.findByText('Food & Drink')

        // Collapse first
        await userEvent.click(screen.getByRole('button', { name: /collapse food/i }))
        expect(screen.queryByText('Weekly Groceries')).not.toBeInTheDocument()

        // Re-expand
        await userEvent.click(screen.getByRole('button', { name: /expand food/i }))
        expect(screen.getByText('Weekly Groceries')).toBeInTheDocument()
    })

    // =========================================================================
    // Group sections and subtotals
    // =========================================================================

    it('shows group section headers and subtotals when multiple groups exist', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({
            data: {
                ...emptyPlan,
                rows: [
                    makeRow({ category_id: 'cat-uk', category_name: 'Groceries UK', planned: '300.00', actual: '100.00', remaining: '200.00', group: 'UK' }),
                    makeRow({ category_id: 'cat-es', category_name: 'Groceries España', planned: '200.00', actual: '50.00', remaining: '150.00', group: 'España' }),
                ],
            },
        })

        render(<MemoryRouter><MonthlyPlanView /></MemoryRouter>)

        await screen.findByText('Groceries UK')

        // Section headers should appear
        expect(screen.getByText(/── UK ──/i)).toBeInTheDocument()
        expect(screen.getByText(/── España ──/i)).toBeInTheDocument()

        // Subtotal rows should appear
        expect(screen.getByText('── UK Total')).toBeInTheDocument()
        expect(screen.getByText('── España Total')).toBeInTheDocument()

        // UK subtotal: planned=300.00
        const ukSubtotalRow = screen.getByText('── UK Total').closest('tr')!
        const ukCells = ukSubtotalRow.querySelectorAll('td')
        expect(ukCells[1].textContent).toBe('300.00')

        // España subtotal: planned=200.00
        const esSubtotalRow = screen.getByText('── España Total').closest('tr')!
        const esCells = esSubtotalRow.querySelectorAll('td')
        expect(esCells[1].textContent).toBe('200.00')
    })

    // =========================================================================
    // Totals: income is not an expense
    // =========================================================================

    it('totals income separately from expenses and shows the net', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({
            data: {
                ...emptyPlan,
                // Backend totals add everything together; the footer must not use them
                total_planned: '3300.00',
                rows: [
                    makeRow({ category_id: 'cat-rent', category_name: 'Rent', planned: '1000.00', actual: '1000.00', remaining: '0.00' }),
                    makeRow({ category_id: 'cat-salary', category_name: 'Salary', is_income: true, planned: '2300.00', actual: '2000.00', remaining: '300.00' }),
                ],
            },
        })

        render(<MemoryRouter><MonthlyPlanView /></MemoryRouter>)
        await screen.findByText('Salary')

        const cells = (label: string) =>
            [...screen.getByText(label).closest('tr')!.querySelectorAll('td')].map(td => td.textContent)

        expect(cells('Total expenses')).toEqual(['Total expenses', '1,000.00', '1,000.00', '0.00', '0.00'])
        expect(cells('Total income')).toEqual(['Total income', '2,300.00', '2,000.00', '300.00', '0.00'])
        expect(cells('Net (income − expenses)')).toEqual(['Net (income − expenses)', '1,300.00', '1,000.00', '300.00', '0.00'])
        expect(screen.queryByText('Total')).not.toBeInTheDocument()
    })

    it('keeps a single Total row when there is no income', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({ data: makePlan() })

        render(<MemoryRouter><MonthlyPlanView /></MemoryRouter>)
        await screen.findByText('Food & Drink')

        expect(screen.getByText('Total')).toBeInTheDocument()
        expect(screen.queryByText('Total income')).not.toBeInTheDocument()
    })

    it('splits a group subtotal into expenses, income and net when the group has income', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({
            data: {
                ...emptyPlan,
                rows: [
                    makeRow({ category_id: 'cat-uk', category_name: 'Groceries UK', planned: '300.00', actual: '0.00', group: 'UK' }),
                    makeRow({ category_id: 'cat-pay', category_name: 'Pay UK', is_income: true, planned: '1000.00', actual: '0.00', group: 'UK' }),
                    makeRow({ category_id: 'cat-es', category_name: 'Groceries España', planned: '200.00', actual: '0.00', group: 'España' }),
                ],
            },
        })

        render(<MemoryRouter><MonthlyPlanView /></MemoryRouter>)
        await screen.findByText('Pay UK')

        const planned = (label: string) => screen.getByText(label).closest('tr')!.querySelectorAll('td')[1].textContent

        expect(planned('── UK expenses')).toBe('300.00')
        expect(planned('── UK income')).toBe('1,000.00')
        expect(planned('── UK net')).toBe('700.00')
        // España has no income: one subtotal row, as before
        expect(planned('── España Total')).toBe('200.00')
    })

    it('totals each currency separately, never adding £ to €', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({
            data: {
                ...emptyPlan,
                rows: [
                    makeRow({ category_id: 'cat-uk', category_name: 'Groceries UK', planned: '300.00', actual: '0.00', group: 'UK' }),
                    makeRow({ category_id: 'cat-es', category_name: 'Groceries España', planned: '200.00', actual: '0.00', group: 'España' }),
                    makeRow({ category_id: 'cat-es-pay', category_name: 'Pay España', is_income: true, planned: '1000.00', actual: '0.00', group: 'España' }),
                ],
            },
        })

        render(<MemoryRouter><MonthlyPlanView /></MemoryRouter>)
        await screen.findByText('Pay España')

        const planned = (label: string) => screen.getByText(label).closest('tr')!.querySelectorAll('td')[1].textContent

        expect(planned('Total (GBP)')).toBe('300.00')
        expect(planned('Total expenses (EUR)')).toBe('200.00')
        expect(planned('Total income (EUR)')).toBe('1,000.00')
        expect(planned('Net (EUR)')).toBe('800.00')
        expect(screen.queryByText('Total')).not.toBeInTheDocument()
    })

    it("uses a group's opening balance currency over the default", async () => {
        vi.mocked(axios.get).mockImplementation((url: string) => {
            const u = String(url)
            if (u.includes('/opening_balances')) {
                return Promise.resolve({ data: [{ id: 'ob-1', group: 'UK', year: 2026, opening_balance: '0.00', currency: 'EUR' }] }) as never
            }
            if (u.includes('/reallocations')) return Promise.resolve({ data: [] }) as never
            return Promise.resolve({
                data: {
                    ...emptyPlan,
                    rows: [
                        makeRow({ category_id: 'cat-uk', category_name: 'Groceries UK', planned: '300.00', group: 'UK' }),
                        makeRow({ category_id: 'cat-es', category_name: 'Groceries España', planned: '200.00', group: 'España' }),
                    ],
                },
            }) as never
        })

        render(<MemoryRouter initialEntries={['/plan?year=2026&month=4']}><MonthlyPlanView /></MemoryRouter>)

        // Both groups are in euros, so one Total row with both added
        await waitFor(() => expect(screen.getByText('Total').closest('tr')!.querySelectorAll('td')[1].textContent).toBe('500.00'))
        expect(axios.get).toHaveBeenCalledWith(
            expect.stringMatching(/\/api\/v1\/opening_balances$/),
            expect.objectContaining({ params: { year: 2026 } }),
        )
    })

    it("ignores a slow opening balances response for a year it has left", async () => {
        // 2027's balances answer last; they must not replace 2026's
        let resolve2027: (v: unknown) => void = () => {}
        vi.mocked(axios.get).mockImplementation((url: string, config?: { params?: { year?: number } }) => {
            const u = String(url)
            if (u.includes('/opening_balances')) {
                if (config?.params?.year === 2027) return new Promise(r => { resolve2027 = r }) as never
                return Promise.resolve({ data: [{ id: 'ob-1', group: 'UK', year: 2026, opening_balance: '0.00', currency: 'EUR' }] }) as never
            }
            if (u.includes('/reallocations')) return Promise.resolve({ data: [] }) as never
            return Promise.resolve({
                data: {
                    ...emptyPlan,
                    rows: [
                        makeRow({ category_id: 'cat-uk', category_name: 'Groceries UK', planned: '300.00', group: 'UK' }),
                        makeRow({ category_id: 'cat-es', category_name: 'Groceries España', planned: '200.00', group: 'España' }),
                    ],
                },
            }) as never
        })

        render(<MemoryRouter initialEntries={['/plan?year=2027&month=1']}><MonthlyPlanView /></MemoryRouter>)
        await screen.findByText('Groceries UK')
        await userEvent.click(screen.getByRole('button', { name: /prev/i }))

        // 2026: UK is in euros, so one Total row
        await waitFor(() => expect(screen.getByText('Total').closest('tr')!.querySelectorAll('td')[1].textContent).toBe('500.00'))

        resolve2027({ data: [] })
        await new Promise(r => setTimeout(r, 0))

        expect(screen.getByText('Total').closest('tr')!.querySelectorAll('td')[1].textContent).toBe('500.00')
        expect(screen.queryByText('Total (GBP)')).not.toBeInTheDocument()
    })

    it('does not show group headers when only one group exists', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({
            data: {
                ...emptyPlan,
                rows: [
                    makeRow({ category_id: 'cat-uk', category_name: 'Groceries UK', group: 'UK' }),
                ],
            },
        })

        render(<MemoryRouter><MonthlyPlanView /></MemoryRouter>)

        await screen.findByText('Groceries UK')

        // With only one group, no section headers or subtotals
        expect(screen.queryByText(/── UK Total/)).not.toBeInTheDocument()
        expect(screen.queryByText(/── UK ──/i)).not.toBeInTheDocument()
    })

    // =========================================================================
    // Reallocations
    // =========================================================================

    it('shows a Reallocate button on category rows', async () => {
        // Mock plan fetch + reallocations fetch (both fire on mount)
        vi.mocked(axios.get)
            .mockResolvedValueOnce({ data: makePlan([{}]) })  // plan
            .mockResolvedValueOnce({ data: [] })              // reallocations

        render(<MemoryRouter><MonthlyPlanView /></MemoryRouter>)

        await screen.findByText('Food & Drink')
        expect(screen.getByRole('button', { name: /reallocate from food/i })).toBeInTheDocument()
    })

    // On phones the page itself scrolls, so the form (above the table) can open
    // far off-screen from the row that was tapped
    it('scrolls the reallocation form into view when it opens', async () => {
        const user = userEvent.setup()
        const scrollSpy = vi.spyOn(Element.prototype, 'scrollIntoView')
        vi.mocked(axios.get).mockImplementation((url) =>
            Promise.resolve({ data: String(url).includes('/plan/') ? makePlan([{}]) : [] }) as never
        )
        try {
            render(<MemoryRouter><MonthlyPlanView /></MemoryRouter>)
            await user.click(await screen.findByRole('button', { name: /reallocate from food/i }))

            await waitFor(() => expect(scrollSpy).toHaveBeenCalled())
            expect(scrollSpy.mock.contexts[0]).toContainElement(
                screen.getByRole('heading', { name: /reallocate budget/i })
            )
        } finally {
            scrollSpy.mockRestore()
        }
    })

    it('shows reallocation history when data exists', async () => {
        vi.mocked(axios.get)
            .mockResolvedValueOnce({ data: makePlan([
                { category_id: 'cat-from', category_name: 'Food & Drink' },
                { category_id: 'cat-to', category_name: 'Travel' },
            ]) })
            .mockResolvedValueOnce({ data: [
                { id: 'r-1', from_category_id: 'cat-from', to_category_id: 'cat-to', amount: '75.00', reason: 'Holiday fund' },
            ] })

        render(<MemoryRouter><MonthlyPlanView /></MemoryRouter>)

        expect(await screen.findByText(/reallocations this month/i)).toBeInTheDocument()
        expect(screen.getByText('75.00')).toBeInTheDocument()
        expect(screen.getByText(/holiday fund/i)).toBeInTheDocument()
    })

    // =========================================================================
    // Month navigation
    // =========================================================================

    it('shows a Prev button and a Next button', async () => {
        vi.mocked(axios.get)
            .mockResolvedValueOnce({ data: emptyPlan })

        render(<MemoryRouter><MonthlyPlanView /></MemoryRouter>)

        await screen.findByText(/no activity/i)

        expect(screen.getByRole('button', { name: /prev/i })).toBeInTheDocument()
        expect(screen.getByRole('button', { name: /next/i })).toBeInTheDocument()
    })

    it('navigates to the previous month when Prev is clicked', async () => {
        // plan → reallocations → opening balances (initial), then plan → reallocations
        // after prev (opening balances are per year, refetched only when it changes)
        vi.mocked(axios.get)
            .mockResolvedValueOnce({ data: emptyPlan })   // plan
            .mockResolvedValueOnce({ data: [] })           // reallocations
            .mockResolvedValueOnce({ data: [] })           // opening balances
            .mockResolvedValueOnce({ data: emptyPlan })   // plan after nav
            .mockResolvedValueOnce({ data: [] })           // reallocations after nav

        render(<MemoryRouter><MonthlyPlanView /></MemoryRouter>)

        await screen.findByText(/no activity/i)

        // Capture current heading to compare after navigation
        const headingBefore = screen.getByRole('heading', { level: 2 }).textContent

        await userEvent.click(screen.getByRole('button', { name: /prev/i }))

        // Wait for the heading to change (re-fetch resolves)
        await waitFor(() => {
            const headingAfter = screen.getByRole('heading', { level: 2 }).textContent
            expect(headingAfter).not.toBe(headingBefore)
        })
    })

    it('navigates to the next month when Next is clicked', async () => {
        vi.mocked(axios.get)
            .mockResolvedValueOnce({ data: emptyPlan })
            .mockResolvedValueOnce({ data: [] })           // reallocations
            .mockResolvedValueOnce({ data: [] })           // opening balances
            .mockResolvedValueOnce({ data: emptyPlan })
            .mockResolvedValueOnce({ data: [] })           // reallocations

        render(<MemoryRouter><MonthlyPlanView /></MemoryRouter>)

        await screen.findByText(/no activity/i)

        const headingBefore = screen.getByRole('heading', { level: 2 }).textContent

        await userEvent.click(screen.getByRole('button', { name: /next/i }))

        await waitFor(() => {
            const headingAfter = screen.getByRole('heading', { level: 2 }).textContent
            expect(headingAfter).not.toBe(headingBefore)
        })
    })

    it('handles year boundary: navigating back from January goes to December', async () => {
        // Use mockImplementation to return emptyPlan for plan calls and [] for reallocation calls.
        // Plan URLs contain "/plan/", reallocation URLs contain "/reallocations".
        vi.mocked(axios.get).mockImplementation((url: string) => {
            if (String(url).includes('/reallocations')) {
                return Promise.resolve({ data: [] }) as never
            }
            return Promise.resolve({ data: emptyPlan }) as never
        })

        render(<MemoryRouter><MonthlyPlanView /></MemoryRouter>)

        await screen.findByText(/no activity/i)

        // Navigate back until we hit January in the heading, then go back once more
        // For robustness, we directly test the shiftMonth logic by observing the heading.
        // We click Prev enough times to cross a year boundary — but that's complex.
        // Instead, assert that after 12 Prev clicks from any month, the year decreases by 1.
        const headingBefore = screen.getByRole('heading', { level: 2 }).textContent ?? ''
        const yearBefore = parseInt(headingBefore.split(' ').pop() ?? '0', 10)

        // 12 Prev clicks = 12 months back = 1 year back
        for (let i = 0; i < 12; i++) {
            await userEvent.click(screen.getByRole('button', { name: /prev/i }))
        }

        await waitFor(() => {
            const headingAfter = screen.getByRole('heading', { level: 2 }).textContent ?? ''
            const yearAfter = parseInt(headingAfter.split(' ').pop() ?? '0', 10)
            expect(yearAfter).toBe(yearBefore - 1)
        })
    })

    // =========================================================================
    // Export buttons
    // =========================================================================

    it('renders Download PDF and Export CSV buttons', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({
            data: makePlan([{ category_name: 'Rent', planned: '1200.00' }]),
        })

        render(<MemoryRouter><MonthlyPlanView /></MemoryRouter>)

        await screen.findByText('Rent')

        expect(screen.getByRole('button', { name: /download pdf/i })).toBeInTheDocument()
        expect(screen.getByRole('button', { name: /export csv/i })).toBeInTheDocument()
    })

    it('CSV export generates correct header row', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({
            data: makePlan([{ category_name: 'Rent', planned: '1200.00' }]),
        })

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
            render(<MemoryRouter><MonthlyPlanView /></MemoryRouter>)
            await screen.findByText('Rent')

            await userEvent.click(screen.getByRole('button', { name: /export csv/i }))

            const headerLine = capturedCsv.split('\n')[0]
            expect(headerLine).toContain('"Category"')
            expect(headerLine).toContain('"Planned"')
            expect(headerLine).toContain('"Actual"')
            expect(headerLine).toContain('"Remaining"')
            expect(headerLine).toContain('"Pending"')
        } finally {
            globalThis.Blob = origBlob
            URL.createObjectURL = origCreate
            URL.revokeObjectURL = origRevoke
        }
    })

    // =========================================================================
    // Planned figures: linked to whatever they're made of
    // =========================================================================

    describe('planned sources', () => {
        const showRow = async (overrides: Record<string, unknown>) => {
            vi.mocked(axios.get).mockResolvedValueOnce({ data: makePlan([overrides]) })
            render(<MemoryRouter initialEntries={['/plan?year=2026&month=4']}><MonthlyPlanView /></MemoryRouter>)
            const row = (await screen.findByText('Food & Drink')).closest('tr')!
            return row.querySelectorAll('td')[1]
        }

        it('a schedules-only figure links to those schedules', async () => {
            const cell = await showRow({ budgeted: '0.00', schedules: [makeScheduleRow()] })

            expect(within(cell).getByRole('link', { name: '200.00' }))
                .toHaveAttribute('href', '/schedules?category_id=cat-1')
        })

        it('a budget-only figure links to Budgets, not to an empty Schedules page', async () => {
            const cell = await showRow({ budgeted: '200.00' })

            expect(within(cell).getByRole('link', { name: '200.00' }))
                .toHaveAttribute('href', '/budgets?year=2026')
        })

        it('a mixed figure opens a breakdown of schedules, budget and reallocations', async () => {
            const cell = await showRow({
                planned: '258.27',
                budgeted: '100.00',
                schedules: [makeScheduleRow({ schedule_name: 'TV License Fee', planned: '180.00' })],
            })
            await userEvent.click(within(cell).getByRole('button', { name: '258.27' }))

            const dialog = screen.getByRole('dialog', { name: 'Food & Drink · April 2026' })
            expect(within(dialog).getByRole('link', { name: 'TV License Fee' })).toBeInTheDocument()
            expect(within(dialog).getByRole('link', { name: 'Budget' }))
                .toHaveAttribute('href', '/budgets?year=2026')
            expect(dialog).toHaveTextContent('-21.73')
        })

        it("Reallocations scrolls to this page's own list and closes the breakdown", async () => {
            const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {})
            vi.mocked(axios.get).mockImplementation((url: string) => Promise.resolve({
                data: url.endsWith('/reallocations')
                    ? [{ id: 'r1', from_category_id: 'cat-1', to_category_id: 'cat-2', amount: '20.00', reason: 'Trip' }]
                    : url.includes('/plan/') ? makePlan([{ planned: '80.00', budgeted: '100.00' }]) : [],
            }))
            render(<MemoryRouter initialEntries={['/plan?year=2026&month=4']}><MonthlyPlanView /></MemoryRouter>)
            const heading = await screen.findByText(/reallocations this month/i)
            await userEvent.click(screen.getByRole('button', { name: '80.00' }))
            await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Reallocations' }))

            expect(scroll.mock.contexts[0]).toContainElement(heading)
            expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
            scroll.mockRestore()
            vi.mocked(axios.get).mockReset()
        })

        it('says so when the reallocations could not be loaded, and can retry', async () => {
            const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {})
            let fail = true
            vi.mocked(axios.get).mockImplementation((url: string) => {
                if (url.endsWith('/reallocations')) {
                    return fail ? Promise.reject(new Error('Network error')) : Promise.resolve({
                        data: [{ id: 'r1', from_category_id: 'cat-1', to_category_id: 'cat-2', amount: '20.00', reason: 'Trip' }],
                    })
                }
                return Promise.resolve({ data: url.includes('/plan/') ? makePlan([{ planned: '80.00', budgeted: '100.00' }]) : [] })
            })
            try {
                render(<MemoryRouter initialEntries={['/plan?year=2026&month=4']}><MonthlyPlanView /></MemoryRouter>)
                const alert = await screen.findByRole('alert')
                expect(alert).toHaveTextContent(/could not load this month's reallocations/i)

                // The breakdown's button still leads somewhere
                await userEvent.click(screen.getByRole('button', { name: '80.00' }))
                await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Reallocations' }))
                expect(scroll.mock.contexts[0]).toContainElement(alert)

                fail = false
                await userEvent.click(screen.getByRole('button', { name: /try again/i }))
                expect(await screen.findByText(/reallocations this month/i)).toBeInTheDocument()
                expect(screen.queryByRole('alert')).not.toBeInTheDocument()
            } finally {
                scroll.mockRestore()
                vi.mocked(axios.get).mockReset()
            }
        })

        it('a child category gets the breakdown too', async () => {
            vi.mocked(axios.get).mockResolvedValueOnce({ data: makePlan([
                { planned: '0.00', budgeted: '0.00' },
                {
                    category_id: 'cat-2', category_name: 'Groceries', parent_category_id: 'cat-1',
                    planned: '300.00', budgeted: '100.00', schedules: [makeScheduleRow()],
                },
            ]) })
            render(<MemoryRouter><MonthlyPlanView /></MemoryRouter>)
            await userEvent.click(await screen.findByRole('button', { name: '300.00' }))

            expect(screen.getByRole('dialog', { name: /groceries/i })).toBeInTheDocument()
        })

        it('zero planned still shows as 0.00', async () => {
            expect(await showRow({ planned: '0.00', budgeted: '0.00' })).toHaveTextContent('0.00')
        })
    })
})
