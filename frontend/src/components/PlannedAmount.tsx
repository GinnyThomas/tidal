// components/PlannedAmount.tsx
//
// An Annual view planned figure, linked to whatever explains it.
//
// A planned amount is schedules + budget (± reallocations), so one fixed link
// to Schedules left budget-only figures on an empty page. Instead:
//   - only schedules            → link to that category's schedules
//   - no schedules (budget etc) → link to Budgets
//   - both                      → a button that opens a small breakdown,
//                                 each source with its own link
//
// The breakdown is position: fixed (measured from the button) so the table's
// horizontal scroller can't clip it, and re-measured on scroll/resize so it
// stays under its cell (closing on scroll instead was too touchy: clicking a
// half-visible cell scrolls the page). It closes on Escape (focus back to the
// button) or a click outside.

import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { fmtCurrency } from '../lib/formatting'
import type { PlannedSources } from '../lib/plannedSources'

type Props = {
    amount: string
    categoryId: string
    sources: PlannedSources
    // Names the breakdown, e.g. "Groceries · Mar 2026"
    title: string
}

const PANEL_WIDTH = 256

function PlannedAmount({ amount, categoryId, sources, title }: Props) {
    const [position, setPosition] = useState<{ top: number; left: number } | null>(null)
    const buttonRef = useRef<HTMLButtonElement>(null)
    const panelRef = useRef<HTMLDivElement>(null)
    const open = position !== null

    // Right-align under the button, kept on screen
    const measure = () => {
        const rect = buttonRef.current?.getBoundingClientRect()
        if (!rect) return null
        const left = Math.max(8, Math.min(rect.right - PANEL_WIDTH, window.innerWidth - PANEL_WIDTH - 8))
        return { top: rect.bottom + 4, left }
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
    if (n === 0) return <>—</>

    const schedulesHref = `/schedules?${new URLSearchParams({ category_id: categoryId }).toString()}`
    if (sources.schedules.length === 0) {
        return <Link to="/budgets" className="hover:underline" title="From your budget">{fmtCurrency(n)}</Link>
    }
    if (sources.other === 0) {
        return <Link to={schedulesHref} className="hover:underline" title="From schedules">{fmtCurrency(n)}</Link>
    }

    const toggle = () => setPosition(open ? null : measure())

    return (
        <>
            <button
                ref={buttonRef}
                type="button"
                onClick={toggle}
                aria-haspopup="dialog"
                aria-expanded={open}
                title="Schedules and budget — click for the breakdown"
                className="hover:underline decoration-dotted cursor-pointer"
            >
                {fmtCurrency(n)}
            </button>
            {open && (
                <div
                    ref={panelRef}
                    role="dialog"
                    aria-label={title}
                    style={{ top: position.top, left: position.left, width: PANEL_WIDTH }}
                    className="fixed z-50 rounded-lg border border-ocean-600 bg-ocean-900 shadow-xl p-3 text-left text-sm"
                >
                    <p className="text-slate-400 text-xs font-semibold mb-2">{title}</p>
                    <ul className="space-y-1">
                        {sources.schedules.map(s => (
                            <li key={s.id} className="flex justify-between gap-3">
                                <Link to={schedulesHref} className="text-sky-400 hover:underline truncate">{s.name}</Link>
                                <span className="text-slate-200 tabular-nums">{fmtCurrency(s.amount)}</span>
                            </li>
                        ))}
                        <li className="flex justify-between gap-3">
                            <Link to="/budgets" className="text-sky-400 hover:underline">Budget &amp; reallocations</Link>
                            <span className="text-slate-200 tabular-nums">{fmtCurrency(sources.other)}</span>
                        </li>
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
