// components/AddTransactionForm.test.tsx
//
// Purpose: Tests for AddTransactionForm — the expense/income/refund form.
//
// Test strategy:
//   Verify: form renders with correct defaults, account and category dropdowns
//   are populated from the API, the parent_transaction_id field is conditional
//   on type=refund, the correct POST is made on submit, the callback fires on
//   success, and an error message appears on failure.

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { vi } from 'vitest'
import axios from 'axios'
import AddTransactionForm from './AddTransactionForm'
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
    name: 'Groceries',
    parent_category_id: null,
    ...overrides,
})

describe('AddTransactionForm', () => {
    const mockOnTransactionAdded = vi.fn()

    beforeEach(() => {
        localStorage.setItem('access_token', 'fake-token')
        mockOnTransactionAdded.mockClear()
        // Default: resolve with empty arrays so every test that doesn't care
        // about dropdowns doesn't need to set up these mocks.
        vi.mocked(axios.get).mockResolvedValue({ data: [] })
    })

    afterEach(() => {
        localStorage.clear()
        vi.clearAllMocks()
    })

    // =========================================================================
    // Rendering
    // =========================================================================

    it('renders all form fields with correct defaults', () => {
        render(<MemoryRouter><AddTransactionForm onTransactionAdded={mockOnTransactionAdded} /></MemoryRouter>)

        // Selects and inputs exist
        expect(screen.getByLabelText(/^account$/i)).toBeInTheDocument()
        expect(screen.getByLabelText(/^category$/i)).toBeInTheDocument()
        expect(screen.getByLabelText(/type/i)).toBeInTheDocument()
        expect(screen.getByLabelText(/date/i)).toBeInTheDocument()
        expect(screen.getByLabelText(/payee/i)).toBeInTheDocument()
        expect(screen.getByLabelText(/amount/i)).toBeInTheDocument()
        expect(screen.getByLabelText(/^currency$/i)).toBeInTheDocument()
        expect(screen.getByLabelText(/status/i)).toBeInTheDocument()
        expect(screen.getByLabelText(/note/i)).toBeInTheDocument()

        // Defaults
        expect(screen.getByLabelText(/^currency$/i)).toHaveValue('GBP')
        expect(screen.getByLabelText(/type/i)).toHaveValue('expense')
        expect(screen.getByLabelText(/status/i)).toHaveValue('cleared')

        // Submit button
        expect(screen.getByRole('button', { name: /save transaction/i })).toBeInTheDocument()
    })

    it('renders three transaction type options — expense, income, refund (not transfer)', () => {
        render(<MemoryRouter><AddTransactionForm onTransactionAdded={mockOnTransactionAdded} /></MemoryRouter>)

        const select = screen.getByLabelText(/type/i)
        const options = Array.from((select as HTMLSelectElement).options).map(o => o.value)

        expect(options).toContain('expense')
        expect(options).toContain('income')
        expect(options).toContain('refund')
        expect(options).not.toContain('transfer') // transfers use AddTransferForm
    })

    it('populates account and category dropdowns from the API', async () => {
        vi.mocked(axios.get)
            .mockResolvedValueOnce({ data: [makeAccount({ name: 'Nationwide' })] })
            .mockResolvedValueOnce({ data: [makeCategory({ name: 'Groceries' })] })

        render(<MemoryRouter><AddTransactionForm onTransactionAdded={mockOnTransactionAdded} /></MemoryRouter>)

        // Account dropdown still uses native select
        expect(await screen.findByRole('option', { name: 'Nationwide' })).toBeInTheDocument()
        // Category uses combobox — open it and check the option is available
        await userEvent.click(screen.getByRole('button', { name: /open category options/i }))
        expect(screen.getByRole('option', { name: /groceries/i })).toBeInTheDocument()
    })

    // =========================================================================
    // Currency sync — regression: currency was hard-coded to 'GBP' regardless
    // of which account was selected, so creating a transaction on a non-GBP
    // account (e.g. a EUR Santander account) silently mis-tagged its currency.
    // =========================================================================

    it('syncs currency to the auto-selected account\'s currency in create mode', async () => {
        vi.mocked(axios.get)
            .mockResolvedValueOnce({ data: [makeAccount({ currency: 'EUR' })] })
            .mockResolvedValueOnce({ data: [makeCategory()] })

        render(<MemoryRouter><AddTransactionForm onTransactionAdded={mockOnTransactionAdded} /></MemoryRouter>)

        await screen.findByRole('option', { name: 'Current Account' })
        await waitFor(() => {
            expect(screen.getByLabelText(/^currency$/i)).toHaveValue('EUR')
        })
    })

    it('syncs currency to the pre-selected account when defaultAccountId is provided', async () => {
        vi.mocked(axios.get)
            .mockResolvedValueOnce({
                data: [
                    makeAccount({ id: 'acc-001', name: 'Current Account', currency: 'GBP' }),
                    makeAccount({ id: 'acc-002', name: 'Santander', currency: 'EUR' }),
                ],
            })
            .mockResolvedValueOnce({ data: [makeCategory()] })

        render(
            <MemoryRouter>
                <AddTransactionForm onTransactionAdded={mockOnTransactionAdded} defaultAccountId="acc-002" />
            </MemoryRouter>
        )

        await screen.findByRole('option', { name: 'Santander' })
        await waitFor(() => {
            expect(screen.getByLabelText(/^currency$/i)).toHaveValue('EUR')
        })
    })

    it('updates currency when the user manually switches accounts', async () => {
        vi.mocked(axios.get)
            .mockResolvedValueOnce({
                data: [
                    makeAccount({ id: 'acc-001', name: 'Current Account', currency: 'GBP' }),
                    makeAccount({ id: 'acc-002', name: 'Santander', currency: 'EUR' }),
                ],
            })
            .mockResolvedValueOnce({ data: [makeCategory()] })

        render(<MemoryRouter><AddTransactionForm onTransactionAdded={mockOnTransactionAdded} /></MemoryRouter>)

        await screen.findByRole('option', { name: 'Santander' })
        expect(screen.getByLabelText(/^currency$/i)).toHaveValue('GBP')

        await userEvent.selectOptions(screen.getByLabelText(/^account$/i), 'acc-002')

        expect(screen.getByLabelText(/^currency$/i)).toHaveValue('EUR')
    })

    it('does not override an explicit defaultValues.currency (e.g. "Add now" from a schedule)', async () => {
        vi.mocked(axios.get)
            .mockResolvedValueOnce({ data: [makeAccount({ currency: 'GBP' })] })
            .mockResolvedValueOnce({ data: [makeCategory()] })

        render(
            <MemoryRouter>
                <AddTransactionForm
                    onTransactionAdded={mockOnTransactionAdded}
                    defaultValues={{ currency: 'USD' }}
                />
            </MemoryRouter>
        )

        await screen.findByRole('option', { name: 'Current Account' })
        expect(screen.getByLabelText(/^currency$/i)).toHaveValue('USD')
    })

    // =========================================================================
    // Refund — conditional field
    // =========================================================================

    it('does not show the original transaction ID field for expense type', () => {
        render(<MemoryRouter><AddTransactionForm onTransactionAdded={mockOnTransactionAdded} /></MemoryRouter>)

        // expense is the default — the refund-specific field should not appear
        expect(screen.queryByLabelText(/original transaction/i)).not.toBeInTheDocument()
    })

    it('shows the original transaction ID field when type is refund', async () => {
        render(<MemoryRouter><AddTransactionForm onTransactionAdded={mockOnTransactionAdded} /></MemoryRouter>)

        await userEvent.selectOptions(screen.getByLabelText(/type/i), 'refund')

        expect(screen.getByLabelText(/original transaction/i)).toBeInTheDocument()
    })

    it('hides the original transaction ID field again when type switches away from refund', async () => {
        render(<MemoryRouter><AddTransactionForm onTransactionAdded={mockOnTransactionAdded} /></MemoryRouter>)

        await userEvent.selectOptions(screen.getByLabelText(/type/i), 'refund')
        await userEvent.selectOptions(screen.getByLabelText(/type/i), 'income')

        expect(screen.queryByLabelText(/original transaction/i)).not.toBeInTheDocument()
    })

    // =========================================================================
    // Submission
    // =========================================================================

    it('submits to the correct endpoint with the Authorization header', async () => {
        vi.mocked(axios.get)
            .mockResolvedValueOnce({ data: [makeAccount()] })
            .mockResolvedValueOnce({ data: [makeCategory()] })
        vi.mocked(axios.post).mockResolvedValueOnce({ data: {} })

        render(<MemoryRouter><AddTransactionForm onTransactionAdded={mockOnTransactionAdded} /></MemoryRouter>)

        // Wait for dropdowns so account_id is set
        await screen.findByRole('option', { name: 'Current Account' })

        // Select a category via the combobox
        await userEvent.click(screen.getByRole('button', { name: /open category options/i }))
        await userEvent.click(screen.getByRole('option', { name: /groceries/i }))

        await userEvent.type(screen.getByLabelText(/amount/i), '25.00')
        await userEvent.click(screen.getByRole('button', { name: /save transaction/i }))

        await waitFor(() => {
            expect(vi.mocked(axios.post)).toHaveBeenCalledWith(
                `${getApiBaseUrl()}/api/v1/transactions`,
                expect.objectContaining({
                    account_id: 'acc-001',
                    category_id: 'cat-001',
                    transaction_type: 'expense',
                    status: 'cleared',
                    currency: 'GBP',
                }),
                expect.objectContaining({
                    headers: { Authorization: 'Bearer fake-token' },
                })
            )
        })
    })

    it('calls onTransactionAdded after a successful submission', async () => {
        vi.mocked(axios.get)
            .mockResolvedValueOnce({ data: [makeAccount()] })
            .mockResolvedValueOnce({ data: [makeCategory()] })
        vi.mocked(axios.post).mockResolvedValueOnce({ data: {} })

        render(<MemoryRouter><AddTransactionForm onTransactionAdded={mockOnTransactionAdded} /></MemoryRouter>)

        await screen.findByRole('option', { name: 'Current Account' })
        await userEvent.type(screen.getByLabelText(/amount/i), '10')
        await userEvent.click(screen.getByRole('button', { name: /save transaction/i }))

        await waitFor(() => expect(mockOnTransactionAdded).toHaveBeenCalledTimes(1))
    })

    it('shows an error message when the submission fails', async () => {
        vi.mocked(axios.get)
            .mockResolvedValueOnce({ data: [makeAccount()] })
            .mockResolvedValueOnce({ data: [makeCategory()] })
        vi.mocked(axios.post).mockRejectedValueOnce(new Error('Server error'))

        render(<MemoryRouter><AddTransactionForm onTransactionAdded={mockOnTransactionAdded} /></MemoryRouter>)

        await screen.findByRole('option', { name: 'Current Account' })
        await userEvent.type(screen.getByLabelText(/amount/i), '10')
        await userEvent.click(screen.getByRole('button', { name: /save transaction/i }))

        expect(await screen.findByText(/could not create transaction/i)).toBeInTheDocument()
        expect(mockOnTransactionAdded).not.toHaveBeenCalled()
    })

    // =========================================================================
    // Edit mode
    // =========================================================================

    const editingTransaction = {
        id: 'tx-edit-001',
        account_id: 'acc-001',
        category_id: 'cat-001',
        transaction_type: 'income',
        date: '2026-03-15',
        payee: 'Employer',
        amount: '2500.00',
        currency: 'EUR',
        status: 'cleared',
        note: 'March salary',
        parent_transaction_id: null,
    }

    it('pre-populates all fields in edit mode', async () => {
        vi.mocked(axios.get)
            .mockResolvedValueOnce({ data: [makeAccount()] })
            .mockResolvedValueOnce({ data: [makeCategory()] })

        render(
            <MemoryRouter>
                <AddTransactionForm
                    onTransactionAdded={mockOnTransactionAdded}
                    editingTransaction={editingTransaction}
                />
            </MemoryRouter>
        )

        // Wait for dropdowns to populate
        await screen.findByRole('option', { name: 'Current Account' })

        expect(screen.getByLabelText(/type/i)).toHaveValue('income')
        expect(screen.getByLabelText(/date/i)).toHaveValue('2026-03-15')
        expect(screen.getByLabelText(/payee/i)).toHaveValue('Employer')
        expect(screen.getByLabelText(/amount/i)).toHaveValue(2500)
        expect(screen.getByLabelText(/^currency$/i)).toHaveValue('EUR')
        expect(screen.getByLabelText(/status/i)).toHaveValue('cleared')
        expect(screen.getByLabelText(/note/i)).toHaveValue('March salary')
    })

    it('shows Edit Transaction heading and Update Transaction button in edit mode', () => {
        render(
            <MemoryRouter>
                <AddTransactionForm
                    onTransactionAdded={mockOnTransactionAdded}
                    editingTransaction={editingTransaction}
                />
            </MemoryRouter>
        )

        expect(screen.getByText('Edit Transaction')).toBeInTheDocument()
        expect(screen.getByRole('button', { name: /update transaction/i })).toBeInTheDocument()
    })

    it('submits PUT to the correct endpoint in edit mode', async () => {
        vi.mocked(axios.get)
            .mockResolvedValueOnce({ data: [makeAccount()] })
            .mockResolvedValueOnce({ data: [makeCategory()] })
        vi.mocked(axios.put).mockResolvedValueOnce({ data: {} })
        const mockOnUpdated = vi.fn()

        render(
            <MemoryRouter>
                <AddTransactionForm
                    onTransactionAdded={mockOnTransactionAdded}
                    editingTransaction={editingTransaction}
                    onTransactionUpdated={mockOnUpdated}
                />
            </MemoryRouter>
        )

        await screen.findByRole('option', { name: 'Current Account' })
        await userEvent.click(screen.getByRole('button', { name: /update transaction/i }))

        await waitFor(() => {
            expect(vi.mocked(axios.put)).toHaveBeenCalledWith(
                `${getApiBaseUrl()}/api/v1/transactions/tx-edit-001`,
                expect.objectContaining({
                    transaction_type: 'income',
                    status: 'cleared',
                    currency: 'EUR',
                }),
                expect.objectContaining({
                    headers: { Authorization: 'Bearer fake-token' },
                })
            )
        })

        expect(mockOnUpdated).toHaveBeenCalledTimes(1)
        // The create callback should NOT have fired
        expect(mockOnTransactionAdded).not.toHaveBeenCalled()
    })

    // =========================================================================
    // Convert to transfer
    // =========================================================================

    it('shows a "convert to transfer" prompt in edit mode for expense/income', () => {
        render(
            <MemoryRouter>
                <AddTransactionForm
                    onTransactionAdded={mockOnTransactionAdded}
                    editingTransaction={editingTransaction}
                />
            </MemoryRouter>
        )
        expect(screen.getByText(/actually a transfer/i)).toBeInTheDocument()
    })

    it('does not show the convert-to-transfer prompt in create mode', () => {
        render(<MemoryRouter><AddTransactionForm onTransactionAdded={mockOnTransactionAdded} /></MemoryRouter>)
        expect(screen.queryByText(/actually a transfer/i)).not.toBeInTheDocument()
    })

    it('does not show the convert-to-transfer prompt for split transactions', () => {
        render(
            <MemoryRouter>
                <AddTransactionForm
                    onTransactionAdded={mockOnTransactionAdded}
                    editingTransaction={{ ...editingTransaction, is_split: true }}
                />
            </MemoryRouter>
        )
        expect(screen.queryByText(/actually a transfer/i)).not.toBeInTheDocument()
    })

    it('excludes the transaction\'s own account from the "other account" dropdown', async () => {
        vi.mocked(axios.get)
            .mockResolvedValueOnce({ data: [makeAccount(), makeAccount({ id: 'acc-002', name: 'Savings' })] })
            .mockResolvedValueOnce({ data: [makeCategory()] })

        render(
            <MemoryRouter>
                <AddTransactionForm
                    onTransactionAdded={mockOnTransactionAdded}
                    editingTransaction={editingTransaction}
                />
            </MemoryRouter>
        )

        await userEvent.click(screen.getByText(/actually a transfer/i))
        const select = screen.getByLabelText(/other account for transfer/i)
        expect(within(select).queryByText('Current Account')).not.toBeInTheDocument()
        expect(within(select).getByText('Savings')).toBeInTheDocument()
    })

    it('lets the user pick another account and convert the transaction to a transfer', async () => {
        vi.mocked(axios.get)
            .mockResolvedValueOnce({ data: [makeAccount(), makeAccount({ id: 'acc-002', name: 'Savings' })] })
            .mockResolvedValueOnce({ data: [makeCategory()] })
        vi.mocked(axios.post).mockResolvedValueOnce({ data: [] })
        const mockOnUpdated = vi.fn()

        render(
            <MemoryRouter>
                <AddTransactionForm
                    onTransactionAdded={mockOnTransactionAdded}
                    editingTransaction={editingTransaction}
                    onTransactionUpdated={mockOnUpdated}
                />
            </MemoryRouter>
        )

        await userEvent.click(screen.getByText(/actually a transfer/i))
        await userEvent.selectOptions(screen.getByLabelText(/other account for transfer/i), 'acc-002')
        await userEvent.click(screen.getByRole('button', { name: /convert to transfer/i }))

        await waitFor(() => {
            expect(vi.mocked(axios.post)).toHaveBeenCalledWith(
                `${getApiBaseUrl()}/api/v1/transactions/tx-edit-001/convert-to-transfer`,
                { other_account_id: 'acc-002' },
                expect.objectContaining({ headers: { Authorization: 'Bearer fake-token' } })
            )
        })
        expect(mockOnUpdated).toHaveBeenCalledTimes(1)
        expect(mockOnTransactionAdded).not.toHaveBeenCalled()
    })

    it('shows an error and does not call onTransactionUpdated when the convert request fails', async () => {
        vi.mocked(axios.get)
            .mockResolvedValueOnce({ data: [makeAccount(), makeAccount({ id: 'acc-002', name: 'Savings' })] })
            .mockResolvedValueOnce({ data: [makeCategory()] })
        vi.mocked(axios.post).mockRejectedValueOnce(new Error('network error'))
        const mockOnUpdated = vi.fn()

        render(
            <MemoryRouter>
                <AddTransactionForm
                    onTransactionAdded={mockOnTransactionAdded}
                    editingTransaction={editingTransaction}
                    onTransactionUpdated={mockOnUpdated}
                />
            </MemoryRouter>
        )

        await userEvent.click(screen.getByText(/actually a transfer/i))
        await userEvent.selectOptions(screen.getByLabelText(/other account for transfer/i), 'acc-002')
        await userEvent.click(screen.getByRole('button', { name: /convert to transfer/i }))

        expect(await screen.findByText(/could not convert/i)).toBeInTheDocument()
        expect(mockOnUpdated).not.toHaveBeenCalled()
    })

    // Match an existing transaction: when the other side was imported too,
    // the form offers it, so converting pairs the two rows instead of creating a third.

    const candidate = (overrides = {}) => ({
        ...editingTransaction,
        id: 'tx-other-001',
        account_id: 'acc-002',
        transaction_type: 'expense',
        date: '2026-03-16',
        payee: 'To savings',
        ...overrides,
    })

    // Accounts and categories for the form; `candidates` for the transfer-candidates lookup.
    const mockGets = (candidates: unknown[]) => {
        vi.mocked(axios.get).mockImplementation(async (url: string) => {
            if (url.includes('/transfer-candidates')) return { data: candidates }
            if (url.endsWith('/accounts')) {
                return { data: [makeAccount(), makeAccount({ id: 'acc-002', name: 'Savings' })] }
            }
            if (url.endsWith('/categories')) return { data: [makeCategory()] }
            return { data: [] }
        })
    }

    const openConvertAndPick = async () => {
        await userEvent.click(screen.getByText(/actually a transfer/i))
        await userEvent.selectOptions(await screen.findByLabelText(/other account for transfer/i), 'acc-002')
    }

    const renderEditing = (onUpdated = vi.fn()) => render(
        <MemoryRouter>
            <AddTransactionForm
                onTransactionAdded={mockOnTransactionAdded}
                editingTransaction={editingTransaction}
                onTransactionUpdated={onUpdated}
            />
        </MemoryRouter>
    )

    it('looks for the other side on the chosen account and pairs with it by default', async () => {
        mockGets([candidate(), candidate({ id: 'tx-other-002', date: '2026-03-12', payee: 'Older' })])
        vi.mocked(axios.post).mockResolvedValueOnce({ data: [] })
        const onUpdated = vi.fn()
        renderEditing(onUpdated)

        await openConvertAndPick()

        expect(vi.mocked(axios.get)).toHaveBeenCalledWith(
            `${getApiBaseUrl()}/api/v1/transactions/tx-edit-001/transfer-candidates?other_account_id=acc-002`,
            expect.objectContaining({ headers: { Authorization: 'Bearer fake-token' } })
        )
        const closest = await screen.findByRole('radio', { name: /2026-03-16.*To savings.*2,500\.00/ })
        expect(closest).toBeChecked()
        expect(screen.getByRole('radio', { name: /Older/ })).not.toBeChecked()

        await userEvent.click(screen.getByRole('button', { name: /convert to transfer/i }))

        await waitFor(() => {
            expect(vi.mocked(axios.post)).toHaveBeenCalledWith(
                `${getApiBaseUrl()}/api/v1/transactions/tx-edit-001/convert-to-transfer`,
                { other_account_id: 'acc-002', other_transaction_id: 'tx-other-001' },
                expect.anything()
            )
        })
        expect(onUpdated).toHaveBeenCalledTimes(1)
    })

    it('can pair with a different match', async () => {
        mockGets([candidate(), candidate({ id: 'tx-other-002', payee: 'Older' })])
        vi.mocked(axios.post).mockResolvedValueOnce({ data: [] })
        renderEditing()

        await openConvertAndPick()
        await userEvent.click(await screen.findByRole('radio', { name: /Older/ }))
        await userEvent.click(screen.getByRole('button', { name: /convert to transfer/i }))

        await waitFor(() => {
            expect(vi.mocked(axios.post)).toHaveBeenCalledWith(
                expect.any(String),
                { other_account_id: 'acc-002', other_transaction_id: 'tx-other-002' },
                expect.anything()
            )
        })
    })

    it('can still create the other side when none of the matches is right', async () => {
        mockGets([candidate()])
        vi.mocked(axios.post).mockResolvedValueOnce({ data: [] })
        renderEditing()

        await openConvertAndPick()
        await userEvent.click(await screen.findByRole('radio', { name: /none of these/i }))
        await userEvent.click(screen.getByRole('button', { name: /convert to transfer/i }))

        await waitFor(() => {
            expect(vi.mocked(axios.post)).toHaveBeenCalledWith(
                expect.any(String),
                { other_account_id: 'acc-002' },
                expect.anything()
            )
        })
    })

    it('says the other side will be created when nothing matches', async () => {
        mockGets([])
        renderEditing()

        await openConvertAndPick()

        expect(await screen.findByText(/no matching transaction on Savings/i)).toBeInTheDocument()
        expect(screen.queryByRole('radio')).not.toBeInTheDocument()
    })

    it('looks again after Cancel, so a reopened form never offers a stale match', async () => {
        mockGets([candidate()])
        renderEditing()

        await openConvertAndPick()
        await screen.findByRole('radio', { name: /To savings/ })
        await userEvent.click(screen.getByRole('button', { name: /cancel/i }))
        await userEvent.click(screen.getByText(/actually a transfer/i))

        expect(screen.getByLabelText(/other account for transfer/i)).toHaveValue('')
        expect(screen.queryByRole('radio')).not.toBeInTheDocument()

        mockGets([])
        await userEvent.selectOptions(screen.getByLabelText(/other account for transfer/i), 'acc-002')
        expect(await screen.findByText(/no matching transaction on Savings/i)).toBeInTheDocument()
    })

    it('warns when it could not look for a match', async () => {
        mockGets([])
        vi.mocked(axios.get).mockImplementation(async (url: string) => {
            if (url.includes('/transfer-candidates')) throw new Error('network error')
            if (url.endsWith('/accounts')) {
                return { data: [makeAccount(), makeAccount({ id: 'acc-002', name: 'Savings' })] }
            }
            return { data: [] }
        })
        renderEditing()

        await openConvertAndPick()

        expect(await screen.findByText(/couldn't check savings/i)).toBeInTheDocument()
    })

    it('pre-selects the account when defaultAccountId is provided', async () => {
        vi.mocked(axios.get)
            .mockResolvedValueOnce({
                data: [
                    makeAccount({ id: 'acc-001', name: 'Current Account' }),
                    makeAccount({ id: 'acc-002', name: 'Savings' }),
                ],
            })
            .mockResolvedValueOnce({ data: [makeCategory()] })

        render(
            <MemoryRouter>
                <AddTransactionForm
                    onTransactionAdded={mockOnTransactionAdded}
                    defaultAccountId="acc-002"
                />
            </MemoryRouter>
        )

        // Wait for accounts to load
        await screen.findByRole('option', { name: 'Savings' })

        // The account dropdown should be pre-selected to acc-002, NOT
        // overwritten by the useEffect fallback to the first account.
        const accountSelect = screen.getByLabelText(/account/i) as HTMLSelectElement
        expect(accountSelect.value).toBe('acc-002')
    })

    // =========================================================================
    // Split transactions
    // =========================================================================

    it('split toggle shows/hides the splits section', async () => {
        vi.mocked(axios.get)
            .mockResolvedValueOnce({ data: [makeAccount()] })
            .mockResolvedValueOnce({ data: [makeCategory()] })

        render(<MemoryRouter><AddTransactionForm onTransactionAdded={mockOnTransactionAdded} /></MemoryRouter>)
        await screen.findByRole('option', { name: 'Current Account' })

        // Split section not visible initially
        expect(screen.queryByText(/allocated:/i)).not.toBeInTheDocument()

        // Toggle on
        await userEvent.click(screen.getByRole('button', { name: /split transaction/i }))
        expect(screen.getByText(/allocated:/i)).toBeInTheDocument()
        // Category dropdown should be hidden in split mode
        expect(screen.queryByLabelText(/^category$/i)).not.toBeInTheDocument()

        // Toggle off — button text changes to "Cancel split" when active
        await userEvent.click(screen.getByText(/cancel split/i))
        expect(screen.queryByText(/allocated:/i)).not.toBeInTheDocument()
    })

    it('allocated total updates as split amounts change', async () => {
        vi.mocked(axios.get)
            .mockResolvedValueOnce({ data: [makeAccount()] })
            .mockResolvedValueOnce({ data: [makeCategory()] })

        render(<MemoryRouter><AddTransactionForm onTransactionAdded={mockOnTransactionAdded} /></MemoryRouter>)
        await screen.findByRole('option', { name: 'Current Account' })

        // Set total amount first
        await userEvent.type(screen.getByLabelText(/amount/i), '100')

        // Enable split mode
        await userEvent.click(screen.getByRole('button', { name: /split transaction/i }))

        // Type amount in first split
        const splitAmount = screen.getByLabelText(/split 1 amount/i)
        await userEvent.type(splitAmount, '60')

        // Allocated should show 60.00
        expect(screen.getByText('60.00')).toBeInTheDocument()
    })
})
