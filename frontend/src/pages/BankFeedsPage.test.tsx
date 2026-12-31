// pages/BankFeedsPage.test.tsx

import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom'
import { vi } from 'vitest'
import axios from 'axios'
import BankFeedsPage from './BankFeedsPage'
import BankFeedSyncProvider from '../components/BankFeedSyncProvider'
import { wait } from '../lib/wait'

vi.mock('axios')
// Sync all paces BankSync with real delays; tests only check they're asked for.
vi.mock('../lib/wait', () => ({ wait: vi.fn(() => Promise.resolve()) }))

const makeConnection = (overrides = {}) => ({
    id: 'conn-1',
    provider: 'enable_banking',
    institution_name: 'Monzo',
    institution_country: 'GB',
    status: 'active',
    valid_until: '2027-01-15T00:00:00Z',
    accounts: [{
        id: 'link-1',
        name: 'Current Account',
        currency: 'GBP',
        iban_last4: '5555',
        account_id: null,
        last_synced_at: null,
        last_sync_attempt_at: null,
        last_sync_error: null,
    }],
    ...overrides,
})

const ACCOUNTS = [
    { id: 'acc-gbp', name: 'Monzo Current', currency: 'GBP' },
    { id: 'acc-eur', name: 'Santander', currency: 'EUR' },
]

const INSTITUTIONS = [
    { name: 'Monzo', country: 'GB', logo: null, max_consent_days: 90 },
    { name: 'Virgin Money', country: 'GB', logo: null, max_consent_days: 90 },
]

const ENABLE_BANKING = { name: 'enable_banking', display_name: 'Enable Banking', flow: 'consent' }
const BANKSYNC = { name: 'banksync', display_name: 'BankSync', flow: 'pre_connected' }

function mockGets({
    connections = [makeConnection()] as unknown[],
    institutions = INSTITUTIONS,
    providers = [ENABLE_BANKING] as unknown[],
} = {}) {
    vi.mocked(axios.get).mockImplementation((url: string) => {
        // Fresh objects per call, like a real response: identity must not matter.
        if (url.endsWith('/bank-feeds/providers')) return Promise.resolve({ data: structuredClone(providers) })
        if (url.endsWith('/bank-feeds/connections')) return Promise.resolve({ data: connections })
        if (url.endsWith('/bank-feeds/institutions')) return Promise.resolve({ data: institutions })
        if (url.endsWith('/api/v1/accounts')) return Promise.resolve({ data: ACCOUNTS })
        return Promise.reject(new Error(`unexpected GET ${url}`))
    })
}

const renderPage = () => render(
    <MemoryRouter><BankFeedSyncProvider><BankFeedsPage /></BankFeedSyncProvider></MemoryRouter>,
)

// Bank Feeds plus another page, with the provider above the routes as in App,
// so tests can leave Bank Feeds and come back.
const renderWithNavigation = () => render(
    <MemoryRouter initialEntries={['/bank-feeds']}>
        <BankFeedSyncProvider>
            <Link to="/elsewhere">Leave</Link>
            <Link to="/bank-feeds">Come back</Link>
            <Routes>
                <Route path="/bank-feeds" element={<BankFeedsPage />} />
                <Route path="/elsewhere" element={<p>Another page</p>} />
            </Routes>
        </BankFeedSyncProvider>
    </MemoryRouter>,
)

