// components/AddAccountForm.test.tsx
//
// Purpose: Tests for AddAccountForm — the account creation form.
//
// Test strategy:
//   We verify: the form renders with correct defaults, it calls the API
//   with the right payload and Authorization header, it calls the
//   onAccountAdded callback on success, and it shows an error on failure.
//
// The onAccountAdded prop is a vi.fn() so we can assert it was called.

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { vi } from 'vitest'
import axios from 'axios'
import AddAccountForm from './AddAccountForm'
import { getApiBaseUrl } from '../lib/api'

vi.mock('axios')

describe('AddAccountForm', () => {
    const mockOnAccountAdded = vi.fn()

    beforeEach(() => {
        localStorage.setItem('access_token', 'fake-token')
        mockOnAccountAdded.mockClear()
    })

    afterEach(() => {
        localStorage.clear()
        vi.clearAllMocks()
    })

    // =========================================================================
    // Rendering
    // =========================================================================

    it('renders all form fields with correct default values', () => {
        render(<MemoryRouter><AddAccountForm onAccountAdded={mockOnAccountAdded} /></MemoryRouter>)

        // Required fields
        expect(screen.getByLabelText(/account name/i)).toBeInTheDocument()
        expect(screen.getByLabelText(/account type/i)).toBeInTheDocument()

        // Defaults
        expect(screen.getByLabelText(/currency/i)).toHaveValue('GBP')
        // Number inputs expose their value as a number via toHaveValue
        expect(screen.getByLabelText(/current balance/i)).toHaveValue(0)

        // Optional fields
        expect(screen.getByLabelText(/institution/i)).toBeInTheDocument()
        expect(screen.getByLabelText(/note/i)).toBeInTheDocument()

        // Submit button
        expect(screen.getByRole('button', { name: /save account/i })).toBeInTheDocument()
    })

    it('renders all six account type options in the select', () => {
        render(<MemoryRouter><AddAccountForm onAccountAdded={mockOnAccountAdded} /></MemoryRouter>)

        const select = screen.getByLabelText(/account type/i)
        const options = Array.from((select as HTMLSelectElement).options).map(o => o.value)

        expect(options).toEqual(
            expect.arrayContaining(['checking', 'savings', 'credit_card', 'cash', 'mortgage', 'loan'])
        )
    })

    // =========================================================================
    // Submission
    // =========================================================================

    it('submits to the correct endpoint with the Authorization header', async () => {
        vi.mocked(axios.post).mockResolvedValueOnce({ data: {} })

        render(<MemoryRouter><AddAccountForm onAccountAdded={mockOnAccountAdded} /></MemoryRouter>)

        await userEvent.type(screen.getByLabelText(/account name/i), 'My Current Account')
        await userEvent.click(screen.getByRole('button', { name: /save account/i }))

        await waitFor(() => {
            expect(vi.mocked(axios.post)).toHaveBeenCalledWith(
                `${getApiBaseUrl()}/api/v1/accounts`,
                expect.objectContaining({
                    name: 'My Current Account',
                    account_type: 'checking', // default select value
                }),
                expect.objectContaining({
                    headers: { Authorization: 'Bearer fake-token' },
                })
            )
        })
    })

    it('calls onAccountAdded after a successful submission', async () => {
        vi.mocked(axios.post).mockResolvedValueOnce({ data: {} })

        render(<MemoryRouter><AddAccountForm onAccountAdded={mockOnAccountAdded} /></MemoryRouter>)

        await userEvent.type(screen.getByLabelText(/account name/i), 'Test Account')
        await userEvent.click(screen.getByRole('button', { name: /save account/i }))

        await waitFor(() => expect(mockOnAccountAdded).toHaveBeenCalledTimes(1))
    })

    it('shows an error message when the submission fails', async () => {
        vi.mocked(axios.post).mockRejectedValueOnce(new Error('Server error'))

        render(<MemoryRouter><AddAccountForm onAccountAdded={mockOnAccountAdded} /></MemoryRouter>)

        await userEvent.type(screen.getByLabelText(/account name/i), 'Bad Account')
        await userEvent.click(screen.getByRole('button', { name: /save account/i }))

        expect(await screen.findByText(/could not create/i)).toBeInTheDocument()
        expect(mockOnAccountAdded).not.toHaveBeenCalled()
    })

    // =========================================================================
    // APR (interest rate) — debt accounts only, shown on the Debt view
    // =========================================================================

    it('shows the APR field only for credit cards, loans and mortgages', async () => {
        const user = userEvent.setup()
        render(<MemoryRouter><AddAccountForm onAccountAdded={mockOnAccountAdded} /></MemoryRouter>)

        expect(screen.queryByLabelText(/apr/i)).not.toBeInTheDocument()
        for (const type of ['credit_card', 'loan', 'mortgage']) {
            await user.selectOptions(screen.getByLabelText(/account type/i), type)
            expect(screen.getByLabelText(/apr/i)).toBeInTheDocument()
        }
    })

    it('submits the APR for a credit card', async () => {
        vi.mocked(axios.post).mockResolvedValueOnce({ data: {} })
        const user = userEvent.setup()
        render(<MemoryRouter><AddAccountForm onAccountAdded={mockOnAccountAdded} /></MemoryRouter>)

        await user.type(screen.getByLabelText(/account name/i), 'Amex')
        await user.selectOptions(screen.getByLabelText(/account type/i), 'credit_card')
        await user.type(screen.getByLabelText(/apr/i), '24.9')
        await user.click(screen.getByRole('button', { name: /save account/i }))

        await waitFor(() => expect(axios.post).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ interest_rate: '24.9' }),
            expect.anything(),
        ))
    })

    it('submits an empty APR as null', async () => {
        vi.mocked(axios.post).mockResolvedValueOnce({ data: {} })
        const user = userEvent.setup()
        render(<MemoryRouter><AddAccountForm onAccountAdded={mockOnAccountAdded} /></MemoryRouter>)

        await user.type(screen.getByLabelText(/account name/i), 'Amex')
        await user.selectOptions(screen.getByLabelText(/account type/i), 'credit_card')
        await user.click(screen.getByRole('button', { name: /save account/i }))

        await waitFor(() => expect(axios.post).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ interest_rate: null }),
            expect.anything(),
        ))
    })

    it('leaves interest_rate out for other account types, so editing never clears it', async () => {
        vi.mocked(axios.post).mockResolvedValueOnce({ data: {} })
        const user = userEvent.setup()
        render(<MemoryRouter><AddAccountForm onAccountAdded={mockOnAccountAdded} /></MemoryRouter>)

        await user.type(screen.getByLabelText(/account name/i), 'Current')
        await user.click(screen.getByRole('button', { name: /save account/i }))

        await waitFor(() => expect(axios.post).toHaveBeenCalled())
        const payload = vi.mocked(axios.post).mock.calls[0][1] as Record<string, unknown>
        expect(payload).not.toHaveProperty('interest_rate')
    })

    it('refuses to save a half-typed APR rather than clearing the saved one', async () => {
        const onAccountUpdated = vi.fn()
        render(<MemoryRouter><AddAccountForm
            onAccountAdded={mockOnAccountAdded}
            onAccountUpdated={onAccountUpdated}
            editingAccount={{
                id: 'acc-1', name: 'Amex', account_type: 'credit_card', currency: 'GBP',
                current_balance: '0.00', institution: null, note: null, interest_rate: '24.90',
            }}
        /></MemoryRouter>)

        const input = screen.getByLabelText(/apr/i)
        // A number input holding text it can't parse (e.g. "24..9") has value '' and badInput
        Object.defineProperty(input, 'validity', { value: { badInput: true }, configurable: true })
        fireEvent.change(input, { target: { value: '' } })
        fireEvent.click(screen.getByRole('button', { name: /save|update/i }))

        expect(await screen.findByText(/apr must be a number between 0 and 100/i)).toBeInTheDocument()
        expect(axios.put).not.toHaveBeenCalled()
        expect(onAccountUpdated).not.toHaveBeenCalled()
    })

    it('pre-populates the APR in edit mode', () => {
        render(<MemoryRouter><AddAccountForm
            onAccountAdded={mockOnAccountAdded}
            editingAccount={{
                id: 'acc-1', name: 'Amex', account_type: 'credit_card', currency: 'GBP',
                current_balance: '0.00', institution: null, note: null, interest_rate: '24.90',
            }}
        /></MemoryRouter>)

        expect(screen.getByLabelText(/apr/i)).toHaveValue(24.9)
    })
})
