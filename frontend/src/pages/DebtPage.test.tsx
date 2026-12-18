// pages/DebtPage.test.tsx

import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { vi } from 'vitest'
import axios from 'axios'
import DebtPage from './DebtPage'

vi.mock('axios')

const makePromotion = (overrides = {}) => ({
    id: 'promo-001',
    name: 'Balance transfer',
    promotion_type: 'balance_transfer',
    interest_rate: '0.00',
    remaining_balance: '1200.00',
    end_date: '2027-03-03',
    days_remaining: 85,
    urgency: 'ok',
    ...overrides,
})

const makeAccount = (overrides = {}) => ({
    account_id: 'acc-001',
    name: 'Amex',
    account_type: 'credit_card',
    institution: 'American Express',
    currency: 'GBP',
    amount_owed: '2500.00',
    interest_rate: '24.90',
    note: null,
    promotions: [],
    ...overrides,
})

const debts = (accounts: object[], totals: object[] = []) => ({ data: { accounts, totals } })

function renderPage() {
    return render(<MemoryRouter><DebtPage /></MemoryRouter>)
}

describe('DebtPage', () => {
    beforeEach(() => {
        localStorage.setItem('access_token', 'fake-token')
    })

    afterEach(() => {
        localStorage.clear()
        vi.clearAllMocks()
    })

    it('shows a loading indicator while the fetch is in progress', () => {
        vi.mocked(axios.get).mockReturnValueOnce(new Promise<never>(() => {}))
        renderPage()
        expect(screen.getByText(/loading/i)).toBeInTheDocument()
    })

    it('fetches the debts endpoint with the auth header', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce(debts([]))
        renderPage()
        await screen.findByText(/no credit cards or loans/i)
        expect(axios.get).toHaveBeenCalledWith(
            expect.stringContaining('/api/v1/debts'),
            { headers: { Authorization: 'Bearer fake-token' } },
        )
    })

    it('shows an error when the fetch fails', async () => {
        vi.mocked(axios.get).mockRejectedValueOnce(new Error('boom'))
        renderPage()
        expect(await screen.findByText(/could not load your debts/i)).toBeInTheDocument()
    })

    it('shows an empty state when there are no credit cards or loans', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce(debts([]))
        renderPage()
        expect(await screen.findByText(/no credit cards or loans/i)).toBeInTheDocument()
    })

    it('shows the total owed per currency, never added together', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce(debts(
            [makeAccount()],
            [{ currency: 'EUR', amount_owed: '40.00' }, { currency: 'GBP', amount_owed: '1350.50' }],
        ))
        renderPage()
        const totals = await screen.findByRole('region', { name: /total owed/i })
        expect(within(totals).getByText('€40.00')).toBeInTheDocument()
        expect(within(totals).getByText('£1,350.50')).toBeInTheDocument()
    })

    it('groups accounts under Credit cards and Loans', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce(debts([
            makeAccount(),
            makeAccount({ account_id: 'acc-002', name: 'Car loan', account_type: 'loan' }),
        ]))
        renderPage()
        const cards = await screen.findByRole('region', { name: 'Credit cards' })
        const loans = screen.getByRole('region', { name: 'Loans' })
        expect(within(cards).getByText('Amex')).toBeInTheDocument()
        expect(within(loans).getByText('Car loan')).toBeInTheDocument()
    })

    it('leaves out a section with no accounts', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce(debts([makeAccount()]))
        renderPage()
        await screen.findByText('Amex')
        expect(screen.queryByRole('region', { name: 'Loans' })).not.toBeInTheDocument()
    })

    it('shows each account with its institution and amount owed', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce(debts([makeAccount()]))
        renderPage()
        expect(await screen.findByText('Amex')).toBeInTheDocument()
        expect(screen.getByText('American Express')).toBeInTheDocument()
        expect(screen.getByText('£2,500.00')).toBeInTheDocument()
    })

    it('links the account name to its transactions', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce(debts([makeAccount()]))
        renderPage()
        const link = await screen.findByRole('link', { name: 'Amex' })
        expect(link).toHaveAttribute('href', '/transactions?account_id=acc-001')
    })

    it('marks an account that is in credit rather than owing', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce(debts([makeAccount({ amount_owed: '-20.00' })]))
        renderPage()
        expect(await screen.findByText('£20.00 in credit')).toBeInTheDocument()
    })

    it('shows the APR in its input', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce(debts([makeAccount()]))
        renderPage()
        expect(await screen.findByLabelText('APR % for Amex')).toHaveValue(24.9)
    })

    it('shows the linked promotions with rate, end date, amount left and days', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce(debts([
            makeAccount({ promotions: [makePromotion()] }),
        ]))
        renderPage()
        const promo = await screen.findByRole('listitem', { name: /balance transfer/i })
        expect(within(promo).getByText(/0% until 3 Mar 2027/)).toBeInTheDocument()
        expect(within(promo).getByText(/£1,200.00 left/)).toBeInTheDocument()
        expect(within(promo).getByText(/85 days/)).toBeInTheDocument()
    })

    it('says when a promotion has ended', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce(debts([
            makeAccount({ promotions: [makePromotion({ urgency: 'expired', days_remaining: -4 })] }),
        ]))
        renderPage()
        const promo = await screen.findByRole('listitem', { name: /balance transfer/i })
        expect(within(promo).getByText(/ended/i)).toBeInTheDocument()
    })

    it('saves a changed note when the field loses focus', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce(debts([makeAccount()]))
        vi.mocked(axios.put).mockResolvedValueOnce({ data: {} })
        const user = userEvent.setup()
        renderPage()

        const note = await screen.findByLabelText('Notes for Amex')
        await user.type(note, 'Pay off first')
        await user.tab()

        expect(axios.put).toHaveBeenCalledWith(
            expect.stringContaining('/api/v1/accounts/acc-001'),
            { note: 'Pay off first' },
            { headers: { Authorization: 'Bearer fake-token' } },
        )
        expect(await screen.findByText('Saved')).toBeInTheDocument()
    })

    it('clears a note to null when emptied', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce(debts([makeAccount({ note: 'old' })]))
        vi.mocked(axios.put).mockResolvedValueOnce({ data: {} })
        const user = userEvent.setup()
        renderPage()

        await user.clear(await screen.findByLabelText('Notes for Amex'))
        await user.tab()

        expect(axios.put).toHaveBeenCalledWith(
            expect.anything(), { note: null }, expect.anything(),
        )
    })

    it('does not save a note that has not changed', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce(debts([makeAccount({ note: 'same' })]))
        const user = userEvent.setup()
        renderPage()

        await user.click(await screen.findByLabelText('Notes for Amex'))
        await user.tab()

        expect(axios.put).not.toHaveBeenCalled()
    })

    it('saves a changed APR when the field loses focus', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce(debts([makeAccount({ interest_rate: null })]))
        vi.mocked(axios.put).mockResolvedValueOnce({ data: {} })
        const user = userEvent.setup()
        renderPage()

        await user.type(await screen.findByLabelText('APR % for Amex'), '19.99')
        await user.tab()

        expect(axios.put).toHaveBeenCalledWith(
            expect.stringContaining('/api/v1/accounts/acc-001'),
            { interest_rate: '19.99' },
            expect.anything(),
        )
    })

    it('clears the APR to null when emptied', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce(debts([makeAccount()]))
        vi.mocked(axios.put).mockResolvedValueOnce({ data: {} })
        const user = userEvent.setup()
        renderPage()

        await user.clear(await screen.findByLabelText('APR % for Amex'))
        await user.tab()

        expect(axios.put).toHaveBeenCalledWith(
            expect.anything(), { interest_rate: null }, expect.anything(),
        )
    })

    it('a half-typed APR (browser reports it as empty) reverts instead of clearing the saved one', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce(debts([makeAccount()]))
        renderPage()

        const input = await screen.findByLabelText('APR % for Amex')
        // A number input holding text it can't parse (e.g. "24..9") has value '' and badInput
        Object.defineProperty(input, 'validity', { value: { badInput: true }, configurable: true })
        fireEvent.change(input, { target: { value: '' } })
        fireEvent.blur(input)

        expect(axios.put).not.toHaveBeenCalled()
        expect(input).toHaveValue(24.9)
        expect(screen.getByText(/between 0 and 100/i)).toBeInTheDocument()
    })

    it('rejects an APR outside 0–100 without saving', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce(debts([makeAccount({ interest_rate: null })]))
        const user = userEvent.setup()
        renderPage()

        await user.type(await screen.findByLabelText('APR % for Amex'), '150')
        await user.tab()

        expect(axios.put).not.toHaveBeenCalled()
        expect(screen.getByText(/between 0 and 100/i)).toBeInTheDocument()
    })

    it('shows an error when saving fails', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce(debts([makeAccount()]))
        vi.mocked(axios.put).mockRejectedValueOnce(new Error('boom'))
        const user = userEvent.setup()
        renderPage()

        await user.type(await screen.findByLabelText('Notes for Amex'), 'x')
        await user.tab()

        expect(await screen.findByText(/couldn't save/i)).toBeInTheDocument()
    })
})
