// components/PlannedAmount.tsx
//
// A planned figure (Annual view or Dashboard), linked to whatever explains it.
//
// A planned amount is schedules + budget ± reallocations, so one fixed link
// to Schedules left budget-only figures on an empty page. Instead, when every
// part of the figure is explained by one page, the figure links there:
//   - schedules     → that category's schedules
//   - budget        → Budgets, on this year
//   - reallocations → that month's plan (the only page that lists them), or
//     onShowReallocations when already on it
// and otherwise it's a button that opens a small breakdown, each source with
// its own link.
//
// The breakdown is position: fixed (measured from the button) so the table's
// horizontal scroller can't clip it, and re-measured on scroll/resize so it
// stays under its cell (closing on scroll instead was too touchy: clicking a
// half-visible cell scrolls the page). It opens above the figure when there's
// no room below, since the last rows sit near the bottom of the window. It closes on Escape (focus back to the
// button) or a click outside.

import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { Link } from 'react-router-dom'
import { fmtCurrency } from '../lib/formatting'
import type { PlannedSources } from '../lib/plannedSources'

type Props = {
    amount: string
    categoryId: string
    sources: PlannedSources
    // Names the breakdown, e.g. "Groceries · Mar 2026"
    title: string
    // The year shown, so Budgets / the month's plan open on it
    year: number
    // A row total (whole year): each month's reallocations get their own line
    wholeYear: boolean
    // Shown for a zero amount. Still opens the breakdown if its sources cancel
    // out (e.g. a budget that was all reallocated)
    zeroText?: string
    // Set on the page that lists the reallocations, instead of linking to it
    onShowReallocations?: () => void
}

