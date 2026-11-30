// pages/BudgetsPage.test.tsx
//
// Purpose: Tests for BudgetsPage — the budget management view.
//
// Test strategy:
//   Loading, error, and empty states; budget list rendering; Add Budget
//   toggle; Edit button opens pre-populated form; year navigation;
//   copy budgets from the previous year (year-end rollover).
//
// Two axios.get calls on mount: budgets (with year param) and categories.

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { vi } from 'vitest'
import axios from 'axios'
import BudgetsPage from './BudgetsPage'

vi.mock('axios')

const makeCategory = (overrides = {}) => ({
    id: 'cat-001',
    name: 'Groceries UK',
    parent_category_id: null,
    ...overrides,
})

const makeBudget = (overrides = {}) => ({
    id: 'bud-001',
    user_id: 'user-001',
    category_id: 'cat-001',
    parent_category_id: null,
    year: 2026,
    default_amount: '300.00',
    currency: 'GBP',
    group: 'UK',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    overrides: [],
    ...overrides,
})

// Helper: queue the two standard mocks (budgets + categories)
function mockFetch(
    budgets = [makeBudget()],
    categories = [makeCategory()],
) {
    vi.mocked(axios.get)
        .mockResolvedValueOnce({ data: budgets })
        .mockResolvedValueOnce({ data: categories })
}