describe('BankFeedsPage', () => {
    beforeEach(() => {
        localStorage.setItem('access_token', 'fake-token')
    })

    afterEach(() => {
        // Unmount BEFORE clearing mocks. A test can finish (its text is on
        // screen) while React still has an effect queued, e.g. the
        // institutions fetch that runs once providers arrive. Unmounting runs
        // it now; left to RTL's own cleanup (after this hook), it could fire
        // after clearAllMocks and count as a call in the NEXT test (flaky in CI).
        cleanup()
        localStorage.clear()
        vi.clearAllMocks()
        vi.unstubAllGlobals()
    })

    it('shows a loading indicator while fetching', () => {
        vi.mocked(axios.get).mockReturnValue(new Promise<never>(() => {}))
        renderPage()
        expect(screen.getByText(/loading/i)).toBeInTheDocument()
    })

    it('shows an empty state when no banks are connected', async () => {
        mockGets({ connections: [] })
        renderPage()
        expect(await screen.findByText(/no banks connected yet/i)).toBeInTheDocument()
    })

    it('shows a message when no bank feed provider is available', async () => {
        mockGets({ connections: [], providers: [] })
        renderPage()
        expect(await screen.findByText(/not set up on this server/i)).toBeInTheDocument()
        expect(axios.get).not.toHaveBeenCalledWith(
            expect.stringContaining('/bank-feeds/institutions'), expect.anything(),
        )
    })

    it('lists connected banks with their accounts', async () => {
        mockGets()
        renderPage()
        expect(await screen.findByRole('heading', { name: /monzo/i })).toBeInTheDocument()
        expect(screen.getByText('Current Account')).toBeInTheDocument()
        expect(screen.getByText(/•••• 5555/)).toBeInTheDocument()
    })

    it('marks an expired connection', async () => {
        mockGets({ connections: [makeConnection({ status: 'expired' })] })
        renderPage()
        expect(await screen.findByText(/consent expired/i)).toBeInTheDocument()
    })

    // --- Connecting ---

    it('loads banks for the chosen country', async () => {
        mockGets()
        renderPage()
        await screen.findByRole('heading', { name: /monzo/i })
        await userEvent.selectOptions(screen.getByLabelText(/country/i), 'ES')
        expect(axios.get).toHaveBeenCalledWith(
            expect.stringContaining('/api/v1/bank-feeds/institutions'),
            expect.objectContaining({ params: { country: 'ES' } }),
        )
    })

    it('can connect again if the browser stays on the page', async () => {
        // E.g. Sync all was started meanwhile and the user cancelled leaving.
        mockGets()
        const assign = vi.fn()
        vi.stubGlobal('location', { ...window.location, assign })
        vi.mocked(axios.post).mockResolvedValueOnce({
            data: { connection_id: 'conn-2', auth_url: 'https://bank.example/consent' },
        })
        renderPage()
        await screen.findByRole('option', { name: 'Monzo' })
        await userEvent.click(screen.getByRole('button', { name: /^connect$/i }))

        await waitFor(() => expect(assign).toHaveBeenCalled())
        await waitFor(() => expect(screen.getByRole('button', { name: /^connect$/i })).toBeEnabled())
    })

    it('starts a connection and sends the browser to the bank', async () => {
        mockGets()
        const assign = vi.fn()
        vi.stubGlobal('location', { ...window.location, assign })
        vi.mocked(axios.post).mockResolvedValueOnce({
            data: { connection_id: 'conn-2', auth_url: 'https://bank.example/consent' },
        })
        renderPage()
        await screen.findByRole('option', { name: 'Virgin Money' })
        await userEvent.selectOptions(screen.getByLabelText(/^bank$/i), 'Virgin Money')
        await userEvent.click(screen.getByRole('button', { name: /connect/i }))

        expect(axios.post).toHaveBeenCalledWith(
            expect.stringContaining('/api/v1/bank-feeds/connections'),
            { institution: 'Virgin Money', country: 'GB' },
            expect.anything(),
        )
        expect(assign).toHaveBeenCalledWith('https://bank.example/consent')
    })

    // --- Linking ---

    it('offers only Tidal accounts in the same currency', async () => {
        mockGets()
        renderPage()
        const select = await screen.findByLabelText(/link current account to/i)
        expect(within(select).getByRole('option', { name: 'Monzo Current' })).toBeInTheDocument()
        expect(within(select).queryByRole('option', { name: 'Santander' })).not.toBeInTheDocument()
    })

    it('links a bank account to the chosen Tidal account', async () => {
        mockGets()
        vi.mocked(axios.put).mockResolvedValueOnce({
            data: { ...makeConnection().accounts[0], account_id: 'acc-gbp' },
        })
        renderPage()
        await userEvent.selectOptions(await screen.findByLabelText(/link current account to/i), 'acc-gbp')
        expect(axios.put).toHaveBeenCalledWith(
            expect.stringContaining('/api/v1/bank-feeds/links/link-1'),
            { account_id: 'acc-gbp' },
            expect.anything(),
        )
    })

    // --- Syncing ---

    it('disables Sync now until the account is linked', async () => {
        mockGets()
        renderPage()
        expect(await screen.findByRole('button', { name: /sync now/i })).toBeDisabled()
    })

    it('syncs a linked account and reports what was imported', async () => {
        const linked = makeConnection({
            accounts: [{ ...makeConnection().accounts[0], account_id: 'acc-gbp' }],
        })
        mockGets({ connections: [linked] })
        vi.mocked(axios.post).mockResolvedValueOnce({
            data: { created: 3, skipped_duplicates: 2, skipped_rows: [] },
        })
        renderPage()
        await userEvent.click(await screen.findByRole('button', { name: /sync now/i }))

        expect(axios.post).toHaveBeenCalledWith(
            expect.stringContaining('/api/v1/bank-feeds/links/link-1/sync'),
            {},
            expect.anything(),
        )
        expect(await screen.findByText(/3 new, 2 already imported/i)).toBeInTheDocument()
    })

    it('shows an error when sync fails', async () => {
        const linked = makeConnection({
            accounts: [{ ...makeConnection().accounts[0], account_id: 'acc-gbp' }],
        })
        mockGets({ connections: [linked] })
        vi.mocked(axios.post).mockRejectedValueOnce({ response: { status: 502, data: { detail: 'The bank feed provider returned an error.' } } })
        renderPage()
        await userEvent.click(await screen.findByRole('button', { name: /sync now/i }))
        expect(await screen.findByText(/provider returned an error/i)).toBeInTheDocument()
    })

    it('shows why the last sync failed under the account', async () => {
        // e.g. the daily sync ran overnight and the BankSync key had expired.
        const failed = makeConnection({
            accounts: [{
                ...makeConnection().accounts[0],
                account_id: 'acc-gbp',
                last_sync_attempt_at: '2026-11-25T06:00:00Z',
                last_sync_error: "The bank feed provider rejected Tidal's API key.",
            }],
        })
        mockGets({ connections: [failed] })
        renderPage()
        expect(await screen.findByText(/last sync failed: the bank feed provider rejected tidal's api key/i))
            .toBeInTheDocument()
    })

    it('clears the last sync error after a successful sync', async () => {
        const failed = makeConnection({
            accounts: [{
                ...makeConnection().accounts[0],
                account_id: 'acc-gbp',
                last_sync_error: 'The bank feed provider returned an error (HTTP 500).',
            }],
        })
        mockGets({ connections: [failed] })
        vi.mocked(axios.post).mockResolvedValueOnce({
            data: { created: 1, skipped_duplicates: 0, skipped_rows: [] },
        })
        renderPage()
        await userEvent.click(await screen.findByRole('button', { name: /sync now/i }))

        expect(await screen.findByText(/1 new, 0 already imported/i)).toBeInTheDocument()
        expect(screen.queryByText(/last sync failed/i)).not.toBeInTheDocument()
    })

    it('shows only the new error when a manual sync fails again', async () => {
        const failed = makeConnection({
            accounts: [{
                ...makeConnection().accounts[0],
                account_id: 'acc-gbp',
                last_sync_error: 'The bank feed provider returned an error (HTTP 500).',
            }],
        })
        mockGets({ connections: [failed] })
        vi.mocked(axios.post).mockRejectedValueOnce({ response: { status: 502, data: { detail: 'The bank feed provider returned an error. Please try again.' } } })
        renderPage()
        await userEvent.click(await screen.findByRole('button', { name: /sync now/i }))

        expect(await screen.findByText(/please try again/i)).toBeInTheDocument()
        expect(screen.queryByText(/last sync failed/i)).not.toBeInTheDocument()
    })

    it('disables Sync now when the consent has expired', async () => {
        const expired = makeConnection({
            status: 'expired',
            accounts: [{ ...makeConnection().accounts[0], account_id: 'acc-gbp' }],
        })
        mockGets({ connections: [expired] })
        renderPage()
        expect(await screen.findByRole('button', { name: /sync now/i })).toBeDisabled()
    })

    // --- Sync all ---

    describe('Sync all', () => {
        const link = (id: string, overrides = {}) => ({
            ...makeConnection().accounts[0], id, name: `Account ${id}`, account_id: 'acc-gbp', ...overrides,
        })
        const syncUrl = (id: string) => expect.stringContaining(`/api/v1/bank-feeds/links/${id}/sync`)

        it('is not offered when no account is linked', async () => {
            mockGets()
            renderPage()
            await screen.findByRole('heading', { name: /monzo/i })
            expect(screen.queryByRole('button', { name: /sync all/i })).not.toBeInTheDocument()
        })

        it('syncs every linked account on an active connection, skipping the rest', async () => {
            mockGets({
                connections: [
                    makeConnection({ accounts: [link('a'), link('unlinked', { account_id: null }), link('b')] }),
                    makeConnection({ id: 'conn-2', institution_name: 'Old Bank', status: 'expired', accounts: [link('expired')] }),
                ],
            })
            vi.mocked(axios.post)
                .mockResolvedValueOnce({ data: { created: 1, skipped_duplicates: 0, skipped_rows: [] } })
                .mockResolvedValueOnce({ data: { created: 0, skipped_duplicates: 4, skipped_rows: [] } })
            renderPage()
            await userEvent.click(await screen.findByRole('button', { name: /sync all/i }))

            expect(await screen.findByText(/0 new, 4 already imported/i)).toBeInTheDocument()
            expect(screen.getByText(/1 new, 0 already imported/i)).toBeInTheDocument()
            expect(axios.post).toHaveBeenCalledTimes(2)
            expect(axios.post).toHaveBeenNthCalledWith(1, syncUrl('a'), {}, expect.anything())
            expect(axios.post).toHaveBeenNthCalledWith(2, syncUrl('b'), {}, expect.anything())
        })

        it('carries on after one account fails', async () => {
            mockGets({ connections: [makeConnection({ accounts: [link('a'), link('b')] })] })
            vi.mocked(axios.post)
                .mockRejectedValueOnce({ response: { status: 502, data: { detail: 'The bank feed provider returned an error.' } } })
                .mockResolvedValueOnce({ data: { created: 2, skipped_duplicates: 0, skipped_rows: [] } })
            renderPage()
            await userEvent.click(await screen.findByRole('button', { name: /sync all/i }))

            expect(await screen.findByText(/2 new, 0 already imported/i)).toBeInTheDocument()
            expect(screen.getByText(/provider returned an error/i)).toBeInTheDocument()
        })

        it('stops at a rate limit and says which accounts were not synced', async () => {
            mockGets({ connections: [makeConnection({ accounts: [link('a'), link('b'), link('c')] })] })
            vi.mocked(axios.post)
                .mockResolvedValueOnce({ data: { created: 1, skipped_duplicates: 0, skipped_rows: [] } })
                .mockRejectedValueOnce({ response: { status: 429, data: { detail: 'Too many requests. Try again in 60 seconds.' } } })
            renderPage()
            await userEvent.click(await screen.findByRole('button', { name: /sync all/i }))

            expect(await screen.findByText(/too many requests/i)).toBeInTheDocument()
            expect(screen.getByText(/not synced: rate limit reached/i)).toBeInTheDocument()
            expect(axios.post).toHaveBeenCalledTimes(2)
        })

        it('disables syncing, linking, refreshing and removing while running', async () => {
            mockGets({
                connections: [makeConnection({ accounts: [link('a'), link('b')] })],
                providers: [ENABLE_BANKING, BANKSYNC],
            })
            // Once, not mockReturnValue: clearAllMocks keeps implementations, so it would leak.
            vi.mocked(axios.post).mockReturnValueOnce(new Promise<never>(() => {}))
            renderPage()
            await userEvent.click(await screen.findByRole('button', { name: /sync all/i }))

            expect(screen.getByRole('button', { name: /syncing all/i })).toBeDisabled()
            // b isn't the one syncing, so only Sync all can be disabling it.
            expect(screen.getByRole('button', { name: /sync now/i })).toBeDisabled()
            expect(screen.getByLabelText(/link account b to/i)).toBeDisabled()
            expect(screen.getByRole('button', { name: /refresh from banksync/i })).toBeDisabled()
            expect(screen.getByRole('button', { name: /remove/i })).toBeDisabled()
        })

        it('stops only the rate-limited provider and carries on with the others', async () => {
            mockGets({
                connections: [
                    makeConnection({ provider: 'banksync', accounts: [link('a'), link('b'), link('c')] }),
                    makeConnection({ id: 'conn-2', institution_name: 'Santander', accounts: [link('d')] }),
                ],
                providers: [ENABLE_BANKING, BANKSYNC],
            })
            vi.mocked(axios.post)
                .mockResolvedValueOnce({ data: { created: 1, skipped_duplicates: 0, skipped_rows: [] } })
                .mockRejectedValueOnce({ response: { status: 429, data: { detail: 'Too many requests. Try again in 60 seconds.' } } })
                .mockResolvedValueOnce({ data: { created: 3, skipped_duplicates: 0, skipped_rows: [] } })
            renderPage()
            await userEvent.click(await screen.findByRole('button', { name: /sync all/i }))

            expect(await screen.findByText(/3 new, 0 already imported/i)).toBeInTheDocument()
            expect(axios.post).toHaveBeenCalledTimes(3)
            expect(axios.post).toHaveBeenNthCalledWith(3, syncUrl('d'), {}, expect.anything())
            expect(screen.getAllByText(/not synced: rate limit reached/i)).toHaveLength(1)
        })

        it('spaces BankSync syncs out, but not other providers', async () => {
            mockGets({
                connections: [
                    makeConnection({ provider: 'banksync', accounts: [link('a'), link('b')] }),
                    makeConnection({ id: 'conn-2', institution_name: 'Santander', accounts: [link('c'), link('d')] }),
                ],
                providers: [ENABLE_BANKING, BANKSYNC],
            })
            vi.mocked(axios.post).mockResolvedValue({ data: { created: 0, skipped_duplicates: 0, skipped_rows: [] } })
            renderPage()
            await userEvent.click(await screen.findByRole('button', { name: /sync all/i }))

            await screen.findByRole('button', { name: /sync all/i })
            expect(axios.post).toHaveBeenCalledTimes(4)
            // One gap: before b. Not before a (first BankSync sync) or c/d (Enable Banking).
            expect(wait).toHaveBeenCalledTimes(1)
            expect(wait).toHaveBeenCalledWith(7000)
            vi.mocked(axios.post).mockReset()
        })

        it('stays disabled while any single sync is still running', async () => {
            mockGets({ connections: [makeConnection({ accounts: [link('a'), link('b')] })] })
            let finishA: (value: unknown) => void = () => {}
            vi.mocked(axios.post)
                .mockReturnValueOnce(new Promise(resolve => { finishA = resolve }))
                .mockReturnValueOnce(new Promise<never>(() => {}))
            renderPage()
            const [syncA, syncB] = await screen.findAllByRole('button', { name: /sync now/i })
            await userEvent.click(syncA)
            await userEvent.click(syncB)
            finishA({ data: { created: 0, skipped_duplicates: 0, skipped_rows: [] } })

            expect(await screen.findByText(/0 new, 0 already imported/i)).toBeInTheDocument()
            expect(screen.getByRole('button', { name: /sync all/i })).toBeDisabled()
            expect(screen.getByRole('button', { name: /syncing…/i })).toBeDisabled()
        })

        describe('when leaving the page', () => {
            const ok = (created: number) => ({ data: { created, skipped_duplicates: 0, skipped_rows: [] } })
            const leave = async () => {
                await userEvent.click(screen.getByText('Leave'))
                await screen.findByText('Another page')
            }
            const comeBack = () => userEvent.click(screen.getByText('Come back'))

            // Starts Sync all over accounts a and b, holding a's request open.
            const startSyncAll = async () => {
                mockGets({ connections: [makeConnection({ accounts: [link('a'), link('b')] })] })
                let finishA: (value: unknown) => void = () => {}
                vi.mocked(axios.post).mockReturnValueOnce(new Promise(resolve => { finishA = resolve }))
                renderWithNavigation()
                await userEvent.click(await screen.findByRole('button', { name: /sync all/i }))
                return (value: unknown) => finishA(value)
            }

            it('still shows progress on return, and cannot be started twice', async () => {
                await startSyncAll()
                await leave()
                await comeBack()

                expect(await screen.findByRole('button', { name: /syncing all \(0 of 2\)/i })).toBeDisabled()
                expect(screen.getByRole('button', { name: /^syncing…/i })).toBeDisabled()
                expect(axios.post).toHaveBeenCalledTimes(1)
            })

            it('carries on while away and shows the results on return', async () => {
                const finishA = await startSyncAll()
                vi.mocked(axios.post).mockResolvedValueOnce(ok(2))
                await leave()
                finishA(ok(1))
                await waitFor(() => expect(axios.post).toHaveBeenCalledTimes(2))
                await comeBack()

                expect(await screen.findByText(/1 new, 0 already imported/i)).toBeInTheDocument()
                expect(await screen.findByText(/2 new, 0 already imported/i)).toBeInTheDocument()
                expect(await screen.findByRole('button', { name: /sync all \(2\)/i })).toBeEnabled()
            })

            it('drops results already seen, so an old one cannot hide a newer failure', async () => {
                const finishA = await startSyncAll()
                vi.mocked(axios.post).mockResolvedValueOnce(ok(2))
                finishA(ok(1))
                await screen.findByText(/2 new, 0 already imported/i)
                await screen.findByRole('button', { name: /sync all \(2\)/i })
                await leave()
                mockGets({ connections: [makeConnection({ accounts: [link('a', { last_sync_error: 'Key expired.' })] })] })
                await comeBack()

                expect(await screen.findByText(/last sync failed: key expired/i)).toBeInTheDocument()
            })

            // Runs Sync all to the end on another page, then returns to find
            // account a as the server now has it.
            const returnAfterFinishingAway = async (a: Record<string, unknown>) => {
                const finishA = await startSyncAll()
                let finishB: (value: unknown) => void = () => {}
                vi.mocked(axios.post).mockReturnValueOnce(new Promise(resolve => { finishB = resolve }))
                await leave()
                finishA(ok(1))
                await waitFor(() => expect(axios.post).toHaveBeenCalledTimes(2))
                finishB(ok(2))
                mockGets({ connections: [makeConnection({ accounts: [link('a', a), link('b')] })] })
                await comeBack()
                await screen.findByRole('button', { name: /sync all \(2\)/i })
            }

            it('shows a newer daily job failure over a result that finished while away', async () => {
                await returnAfterFinishingAway({
                    last_sync_attempt_at: new Date(Date.now() + 3_600_000).toISOString(),
                    last_sync_error: 'Key expired.',
                })

                expect(screen.getByText(/last sync failed: key expired/i)).toBeInTheDocument()
                expect(screen.queryByText(/1 new, 0 already imported/i)).not.toBeInTheDocument()
                expect(screen.getByText(/2 new, 0 already imported/i)).toBeInTheDocument()
            })

            it('shows the later of the two last synced dates', async () => {
                await returnAfterFinishingAway({
                    last_synced_at: '2099-03-05T17:00:00Z',
                    last_sync_attempt_at: '2099-03-05T17:00:00Z',
                })

                expect(screen.getByText(/last synced 5 Mar 2099/i)).toBeInTheDocument()
            })

            it('disables Connect while running, as it would leave Tidal', async () => {
                const finishA = await startSyncAll()
                vi.mocked(axios.post).mockResolvedValueOnce(ok(2))
                expect(screen.getByRole('button', { name: /^connect$/i })).toBeDisabled()
                finishA(ok(1))
                await screen.findByRole('button', { name: /sync all \(2\)/i })
                expect(screen.getByRole('button', { name: /^connect$/i })).toBeEnabled()
            })

            it('stops when the user logs out', async () => {
                const finishA = await startSyncAll()
                await leave()
                localStorage.removeItem('access_token')
                finishA(ok(1))
                localStorage.setItem('access_token', 'someone-else')
                localStorage.setItem('user_email', 'other@example.com')
                await comeBack()

                expect(await screen.findByRole('button', { name: /sync all \(2\)/i })).toBeEnabled()
                expect(axios.post).toHaveBeenCalledTimes(1)
            })

            it('warns before closing or reloading the tab, only while running', async () => {
                const closeTab = () => {
                    const event = new Event('beforeunload', { cancelable: true })
                    window.dispatchEvent(event)
                    return event.defaultPrevented
                }
                const finishA = await startSyncAll()
                vi.mocked(axios.post).mockResolvedValueOnce(ok(2))
                expect(closeTab()).toBe(true)
                expect(screen.getByText(/keep this tab open/i)).toBeInTheDocument()
                finishA(ok(1))
                await screen.findByRole('button', { name: /sync all \(2\)/i })
                // The listener goes in an effect cleanup, which can run just after the button is back.
                await waitFor(() => expect(closeTab()).toBe(false))
            })
        })
    })

    // --- Removing ---

    it('removes a connection after confirmation', async () => {
        mockGets()
        vi.stubGlobal('confirm', vi.fn(() => true))
        vi.mocked(axios.delete).mockResolvedValueOnce({})
        renderPage()
        await userEvent.click(await screen.findByRole('button', { name: /remove/i }))
        expect(axios.delete).toHaveBeenCalledWith(
            expect.stringContaining('/api/v1/bank-feeds/connections/conn-1'),
            expect.anything(),
        )
    })

    it('keeps the chosen bank when a connection is removed', async () => {
        mockGets()
        vi.stubGlobal('confirm', vi.fn(() => true))
        vi.mocked(axios.delete).mockResolvedValueOnce({})
        renderPage()
        await screen.findByRole('option', { name: 'Virgin Money' })
        await userEvent.selectOptions(screen.getByLabelText(/^bank$/i), 'Virgin Money')

        await userEvent.click(screen.getByRole('button', { name: /remove/i }))
        await vi.waitFor(() => expect(vi.mocked(axios.get).mock.calls.length).toBeGreaterThanOrEqual(7))
        // Let the reload's re-render and effects run before checking.
        await new Promise(resolve => setTimeout(resolve, 50))

        // The reload after Remove fetches providers again, but the consent
        // provider is the same, so the bank list isn't reloaded or reset.
        expect(screen.getByLabelText(/^bank$/i)).toHaveValue('Virgin Money')
        const institutionCalls = vi.mocked(axios.get).mock.calls
            .filter(([url]) => String(url).endsWith('/bank-feeds/institutions'))
        expect(institutionCalls).toHaveLength(1)
    })

    it('still lists connections when the providers request fails', async () => {
        mockGets()
        const fallback = vi.mocked(axios.get).getMockImplementation()!
        vi.mocked(axios.get).mockImplementation((url: string, config?: unknown) =>
            url.endsWith('/bank-feeds/providers')
                ? Promise.reject(new Error('404'))
                : fallback(url, config),
        )
        renderPage()
        expect(await screen.findByRole('heading', { name: /monzo/i })).toBeInTheDocument()
        expect(screen.getByText(/could not load the bank feed providers/i)).toBeInTheDocument()
        expect(screen.queryByText(/not set up on this server/i)).not.toBeInTheDocument()
    })

    // --- Pre-connected providers (BankSync) ---

    describe('with BankSync', () => {
        const banksyncConnection = (overrides = {}) => makeConnection({
            id: 'conn-bs', provider: 'banksync', valid_until: '2027-05-22T17:35:17Z', ...overrides,
        })

        it('offers a refresh instead of the bank picker when only BankSync is available', async () => {
            mockGets({ connections: [], providers: [BANKSYNC] })
            renderPage()
            expect(await screen.findByRole('button', { name: /refresh from banksync/i })).toBeInTheDocument()
            expect(screen.queryByRole('heading', { name: /connect a bank/i })).not.toBeInTheDocument()
            expect(screen.queryByText(/not set up on this server/i)).not.toBeInTheDocument()
        })

        it('says linked accounts sync automatically every morning', async () => {
            mockGets({ connections: [], providers: [BANKSYNC] })
            renderPage()
            expect(await screen.findByText(/synced automatically every morning/i)).toBeInTheDocument()
        })

        it('shows both when both providers are available', async () => {
            mockGets({ connections: [], providers: [ENABLE_BANKING, BANKSYNC] })
            renderPage()
            expect(await screen.findByRole('button', { name: /refresh from banksync/i })).toBeInTheDocument()
            expect(screen.getByRole('heading', { name: /connect a bank/i })).toBeInTheDocument()
        })

        it('refreshes from BankSync and shows its banks', async () => {
            mockGets({ connections: [], providers: [BANKSYNC] })
            vi.mocked(axios.post).mockResolvedValueOnce({ data: [banksyncConnection()] })
            renderPage()
            await userEvent.click(await screen.findByRole('button', { name: /refresh from banksync/i }))

            expect(axios.post).toHaveBeenCalledWith(
                expect.stringContaining('/api/v1/bank-feeds/providers/banksync/refresh'),
                {},
                expect.anything(),
            )
            expect(await screen.findByRole('heading', { name: /monzo/i })).toBeInTheDocument()
        })

        it('shows the reason when a refresh fails', async () => {
            mockGets({ connections: [], providers: [BANKSYNC] })
            vi.mocked(axios.post).mockRejectedValueOnce({
                response: { status: 429, data: { detail: 'The bank feed provider is busy. Try again in 42 seconds.' } },
            })
            renderPage()
            await userEvent.click(await screen.findByRole('button', { name: /refresh from banksync/i }))
            expect(await screen.findByText(/try again in 42 seconds/i)).toBeInTheDocument()
        })

        it('does not offer Remove for a BankSync bank', async () => {
            // Refresh would bring it straight back; banks are removed in BankSync.
            mockGets({ connections: [banksyncConnection()], providers: [BANKSYNC] })
            renderPage()
            await screen.findByRole('heading', { name: /monzo/i })
            expect(screen.queryByRole('button', { name: /remove/i })).not.toBeInTheDocument()
        })

        it('tells you to reconnect in BankSync when its consent has expired', async () => {
            mockGets({ connections: [banksyncConnection({ status: 'expired' })], providers: [BANKSYNC] })
            renderPage()
            expect(await screen.findByText(/reconnect this bank in banksync/i)).toBeInTheDocument()
        })
    })
})
