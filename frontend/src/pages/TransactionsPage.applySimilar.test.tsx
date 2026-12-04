// pages/TransactionsPage.applySimilar.test.tsx
//
// After a transaction is edited, the page offers to give its category to the
// other uncategorised transactions from the same payee (ApplyCategoryToSimilar).
//
// Kept apart from TransactionsPage.test.tsx because it stubs AddTransactionForm
// (vi.mock is per file): driving the real form through a save would test the
// form, not this wiring. The stub's "Save" button just calls onTransactionUpdated.

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { vi } from 'vitest'
import axios from 'axios'
import TransactionsPage from './TransactionsPage'

vi.mock('axios')

vi.mock('../components/AddTransactionForm', () => ({
    default: ({ onTransactionUpdated }: { onTransactionUpdated?: () => void }) => (
        <button onClick={() => onTransactionUpdated?.()}>Stub save</button>
    ),
}))

vi.mock('../components/ApplyCategoryToSimilar', () => ({
    default: ({ transactionId, payee }: { transactionId: string; payee: string | null }) => (
        <div>apply-similar {transactionId} {payee}</div>
    ),
}))

const transaction = {
    id: 'tx-001', account_id: 'acc-001', category_id: 'cat-001', category_name: 'Groceries',
    category_icon: null, parent_transaction_id: null, promotion_id: null, date: '2026-04-01',
    payee: 'Tesco', amount: '45.50', currency: 'GBP', transaction_type: 'expense',
    status: 'cleared', note: null, is_split: false, splits: [],
}

const page = (items: unknown[]) => ({
    items, total: items.length, page: 1, page_size: 50, total_pages: 1,
    totals: { expenses: [], income: [], transfers: [], net: [] },
})

describe('TransactionsPage — apply category to similar', () => {
    beforeEach(() => {
        localStorage.setItem('access_token', 'fake-token')
        vi.mocked(axios.get).mockImplementation((url: string) => {
            if (url.includes('/api/v1/accounts')) return Promise.resolve({ data: [] })
            if (url.includes('/api/v1/categories')) return Promise.resolve({ data: [] })
            return Promise.resolve({ data: page([transaction]) })
        })
    })

    afterEach(() => {
        localStorage.clear()
        vi.resetAllMocks()
    })

    it('offers to apply the category after an edit is saved', async () => {
        render(<MemoryRouter><TransactionsPage /></MemoryRouter>)

        await screen.findByText('Tesco')
        expect(screen.queryByText(/apply-similar/)).not.toBeInTheDocument()

        await userEvent.click(screen.getByRole('button', { name: /^edit transaction/i }))
        await userEvent.click(screen.getByRole('button', { name: 'Stub save' }))

        expect(await screen.findByText('apply-similar tx-001 Tesco')).toBeInTheDocument()
    })
})
