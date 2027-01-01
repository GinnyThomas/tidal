// pages/SnapshotPage.test.tsx
//
// The maths is tested in lib/snapshotComparison.test.ts; this covers what the
// page fetches and shows. The year is long past, so every month is finished,
// except where a test sets a tracking start.

import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { vi } from 'vitest'
import axios from 'axios'
import SnapshotPage from './SnapshotPage'

vi.mock('axios')

const snapshot = {
    id: 'snap-1', label: 'Baseline', year: 2020, taken_at: '2020-01-01T12:00:00Z',
    data: {
        version: 1,
        categories: [{
            category_id: 'food', name: 'Food', parent_name: null, group: 'UK', is_income: false,
            planned: Array(12).fill('100.00'),
        }],
        opening_balances: [],
        accounts: [
            { account_id: 'main', name: 'Main', account_type: 'checking', currency: 'GBP', balance: '1000.00' },
            { account_id: 'card', name: 'Amex', account_type: 'credit_card', currency: 'GBP', balance: '400.00' },
        ],
    },
}

const accounts = [
    { id: 'main', name: 'Main', account_type: 'checking', currency: 'GBP', calculated_balance: '900.00' },
    { id: 'card', name: 'Amex', account_type: 'credit_card', currency: 'GBP', calculated_balance: '100.00' },
]

const makePlan = (overrides = {}) => ({
    year: 2020,
    months: Array.from({ length: 12 }, (_, i) => ({
        year: 2020, month: i + 1,
        rows: [{
            category_id: 'food', category_name: 'Food', parent_category_id: null, group: 'UK', is_income: false,
            planned: '120.00', actual: '90.00', remaining: '30.00', pending: '0.00',
        }],
    })),
    opening_balances: [],
    ...overrides,
})

function mockApi(plan = makePlan()) {
    vi.mocked(axios.get).mockImplementation(async (url: string) => {
        if (url.endsWith('/snapshots/snap-1')) return { data: snapshot }
        if (url.endsWith('/accounts')) return { data: accounts }
        if (url.endsWith('/plan/2020')) return { data: plan }
        throw new Error(`unexpected ${url}`)
    })
}

function renderPage() {
    return render(
        <MemoryRouter initialEntries={['/snapshots/snap-1']}>
            <Routes><Route path="/snapshots/:id" element={<SnapshotPage />} /></Routes>
        </MemoryRouter>,
    )
}

const cells = (table: HTMLElement, name: RegExp) =>
    within(within(table).getByRole('row', { name })).getAllByRole('cell').map(c => c.textContent)

describe('SnapshotPage', () => {
    beforeEach(() => localStorage.setItem('access_token', 'fake-token'))
    afterEach(() => {
        localStorage.clear()
        vi.resetAllMocks()
    })

    it('compares balances then and now', async () => {
        mockApi()
        renderPage()
        expect(await screen.findByRole('heading', { name: 'Baseline' })).toBeInTheDocument()
        expect(cells(screen.getByRole('table', { name: 'You have (GBP)' }), /^Main/))
            .toEqual(['Main', '£1,000.00', '£900.00', '-£100.00'])
        expect(cells(screen.getByRole('table', { name: 'You owe (GBP)' }), /^Amex/))
            .toEqual(['Amex', '£400.00', '£100.00', '-£300.00'])
        expect(screen.getByText(/^Net: what you have/).parentElement).toHaveTextContent('£600.00 → £800.00')
        expect(screen.getByText('+£200.00')).toBeInTheDocument()
    })

    it('compares the plan for the whole year, then for one month', async () => {
        mockApi()
        renderPage()
        const table = await screen.findByRole('table', { name: 'UK plan (GBP)' })
        expect(cells(table, /^Food/)).toEqual(['Food', '£1,200.00', '£1,440.00', '+£240.00', '£1,080.00'])

        await userEvent.selectOptions(screen.getByLabelText('Period'), 'Mar')
        expect(cells(table, /^Food/)).toEqual(['Food', '£100.00', '£120.00', '+£20.00', '£90.00'])
    })

    it('offers only the tracked months as finished, and warns when others are included', async () => {
        mockApi(makePlan({ tracking_start_date: '2020-11-05' }))
        renderPage()
        const table = await screen.findByRole('table', { name: 'UK plan (GBP)' })
        expect(screen.getByText(/actual is only part of the picture/i)).toBeInTheDocument()

        await userEvent.selectOptions(screen.getByLabelText('Period'), 'Finished months (Nov–Dec)')
        expect(cells(table, /^Food/)).toEqual(['Food', '£200.00', '£240.00', '+£40.00', '£180.00'])
        expect(screen.queryByText(/actual is only part of the picture/i)).not.toBeInTheDocument()
    })

    it('tells a deleted snapshot from a failed load', async () => {
        vi.mocked(axios.get).mockRejectedValueOnce({ response: { status: 404 } })
        const { unmount } = renderPage()
        expect(await screen.findByRole('alert')).toHaveTextContent(/no longer exists/i)
        unmount()

        vi.mocked(axios.get).mockRejectedValueOnce(new Error('boom'))
        renderPage()
        expect(await screen.findByRole('alert')).toHaveTextContent(/could not load/i)
    })
})