const PANEL_WIDTH = 256
const GAP = 4    // between the figure and the panel
const MARGIN = 8 // between the panel and the edge of the window
const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function PlannedAmount({ amount, categoryId, sources, title, year, wholeYear, zeroText = '—', onShowReallocations }: Props) {
    const [position, setPosition] = useState<{ top: number; left: number; maxHeight: number } | null>(null)
    const buttonRef = useRef<HTMLButtonElement>(null)
    const panelRef = useRef<HTMLDivElement>(null)
    const open = position !== null

    // Right-align under the button (or over it, if that's where it fits), kept
    // on screen. Too tall for either side: the roomier one, scrolling inside.
    const measure = () => {
        const rect = buttonRef.current?.getBoundingClientRect()
        if (!rect) return null
        const left = Math.max(MARGIN, Math.min(rect.right - PANEL_WIDTH, window.innerWidth - PANEL_WIDTH - MARGIN))
        // Full height even while maxHeight is cutting it short (0 = not open yet)
        const panel = panelRef.current
        const height = panel ? panel.scrollHeight + panel.offsetHeight - panel.clientHeight : 0
        const below = window.innerHeight - rect.bottom - GAP - MARGIN
        const above = rect.top - GAP - MARGIN
        if (height > below && above > below) {
            return { top: rect.top - GAP - Math.min(height, above), left, maxHeight: above }
        }
        return { top: rect.bottom + GAP, left, maxHeight: below }
    }

    useEffect(() => {
        if (!open) return
        const close = () => setPosition(null)
        const follow = () => setPosition(measure())
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return
            close()
            buttonRef.current?.focus()
        }
        const onMouseDown = (e: MouseEvent) => {
            const target = e.target as Node
            if (panelRef.current?.contains(target) || buttonRef.current?.contains(target)) return
            close()
        }
        document.addEventListener('keydown', onKey)
        document.addEventListener('mousedown', onMouseDown)
        // Capture: scrolls inside the table's own scroller don't bubble
        window.addEventListener('scroll', follow, true)
        window.addEventListener('resize', follow)
        return () => {
            document.removeEventListener('keydown', onKey)
            document.removeEventListener('mousedown', onMouseDown)
            window.removeEventListener('scroll', follow, true)
            window.removeEventListener('resize', follow)
        }
    }, [open])

    const n = parseFloat(amount)
    const label = n === 0 ? zeroText : fmtCurrency(n)

    const schedulesHref = `/schedules?${new URLSearchParams({ category_id: categoryId }).toString()}`
    const budgetsHref = `/budgets?${new URLSearchParams({ year: String(year) }).toString()}`
    const monthPlanHref = (month: number) =>
        `/plan?${new URLSearchParams({ year: String(year), month: String(month) }).toString()}`

    // Every page this figure draws on; one page → link straight to it
    const targets = [
        ...(sources.schedules.length > 0 ? [{ href: schedulesHref, hint: 'From schedules' }] : []),
        ...(sources.budget !== 0 ? [{ href: budgetsHref, hint: 'From your budget' }] : []),
        ...sources.reallocations.map(r => ({ href: monthPlanHref(r.month), hint: 'From reallocations' })),
    ]
    if (targets.length === 0) return <>{label}</>
    if (targets.length === 1) {
        const [{ href, hint }] = targets
        if (sources.reallocations.length > 0 && onShowReallocations) {
            return (
                <button type="button" onClick={onShowReallocations} className="hover:underline cursor-pointer" title={hint}>
                    {label}
                </button>
            )
        }
        return <Link to={href} className="hover:underline" title={hint}>{label}</Link>
    }

    const toggle = () => {
        if (open) return setPosition(null)
        // The panel's height is only known once it has rendered, so render it
        // (flushSync: right now), then measure again. Both happen before the
        // browser paints, so there's no visible jump.
        flushSync(() => setPosition(measure()))
        setPosition(measure())
    }

    return (
        <>
            <button
                ref={buttonRef}
                type="button"
                onClick={toggle}
                aria-haspopup="dialog"
                aria-expanded={open}
                title="From more than one source — click for the breakdown"
                className="hover:underline decoration-dotted cursor-pointer"
            >
                {label}
            </button>
            {open && (
                <div
                    ref={panelRef}
                    role="dialog"
                    aria-label={title}
                    style={{ top: position.top, left: position.left, width: PANEL_WIDTH, maxHeight: position.maxHeight }}
                    className="fixed z-50 overflow-y-auto rounded-lg border border-ocean-600 bg-ocean-900 shadow-xl p-3 text-left text-sm"
                >
                    <p className="text-slate-400 text-xs font-semibold mb-2">{title}</p>
                    <ul className="space-y-1">
                        {sources.schedules.map(s => (
                            <li key={s.id} className="flex justify-between gap-3">
                                <Link to={schedulesHref} className="text-sky-400 hover:underline truncate">{s.name}</Link>
                                <span className="text-slate-200 tabular-nums">{fmtCurrency(s.amount)}</span>
                            </li>
                        ))}
                        {sources.budget !== 0 && (
                            <li className="flex justify-between gap-3">
                                <Link to={budgetsHref} className="text-sky-400 hover:underline">Budget</Link>
                                <span className="text-slate-200 tabular-nums">{fmtCurrency(sources.budget)}</span>
                            </li>
                        )}
                        {sources.reallocations.map(r => (
                            <li key={r.month} className="flex justify-between gap-3">
                                {onShowReallocations ? (
                                    <button
                                        type="button"
                                        onClick={() => { setPosition(null); onShowReallocations() }}
                                        className="text-sky-400 hover:underline cursor-pointer"
                                    >
                                        Reallocations
                                    </button>
                                ) : (
                                    <Link to={monthPlanHref(r.month)} className="text-sky-400 hover:underline">
                                        {wholeYear ? `Reallocations (${MONTH_ABBR[r.month - 1]})` : 'Reallocations'}
                                    </Link>
                                )}
                                <span className="text-slate-200 tabular-nums">{fmtCurrency(r.amount)}</span>
                            </li>
                        ))}
                        <li className="flex justify-between gap-3 border-t border-ocean-700 pt-1 mt-1 font-medium">
                            <span className="text-slate-400">Total</span>
                            <span className="text-slate-100 tabular-nums">{fmtCurrency(n)}</span>
                        </li>
                    </ul>
                </div>
            )}
        </>
    )
}

export default PlannedAmount
