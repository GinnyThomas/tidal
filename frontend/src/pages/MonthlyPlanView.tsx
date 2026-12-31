// pages/MonthlyPlanView.tsx
//
// Purpose: The primary view — monthly plan table showing planned vs actual
//          vs remaining vs pending, grouped by category.
//          Wrapped in Layout for navigation.
//
// Features:
//   - Expand/collapse: categories with schedules show a ▼/▶ toggle. When
//     expanded, individual schedule rows appear beneath the category row
//     showing each schedule's name and planned contribution.
//   - All categories with schedules are expanded by default so the user
//     sees the full breakdown on first load.
//
// IMPORTANT: Several inline styles MUST remain as inline styles (not Tailwind
// classes) because tests assert them via toHaveStyle():
//   remainingStyle() — returns { color: 'green' | 'red' | 'grey' }
//   child cell       — style={{ paddingLeft: '2rem' }}
// jsdom does not compute CSS class rules, only inline styles.

import axios from 'axios'
import { useEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import React from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import Layout from '../components/Layout'
import AddReallocationForm from '../components/AddReallocationForm'
import PlannedAmount from '../components/PlannedAmount'
import { annualPlanCache } from '../lib/annualPlanCache'
import { getApiBaseUrl } from '../lib/api'
import { fmtCurrency } from '../lib/formatting'
import { GROUP_ORDER, defaultGroupCurrency } from '../lib/budgetGroups'
import { intParam } from '../lib/urlParams'
import { buildCsvContent, downloadCsv } from '../lib/csvExport'
import { rowPlannedSources } from '../lib/plannedSources'
import { monthTotals, totalsByCurrency } from '../lib/planTotals'
import type { ColumnTotals, MonthTotals } from '../lib/planTotals'


// --- TypeScript types matching the backend MonthlyPlan response ---

type ScheduleRow = {
    schedule_id: string
    schedule_name: string
    planned: string
}

type PlanRow = {
    category_id: string
    category_name: string
    parent_category_id: string | null
    planned: string
    actual: string
    remaining: string
    pending: string
    schedules: ScheduleRow[]
    budgeted?: string
    group: string | null
    is_income: boolean
}

type MonthlyPlan = {
    year: number
    month: number
    rows: PlanRow[]
    total_planned: string
    total_actual: string
    total_remaining: string
    total_pending: string
}


// --- Month navigation helper ---

function shiftMonth(year: number, month: number, delta: -1 | 1): { year: number; month: number } {
    const date = new Date(year, month - 1 + delta)
    return { year: date.getFullYear(), month: date.getMonth() + 1 }
}

const MONTH_NAMES = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
]
function formatMonth(year: number, month: number): string {
    return `${MONTH_NAMES[month - 1]} ${year}`
}


// --- Remaining colour ---
//
// Returns an inline style object — MUST stay inline because tests use
// toHaveStyle({ color: 'rgb(0, 128, 0)' }) etc. Tailwind classes are not
// evaluated by jsdom's style engine.

// Format amounts with thousand separators. Zero shows "0.00" not "—"
// (MonthlyPlanView shows explicit zeros unlike AnnualView).
function fmtAmount(amount: string): string {
    return fmtCurrency(parseFloat(amount))
}

function remainingStyle(remaining: string): CSSProperties {
    const value = parseFloat(remaining)
    if (value > 0) return { color: 'green' }
    if (value < 0) return { color: 'red' }
    return { color: 'grey' }
}

type TotalLine = { label: string; totals: ColumnTotals; colourRemaining: boolean }

// The rows a total breaks into: one row while everything is an expense (as it
// always was), else expenses, income and net — income is never added to spend.
// Only expense Remaining is coloured: for income a positive Remaining means
// money still to come, not money left over.
function totalLines(t: MonthTotals, labels: { total: string; expenses: string; income: string; net: string }): TotalLine[] {
    if (!t.hasIncome) return [{ label: labels.total, totals: t.expenses, colourRemaining: true }]
    return [
        { label: labels.expenses, totals: t.expenses, colourRemaining: true },
        { label: labels.income, totals: t.income, colourRemaining: false },
        { label: labels.net, totals: t.net, colourRemaining: false },
    ]
}

