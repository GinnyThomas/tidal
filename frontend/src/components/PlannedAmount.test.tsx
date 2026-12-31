// components/PlannedAmount.test.tsx
//
// Cases that don't depend on the page around the figure. The links and the
// breakdown's contents are covered in the Annual and Monthly view tests.

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import PlannedAmount from './PlannedAmount'
import type { PlannedSources } from '../lib/plannedSources'

const NONE: PlannedSources = { schedules: [], budget: 0, reallocations: [] }
const MOVED_AWAY: PlannedSources = { schedules: [], budget: 100, reallocations: [{ month: 4, amount: -100 }] }

const show = (amount: string, sources: PlannedSources, zeroText?: string) => render(
    <MemoryRouter>
        <PlannedAmount
            amount={amount} categoryId="cat-1" sources={sources} title="Groceries · Apr 2026"
            year={2026} wholeYear={false} zeroText={zeroText}
        />
    </MemoryRouter>
)

describe('PlannedAmount: zero', () => {
    it('is plain text when nothing is planned', () => {
        show('0.00', NONE)
        expect(screen.getByText('—')).toBeInTheDocument()
        expect(screen.queryByRole('button')).not.toBeInTheDocument()
    })

    it.each([[undefined, '—'], ['0.00', '0.00']])(
        'opens a breakdown when a budget was all moved away (zeroText %s)', async (zeroText, label) => {
            show('0.00', MOVED_AWAY, zeroText)
            await userEvent.click(screen.getByRole('button', { name: label }))

            const dialog = screen.getByRole('dialog')
            expect(dialog).toHaveTextContent('Budget100.00')
            expect(dialog).toHaveTextContent('Reallocations-100.00')
            expect(dialog).toHaveTextContent('Total0.00')
        })
})

describe('PlannedAmount: breakdown position', () => {
    afterEach(() => { vi.restoreAllMocks() })

    // jsdom has no layout, so say where the figure is and how tall the panel is
    // (window.innerHeight is 768 in jsdom)
    const openAt = async (figureTop: number, panelHeight: number) => {
        vi.spyOn(HTMLButtonElement.prototype, 'getBoundingClientRect')
            .mockReturnValue(new DOMRect(500, figureTop, 60, 20))
        vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(panelHeight)
        show('0.00', MOVED_AWAY)
        await userEvent.click(screen.getByRole('button'))
        return screen.getByRole('dialog')
    }

    it('opens below the figure when it fits', async () => {
        expect(await openAt(100, 150)).toHaveStyle({ top: '124px' })
    })

    it('opens above the figure when there is no room below', async () => {
        // 700 - 4 gap - 150 tall
        expect(await openAt(700, 150)).toHaveStyle({ top: '546px' })
    })

    it('scrolls inside the roomier side when it fits on neither', async () => {
        // Above: from 8px down to 4px over the figure
        expect(await openAt(500, 900)).toHaveStyle({ top: '8px', maxHeight: '488px' })
    })
})
