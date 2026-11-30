// pages/SchedulesPage.test.tsx
//
// Purpose: Tests for SchedulesPage — the recurring schedules list view.
//
// Test strategy:
//   Four render states (loading, error, empty, list), active toggle,
//   Show Inactive toggle, and form toggle for Add Schedule.
//
// Two axios.get calls happen on mount: accounts, schedules.
// Mocks must be queued in that order. Category names come from each schedule;
// only a category_id filter adds a third call (categories, for the chip name),
// so those tests mock by URL instead (mockByUrl).

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { vi } from 'vitest'
import axios from 'axios'
import SchedulesPage from './SchedulesPage'
import { getApiBaseUrl } from '../lib/api'

vi.mock('axios')

const makeAccount = (overrides = {}) => ({
    id: 'acc-001',
    name: 'Current Account',
    account_type: 'checking',
    currency: 'GBP',
    current_balance: '1500.00',
    institution: null,
    is_active: true,
    ...overrides,
})

const makeCategory = (overrides = {}) => ({
    id: 'cat-001',
    name: 'Bills',
    parent_category_id: null,
    ...overrides,
})

const makeSchedule = (overrides = {}) => ({
    id: 'sch-001',
    name: 'Netflix',
    account_id: 'acc-001',
    category_id: 'cat-001',
    category_name: 'Bills',
    category_icon: null,
    category_is_income: false,
    schedule_type: 'regular',
    amount: '15.99',
    currency: 'GBP',
    frequency: 'monthly',
    interval: 1,
    day_of_month: 1,
    start_date: '2026-01-01',
    end_date: null,
    next_occurrence: '2026-05-01',
    auto_generate: true,
    active: true,
    group: null,
    payee: null,
    note: null,
    ...overrides,
})

// Helper: queue the two standard mocks (accounts, schedules).
// Categories are no longer fetched by the page — category_name is on each schedule.
function mockFetch(
    accounts = [makeAccount()],
    schedules: ReturnType<typeof makeSchedule>[] = [],
) {
    vi.mocked(axios.get)
        .mockResolvedValueOnce({ data: accounts })
        .mockResolvedValueOnce({ data: schedules })
}

