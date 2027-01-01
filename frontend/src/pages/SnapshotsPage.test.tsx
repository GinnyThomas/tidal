// pages/SnapshotsPage.test.tsx

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { vi } from 'vitest'
import axios from 'axios'
import SnapshotsPage from './SnapshotsPage'

vi.mock('axios')

const makeSnapshot = (overrides = {}) => ({
    id: 'snap-1', label: 'Start of 2027', year: 2027, taken_at: '2027-01-01T12:00:00Z', ...overrides,
})

function renderPage(url = '/snapshots') {
    return render(<MemoryRouter initialEntries={[url]}><SnapshotsPage /></MemoryRouter>)
}

describe('SnapshotsPage', () => {
    beforeEach(() => localStorage.setItem('access_token', 'fake-token'))
    afterEach(() => {
        localStorage.clear()
        vi.restoreAllMocks()
        vi.clearAllMocks()
    })

    it('lists snapshots, naming an unlabelled one by its date', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({ data: [makeSnapshot(), makeSnapshot({ id: 'snap-2', label: null })] })
        renderPage()
        expect(await screen.findByRole('link', { name: 'Start of 2027' })).toHaveAttribute('href', '/snapshots/snap-1')
        expect(screen.getByRole('link', { name: 'Snapshot of 1 Jan 2027' })).toHaveAttribute('href', '/snapshots/snap-2')
    })

    it('shows an empty state, and an error when loading fails', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({ data: [] })
        const { unmount } = renderPage()
        expect(await screen.findByText(/no snapshots yet/i)).toBeInTheDocument()
        unmount()

        vi.mocked(axios.get).mockRejectedValueOnce(new Error('boom'))
        renderPage()
        expect(await screen.findByRole('alert')).toHaveTextContent(/could not load/i)
    })

    it('takes a snapshot of the year in the link and adds it to the list', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({ data: [] })
        vi.mocked(axios.post).mockResolvedValueOnce({ data: makeSnapshot({ label: 'Baseline', year: 2028 }) })
        renderPage('/snapshots?year=2028')
        await userEvent.type(await screen.findByLabelText(/label/i), 'Baseline')
        await userEvent.click(screen.getByRole('button', { name: /take snapshot/i }))

        expect(await screen.findByRole('link', { name: 'Baseline' })).toBeInTheDocument()
        expect(axios.post).toHaveBeenCalledWith(
            expect.stringContaining('/api/v1/snapshots'),
            { year: 2028, label: 'Baseline' },
            { headers: { Authorization: 'Bearer fake-token' } },
        )
        expect(screen.getByLabelText(/label/i)).toHaveValue('')
    })

    it('keeps the label when taking one fails', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({ data: [] })
        vi.mocked(axios.post).mockRejectedValueOnce(new Error('boom'))
        renderPage()
        await userEvent.type(await screen.findByLabelText(/label/i), 'Baseline')
        await userEvent.click(screen.getByRole('button', { name: /take snapshot/i }))
        expect(await screen.findByRole('alert')).toHaveTextContent(/could not take/i)
        expect(screen.getByLabelText(/label/i)).toHaveValue('Baseline')
    })

    it('deletes only after confirming', async () => {
        vi.mocked(axios.get).mockResolvedValueOnce({ data: [makeSnapshot()] })
        vi.mocked(axios.delete).mockResolvedValueOnce({})
        const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
        renderPage()
        const button = await screen.findByRole('button', { name: 'Delete Start of 2027' })

        await userEvent.click(button)
        expect(axios.delete).not.toHaveBeenCalled()

        await userEvent.click(button)
        expect(confirm).toHaveBeenCalledTimes(2)
        expect(await screen.findByText(/no snapshots yet/i)).toBeInTheDocument()
    })
})
