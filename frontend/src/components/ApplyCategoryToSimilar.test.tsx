// components/ApplyCategoryToSimilar.test.tsx
//
// The prompt shown after editing a transaction: "also give this category to
// the N other uncategorised transactions from the same payee?"

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { vi } from 'vitest'
import axios from 'axios'
import ApplyCategoryToSimilar from './ApplyCategoryToSimilar'
import { getApiBaseUrl } from '../lib/api'

vi.mock('axios')

function renderPrompt(onApplied = vi.fn(), onDismiss = vi.fn()) {
    render(
        <ApplyCategoryToSimilar
            transactionId="tx-1"
            payee="Tesco"
            onApplied={onApplied}
            onDismiss={onDismiss}
        />,
    )
    return { onApplied, onDismiss }
}

describe('ApplyCategoryToSimilar', () => {
    beforeEach(() => {
        localStorage.setItem('access_token', 'fake-token')
    })

    afterEach(() => {
        localStorage.clear()
        vi.resetAllMocks()
    })

    it('asks how many similar uncategorised transactions there are', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({ data: { count: 0, category_name: null } })
        renderPrompt()

        await waitFor(() => {
            expect(axios.get).toHaveBeenCalledWith(
                `${getApiBaseUrl()}/api/v1/transactions/tx-1/similar-uncategorised`,
                { headers: { Authorization: 'Bearer fake-token' } },
            )
        })
    })

    it('shows nothing when there are none', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({ data: { count: 0, category_name: null } })
        const { container } = render(
            <ApplyCategoryToSimilar transactionId="tx-1" payee="Tesco" onApplied={vi.fn()} onDismiss={vi.fn()} />,
        )
        await waitFor(() => expect(axios.get).toHaveBeenCalled())
        expect(container).toBeEmptyDOMElement()
    })

    it('shows nothing when the count request fails', async () => {
        vi.mocked(axios.get).mockRejectedValueOnce(new Error('down'))
        const { container } = render(
            <ApplyCategoryToSimilar transactionId="tx-1" payee="Tesco" onApplied={vi.fn()} onDismiss={vi.fn()} />,
        )
        await waitFor(() => expect(axios.get).toHaveBeenCalled())
        expect(container).toBeEmptyDOMElement()
    })

    it('offers to apply the category to the similar transactions', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({ data: { count: 3, category_name: 'Groceries' } })
        renderPrompt()

        expect(await screen.findByText(/3 other uncategorised/i)).toBeInTheDocument()
        expect(screen.getByText(/Tesco/)).toBeInTheDocument()
        expect(screen.getByText(/Groceries/)).toBeInTheDocument()
        expect(screen.queryByText(/same amount/i)).not.toBeInTheDocument()
    })

    it('says when only payments of the same amount are included', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({
            data: { count: 2, category_name: 'Allowance', same_amount_only: true },
        })
        renderPrompt()

        expect(await screen.findByText(/for the same amount/i)).toBeInTheDocument()
    })

    it('uses the singular for one transaction', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({ data: { count: 1, category_name: 'Groceries' } })
        renderPrompt()

        expect(await screen.findByText(/1 other uncategorised transaction\b/i)).toBeInTheDocument()
    })

    it('applies the category, confirms, and tells the page', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({ data: { count: 3, category_name: 'Groceries' } })
        vi.mocked(axios.post).mockResolvedValueOnce({ data: { updated: 3 } })
        const { onApplied } = renderPrompt()

        await userEvent.click(await screen.findByRole('button', { name: /apply to 3/i }))

        expect(axios.post).toHaveBeenCalledWith(
            `${getApiBaseUrl()}/api/v1/transactions/tx-1/apply-category-to-similar`,
            {},
            { headers: { Authorization: 'Bearer fake-token' } },
        )
        expect(await screen.findByText(/Categorised 3 transactions/i)).toBeInTheDocument()
        expect(onApplied).toHaveBeenCalled()
    })

    it('shows an error if applying fails', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({ data: { count: 3, category_name: 'Groceries' } })
        vi.mocked(axios.post).mockRejectedValueOnce(new Error('down'))
        const { onApplied } = renderPrompt()

        await userEvent.click(await screen.findByRole('button', { name: /apply to 3/i }))

        expect(await screen.findByText(/couldn't apply/i)).toBeInTheDocument()
        expect(onApplied).not.toHaveBeenCalled()
    })

    it('can be dismissed', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({ data: { count: 3, category_name: 'Groceries' } })
        const { onDismiss } = renderPrompt()

        await userEvent.click(await screen.findByRole('button', { name: /no thanks/i }))
        expect(onDismiss).toHaveBeenCalled()
        expect(axios.post).not.toHaveBeenCalled()
    })
})