describe('SchedulesPage', () => {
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
        // Accounts resolves; schedules never does — page stays in loading state.
        vi.mocked(axios.get)
            .mockResolvedValueOnce({ data: [] })
            .mockReturnValueOnce(new Promise<never>(() => {}))

        render(<MemoryRouter><SchedulesPage /></MemoryRouter>)

        expect(screen.getByText(/loading/i)).toBeInTheDocument()
    })

    it('shows an error message when the fetch fails', async () => {
        vi.mocked(axios.get)
            .mockResolvedValueOnce({ data: [] })
            .mockRejectedValueOnce(new Error('Network error'))

        render(<MemoryRouter><SchedulesPage /></MemoryRouter>)

        expect(await screen.findByText(/could not load/i)).toBeInTheDocument()
    })

    it('shows an empty-state message when there are no schedules', async () => {
        mockFetch([], [])

        render(<MemoryRouter><SchedulesPage /></MemoryRouter>)

        expect(await screen.findByText(/no schedules/i)).toBeInTheDocument()
    })

    it('renders a list of schedules after a successful fetch', async () => {
        mockFetch(
            [makeAccount({ id: 'acc-001', name: 'Current Account' })],
            [makeSchedule({ name: 'Netflix', amount: '15.99', frequency: 'monthly', next_occurrence: '2026-05-01', active: true, category_name: 'Bills' })],
        )

        render(<MemoryRouter><SchedulesPage /></MemoryRouter>)

        expect(await screen.findByText('Netflix')).toBeInTheDocument()
        expect(screen.getByText(/15\.99/)).toBeInTheDocument()
        expect(screen.getByText('monthly')).toBeInTheDocument()
        expect(screen.getByText('2026-05-01')).toBeInTheDocument()
        // Account and category names also appear as <option> text in the filter
        // dropdowns — use selector:'td' to match only the table cell occurrences.
        expect(screen.getByText('Current Account', { selector: 'td' })).toBeInTheDocument()
        expect(screen.getByText('Bills', { selector: 'td' })).toBeInTheDocument()
        // Active badge is a button (enables click-to-toggle)
        expect(screen.getByRole('button', { name: /^active$/i })).toBeInTheDocument()
    })

    // =========================================================================
    // Active toggle
    // =========================================================================

    it('toggles a schedule from active to inactive when the badge is clicked', async () => {
        mockFetch(
            [makeAccount()],
            [makeSchedule({ id: 'sch-001', active: true })],
        )
        vi.mocked(axios.patch).mockResolvedValueOnce({ data: makeSchedule({ id: 'sch-001', active: false }) })

        render(<MemoryRouter><SchedulesPage /></MemoryRouter>)

        const badge = await screen.findByRole('button', { name: /^active$/i })
        await userEvent.click(badge)

        await waitFor(() => {
            expect(vi.mocked(axios.patch)).toHaveBeenCalledWith(
                `${getApiBaseUrl()}/api/v1/schedules/sch-001/toggle-active`,
                {},
                expect.objectContaining({ headers: { Authorization: 'Bearer fake-token' } })
            )
        })

        // Optimistic update: badge now shows "Inactive" (anchored to avoid matching "Show Inactive")
        expect(await screen.findByRole('button', { name: /^inactive$/i })).toBeInTheDocument()
    })

    it('toggles a schedule from inactive to active when the badge is clicked', async () => {
        mockFetch(
            [makeAccount()],
            [makeSchedule({ id: 'sch-001', active: false })],
        )
        vi.mocked(axios.patch).mockResolvedValueOnce({ data: makeSchedule({ id: 'sch-001', active: true }) })

        render(<MemoryRouter><SchedulesPage /></MemoryRouter>)

        await userEvent.click(await screen.findByRole('button', { name: /^inactive$/i }))

        await waitFor(() => {
            expect(vi.mocked(axios.patch)).toHaveBeenCalledWith(
                expect.stringContaining('/api/v1/schedules/sch-001/toggle-active'),
                {},
                expect.anything()
            )
        })

        // Optimistic update: badge now shows "Active"
        expect(await screen.findByRole('button', { name: /^active$/i })).toBeInTheDocument()
    })

    it('takes next occurrence and deactivated date from the server after deactivating', async () => {
        // The server records deactivated_on and stops returning a next
        // occurrence; a locally flipped copy would still show the old one.
        mockFetch(
            [makeAccount()],
            [makeSchedule({ id: 'sch-001', active: true, end_date: null, next_occurrence: '2026-05-01' })],
        )
        vi.mocked(axios.patch).mockResolvedValueOnce({
            data: makeSchedule({
                id: 'sch-001', active: false, end_date: null,
                deactivated_on: '2026-04-20', next_occurrence: null,
            }),
        })

        render(<MemoryRouter><SchedulesPage /></MemoryRouter>)

        expect(await screen.findByText('2026-05-01')).toBeInTheDocument()
        await userEvent.click(screen.getByRole('button', { name: /^active$/i }))

        const badge = await screen.findByRole('button', { name: /^inactive$/i })
        expect(badge).toHaveAttribute('title', 'Inactive since 2026-04-20')
        expect(screen.queryByText('2026-05-01')).not.toBeInTheDocument()
    })

    // =========================================================================
    // Show Inactive toggle
    // =========================================================================

    it('shows a Show Inactive button once loaded', async () => {
        mockFetch()

        render(<MemoryRouter><SchedulesPage /></MemoryRouter>)

        expect(await screen.findByRole('button', { name: /show inactive/i })).toBeInTheDocument()
    })

    it('re-fetches with include_inactive=true when Show Inactive is clicked', async () => {
        // Initial load (active only) then re-fetch after toggle
        vi.mocked(axios.get)
            .mockResolvedValueOnce({ data: [] })   // initial: accounts
            .mockResolvedValueOnce({ data: [] })   // initial: schedules
            .mockResolvedValueOnce({ data: [] })   // re-fetch: accounts
            .mockResolvedValueOnce({ data: [] })   // re-fetch: schedules

        render(<MemoryRouter><SchedulesPage /></MemoryRouter>)
        await screen.findByText(/no schedules/i)

        await userEvent.click(screen.getByRole('button', { name: /show inactive/i }))

        await waitFor(() => {
            const calls = vi.mocked(axios.get).mock.calls
            const schedCall = calls.find(
                ([url, config]) =>
                    String(url).includes('/api/v1/schedules') &&
                    (config as { params?: { include_inactive?: boolean } })?.params?.include_inactive === true
            )
            expect(schedCall).toBeDefined()
        })
    })

    it('button text toggles to Hide Inactive after clicking Show Inactive', async () => {
        vi.mocked(axios.get)
            .mockResolvedValueOnce({ data: [] })
            .mockResolvedValueOnce({ data: [] })
            .mockResolvedValueOnce({ data: [] })
            .mockResolvedValueOnce({ data: [] })

        render(<MemoryRouter><SchedulesPage /></MemoryRouter>)
        await screen.findByText(/no schedules/i)

        await userEvent.click(screen.getByRole('button', { name: /show inactive/i }))

        expect(await screen.findByRole('button', { name: /hide inactive/i })).toBeInTheDocument()
    })

    // =========================================================================
    // Add Schedule form
    // =========================================================================

    it('shows the Add Schedule button once loaded', async () => {
        mockFetch()

        render(<MemoryRouter><SchedulesPage /></MemoryRouter>)

        expect(await screen.findByRole('button', { name: /add schedule/i })).toBeInTheDocument()
    })

    it('shows AddScheduleForm when Add Schedule is clicked', async () => {
        mockFetch()
        vi.mocked(axios.get).mockResolvedValue({ data: [] })

        render(<MemoryRouter><SchedulesPage /></MemoryRouter>)

        await userEvent.click(await screen.findByRole('button', { name: /add schedule/i }))

        // The form's frequency select is a distinctive field
        expect(screen.getByLabelText(/^frequency$/i)).toBeInTheDocument()
    })

    it('hides AddScheduleForm when Add Schedule is clicked a second time', async () => {
        mockFetch()

        render(<MemoryRouter><SchedulesPage /></MemoryRouter>)

        const btn = await screen.findByRole('button', { name: /add schedule/i })
        await userEvent.click(btn)
        await userEvent.click(btn)

        expect(screen.queryByLabelText(/^frequency$/i)).not.toBeInTheDocument()
    })

    // =========================================================================
    // Edit Schedule
    // =========================================================================

    it('renders an Edit button for each schedule row', async () => {
        mockFetch(
            [makeAccount()],
            [makeSchedule({ name: 'Netflix' })],
        )

        render(<MemoryRouter><SchedulesPage /></MemoryRouter>)

        expect(await screen.findByRole('button', { name: /^edit$/i })).toBeInTheDocument()
    })

    it('opens the edit form when Edit is clicked', async () => {
        mockFetch(
            [makeAccount()],
            [makeSchedule({ name: 'Netflix' })],
        )
        // Edit form's account + category fetch
        vi.mocked(axios.get).mockResolvedValue({ data: [] })

        render(<MemoryRouter><SchedulesPage /></MemoryRouter>)

        await userEvent.click(await screen.findByRole('button', { name: /^edit$/i }))

        // Edit form has "Edit Schedule" heading
        expect(await screen.findByText('Edit Schedule')).toBeInTheDocument()
        // "Update Schedule" submit button
        expect(screen.getByRole('button', { name: /update schedule/i })).toBeInTheDocument()
    })

    it('closes the Add form when Edit is clicked (mutual exclusion)', async () => {
        mockFetch(
            [makeAccount()],
            [makeSchedule()],
        )
        vi.mocked(axios.get).mockResolvedValue({ data: [] })

        render(<MemoryRouter><SchedulesPage /></MemoryRouter>)

        // Open the Add form first
        await userEvent.click(await screen.findByRole('button', { name: /add schedule/i }))
        expect(screen.getByLabelText(/^frequency$/i)).toBeInTheDocument()

        // Click Edit — Add form should disappear, Edit form appears
        await userEvent.click(screen.getByRole('button', { name: /^edit$/i }))

        expect(await screen.findByText('Edit Schedule')).toBeInTheDocument()
        // Add form's frequency select is now gone (Edit form also has frequency, but heading distinguishes)
        // The "New Schedule" heading should not be present
        expect(screen.queryByText('New Schedule')).not.toBeInTheDocument()
    })

    it('clears the edit form when Add Schedule is clicked', async () => {
        mockFetch(
            [makeAccount()],
            [makeSchedule()],
        )
        vi.mocked(axios.get).mockResolvedValue({ data: [] })

        render(<MemoryRouter><SchedulesPage /></MemoryRouter>)

        // Open edit form
        await userEvent.click(await screen.findByRole('button', { name: /^edit$/i }))
        expect(await screen.findByText('Edit Schedule')).toBeInTheDocument()

        // Click Add Schedule — edit form should close, add form opens
        await userEvent.click(screen.getByRole('button', { name: /add schedule/i }))

        expect(await screen.findByText('New Schedule')).toBeInTheDocument()
        expect(screen.queryByText('Edit Schedule')).not.toBeInTheDocument()
    })

    // =========================================================================
    // Integration: schedule added triggers re-fetch
    // =========================================================================

    it('re-fetches and hides the form after a schedule is added', async () => {
        // Initial load: accounts + empty schedules
        vi.mocked(axios.get)
            .mockResolvedValueOnce({ data: [] })                    // page: accounts
            .mockResolvedValueOnce({ data: [] })                    // page: schedules
        // AddScheduleForm's own account/category fetch (the form fetches both)
        vi.mocked(axios.get)
            .mockResolvedValueOnce({ data: [makeAccount()] })
            .mockResolvedValueOnce({ data: [makeCategory()] })
        // Post succeeds
        vi.mocked(axios.post).mockResolvedValueOnce({ data: {} })
        // Re-fetch after add: accounts + one schedule now
        vi.mocked(axios.get)
            .mockResolvedValueOnce({ data: [makeAccount()] })
            .mockResolvedValueOnce({ data: [makeSchedule({ name: 'Rent' })] })

        render(<MemoryRouter><SchedulesPage /></MemoryRouter>)

        await screen.findByText(/no schedules/i)

        await userEvent.click(screen.getByRole('button', { name: /add schedule/i }))

        // Wait for the form's dropdowns to populate
        await screen.findByRole('option', { name: 'Current Account' })
        await userEvent.type(screen.getByLabelText(/^name$/i), 'Rent')
        await userEvent.type(screen.getByLabelText(/^amount$/i), '900')
        await userEvent.click(screen.getByRole('button', { name: /save schedule/i }))

        expect(await screen.findByText('Rent')).toBeInTheDocument()
        // Form should be hidden
        expect(screen.queryByLabelText(/^frequency$/i)).not.toBeInTheDocument()
    })

    // =========================================================================
    // Group sections
    // =========================================================================

    it('shows group section headers when schedules span multiple groups', async () => {
        mockFetch(
            [makeAccount()],
            [
                makeSchedule({ id: 'sch-uk', name: 'UK Rent', group: 'UK' }),
                makeSchedule({ id: 'sch-es', name: 'Alquiler', group: 'España' }),
            ],
        )

        render(<MemoryRouter><SchedulesPage /></MemoryRouter>)

        await screen.findByText('UK Rent')

        expect(screen.getByText(/── UK ──/i)).toBeInTheDocument()
        expect(screen.getByText(/── España ──/i)).toBeInTheDocument()
    })

    it('does not show group headers when only one group exists', async () => {
        mockFetch(
            [makeAccount()],
            [makeSchedule({ group: 'UK' })],
        )

        render(<MemoryRouter><SchedulesPage /></MemoryRouter>)

        await screen.findByText('Netflix')

        expect(screen.queryByText(/── UK ──/i)).not.toBeInTheDocument()
    })

    it('uses "General" as the section header for schedules with no group', async () => {
        mockFetch(
            [makeAccount()],
            [
                makeSchedule({ id: 'sch-uk', name: 'UK Rent', group: 'UK' }),
                makeSchedule({ id: 'sch-none', name: 'Ungrouped', group: null }),
            ],
        )

        render(<MemoryRouter><SchedulesPage /></MemoryRouter>)

        await screen.findByText('UK Rent')

        expect(screen.getByText(/── General ──/i)).toBeInTheDocument()
    })

    it('sorts schedules alphabetically within each group', async () => {
        mockFetch(
            [makeAccount()],
            [
                // Deliberately not alphabetical in the mock response
                makeSchedule({ id: 'sch-1', name: 'Netflix', group: 'UK' }),
                makeSchedule({ id: 'sch-2', name: 'Amazon Prime', group: 'UK' }),
                makeSchedule({ id: 'sch-3', name: 'Spotify', group: 'UK' }),
            ],
        )

        render(<MemoryRouter><SchedulesPage /></MemoryRouter>)

        await screen.findByText('Netflix')

        // Find the table rows' first-cell (name) content in render order.
        const nameCells = screen
            .getAllByRole('row', { name: /click to edit/i })
            .map((row) => row.querySelector('td')?.textContent)
        expect(nameCells).toEqual(['Amazon Prime', 'Netflix', 'Spotify'])
    })

    // =========================================================================
    // Add now button
    // =========================================================================

    it('renders an "Add now" button for each regular schedule row', async () => {
        mockFetch(
            [makeAccount()],
            [makeSchedule({ name: 'Netflix' })],
        )

        render(<MemoryRouter><SchedulesPage /></MemoryRouter>)

        expect(await screen.findByRole('button', { name: /add transaction from netflix/i })).toBeInTheDocument()
    })

    it('disables "Add now" button for transfer-type schedules', async () => {
        mockFetch(
            [makeAccount()],
            [makeSchedule({ name: 'Monthly Transfer', schedule_type: 'transfer' })],
        )

        render(<MemoryRouter><SchedulesPage /></MemoryRouter>)

        const btn = await screen.findByRole('button', { name: /add transaction from monthly transfer/i })
        expect(btn).toBeDisabled()
    })

    // =========================================================================
    // Category filter from URL
    // =========================================================================

    it('filters schedules by category_id from URL search params', async () => {
        mockByUrl([
            makeSchedule({ id: 'sch-1', name: 'Netflix', category_id: 'cat-001' }),
            makeSchedule({ id: 'sch-2', name: 'Salary', category_id: 'cat-002', category_name: 'Income' }),
        ])

        render(
            <MemoryRouter initialEntries={['/schedules?category_id=cat-001']}>
                <Routes>
                    <Route path="/schedules" element={<SchedulesPage />} />
                </Routes>
            </MemoryRouter>
        )

        // Netflix (cat-001) should appear; Salary (cat-002) should be hidden
        expect(await screen.findByText('Netflix')).toBeInTheDocument()
        expect(screen.queryByText('Salary')).not.toBeInTheDocument()
        // Filter badge visible
        expect(screen.getByText(/filtered by/i)).toBeInTheDocument()
    })

    // A category filter (drill-down from the Annual / Monthly plan) answers by
    // URL rather than call order: it adds a categories fetch for the chip name.
    function mockByUrl(
        schedules: ReturnType<typeof makeSchedule>[],
        categories: ReturnType<typeof makeCategory>[] | Error = [makeCategory()],
    ) {
        vi.mocked(axios.get).mockImplementation((url: string) => {
            if (url.endsWith('/api/v1/accounts')) return Promise.resolve({ data: [makeAccount()] })
            if (url.endsWith('/api/v1/schedules')) return Promise.resolve({ data: schedules })
            if (url.endsWith('/api/v1/categories')) {
                return categories instanceof Error ? Promise.reject(categories) : Promise.resolve({ data: categories })
            }
            return Promise.reject(new Error(`unexpected GET ${url}`))
        })
    }

    function renderAt(path: string) {
        render(
            <MemoryRouter initialEntries={[path]}>
                <Routes>
                    <Route path="/schedules" element={<SchedulesPage />} />
                </Routes>
            </MemoryRouter>
        )
    }

    it('names the filtered category even when it has no schedules', async () => {
        mockByUrl([], [makeCategory({ id: 'cat-009', name: 'Groceries' })])

        renderAt('/schedules?category_id=cat-009')

        expect(await screen.findByText(/no schedules for groceries/i)).toBeInTheDocument()
        // The chip shows the name, never the raw id
        expect(screen.queryByText('cat-009')).not.toBeInTheDocument()
    })

    it('points a filtered empty list at Budgets, where the planned amount may come from', async () => {
        mockByUrl([], [makeCategory({ id: 'cat-009', name: 'Groceries' })])

        renderAt('/schedules?category_id=cat-009')

        const link = await screen.findByRole('link', { name: /budgets/i })
        expect(link).toHaveAttribute('href', '/budgets')
        // Not the generic first-run message
        expect(screen.queryByText(/add one to get started/i)).not.toBeInTheDocument()
    })

    it('includes inactive schedules when arriving with a category filter', async () => {
        // Inactive schedules still count in the plan for the months they ran,
        // so a drill-down that hid them would miss part of the figure.
        mockByUrl([makeSchedule({ id: 'sch-1', name: 'Old gym', active: false })])

        renderAt('/schedules?category_id=cat-001')

        expect(await screen.findByText('Old gym')).toBeInTheDocument()
        expect(axios.get).toHaveBeenCalledWith(
            `${getApiBaseUrl()}/api/v1/schedules`,
            expect.objectContaining({ params: { include_inactive: true } }),
        )
        expect(screen.getByRole('button', { name: 'Hide Inactive' })).toBeInTheDocument()
    })

    it('names a hidden category too (hidden categories can still be planned)', async () => {
        mockByUrl([], [makeCategory({ id: 'cat-009', name: 'Old car', is_hidden: true })])

        renderAt('/schedules?category_id=cat-009')

        expect(await screen.findByText(/no schedules for old car/i)).toBeInTheDocument()
        expect(axios.get).toHaveBeenCalledWith(
            `${getApiBaseUrl()}/api/v1/categories`,
            expect.objectContaining({ params: { include_hidden: true } }),
        )
    })

    it('falls back to a generic label when categories cannot be loaded', async () => {
        mockByUrl([], new Error('Network error'))

        renderAt('/schedules?category_id=cat-009')

        expect(await screen.findByText(/no schedules for this category/i)).toBeInTheDocument()
        expect(screen.queryByText('cat-009')).not.toBeInTheDocument()
    })

    // =========================================================================
    // Schedule search
    // =========================================================================

    it('typing in the search field filters the schedule list', async () => {
        mockFetch(
            [makeAccount()],
            [
                makeSchedule({ id: 'sch-1', name: 'Netflix', category_name: 'Bills' }),
                makeSchedule({ id: 'sch-2', name: 'Gym Membership', category_name: 'Health' }),
            ],
        )

        render(<MemoryRouter><SchedulesPage /></MemoryRouter>)

        await screen.findByText('Netflix')
        expect(screen.getByText('Gym Membership')).toBeInTheDocument()

        await userEvent.type(screen.getByPlaceholderText(/search schedules/i), 'net')

        expect(screen.getByText('Netflix')).toBeInTheDocument()
        expect(screen.queryByText('Gym Membership')).not.toBeInTheDocument()
    })

    it('search matches category name', async () => {
        mockFetch(
            [makeAccount()],
            [
                makeSchedule({ id: 'sch-1', name: 'Netflix', category_name: 'Entertainment' }),
                makeSchedule({ id: 'sch-2', name: 'Water Bill', category_name: 'Utilities' }),
            ],
        )

        render(<MemoryRouter><SchedulesPage /></MemoryRouter>)

        await screen.findByText('Netflix')

        await userEvent.type(screen.getByPlaceholderText(/search schedules/i), 'entertain')

        expect(screen.getByText('Netflix')).toBeInTheDocument()
        expect(screen.queryByText('Water Bill')).not.toBeInTheDocument()
    })

    it('clearing the search restores the full list', async () => {
        mockFetch(
            [makeAccount()],
            [
                makeSchedule({ id: 'sch-1', name: 'Netflix' }),
                makeSchedule({ id: 'sch-2', name: 'Gym' }),
            ],
        )

        render(<MemoryRouter><SchedulesPage /></MemoryRouter>)

        await screen.findByText('Netflix')

        await userEvent.type(screen.getByPlaceholderText(/search schedules/i), 'net')
        expect(screen.queryByText('Gym')).not.toBeInTheDocument()

        await userEvent.click(screen.getByLabelText(/clear schedule search/i))
        expect(screen.getByText('Gym')).toBeInTheDocument()
    })

    it('shows "No matching schedules" when search has no results', async () => {
        mockFetch(
            [makeAccount()],
            [makeSchedule({ id: 'sch-1', name: 'Netflix' })],
        )

        render(<MemoryRouter><SchedulesPage /></MemoryRouter>)

        await screen.findByText('Netflix')

        await userEvent.type(screen.getByPlaceholderText(/search schedules/i), 'xyznonexistent')

        expect(screen.getByText('No matching schedules.')).toBeInTheDocument()
    })
})