const FOOTER_LABELS = { total: 'Total', expenses: 'Total expenses', income: 'Total income', net: 'Net (income − expenses)' }
// More than one currency: each currency gets its own rows, named by it
const currencyFooterLabels = (c: string) => ({
    total: `Total (${c})`, expenses: `Total expenses (${c})`, income: `Total income (${c})`, net: `Net (${c})`,
})
const groupLabels = (g: string) => ({ total: `── ${g} Total`, expenses: `── ${g} expenses`, income: `── ${g} income`, net: `── ${g} net` })


// =============================================================================
// Component
// =============================================================================

function MonthlyPlanView() {
    const now = new Date()
    const [searchParams] = useSearchParams()
    // ?year=&month= (from an Annual view drill-down) pick the starting month
    const [year, setYear] = useState(() => intParam(searchParams, 'year', 2000, 2100) ?? now.getFullYear())
    const [month, setMonth] = useState(() => intParam(searchParams, 'month', 1, 12) ?? now.getMonth() + 1)

    const [plan, setPlan] = useState<MonthlyPlan | null>(null)
    const [loading, setLoading] = useState(true)
    const [error, setError] = useState<string | null>(null)
    // Tracks which categories are expanded to show individual schedule rows.
    // Default: all categories with schedules are expanded (set on fetch).
    const [expandedCategories, setExpandedCategories] = useState<Set<string>>(new Set())
    // Budget group filter — "All" means no filter, otherwise passes ?group= to API
    const [filterGroup, setFilterGroup] = useState('')
    // Reallocation form — which category is being reallocated from (null = form closed)
    const [reallocatingFrom, setReallocatingFrom] = useState<PlanRow | null>(null)
    const reallocationFormRef = useRef<HTMLDivElement>(null)
    // Reallocation history for the current month
    type Reallocation = {
        id: string
        from_category_id: string
        to_category_id: string
        amount: string
        reason: string
    }
    const [reallocations, setReallocations] = useState<Reallocation[]>([])
    const [reallocationsFailed, setReallocationsFailed] = useState(false)
    // Always rendered, so a planned figure's "Reallocations" has somewhere to go
    const reallocationsRef = useRef<HTMLDivElement>(null)
    // Numbers each request, so a late reply for a month the page has left is ignored
    const reallocationsRequest = useRef(0)

    const fetchPlan = async (y: number, m: number, group: string = '') => {
        const token = localStorage.getItem('access_token')
        setLoading(true)
        setError(null)
        try {
            const params: Record<string, string> = {}
            if (group) params.group = group
            const response = await axios.get(`${getApiBaseUrl()}/api/v1/plan/${y}/${m}`, {
                headers: { Authorization: `Bearer ${token}` },
                params,
            })
            setPlan(response.data)
            // Default: expand all categories that have schedules
            const withSchedules = new Set(
                (response.data.rows as PlanRow[])
                    .filter(r => r.schedules && r.schedules.length > 0)
                    .map(r => r.category_id)
            )
            setExpandedCategories(withSchedules)
        } catch {
            setError('Could not load plan. Please try again.')
        } finally {
            setLoading(false)
        }
    }

    // eslint-disable-next-line react-hooks/exhaustive-deps
    useEffect(() => { fetchPlan(year, month, filterGroup) }, [year, month, filterGroup])

    // Fetch reallocation history for the current month
    const fetchReallocations = () => {
        const token = localStorage.getItem('access_token')
        const request = ++reallocationsRequest.current
        setReallocations([])
        setReallocationsFailed(false)
        axios.get(`${getApiBaseUrl()}/api/v1/reallocations`, {
            headers: { Authorization: `Bearer ${token}` },
            params: { year, month },
        }).then(res => {
            if (request === reallocationsRequest.current) setReallocations(res.data)
        }).catch(() => {
            if (request === reallocationsRequest.current) setReallocationsFailed(true)
        })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useEffect(() => { fetchReallocations() }, [year, month])

    // Opening balances carry each group's currency, for the per-currency
    // totals. None (or a failed fetch) → defaultGroupCurrency().
    const [groupCurrencies, setGroupCurrencies] = useState<Map<string, string>>(new Map())
    useEffect(() => {
        // A reply for a year the page has since left is ignored: replies can
        // arrive out of order when paging quickly across a year boundary
        let stale = false
        const token = localStorage.getItem('access_token')
        setGroupCurrencies(new Map())
        axios.get(`${getApiBaseUrl()}/api/v1/opening_balances`, {
            headers: { Authorization: `Bearer ${token}` },
            params: { year },
        }).then(res => {
            if (stale) return
            const balances: { group: string; currency: string }[] = Array.isArray(res.data) ? res.data : []
            setGroupCurrencies(new Map(balances.map(b => [b.group, b.currency])))
        }).catch(() => { if (!stale) setGroupCurrencies(new Map()) })
        return () => { stale = true }
    }, [year])

    // The form opens above the table. On phones the page itself scrolls, so from
    // a row further down it would open off-screen: bring it into view (after a
    // short wait, so it has rendered).
    const openReallocation = (row: PlanRow) => {
        setReallocatingFrom(row)
        setTimeout(() => reallocationFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50)
    }

    const handleReallocationAdded = () => {
        setReallocatingFrom(null)
        annualPlanCache.clear()
        fetchPlan(year, month, filterGroup)
        fetchReallocations()
    }

    const handlePrev = () => {
        const prev = shiftMonth(year, month, -1)
        setYear(prev.year)
        setMonth(prev.month)
    }

    const handleNext = () => {
        const next = shiftMonth(year, month, 1)
        setYear(next.year)
        setMonth(next.month)
    }

    // Toggle a category's expand/collapse state
    const toggleExpand = (categoryId: string) => {
        setExpandedCategories(prev => {
            const next = new Set(prev)
            if (next.has(categoryId)) {
                next.delete(categoryId)
            } else {
                next.add(categoryId)
            }
            return next
        })
    }

    // --- Early returns ---

    if (loading) {
        return (
            <Layout>
                <p className="text-slate-400 text-center py-20 text-lg">Loading...</p>
            </Layout>
        )
    }

    if (error) {
        return (
            <Layout>
                <p className="text-coral-400 text-center py-20">{error}</p>
            </Layout>
        )
    }

    // --- Build hierarchical row order ---

    const rows = plan?.rows ?? []
    const rowIds = new Set(rows.map(r => r.category_id))
    const parentRows = rows.filter(
        r => r.parent_category_id === null || !rowIds.has(r.parent_category_id)
    )
    const childrenOf = (parentId: string) =>
        rows.filter(r => r.parent_category_id === parentId)

    // Worked out here rather than taken from the backend's total_* fields,
    // which add income and expenses (and £ and €) together.
    const groupCurrency = (g: string) => groupCurrencies.get(g) ?? defaultGroupCurrency(g)
    const byCurrency = totalsByCurrency(rows, groupCurrency)
    const footerLines = !plan ? [] : byCurrency.size > 1
        ? [...byCurrency].flatMap(([c, t]) => totalLines(t, currencyFooterLabels(c)))
        : totalLines(monthTotals(rows), FOOTER_LABELS)

    // --- Group sections (when no group filter is active) ---
    //
    // Each row uses its OWN group field (from its budget) first.
    // Children with group=null are treated as belonging to their parent's
    // group section (not emitted under "General" separately).
    // If a parent has no group but its children span multiple groups,
    // the parent appears in each child-group section with matching children.
    //
    // The data structure is: { group, entries[] } where each entry is
    // { parent, children } — the children subset that belongs to this group.

    const getRowGroup = (row: PlanRow): string => row.group ?? 'General'

    type GroupEntry = { parent: PlanRow; children: PlanRow[] }
    type GroupSection = { group: string; entries: GroupEntry[] }

    const groupedSections: GroupSection[] = []

    if (!filterGroup) {
        const byGroup = new Map<string, GroupEntry[]>()

        for (const parent of parentRows) {
            const children = childrenOf(parent.category_id)
            const parentGroup = parent.group

            if (children.length === 0) {
                // Leaf parent (no children) — use its own group
                const g = getRowGroup(parent)
                if (!byGroup.has(g)) byGroup.set(g, [])
                byGroup.get(g)!.push({ parent, children: [] })
            } else {
                // Parent with children — group children by their own group.
                // The parent appears in each group section that has matching children.
                const childrenByGroup = new Map<string, PlanRow[]>()
                for (const child of children) {
                    const cg = getRowGroup(child)
                    if (!childrenByGroup.has(cg)) childrenByGroup.set(cg, [])
                    childrenByGroup.get(cg)!.push(child)
                }

                if (parentGroup) {
                    // Parent has its own group — show it there with all children
                    // that match, plus any "General" children (no group of their own)
                    const matching = childrenByGroup.get(parentGroup) ?? []
                    const general = parentGroup !== 'General' ? (childrenByGroup.get('General') ?? []) : []
                    if (!byGroup.has(parentGroup)) byGroup.set(parentGroup, [])
                    byGroup.get(parentGroup)!.push({ parent, children: [...matching, ...general] })

                    // Children with OTHER groups go to their own sections
                    for (const [cg, cgChildren] of childrenByGroup) {
                        if (cg !== parentGroup && cg !== 'General') {
                            if (!byGroup.has(cg)) byGroup.set(cg, [])
                            byGroup.get(cg)!.push({ parent, children: cgChildren })
                        }
                    }
                } else {
                    // Parent has no group — appears in each child group section
                    for (const [cg, cgChildren] of childrenByGroup) {
                        if (!byGroup.has(cg)) byGroup.set(cg, [])
                        byGroup.get(cg)!.push({ parent, children: cgChildren })
                    }
                }
            }
        }

        for (const g of GROUP_ORDER) {
            const entries = byGroup.get(g)
            if (entries && entries.length > 0) {
                groupedSections.push({ group: g, entries })
            }
        }
        // Any groups not in GROUP_ORDER (defensive)
        for (const [g, entries] of byGroup) {
            if (!(GROUP_ORDER as readonly string[]).includes(g) && entries.length > 0) {
                groupedSections.push({ group: g, entries })
            }
        }
    }

    // Planned figure linked to its source, or a breakdown when it has several.
    // Keyed by month so an open breakdown closes when the page moves month.
    const renderPlanned = (row: PlanRow) => (
        <PlannedAmount
            key={`${year}-${month}`}
            amount={row.planned}
            categoryId={row.category_id}
            sources={rowPlannedSources(row, month)}
            title={`${row.category_name} · ${formatMonth(year, month)}`}
            year={year}
            wholeYear={false}
            zeroText="0.00"
            onShowReallocations={() => reallocationsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
        />
    )

    // Renders individual schedule rows beneath a category when expanded.
    // Each row shows the schedule name and its planned contribution.
    // Actual, remaining, and pending are shown as "—" since we don't track
    // per-schedule actuals (only per-category).
    const renderScheduleRows = (row: PlanRow, indent: string) => {
        if (!expandedCategories.has(row.category_id) || !row.schedules?.length) return null
        return row.schedules.map(s => (
            <tr
                key={s.schedule_id}
                className="border-b border-ocean-700/30 bg-ocean-900/30"
            >
                <td className={`${indent} py-2 text-slate-400 text-sm italic`}>
                    {s.schedule_name}
                </td>
                <td className="px-4 py-2 text-right text-sky-400/60 text-sm">{fmtAmount(s.planned)}</td>
                <td className="px-4 py-2 text-right text-slate-500 text-sm">—</td>
                <td className="px-4 py-2 text-right text-slate-500 text-sm">—</td>
                <td className="px-4 py-2 text-right text-slate-500 text-sm">—</td>
            </tr>
        ))
    }

    // Renders a parent category row with its schedule breakdown and a specific
    // set of child rows. When called from the grouped path, `children` is the
    // subset matching that group section. When called from the flat path
    // (filtered view), `children` is all children of the parent.
    // The optional `groupKey` suffix ensures unique React keys when the same
    // parent appears in multiple group sections.
    const renderParentAndChildren = (parent: PlanRow, children?: PlanRow[], groupKey?: string) => {
        const actualChildren = children ?? childrenOf(parent.category_id)
        const hasSchedules = parent.schedules?.length > 0
        const isExpanded = expandedCategories.has(parent.category_id)
        const key = groupKey ? `${parent.category_id}-${groupKey}` : parent.category_id
        return (
            <React.Fragment key={key}>
                {/* Parent row */}
                <tr className="border-b border-ocean-700 hover:bg-ocean-700/40 transition-colors">
                    <td className="px-4 py-3 text-slate-100 font-medium">
                        <div className="flex items-center gap-2">
                            <div className="flex items-center">
                                {hasSchedules && (
                                    <button
                                        onClick={() => toggleExpand(parent.category_id)}
                                        className="mr-2 text-slate-400 hover:text-sky-400 transition-colors cursor-pointer text-xs"
                                        aria-label={`${isExpanded ? 'Collapse' : 'Expand'} ${parent.category_name}`}
                                    >
                                        {isExpanded ? '▼' : '▶'}
                                    </button>
                                )}
                                {parent.category_name}
                            </div>
                            <button
                                onClick={() => openReallocation(parent)}
                                className="text-xs px-1.5 py-0.5 rounded text-slate-500 hover:text-sky-400 hover:bg-ocean-700 transition-colors cursor-pointer"
                                aria-label={`Reallocate from ${parent.category_name}`}
                            >
                                Reallocate
                            </button>
                        </div>
                    </td>
                    <td className="px-4 py-3 text-right text-sky-400">
                        {renderPlanned(parent)}
                    </td>
                    <td className="px-4 py-3 text-right text-teal-400">
                        {parseFloat(parent.actual) !== 0 ? (
                            <Link to={`/transactions?category_id=${parent.category_id}&status=cleared`} className="hover:underline">
                                {fmtAmount(parent.actual)}
                            </Link>
                        ) : fmtAmount(parent.actual)}
                    </td>
                    <td
                        className="px-4 py-3 text-right font-medium"
                        style={remainingStyle(parent.remaining)}
                    >
                        {fmtAmount(parent.remaining)}
                    </td>
                    <td className="px-4 py-3 text-right text-slate-400">
                        {parseFloat(parent.pending) !== 0 ? (
                            <Link to={`/transactions?category_id=${parent.category_id}&status=pending`} className="hover:underline cursor-pointer">
                                {fmtAmount(parent.pending)}
                            </Link>
                        ) : parent.pending}
                    </td>
                </tr>

                {/* Schedule breakdown rows — shown when parent is expanded */}
                {renderScheduleRows(parent, 'pl-6 pr-4')}

                {/* Child rows — paddingLeft inline style MUST stay (test assertion) */}
                {actualChildren.map(child => {
                    const childHasSchedules = child.schedules?.length > 0
                    const childIsExpanded = expandedCategories.has(child.category_id)
                    return (
                        <React.Fragment key={child.category_id}>
                            <tr className="border-b border-ocean-700/50 bg-ocean-800/50 hover:bg-ocean-700/30 transition-colors">
                                <td
                                    className="px-4 py-2.5 text-slate-300 text-sm"
                                    style={{ paddingLeft: '2rem' }}
                                >
                                    <div className="flex items-center gap-2">
                                        <div className="flex items-center">
                                            {childHasSchedules && (
                                                <button
                                                    onClick={() => toggleExpand(child.category_id)}
                                                    className="mr-2 text-slate-400 hover:text-sky-400 transition-colors cursor-pointer text-xs"
                                                    aria-label={`${childIsExpanded ? 'Collapse' : 'Expand'} ${child.category_name}`}
                                                >
                                            {childIsExpanded ? '▼' : '▶'}
                                        </button>
                                            )}
                                            {child.category_name}
                                        </div>
                                        <button
                                            onClick={() => openReallocation(child)}
                                            className="text-xs px-1.5 py-0.5 rounded text-slate-500 hover:text-sky-400 hover:bg-ocean-700 transition-colors cursor-pointer"
                                            aria-label={`Reallocate from ${child.category_name}`}
                                        >
                                            Reallocate
                                        </button>
                                    </div>
                                </td>
                                <td className="px-4 py-2.5 text-right text-sky-400/80 text-sm">
                                    {renderPlanned(child)}
                                </td>
                                <td className="px-4 py-2.5 text-right text-teal-400/80 text-sm">
                                    {parseFloat(child.actual) !== 0 ? (
                                        <Link to={`/transactions?category_id=${child.category_id}&status=cleared`} className="hover:underline">
                                            {fmtAmount(child.actual)}
                                        </Link>
                                    ) : fmtAmount(child.actual)}
                                </td>
                                <td
                                    className="px-4 py-2.5 text-right text-sm"
                                    style={remainingStyle(child.remaining)}
                                >
                                    {fmtAmount(child.remaining)}
                                </td>
                                <td className="px-4 py-2.5 text-right text-slate-400 text-sm">
                                    {parseFloat(child.pending) !== 0 ? (
                                        <Link to={`/transactions?category_id=${child.category_id}&status=pending`} className="hover:underline cursor-pointer">
                                            {fmtAmount(child.pending)}
                                        </Link>
                                    ) : child.pending}
                                </td>
                            </tr>
                            {renderScheduleRows(child, 'pl-10 pr-4')}
                        </React.Fragment>
                    )
                })}
            </React.Fragment>
        )
    }

    // --- CSV export ---
    // CSV mirrors the displayed grouping when group sections are active.
    const showGrouped = !filterGroup && groupedSections.length > 1
    const exportCsv = () => {
        const header = ['Category', 'Planned', 'Actual', 'Remaining', 'Pending']
        const csvRows: string[][] = []
        const addRow = (r: PlanRow, indent = false) =>
            csvRows.push([`${indent ? '  ' : ''}${r.category_name}`, r.planned, r.actual, r.remaining, r.pending])

        if (showGrouped) {
            for (const { group: g, entries } of groupedSections) {
                csvRows.push([`-- ${g} --`])
                for (const { parent, children } of entries) {
                    addRow(parent)
                    children.forEach(c => addRow(c, true))
                }
            }
        } else {
            for (const pr of parentRows) {
                addRow(pr)
                childrenOf(pr.category_id).forEach(c => addRow(c, true))
            }
        }
        for (const { label, totals: t } of footerLines) {
            csvRows.push([label, ...[t.planned, t.actual, t.remaining, t.pending].map(n => n.toFixed(2))])
        }

        downloadCsv(buildCsvContent([header, ...csvRows]), `tidal-plan-${month}-${year}.csv`)
    }

    return (
        <Layout>
            <div className="max-w-5xl mx-auto">

                {/* Month navigation — h2 required by tests (getByRole heading level 2) */}
                <div className="flex items-center justify-between mb-6 no-print">
                    <button
                        onClick={handlePrev}
                        className="bg-ocean-800 hover:bg-ocean-700 border border-ocean-600 text-slate-300 hover:text-sky-400 px-4 py-2 rounded-lg transition-colors cursor-pointer text-sm font-medium whitespace-nowrap"
                    >
                        {'< Prev'}
                    </button>
                    <h2 className="text-xl sm:text-2xl text-center font-bold text-slate-100" style={{ display: 'inline', margin: '0 1rem' }}>
                        {formatMonth(year, month)}
                    </h2>
                    <button
                        onClick={handleNext}
                        className="bg-ocean-800 hover:bg-ocean-700 border border-ocean-600 text-slate-300 hover:text-sky-400 px-4 py-2 rounded-lg transition-colors cursor-pointer text-sm font-medium whitespace-nowrap"
                    >
                        {'Next >'}
                    </button>
                </div>

                {/* Budget group filter + export buttons */}
                <div className="flex flex-wrap justify-end items-end sm:items-center gap-3 sm:gap-4 mb-4 no-print">
                    <div className="max-sm:grow">
                        <label htmlFor="filterGroup" className="label-base">Budget group</label>
                        <select
                            id="filterGroup"
                            value={filterGroup}
                            onChange={(e) => setFilterGroup(e.target.value)}
                            className="input-base"
                        >
                            <option value="">All</option>
                            <option value="UK">UK</option>
                            <option value="España">España</option>
                        </select>
                    </div>
                    <button
                        onClick={() => window.print()}
                        className="btn-ghost border border-ocean-600 rounded-lg px-3 py-2 max-sm:py-3 max-sm:grow whitespace-nowrap"
                        aria-label="Download PDF"
                    >
                        Download PDF
                    </button>
                    <button
                        onClick={exportCsv}
                        className="btn-ghost border border-ocean-600 rounded-lg px-3 py-2 max-sm:py-3 max-sm:grow whitespace-nowrap"
                        aria-label="Export CSV"
                    >
                        Export CSV
                    </button>
                </div>

                {/* Reallocation form — shown when a Reallocate button is clicked */}
                {reallocatingFrom && (
                    <div ref={reallocationFormRef} className="mb-6">
                        <AddReallocationForm
                            key={reallocatingFrom.category_id}
                            fromCategoryId={reallocatingFrom.category_id}
                            fromCategoryName={reallocatingFrom.category_name}
                            year={year}
                            month={month}
                            maxAmount={reallocatingFrom.remaining}
                            onReallocationAdded={handleReallocationAdded}
                            onCancel={() => setReallocatingFrom(null)}
                        />
                    </div>
                )}

                {rows.length === 0 ? (
                    <div className="text-center py-20">
                        <p aria-hidden="true" className="text-5xl mb-4">📊</p>
                        <p className="text-slate-400 text-lg">
                            No activity this month. Add a schedule or transaction to get started.
                        </p>
                    </div>
                ) : (
                    // Vertical scrolling is contained within this wrapper
                    // (max-h-[calc(100vh-200px)]) so `sticky top-0` on the
                    // <thead> keeps the column headers visible as the user
                    // scrolls. Sticky needs the scrolling ancestor to be this
                    // overflow-auto container — on a <tr> inside an
                    // overflow-x-only wrapper it silently does nothing.
                    //
                    // On phones, .plan-scroller / .plan-table (index.css) stack
                    // each row instead: name on one line, its four figures below,
                    // so nothing needs sliding sideways.
                    <div className="plan-scroller overflow-x-auto overflow-y-auto max-h-[max(20rem,calc(100vh-200px))] rounded-xl border border-ocean-700 bg-ocean-800">
                        <table className="plan-table w-full text-sm min-w-[480px]">
                            <thead className="sticky top-0 z-10 bg-ocean-950">
                                <tr className="border-b border-ocean-700 bg-ocean-950">
                                    <th className="text-left px-4 py-3 text-slate-400 font-medium">Category</th>
                                    <th className="text-right px-4 py-3 text-sky-400 font-medium">Planned</th>
                                    <th className="text-right px-4 py-3 text-teal-400 font-medium">Actual</th>
                                    <th className="text-right px-4 py-3 text-slate-400 font-medium">Remaining</th>
                                    <th className="text-right px-4 py-3 font-medium" style={{ color: '#f59e0b' }}>Pending</th>
                                </tr>
                            </thead>
                            <tbody>
                                {/* Render grouped sections only when "All" is selected AND there
                                    are multiple distinct groups. A single group (e.g. only "General")
                                    doesn't benefit from section headers. */}
                                {!filterGroup && groupedSections.length > 1 ? (
                                    groupedSections.map(({ group: sectionGroup, entries }) => {
                                        // Compute subtotals for all rows in this group section.
                                        // Include both parent rows and their children.
                                        const allSectionRows = entries.flatMap(({ parent, children }) => [parent, ...children])
                                        const subtotalLines = totalLines(monthTotals(allSectionRows), groupLabels(sectionGroup))
                                        const fmt2 = (v: number) => v === 0 ? '—' : fmtCurrency(v)

                                        return (
                                            <React.Fragment key={sectionGroup}>
                                                {/* Group section header */}
                                                <tr className="bg-ocean-950/60">
                                                    <td colSpan={5} className="px-4 py-2 text-slate-500 text-xs font-semibold tracking-wider uppercase">
                                                        ── {sectionGroup} ──
                                                    </td>
                                                </tr>
                                                {entries.map(({ parent, children }) =>
                                                    renderParentAndChildren(parent, children, sectionGroup)
                                                )}
                                                {/* Group subtotal row(s) */}
                                                {subtotalLines.map(({ label, totals: t, colourRemaining }) => (
                                                    <tr key={label} className="bg-ocean-700/40 border-b border-ocean-600">
                                                        <td className="px-4 py-2.5 text-slate-300 font-semibold text-sm">
                                                            {label}
                                                        </td>
                                                        <td className="px-4 py-2.5 text-right text-sky-400 font-semibold text-sm">
                                                            {fmt2(t.planned)}
                                                        </td>
                                                        <td className="px-4 py-2.5 text-right text-teal-400 font-semibold text-sm">
                                                            {fmt2(t.actual)}
                                                        </td>
                                                        <td
                                                            className="px-4 py-2.5 text-right font-semibold text-sm"
                                                            style={colourRemaining ? remainingStyle(t.remaining.toFixed(2)) : { color: 'grey' }}
                                                        >
                                                            {fmt2(t.remaining)}
                                                        </td>
                                                        <td className="px-4 py-2.5 text-right font-semibold text-sm" style={{ color: '#f59e0b' }}>
                                                            {fmt2(t.pending)}
                                                        </td>
                                                    </tr>
                                                ))}
                                            </React.Fragment>
                                        )
                                    })
                                ) : (
                                    parentRows.map(parent => renderParentAndChildren(parent))
                                )}
                            </tbody>

                            {/* Totals footer */}
                            {footerLines.length > 0 && (
                                <tfoot>
                                    {footerLines.map(({ label, totals: t, colourRemaining }, idx) => (
                                        <tr key={label} className={`${idx === 0 ? 'border-t-2 border-ocean-600' : 'border-t border-ocean-700'} bg-ocean-950`}>
                                            <td className="px-4 py-3 text-slate-100 font-bold">{label}</td>
                                            <td className="px-4 py-3 text-right text-sky-400 font-bold">{fmtCurrency(t.planned)}</td>
                                            <td className="px-4 py-3 text-right text-teal-400 font-bold">{fmtCurrency(t.actual)}</td>
                                            <td
                                                className="px-4 py-3 text-right font-bold"
                                                style={colourRemaining ? remainingStyle(t.remaining.toFixed(2)) : { color: 'grey' }}
                                            >
                                                {fmtCurrency(t.remaining)}
                                            </td>
                                            <td className="px-4 py-3 text-right text-slate-400 font-bold">{fmtCurrency(t.pending)}</td>
                                        </tr>
                                    ))}
                                </tfoot>
                            )}
                        </table>
                    </div>
                )}

                {/* Reallocation history for this month */}
                <div ref={reallocationsRef}>
                {reallocationsFailed && (
                    <p role="alert" className="mt-6 text-sm text-coral-400 no-print">
                        Could not load this month's reallocations.{' '}
                        <button type="button" onClick={fetchReallocations} className="text-sky-400 hover:underline cursor-pointer">
                            Try again
                        </button>
                    </p>
                )}
                {reallocations.length > 0 && (
                    <div className="mt-6">
                        <h3 className="text-sm font-semibold text-slate-400 mb-3 uppercase tracking-wider">
                            Reallocations this month
                        </h3>
                        {/* Build name lookup once rather than calling rows.find() per entry */}
                        {(() => {
                            const catNameMap = new Map(rows.map(r => [r.category_id, r.category_name]))
                            return (
                        <ul className="space-y-2">
                            {reallocations.map(r => {
                                const fromName = catNameMap.get(r.from_category_id) ?? r.from_category_id
                                const toName = catNameMap.get(r.to_category_id) ?? r.to_category_id
                                return (
                                    <li key={r.id} className="text-sm text-slate-300 bg-ocean-800 border border-ocean-700 rounded-lg px-4 py-2.5">
                                        <span className="text-sky-400 font-medium">{fmtAmount(r.amount)}</span>
                                        {' moved from '}
                                        <span className="text-slate-100">{fromName}</span>
                                        {' to '}
                                        <span className="text-slate-100">{toName}</span>
                                        {' — '}
                                        <span className="text-slate-400 italic">{r.reason}</span>
                                    </li>
                                )
                            })}
                        </ul>
                            )
                        })()}
                    </div>
                )}
                </div>
            </div>
        </Layout>
    )
}

export default MonthlyPlanView