describe('BudgetsPage', () => {
    beforeEach(() => {
        localStorage.setItem('access_token', 'fake-token')
    })

    afterEach(() => {
        localStorage.clear()
        vi.clearAllMocks()
    })

    // =========================================================================
    // Render states
    // =========================================================================

    it('shows a loading indicator while the fetch is in progress', () => {
        // Budget fetch never resolves — page stays in loading state.
        // Categories effect also fires but doesn't affect loading state.
        vi.mocked(axios.get)
            .mockReturnValueOnce(new Promise<never>(() => {}))    // budgets
            .mockResolvedValueOnce({ data: [] })                  // categories

        render(<MemoryRouter><BudgetsPage /></MemoryRouter>)

        expect(screen.getByText(/loading/i)).toBeInTheDocument()
    })

    it('shows an error message when the fetch fails', async () => {
        vi.mocked(axios.get)
            .mockRejectedValueOnce(new Error('Network error'))
            .mockResolvedValueOnce({ data: [] })

        render(<MemoryRouter><BudgetsPage /></MemoryRouter>)

        expect(await screen.findByText(/could not load budgets/i)).toBeInTheDocument()
    })

    // A drill-down from the Annual view says which year it was looking at
    it('opens on the year given in the URL', async () => {
        mockFetch([], [])

        render(<MemoryRouter initialEntries={['/budgets?year=2027']}><BudgetsPage /></MemoryRouter>)

        expect(await screen.findByText(/no budgets/i)).toBeInTheDocument()
        expect(axios.get).toHaveBeenCalledWith(
            expect.stringMatching(/\/api\/v1\/budgets$/),
            expect.objectContaining({ params: { year: 2027 } }),
        )
    })

    it('ignores a year in the URL that is not a sensible year', async () => {
        mockFetch([], [])

        render(<MemoryRouter initialEntries={['/budgets?year=0020']}><BudgetsPage /></MemoryRouter>)

        expect(await screen.findByText(/no budgets/i)).toBeInTheDocument()
        expect(axios.get).toHaveBeenCalledWith(
            expect.stringMatching(/\/api\/v1\/budgets$/),
            expect.objectContaining({ params: { year: new Date().getFullYear() } }),
        )
    })

    it('shows an empty state when there are no budgets', async () => {
        mockFetch([], [])

        render(<MemoryRouter><BudgetsPage /></MemoryRouter>)

        expect(await screen.findByText(/no budgets/i)).toBeInTheDocument()
    })

    // =========================================================================
    // Budget list
    // =========================================================================

    it('renders a budget table after a successful fetch', async () => {
        mockFetch()

        render(<MemoryRouter><BudgetsPage /></MemoryRouter>)

        expect(await screen.findByText('Groceries UK')).toBeInTheDocument()
        expect(screen.getByText('300.00')).toBeInTheDocument()
        expect(screen.getByText('GBP')).toBeInTheDocument()
        // "UK" appears in both the filter dropdown and the table cell — use selector
        expect(screen.getByText('UK', { selector: 'td' })).toBeInTheDocument()
    })

    // =========================================================================
    // Add Budget
    // =========================================================================

    it('shows AddBudgetForm when Add Budget is clicked', async () => {
        mockFetch([], [makeCategory()])
        vi.mocked(axios.get).mockResolvedValue({ data: [] })

        render(<MemoryRouter><BudgetsPage /></MemoryRouter>)

        await screen.findByText(/no budgets/i)
        await userEvent.click(screen.getByRole('button', { name: /add budget/i }))

        expect(screen.getByLabelText(/default monthly amount/i)).toBeInTheDocument()
        expect(screen.getByText('New Budget')).toBeInTheDocument()
    })

    // =========================================================================
    // Edit Budget
    // =========================================================================

    it('clicking Edit opens AddBudgetForm in edit mode', async () => {
        mockFetch()

        render(<MemoryRouter><BudgetsPage /></MemoryRouter>)

        await screen.findByText('Groceries UK')
        await userEvent.click(screen.getByRole('button', { name: /edit budget/i }))

        expect(screen.getByText('Edit Budget')).toBeInTheDocument()
        expect(screen.getByRole('button', { name: /update budget/i })).toBeInTheDocument()
    })

    // =========================================================================
    // Year navigation
    // =========================================================================

    it('year navigation buttons change the displayed year', async () => {
        vi.mocked(axios.get).mockResolvedValue({ data: [] })

        render(<MemoryRouter><BudgetsPage /></MemoryRouter>)

        await screen.findByText(/no budgets/i)

        const currentYear = new Date().getFullYear()
        expect(screen.getByText(String(currentYear))).toBeInTheDocument()

        await userEvent.click(screen.getByRole('button', { name: /next/i }))

        await waitFor(() => {
            expect(screen.getByText(String(currentYear + 1))).toBeInTheDocument()
        })
    })

    // =========================================================================
    // Pattern modal trigger
    // =========================================================================

    it('"Set pattern" button opens the pattern modal', async () => {
        mockFetch()

        render(<MemoryRouter><BudgetsPage /></MemoryRouter>)

        await screen.findByText('Groceries UK')
        await userEvent.click(screen.getByRole('button', { name: /set pattern/i }))

        // Modal should show category name and month inputs
        expect(screen.getByRole('dialog')).toBeInTheDocument()
        expect(screen.getByLabelText(/default monthly amount/i)).toBeInTheDocument()
    })

    // =========================================================================
    // Dot indicator
    // =========================================================================

    it('shows dot indicator when overrides differ from default', async () => {
        mockFetch([makeBudget({
            default_amount: '300.00',
            overrides: [{ id: 'ov-1', budget_id: 'bud-001', month: 6, amount: '500.00' }],
        })])

        render(<MemoryRouter><BudgetsPage /></MemoryRouter>)

        await screen.findByText('Groceries UK')
        expect(screen.getByLabelText('Has custom monthly overrides')).toBeInTheDocument()
    })

    it('does not show dot indicator when overrides match default', async () => {
        mockFetch([makeBudget({
            default_amount: '300.00',
            overrides: [{ id: 'ov-1', budget_id: 'bud-001', month: 6, amount: '300.00' }],
        })])

        render(<MemoryRouter><BudgetsPage /></MemoryRouter>)

        await screen.findByText('Groceries UK')
        expect(screen.queryByLabelText('Has custom monthly overrides')).not.toBeInTheDocument()
    })

    // =========================================================================
    // Group sections
    // =========================================================================

    it('shows group section headers when budgets span multiple groups', async () => {
        mockFetch(
            [
                makeBudget({ id: 'bud-uk', category_id: 'cat-001', group: 'UK' }),
                makeBudget({ id: 'bud-es', category_id: 'cat-002', group: 'España', default_amount: '200.00' }),
            ],
            [
                makeCategory({ id: 'cat-001', name: 'Groceries UK' }),
                makeCategory({ id: 'cat-002', name: 'Groceries España' }),
            ],
        )

        render(<MemoryRouter><BudgetsPage /></MemoryRouter>)

        await screen.findByText('Groceries UK')

        expect(screen.getByText(/── UK ──/i)).toBeInTheDocument()
        expect(screen.getByText(/── España ──/i)).toBeInTheDocument()
    })

    it('does not show group headers when only one group exists', async () => {
        mockFetch(
            [makeBudget({ group: 'UK' })],
            [makeCategory()],
        )

        render(<MemoryRouter><BudgetsPage /></MemoryRouter>)

        await screen.findByText('Groceries UK')

        expect(screen.queryByText(/── UK ──/i)).not.toBeInTheDocument()
    })

    // =========================================================================
    // Parent/child hierarchy
    // =========================================================================

    it('renders a synthetic parent header row when a child budget has no parent budget', async () => {
        // Parent category "Food" (no budget), child category "Groceries UK"
        // with a budget whose parent_category_id points at Food.
        mockFetch(
            [makeBudget({
                id: 'bud-child',
                category_id: 'cat-groceries',
                parent_category_id: 'cat-food',
                group: 'UK',
            })],
            [
                makeCategory({ id: 'cat-food', name: 'Food', parent_category_id: null }),
                makeCategory({ id: 'cat-groceries', name: 'Groceries UK', parent_category_id: 'cat-food' }),
            ],
        )

        render(<MemoryRouter><BudgetsPage /></MemoryRouter>)

        // Synthetic parent header "Food" renders even though no budget exists for it
        expect(await screen.findByText('Food')).toBeInTheDocument()
        // Child budget renders under the synthetic header
        expect(screen.getByText('Groceries UK')).toBeInTheDocument()
        // Synthetic parent has no Edit button (only the child does)
        const editButtons = screen.queryAllByRole('button', { name: /edit budget/i })
        expect(editButtons).toHaveLength(1)
    })

    it('renders parent budgets as bold and child budgets indented', async () => {
        // Both parent and child have budgets. Parent row renders the category
        // name in bold (font-semibold); child row renders indented with
        // a teal left border on its Category cell.
        mockFetch(
            [
                makeBudget({
                    id: 'bud-parent',
                    category_id: 'cat-food',
                    parent_category_id: null,
                    group: 'UK',
                    default_amount: '500.00',
                }),
                makeBudget({
                    id: 'bud-child',
                    category_id: 'cat-groceries',
                    parent_category_id: 'cat-food',
                    group: 'UK',
                    default_amount: '200.00',
                }),
            ],
            [
                makeCategory({ id: 'cat-food', name: 'Food', parent_category_id: null }),
                makeCategory({ id: 'cat-groceries', name: 'Groceries UK', parent_category_id: 'cat-food' }),
            ],
        )

        render(<MemoryRouter><BudgetsPage /></MemoryRouter>)

        // Parent category name is rendered in bold
        const parentName = await screen.findByText('Food')
        expect(parentName).toHaveClass('font-semibold')

        // Child category name is not bold — lighter slate-300
        const childName = screen.getByText('Groceries UK')
        expect(childName).not.toHaveClass('font-semibold')
        expect(childName).toHaveClass('text-slate-300')
    })

    // =========================================================================
    // Copy from previous year (rollover)
    // =========================================================================

    describe('copy from previous year', () => {
        const currentYear = new Date().getFullYear()

        it('offers to copy from the previous year when the year is empty', async () => {
            mockFetch([], [])

            render(<MemoryRouter><BudgetsPage /></MemoryRouter>)

            expect(await screen.findByRole('button', { name: `Copy budgets from ${currentYear - 1}` }))
                .toBeInTheDocument()
            expect(screen.getByLabelText(/include monthly overrides/i)).not.toBeChecked()
        })

        it('does not offer the copy when the year already has budgets', async () => {
            mockFetch()

            render(<MemoryRouter><BudgetsPage /></MemoryRouter>)

            await screen.findByText('Groceries UK')
            expect(screen.queryByRole('button', { name: /copy budgets from/i })).not.toBeInTheDocument()
        })

        it('does not offer the copy while a group filter is active', async () => {
            // The copy rolls over every group, so offering it from a filtered
            // (and possibly only-filtered-empty) view would be misleading.
            mockFetch()
            vi.mocked(axios.get).mockResolvedValue({ data: [] })

            render(<MemoryRouter><BudgetsPage /></MemoryRouter>)

            await screen.findByText('Groceries UK')
            await userEvent.selectOptions(screen.getByLabelText('Group'), 'España')

            await screen.findByText(/no budgets/i)
            expect(screen.queryByRole('button', { name: /copy budgets from/i })).not.toBeInTheDocument()
        })

        it('posts previous → current year without overrides, then reloads and reports', async () => {
            mockFetch([], [makeCategory()])
            vi.mocked(axios.post).mockResolvedValueOnce({ data: { created: 2, skipped: 0 } })
            // Refetch after copy
            vi.mocked(axios.get).mockResolvedValueOnce({ data: [makeBudget({ year: currentYear })] })

            render(<MemoryRouter><BudgetsPage /></MemoryRouter>)

            await userEvent.click(await screen.findByRole('button', { name: /copy budgets from/i }))

            expect(axios.post).toHaveBeenCalledWith(
                expect.stringContaining('/api/v1/budgets/copy-year'),
                { from_year: currentYear - 1, to_year: currentYear, include_overrides: false },
                expect.objectContaining({ headers: { Authorization: 'Bearer fake-token' } }),
            )
            expect(await screen.findByText('Groceries UK')).toBeInTheDocument()
            expect(screen.getByText(`Copied 2 budgets from ${currentYear - 1}.`)).toBeInTheDocument()
        })

        it('sends include_overrides: true when the checkbox is ticked', async () => {
            mockFetch([], [])
            vi.mocked(axios.post).mockResolvedValueOnce({ data: { created: 1, skipped: 0 } })
            vi.mocked(axios.get).mockResolvedValue({ data: [] })

            render(<MemoryRouter><BudgetsPage /></MemoryRouter>)

            await userEvent.click(await screen.findByLabelText(/include monthly overrides/i))
            await userEvent.click(screen.getByRole('button', { name: /copy budgets from/i }))

            expect(axios.post).toHaveBeenCalledWith(
                expect.any(String),
                expect.objectContaining({ include_overrides: true }),
                expect.anything(),
            )
        })

        it('copies into whichever year is being viewed', async () => {
            vi.mocked(axios.get).mockResolvedValue({ data: [] })
            vi.mocked(axios.post).mockResolvedValueOnce({ data: { created: 1, skipped: 0 } })

            render(<MemoryRouter><BudgetsPage /></MemoryRouter>)

            await screen.findByText(/no budgets/i)
            await userEvent.click(screen.getByRole('button', { name: /next/i }))
            await userEvent.click(
                await screen.findByRole('button', { name: `Copy budgets from ${currentYear}` }),
            )

            expect(axios.post).toHaveBeenCalledWith(
                expect.any(String),
                expect.objectContaining({ from_year: currentYear, to_year: currentYear + 1 }),
                expect.anything(),
            )
        })

        it('says so when the previous year had nothing to copy', async () => {
            mockFetch([], [])
            vi.mocked(axios.post).mockResolvedValueOnce({ data: { created: 0, skipped: 0 } })
            vi.mocked(axios.get).mockResolvedValue({ data: [] })

            render(<MemoryRouter><BudgetsPage /></MemoryRouter>)

            await userEvent.click(await screen.findByRole('button', { name: /copy budgets from/i }))

            expect(await screen.findByText(`No budgets found in ${currentYear - 1} to copy.`))
                .toBeInTheDocument()
        })

        it('shows an error when the copy fails', async () => {
            mockFetch([], [])
            vi.mocked(axios.post).mockRejectedValueOnce(new Error('Network error'))

            render(<MemoryRouter><BudgetsPage /></MemoryRouter>)

            await userEvent.click(await screen.findByRole('button', { name: /copy budgets from/i }))

            expect(await screen.findByText(/could not copy budgets/i)).toBeInTheDocument()
        })
    })
})
