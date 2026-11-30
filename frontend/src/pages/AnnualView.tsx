// pages/AnnualView.tsx
//
// Purpose: Annual budget view — spreadsheet-style table showing, for every
//          active category across all 12 months of a year, actual amounts
//          for months that are over and planned amounts from this month on.
//          Wrapped in Layout for navigation.
//
// How data flows:
//   Calls GET /api/v1/plan/{year} which returns an AnnualPlan: { year, months[12] }.
//   Each MonthlyPlan already has rows with planned amounts per category.
//   This component aggregates those 12 × N rows into a single table.
//
// Table structure:
//   Header row : Category | Jan | Feb | … | Dec | Total
//   Body rows  : one row per active category (parent rows first, children indented)
//   Footer rows: Net (GBP) / Net (EUR) … — income − expenses per month, one row
//                per currency (never adds £ to €, or income to expenses)
//
// Display rules:
//   - Months that are over show actual (cleared/reconciled) amounts, marked
//     "actual" in the header and linking to that month's transactions; the
//     current and future months show planned amounts. These are exactly the
//     figures the closing balance counts, so the rows add up to it.
//   - Except months before the user's "Tracking started" date (saved via
//     PUT /plan/tracking-start): nothing was recorded then, so they stay
//     planned instead of looking like months where nothing was spent.
//   - Only show categories with at least one non-zero shown amount in the year.
//     Zero-activity categories are filtered out to keep the table readable.
//   - Child categories are indented (pl-8) with a teal-500 left border.
//   - Zero amounts show as "—" rather than "0.00" to reduce visual noise.
//   - Amounts shown without currency symbol — just the number (e.g. "950.00").
//   - The annual total column sums all 12 months for each category.
//   - The footer nets income against expenses per month, per currency.
//
// Year navigation:
//   < Prev and Next > buttons decrement/increment the year state.
//   The useEffect re-runs whenever year changes, triggering a new fetch.
//   Defaults to the current calendar year.
//
// Opening balance carry-forward:
//   A group with no opening balance offers "Use {year - 1} closing". On click
//   it fetches the previous year's plan, computes that group's December
//   closing with the same cash flow rules (lib/cashFlow.ts) and saves it as
//   this year's opening balance. If the previous year isn't over yet, the
//   figure includes planned amounts, so it's flagged as an estimate.

import axios from 'axios'
import React, { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import Layout from '../components/Layout'
import { annualPlanCache } from '../lib/annualPlanCache'
import { fmtCurrency, fmtAmount } from '../lib/formatting'
import { GROUP_ORDER, defaultGroupCurrency } from '../lib/budgetGroups'
import { getApiBaseUrl } from '../lib/api'
import { buildCsvContent, downloadCsv } from '../lib/csvExport'
import {
    aggregateByCategory,
    computeClosingBalances,
    incomeCategoryIds,
    netByCurrency,
    showsActuals,
    withActualsForPastMonths,
    type CategoryYear,
} from '../lib/cashFlow'
import type { AnnualPlan } from '../lib/planTypes'

// --- Display helpers ---

const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
                    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

// Alias fmtAmount as fmt for shorter usage in this file.
const fmt = fmtAmount

// Non-zero planned amounts render as /schedules links with comma formatting.
// When categoryId is provided, the link drills down to that category's schedules.
function fmtPlanned(amount: string, categoryId?: string): React.ReactNode {
    const n = parseFloat(amount)
    if (n === 0) return '—'
    const to = categoryId
        ? `/schedules?${new URLSearchParams({ category_id: categoryId }).toString()}`
        : '/schedules'
    return <Link to={to} className="hover:underline">{fmtCurrency(n)}</Link>
}

// Non-zero actual amounts (months that are over) link to that category's
// transactions for the month, so an odd figure can be traced to what made it.
function fmtActual(amount: string, categoryId: string, year: number, monthIdx: number): React.ReactNode {
    const n = parseFloat(amount)
    if (n === 0) return '—'
    const mm = String(monthIdx + 1).padStart(2, '0')
    const lastDay = new Date(year, monthIdx + 1, 0).getDate()
    const params = new URLSearchParams({
        category_id: categoryId,
        date_from: `${year}-${mm}-01`,
        date_to: `${year}-${mm}-${String(lastDay).padStart(2, '0')}`,
    })
    return <Link to={`/transactions?${params.toString()}`} className="hover:underline">{fmtCurrency(n)}</Link>
}

// Bounds for the "Tracking started" date (ISO strings compare correctly).
// Mirrors the backend's TrackingStart validation.
const TRACKING_START_MIN = '2000-01-01'
const TRACKING_START_MAX = '2100-12-31'

// Sum an array of decimal strings, return a 2-decimal-place string.
function sumAmounts(amounts: string[]): string {
    return amounts.reduce((acc, a) => acc + parseFloat(a), 0).toFixed(2)
}

// Session cache key — group '' means unfiltered
const planCacheKey = (year: number, group: string) => `${year}:${group}`

// GET /plan/{year}, through the session cache.
async function fetchAnnualPlan(year: number, group: string): Promise<AnnualPlan> {
    const cacheKey = planCacheKey(year, group)
    const cached = annualPlanCache.get(cacheKey)
    if (cached) return cached

    const token = localStorage.getItem('access_token')
    const params: Record<string, string> = {}
    if (group) params.group = group
    const res = await axios.get(`${getApiBaseUrl()}/api/v1/plan/${year}`, {
        headers: { Authorization: `Bearer ${token}` },
        params,
    })
    annualPlanCache.set(cacheKey, res.data)
    return res.data
}

// =============================================================================
// Component
// =============================================================================

function AnnualView() {
    const [year, setYear] = useState(new Date().getFullYear())
    const [annualPlan, setAnnualPlan] = useState<AnnualPlan | null>(null)
    const [loading, setLoading] = useState(true)
    const [showCashFlow, setShowCashFlow] = useState(true)
    // Editing state for opening balance inline edit
    const [editingOBGroup, setEditingOBGroup] = useState<string | null>(null)
    const [editingOBValue, setEditingOBValue] = useState('')
    // Carry-forward: which group is being carried / last failed
    const [carryingGroup, setCarryingGroup] = useState<string | null>(null)
    const [carryErrorGroup, setCarryErrorGroup] = useState<string | null>(null)
    const [error, setError] = useState<string | null>(null)
    // Budget group filter — '' means no filter
    const [filterGroup, setFilterGroup] = useState('')

    // Re-runs whenever year or group changes.
    // Cache key includes group so different filters get separate cache entries.
    useEffect(() => {
        // Synchronous cache hit: render straight away with no loading flash
        const cached = annualPlanCache.get(planCacheKey(year, filterGroup))
        if (cached) {
            setAnnualPlan(cached)
            setLoading(false)
            setError(null)
            return
        }

        setLoading(true)
        setError(null)
        fetchAnnualPlan(year, filterGroup)
            .then(setAnnualPlan)
            .catch(() => {
                setError('Could not load annual plan. Please try again.')
            })
            .finally(() => {
                setLoading(false)
            })
    }, [year, filterGroup])

    // Drop every cached year (opening balances feed the next year's carry-
    // forward too) and fetch this one fresh. Never throws: a failure shows
    // the page error, and loading always ends.
    const reloadPlan = async () => {
        annualPlanCache.clear()
        setLoading(true)
        try {
            setAnnualPlan(await fetchAnnualPlan(year, filterGroup))
            setError(null)
        } catch {
            setError('Could not load annual plan. Please try again.')
        } finally {
            setLoading(false)
        }
    }

    // Save (or, with null, clear) the tracking start date, then reload: it
    // changes which months show actuals in every year.
    //
    // The input keeps a draft while it has focus and saves on blur / Enter:
    // a date input fires change mid-typing (typing the year "2026" passes
    // through 0002, 0020, 0202), so saving on every change would store
    // bogus dates.
    //
    // Two more guards on blur:
    //   - A date with one segment cleared reports value '' (with
    //     validity.badInput set), exactly like a deliberately cleared field.
    //     Only a truly empty field clears the date; a half-edited one reverts.
    //   - A half-typed year (0020-…) is a valid date to the browser, so years
    //     outside TRACKING_START_MIN/MAX are rejected (the backend checks too).
    const [trackingError, setTrackingError] = useState<string | null>(null)
    const [trackingDraft, setTrackingDraft] = useState<string | null>(null)
    const commitTrackingDraft = async (input: HTMLInputElement) => {
        const draft = trackingDraft
        setTrackingDraft(null)
        if (draft === null || draft === (annualPlan?.tracking_start_date ?? '')) return
        if (draft === '' && input.validity?.badInput) return
        if (draft !== '' && (draft < TRACKING_START_MIN || draft > TRACKING_START_MAX)) {
            setTrackingError('Enter a date between 2000 and 2100.')
            return
        }
        await saveTrackingStart(draft || null)
    }
    const saveTrackingStart = async (value: string | null) => {
        try {
            const token = localStorage.getItem('access_token')
            await axios.put(`${getApiBaseUrl()}/api/v1/plan/tracking-start`,
                { tracking_start_date: value }, { headers: { Authorization: `Bearer ${token}` } })
            setTrackingError(null)
            await reloadPlan()
        } catch {
            setTrackingError('Could not save. Try again.')
        }
    }

    // Create or update a group's opening balance. Throws on failure.
    const saveOpeningBalance = async (groupName: string, value: string) => {
        const token = localStorage.getItem('access_token')
        const headers = { Authorization: `Bearer ${token}` }
        const ob = annualPlan?.opening_balances?.find(b => b.group === groupName)
        const currency = ob?.currency ?? defaultGroupCurrency(groupName)

        if (ob) {
            await axios.put(`${getApiBaseUrl()}/api/v1/opening-balances/${ob.id}`,
                { opening_balance: value }, { headers })
        } else {
            await axios.post(`${getApiBaseUrl()}/api/v1/opening-balances`,
                { group: groupName, year, opening_balance: value, currency }, { headers })
        }
    }

    // Commit the inline edit input
    const commitOpeningBalanceEdit = async (groupName: string) => {
        try {
            await saveOpeningBalance(groupName, editingOBValue)
        } catch {
            setEditingOBGroup(null)
            return
        }
        setEditingOBGroup(null)
        await reloadPlan()
    }

    // Carry the previous year's December closing forward as this year's
    // opening balance. rowsGroup mirrors how the closing row is computed
    // (see computeClosingBalances): one group's rows, or null for all.
    //
    // The previous year is fetched unfiltered: /plan?group= only filters
    // budgets, and with every budget present the group resolution matches
    // the unfiltered view's.
    //
    // Only a failure to compute or save counts as "could not carry forward".
    // Once saved, a failed reload is a load error — offering a retry then
    // would just 409 against the balance that now exists.
    const carryForwardOpeningBalance = async (groupName: string, rowsGroup: string | null) => {
        setCarryingGroup(groupName)
        setCarryErrorGroup(null)
        try {
            const prevPlan = await fetchAnnualPlan(year - 1, '')
            const closing = computeClosingBalances(prevPlan, groupName, rowsGroup)[11]
            await saveOpeningBalance(groupName, closing.toFixed(2))
        } catch {
            setCarryErrorGroup(groupName)
            return
        } finally {
            setCarryingGroup(null)
        }
        await reloadPlan()
    }

    // Renders the opening balance cell content — editable inline.
    // rowsGroup is passed through to carry-forward (see above).
    const renderOBCell = (groupName: string, rowsGroup: string | null) => {
        const ob = annualPlan?.opening_balances?.find(b => b.group === groupName)
        const amount = ob ? parseFloat(ob.opening_balance) : 0

        if (editingOBGroup === groupName) {
            return (
                <input
                    type="number"
                    step="0.01"
                    value={editingOBValue}
                    onChange={(e) => setEditingOBValue(e.target.value)}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter') commitOpeningBalanceEdit(groupName)
                        if (e.key === 'Escape') setEditingOBGroup(null)
                    }}
                    onBlur={() => commitOpeningBalanceEdit(groupName)}
                    className="input-base text-sm text-right w-32 px-2 py-0.5"
                    autoFocus
                />
            )
        }

        const editButton = (
            <button
                onClick={() => {
                    setEditingOBGroup(groupName)
                    setEditingOBValue(ob ? ob.opening_balance : '')
                }}
                className="group/ob inline-flex items-center gap-1 cursor-pointer hover:text-sky-400 transition-colors"
            >
                {!ob ? (
                    <span className="text-slate-500 italic">Set opening balance</span>
                ) : (
                    <span className={amount >= 0 ? 'text-teal-400' : 'text-danger'}>{fmtCurrency(amount)}</span>
                )}
                <span className="text-slate-600 opacity-0 group-hover/ob:opacity-100 transition-opacity text-xs">✏️</span>
            </button>
        )

        if (ob) return editButton

        // Before the previous year ends, its closing still includes planned amounts
        const prevYearUnfinished = year - 1 >= new Date().getFullYear()

        return (
            <span className="inline-flex flex-wrap items-center justify-end gap-3">
                {editButton}
                <button
                    onClick={() => carryForwardOpeningBalance(groupName, rowsGroup)}
                    disabled={carryingGroup !== null}
                    className="text-sky-400 hover:text-sky-300 underline underline-offset-2 cursor-pointer disabled:opacity-50 no-print"
                >
                    {`Use ${year - 1} closing`}
                </button>
                {prevYearUnfinished && (
                    <span className="text-xs text-slate-500 no-print">
                        estimate — {year - 1} isn't over yet
                    </span>
                )}
                {carryErrorGroup === groupName && (
                    <span role="alert" className="text-xs text-coral-400">
                        Could not carry forward. Please try again.
                    </span>
                )}
            </span>
        )
    }

    // --- Early returns ---

    if (loading) {
        return (
            <Layout>
                <p className="text-slate-400 text-center py-20 text-lg">
                    Building your annual plan... (this may take a moment)
                </p>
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

    // --- Aggregate planned and actual amounts per category across all 12 months ---
    //
    // catMap: category_id → { name, parentId, group, isIncome, amounts[12], actuals[12] }
    // amounts[i] = planned amount for month i+1 (amounts[0] = January).
    //
    // amounts[] is then swapped to what the table shows: actuals for months
    // that are over, planned from this month on (withActualsForPastMonths).
    // Cash flow is computed by computeClosingBalances from this same map with
    // the same rule, so the rows, totals and closing balance can't drift.
    type CatData = CategoryYear
    const today = new Date()
    const trackingStart = annualPlan?.tracking_start_date ?? null
    const plannedMap = annualPlan ? aggregateByCategory(annualPlan) : new Map<string, CatData>()
    const catMap = annualPlan
        ? withActualsForPastMonths(plannedMap, annualPlan.year, today, trackingStart)
        : new Map<string, CatData>()
    const isPast = (monthIdx: number) => showsActuals(year, monthIdx, today, trackingStart)
    // Category cell: actual (linked to transactions) for past months, else planned
    const fmtCell = (amount: string, categoryId: string, monthIdx: number) =>
        isPast(monthIdx) ? fmtActual(amount, categoryId, year, monthIdx) : fmtPlanned(amount, categoryId)
    // Row total: links to schedules only while it's purely planned. Once any
    // month shows actuals it mixes the two, and no single page explains it.
    const anyActualMonth = MONTH_ABBR.some((_, i) => isPast(i))
    const fmtRowTotal = (total: string, categoryId: string) =>
        !anyActualMonth ? fmtPlanned(total, categoryId)
            : parseFloat(total) === 0 ? '—' : fmtCurrency(parseFloat(total))
    const incomeIds = incomeCategoryIds(catMap)

    // Filter to categories that have at least one non-zero shown OR planned
    // amount. Checking planned too keeps a budget that went unspent in a month
    // that's over (its shown actual is 0) — under-spend is worth seeing.
    // Categories with nothing in any month add visual noise without value.
    //
    // Exception: also keep parent categories of any non-zero category, even
    // when the parent itself has zero amounts. Without this, a parent like
    // "Banking & Finance" (no direct spend, only children) would be excluded
    // and its children would render as orphan top-level rows instead of
    // nesting under the parent header. The backend sends synthetic parent
    // entries for exactly this purpose (plan.py Step 7b).
    //
    // Filtered to one group, only that group's rows count: /plan?group= still
    // sends every group's schedules and transactions, and the closing balance
    // and net footer count this group only, so the rows must match them.
    const inFilterGroup = (id: string) =>
        !filterGroup || (catMap.get(id)!.group ?? 'General') === filterGroup
    const hasAmounts = (id: string) =>
        inFilterGroup(id) &&
        [catMap.get(id)!, plannedMap.get(id)!].some((d) => d.amounts.some((a) => parseFloat(a) !== 0))
    const activeCats = [...catMap.entries()].filter(([id]) => {
        const hasActiveChildren = [...catMap.entries()].some(
            ([childId, cd]) => cd.parentId === id && hasAmounts(childId)
        )
        return hasAmounts(id) || hasActiveChildren
    }).map(([id, d]): [string, CatData] =>
        // A parent from another group kept only to head this group's children:
        // show it as a header without its own (uncounted) amounts
        inFilterGroup(id) ? [id, d] : [id, { ...d, amounts: Array<string>(12).fill('0.00') }])

    // --- Build display order: parents first, children indented below them ---
    // Same "promote orphaned children" pattern used in MonthlyPlanView:
    // if a child's parent is not in the active set, treat the child as a parent.
    const catIds = new Set(activeCats.map(([id]) => id))
    const parentCats = activeCats.filter(
        ([, d]) => d.parentId === null || !catIds.has(d.parentId)
    )
    const childrenOf = (parentId: string) =>
        activeCats.filter(([, d]) => d.parentId === parentId)

    // --- Group sections for "All" filter ---
    type AnnualEntry = [string, CatData]
    type AnnualGroupSection = { group: string; entries: { parent: AnnualEntry; children: AnnualEntry[] }[] }

    const annualGroupSections: AnnualGroupSection[] = []

    if (!filterGroup) {
        const byGroup = new Map<string, { parent: AnnualEntry; children: AnnualEntry[] }[]>()
        for (const entry of parentCats) {
            const [parentId, parentData] = entry
            const children = childrenOf(parentId)

            if (children.length === 0) {
                const g = parentData.group ?? 'General'
                if (!byGroup.has(g)) byGroup.set(g, [])
                byGroup.get(g)!.push({ parent: entry, children: [] })
            } else {
                const childrenByGroup = new Map<string, AnnualEntry[]>()
                for (const child of children) {
                    const cg = child[1].group ?? 'General'
                    if (!childrenByGroup.has(cg)) childrenByGroup.set(cg, [])
                    childrenByGroup.get(cg)!.push(child)
                }
                if (parentData.group) {
                    const matching = childrenByGroup.get(parentData.group) ?? []
                    const general = parentData.group !== 'General' ? (childrenByGroup.get('General') ?? []) : []
                    if (!byGroup.has(parentData.group)) byGroup.set(parentData.group, [])
                    byGroup.get(parentData.group)!.push({ parent: entry, children: [...matching, ...general] })
                    for (const [cg, cgChildren] of childrenByGroup) {
                        if (cg !== parentData.group && cg !== 'General') {
                            if (!byGroup.has(cg)) byGroup.set(cg, [])
                            byGroup.get(cg)!.push({ parent: entry, children: cgChildren })
                        }
                    }
                } else {
                    for (const [cg, cgChildren] of childrenByGroup) {
                        if (!byGroup.has(cg)) byGroup.set(cg, [])
                        byGroup.get(cg)!.push({ parent: entry, children: cgChildren })
                    }
                }
            }
        }
        for (const g of GROUP_ORDER) {
            const entries = byGroup.get(g)
            if (entries && entries.length > 0) annualGroupSections.push({ group: g, entries })
        }
        for (const [g, entries] of byGroup) {
            if (!(GROUP_ORDER as readonly string[]).includes(g) && entries.length > 0) annualGroupSections.push({ group: g, entries })
        }
    }
    const showAnnualGroupSections = !filterGroup && annualGroupSections.length > 1

    // --- Footer: net (income − expenses) per month, one row per currency ---
    // A group's currency is its opening balance's, else the default (España €,
    // else £). Filtered to one group, count only that group — like the closing
    // balance, since /plan?group= still sends other groups' schedules.
    const groupCurrency = (g: string) =>
        annualPlan?.opening_balances?.find((b) => b.group === g)?.currency ?? defaultGroupCurrency(g)
    const currencyOrder = [...new Set(GROUP_ORDER.map(groupCurrency))]
    const rank = (c: string) => (currencyOrder.includes(c) ? currencyOrder.indexOf(c) : currencyOrder.length)
    const netRows = [...netByCurrency(catMap, groupCurrency, filterGroup || null)]
        .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
        .map(([currency, months]) => ({
            label: `Net (${currency})`,
            months,
            total: Math.round(months.reduce((s, n) => s + n, 0) * 100) / 100,
        }))

    // --- CSV export ---
    // When group sections are active, the CSV mirrors the displayed grouping
    // (group header → entries → subtotals per group). Otherwise, flat order.
    const exportCsv = () => {
        const header = ['Category', ...MONTH_ABBR.map((m, i) => (isPast(i) ? `${m} (actual)` : m)), 'Total']
        const csvRows: string[][] = []

        const addEntry = ({ parent: [, parentData], children }: { parent: [string, CatData]; children: [string, CatData][] }) => {
            csvRows.push([parentData.name, ...parentData.amounts, sumAmounts(parentData.amounts)])
            for (const [, childData] of children) {
                csvRows.push([`  ${childData.name}`, ...childData.amounts, sumAmounts(childData.amounts)])
            }
        }

        if (showAnnualGroupSections) {
            for (const { group: g, entries } of annualGroupSections) {
                csvRows.push([`-- ${g} --`])
                entries.forEach(addEntry)
            }
        } else {
            for (const [parentId, parentData] of parentCats) {
                csvRows.push([parentData.name, ...parentData.amounts, sumAmounts(parentData.amounts)])
                for (const [, childData] of childrenOf(parentId)) {
                    csvRows.push([`  ${childData.name}`, ...childData.amounts, sumAmounts(childData.amounts)])
                }
            }
        }
        for (const { label, months, total } of netRows) {
            csvRows.push([label, ...months.map((n) => n.toFixed(2)), total.toFixed(2)])
        }

        downloadCsv(buildCsvContent([header, ...csvRows]), `tidal-annual-${year}.csv`)
    }

    return (
        <Layout>
            <div className="w-full px-4">

                {/* Year navigation */}
                <div className="flex items-center justify-between mb-6 no-print">
                    <button
                        onClick={() => setYear((y) => y - 1)}
                        className="bg-ocean-800 hover:bg-ocean-700 border border-ocean-600 text-slate-300 hover:text-sky-400 px-4 py-2 rounded-lg transition-colors cursor-pointer text-sm font-medium"
                    >
                        {'< Prev'}
                    </button>
                    <h2 className="text-2xl font-bold text-slate-100">{year}</h2>
                    <button
                        onClick={() => setYear((y) => y + 1)}
                        className="bg-ocean-800 hover:bg-ocean-700 border border-ocean-600 text-slate-300 hover:text-sky-400 px-4 py-2 rounded-lg transition-colors cursor-pointer text-sm font-medium"
                    >
                        {'Next >'}
                    </button>
                </div>

                {/* Budget group filter + export buttons */}
                <div className="flex justify-end items-center gap-4 mb-4 no-print">
                    <label className="flex items-center gap-2 text-sm text-slate-300 cursor-pointer">
                        <input
                            type="checkbox"
                            checked={showCashFlow}
                            onChange={(e) => setShowCashFlow(e.target.checked)}
                            className="accent-sky-500"
                        />
                        Show cash flow
                    </label>
                    <div>
                        <label htmlFor="trackingStart" className="label-base">Tracking started</label>
                        <input
                            id="trackingStart"
                            type="date"
                            value={trackingDraft ?? annualPlan?.tracking_start_date ?? ''}
                            onChange={(e) => setTrackingDraft(e.target.value)}
                            onBlur={(e) => commitTrackingDraft(e.currentTarget)}
                            min={TRACKING_START_MIN}
                            max={TRACKING_START_MAX}
                            onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }}
                            className="input-base"
                            title="The day you started recording every transaction. Months before it show planned amounts."
                        />
                        {trackingError && <p className="text-danger text-xs mt-1">{trackingError}</p>}
                    </div>
                    <div>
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
                        className="btn-ghost border border-ocean-600 rounded-lg px-3 py-2"
                        aria-label="Download PDF"
                    >
                        Download PDF
                    </button>
                    <button
                        onClick={exportCsv}
                        className="btn-ghost border border-ocean-600 rounded-lg px-3 py-2"
                        aria-label="Export CSV"
                    >
                        Export CSV
                    </button>
                </div>

                {/* Empty state — shown when no categories have any planned amounts */}
                {activeCats.length === 0 ? (
                    <div className="text-center py-20">
                        <p aria-hidden="true" className="text-5xl mb-4">📅</p>
                        <p className="text-slate-400 text-lg">
                            No scheduled amounts for {year}. Add a schedule to get started.
                        </p>
                    </div>
                ) : (

                    // Spreadsheet table — scrolls horizontally on small screens.
                    // min-w-[900px] prevents the table from collapsing before scroll kicks in.
                    //
                    // Vertical scrolling is also contained within this wrapper
                    // (max-h-[calc(100vh-200px)]) so the <thead> can use
                    // `sticky top-0` to remain visible as the user scrolls
                    // down a tall table. Sticky positioning requires the
                    // sticky element's nearest scrolling ancestor to be this
                    // overflow-auto container — putting sticky on a <tr>
                    // inside an overflow-x-only wrapper doesn't work.
                    <div className="overflow-x-auto overflow-y-auto max-h-[calc(100vh-200px)] rounded-xl border border-ocean-700 bg-ocean-800">
                        <table className="w-full text-sm min-w-[900px]">
                            <thead className="sticky top-0 z-10 bg-ocean-950">
                                <tr className="border-b border-ocean-700 bg-ocean-950">
                                    <th className="text-left px-4 py-3 text-slate-400 font-medium sticky left-0 z-20 bg-ocean-950">Category</th>
                                    {MONTH_ABBR.map((m, i) => (
                                        <th key={m} className="text-right px-3 py-3 text-sky-400 font-medium">
                                            {m}
                                            {isPast(i) && (
                                                <span className="block text-[10px] font-normal uppercase tracking-wide text-slate-500">actual</span>
                                            )}
                                        </th>
                                    ))}
                                    <th className="text-right px-4 py-3 text-teal-400 font-medium">Total</th>
                                </tr>
                            </thead>
                            <tbody>
                                {showAnnualGroupSections ? (
                                    annualGroupSections.map(({ group: sectionGroup, entries }) => {
                                        // Cash flow: opening balance → closing balance per month,
                                        // counting only this group's categories (see lib/cashFlow.ts)
                                        const closingBalances = annualPlan
                                            ? computeClosingBalances(annualPlan, sectionGroup, sectionGroup, today, catMap)
                                            : Array<number>(12).fill(0)

                                        return (
                                            <React.Fragment key={sectionGroup}>
                                                {/* Group header */}
                                                <tr className="bg-ocean-950/60">
                                                    <td colSpan={14} className="px-4 py-2 text-slate-500 text-xs font-semibold tracking-wider uppercase sticky left-0 z-[5] bg-ocean-950">
                                                        ── {sectionGroup} ──
                                                    </td>
                                                </tr>

                                                {/* Cash flow: Opening Balance row — clickable to edit */}
                                                {showCashFlow && (
                                                    <tr className="bg-ocean-900/40 border-b border-ocean-700/30">
                                                        <td className="px-4 py-2 text-slate-400 text-sm italic sticky left-0 z-[5] bg-ocean-900">Opening Balance</td>
                                                        <td colSpan={12} className="px-3 py-2 text-right text-sm">
                                                            {renderOBCell(sectionGroup, sectionGroup)}
                                                        </td>
                                                        <td className="px-4 py-2"></td>
                                                    </tr>
                                                )}
                                                {/* Expense rows first, then income rows.
                                                    incomeCategoryIds() decides per row (own flag, or
                                                    an income parent's) — the same rule the closing
                                                    balance uses, so it adds exactly what's shown as
                                                    income. A mixed parent (e.g. "Property" with
                                                    Mortgage and Rent received) heads both halves: its
                                                    own amounts appear in its own section, and it's an
                                                    empty heading row in the other. */}
                                                {(() => {
                                                    type Entry = { parent: AnnualEntry; children: AnnualEntry[] }
                                                    const expenseEntries: Entry[] = []
                                                    const incomeEntries: Entry[] = []
                                                    const asHeading = ([id, d]: AnnualEntry): AnnualEntry =>
                                                        [id, { ...d, amounts: Array(12).fill('0.00') }]
                                                    for (const { parent, children } of entries) {
                                                        // An income parent's children all inherit income,
                                                        // so only a non-income parent can be mixed.
                                                        if (incomeIds.has(parent[0])) {
                                                            incomeEntries.push({ parent, children })
                                                            continue
                                                        }
                                                        const incomeChildren = children.filter(([id]) => incomeIds.has(id))
                                                        const expenseChildren = children.filter(([id]) => !incomeIds.has(id))
                                                        // Skip an expense half that would be an empty row (no
                                                        // own amounts, every child income)
                                                        if (expenseChildren.length > 0 || incomeChildren.length === 0 || hasAmounts(parent[0])) {
                                                            expenseEntries.push({ parent, children: expenseChildren })
                                                        }
                                                        if (incomeChildren.length > 0) {
                                                            incomeEntries.push({ parent: asHeading(parent), children: incomeChildren })
                                                        }
                                                    }

                                                    // Per-month subtotals for each sub-section
                                                    const expenseRows = expenseEntries.flatMap(({ parent, children }) => [parent, ...children])
                                                    const expenseMonthTotals = Array.from({ length: 12 }, (_, i) =>
                                                        expenseRows.reduce((s, [, d]) => s + parseFloat(d.amounts[i]), 0).toFixed(2)
                                                    )
                                                    const expenseTotal = sumAmounts(expenseMonthTotals)

                                                    const incomeRows = incomeEntries.flatMap(({ parent, children }) => [parent, ...children])
                                                    const incomeMonthTotals = Array.from({ length: 12 }, (_, i) =>
                                                        incomeRows.reduce((s, [, d]) => s + parseFloat(d.amounts[i]), 0).toFixed(2)
                                                    )
                                                    const incomeTotal = sumAmounts(incomeMonthTotals)

                                                    const renderEntry = ({ parent: [parentId, parentData], children }: { parent: AnnualEntry; children: AnnualEntry[] }) => {
                                                        const parentTotal = sumAmounts(parentData.amounts)
                                                        return (
                                                            <React.Fragment key={`${parentId}-${sectionGroup}`}>
                                                                <tr className="border-b border-ocean-700 hover:bg-ocean-700/40 transition-colors">
                                                                    <td className="px-4 py-3 text-slate-100 font-medium sticky left-0 z-[5] bg-ocean-900">{parentData.name}</td>
                                                                    {parentData.amounts.map((a, i) => (
                                                                        <td key={i} className="px-3 py-3 text-right text-sky-400">{fmtCell(a, parentId, i)}</td>
                                                                    ))}
                                                                    <td className="px-4 py-3 text-right text-teal-400 font-medium">{fmtRowTotal(parentTotal, parentId)}</td>
                                                                </tr>
                                                                {children.map(([childId, childData]) => {
                                                                    const childTotal = sumAmounts(childData.amounts)
                                                                    return (
                                                                        <tr key={childId} className="border-b border-ocean-700/50 bg-ocean-800/50 hover:bg-ocean-700/30 transition-colors">
                                                                            <td className="py-2.5 pl-8 pr-4 text-slate-300 text-sm border-l-2 border-teal-500 ml-4 sticky left-0 z-[5] bg-ocean-800">{childData.name}</td>
                                                                            {childData.amounts.map((a, i) => (
                                                                                <td key={i} className="px-3 py-2.5 text-right text-sky-400/80 text-sm">{fmtCell(a, childId, i)}</td>
                                                                            ))}
                                                                            <td className="px-4 py-2.5 text-right text-teal-400/80 text-sm">{fmtRowTotal(childTotal, childId)}</td>
                                                                        </tr>
                                                                    )
                                                                })}
                                                            </React.Fragment>
                                                        )
                                                    }

                                                    return (
                                                        <>
                                                            {expenseEntries.map(renderEntry)}
                                                            {expenseEntries.length > 0 && (
                                                                <tr className="bg-ocean-700/40 border-b border-ocean-600">
                                                                    <td className="px-4 py-2.5 text-slate-300 font-semibold text-sm sticky left-0 z-[5] bg-ocean-700">── {sectionGroup} Expenses Total ──</td>
                                                                    {expenseMonthTotals.map((t, i) => (
                                                                        <td key={i} className="px-3 py-2.5 text-right text-sky-400 font-semibold text-sm">{fmt(t)}</td>
                                                                    ))}
                                                                    <td className="px-4 py-2.5 text-right text-teal-400 font-semibold text-sm">{fmt(expenseTotal)}</td>
                                                                </tr>
                                                            )}
                                                            {incomeEntries.map(renderEntry)}
                                                            {incomeEntries.length > 0 && (
                                                                <tr className="bg-ocean-700/40 border-b border-ocean-600">
                                                                    <td className="px-4 py-2.5 text-slate-300 font-semibold text-sm sticky left-0 z-[5] bg-ocean-700">── {sectionGroup} Income Total ──</td>
                                                                    {incomeMonthTotals.map((t, i) => (
                                                                        <td key={i} className="px-3 py-2.5 text-right text-sky-400 font-semibold text-sm">{fmt(t)}</td>
                                                                    ))}
                                                                    <td className="px-4 py-2.5 text-right text-teal-400 font-semibold text-sm">{fmt(incomeTotal)}</td>
                                                                </tr>
                                                            )}
                                                        </>
                                                    )
                                                })()}

                                                {/* Cash flow: Closing Balance row */}
                                                {showCashFlow && (
                                                    <tr className="bg-ocean-900/40 border-b border-ocean-600">
                                                        <td className="px-4 py-2 text-slate-400 text-sm italic sticky left-0 z-[5] bg-ocean-900">Closing Balance</td>
                                                        {closingBalances.map((bal, i) => (
                                                            <td key={i} className={`px-3 py-2 text-right text-sm font-medium ${bal >= 0 ? 'text-teal-400' : 'text-danger'}`}>
                                                                {fmtCurrency(bal)}
                                                            </td>
                                                        ))}
                                                        <td className={`px-4 py-2 text-right text-sm font-medium ${closingBalances[11] >= 0 ? 'text-teal-400' : 'text-danger'}`}>
                                                            {fmtCurrency(closingBalances[11])} → {year + 1}
                                                        </td>
                                                    </tr>
                                                )}
                                            </React.Fragment>
                                        )
                                    })
                                ) : (
                                    (() => {
                                        // Compute cash flow for the flat view (single group or filtered)
                                        const flatGroup = filterGroup || 'General'
                                        // /plan?group= only filters budgets — schedules and
                                        // transactions from every group still arrive — so a
                                        // filtered view counts only its own group's rows.
                                        // Unfiltered (a single group section), count everything.
                                        const flatRowsGroup = filterGroup || null
                                        const flatClosing = annualPlan
                                            ? computeClosingBalances(annualPlan, flatGroup, flatRowsGroup, today, catMap)
                                            : Array<number>(12).fill(0)

                                        return (
                                            <>
                                                {/* Cash flow: Opening Balance — clickable */}
                                                {showCashFlow && (
                                                    <tr className="bg-ocean-900/40 border-b border-ocean-700/30">
                                                        <td className="px-4 py-2 text-slate-400 text-sm italic sticky left-0 z-[5] bg-ocean-900">Opening Balance</td>
                                                        <td colSpan={12} className="px-3 py-2 text-right text-sm">
                                                            {renderOBCell(flatGroup, flatRowsGroup)}
                                                        </td>
                                                        <td className="px-4 py-2"></td>
                                                    </tr>
                                                )}

                                                {parentCats.map(([parentId, parentData]) => {
                                                    const children = childrenOf(parentId)
                                                    const parentTotal = sumAmounts(parentData.amounts)
                                                    return (
                                                        <React.Fragment key={parentId}>
                                                            <tr className="border-b border-ocean-700 hover:bg-ocean-700/40 transition-colors">
                                                                <td className="px-4 py-3 text-slate-100 font-medium sticky left-0 z-[5] bg-ocean-900">{parentData.name}</td>
                                                                {parentData.amounts.map((a, i) => (
                                                                    <td key={i} className="px-3 py-3 text-right text-sky-400">{fmtCell(a, parentId, i)}</td>
                                                                ))}
                                                                <td className="px-4 py-3 text-right text-teal-400 font-medium">{fmtRowTotal(parentTotal, parentId)}</td>
                                                            </tr>
                                                            {children.map(([childId, childData]) => {
                                                                const childTotal = sumAmounts(childData.amounts)
                                                                return (
                                                                    <tr key={childId} className="border-b border-ocean-700/50 bg-ocean-800/50 hover:bg-ocean-700/30 transition-colors">
                                                                        <td className="py-2.5 pl-8 pr-4 text-slate-300 text-sm border-l-2 border-teal-500 ml-4 sticky left-0 z-[5] bg-ocean-800">{childData.name}</td>
                                                                        {childData.amounts.map((a, i) => (
                                                                            <td key={i} className="px-3 py-2.5 text-right text-sky-400/80 text-sm">{fmtCell(a, childId, i)}</td>
                                                                        ))}
                                                                        <td className="px-4 py-2.5 text-right text-teal-400/80 text-sm">{fmtRowTotal(childTotal, childId)}</td>
                                                                    </tr>
                                                                )
                                                            })}
                                                        </React.Fragment>
                                                    )
                                                })}

                                                {/* Cash flow: Closing Balance */}
                                                {showCashFlow && (
                                                    <tr className="bg-ocean-900/40 border-b border-ocean-600">
                                                        <td className="px-4 py-2 text-slate-400 text-sm italic sticky left-0 z-[5] bg-ocean-900">Closing Balance</td>
                                                        {flatClosing.map((bal, i) => (
                                                            <td key={i} className={`px-3 py-2 text-right text-sm font-medium ${bal >= 0 ? 'text-teal-400' : 'text-danger'}`}>
                                                                {fmtCurrency(bal)}
                                                            </td>
                                                        ))}
                                                        <td className={`px-4 py-2 text-right text-sm font-medium ${flatClosing[11] >= 0 ? 'text-teal-400' : 'text-danger'}`}>
                                                            {fmtCurrency(flatClosing[11])} → {year + 1}
                                                        </td>
                                                    </tr>
                                                )}
                                            </>
                                        )
                                    })()
                                )}
                            </tbody>

                            {/* Footer: net (income − expenses) per currency */}
                            <tfoot>
                                {netRows.map(({ label, months, total }, rowIdx) => (
                                    <tr key={label} className={`${rowIdx === 0 ? 'border-t-2 border-ocean-600' : 'border-t border-ocean-700'} bg-ocean-950`}>
                                        <td className="px-4 py-3 text-slate-100 font-bold sticky left-0 z-[5] bg-ocean-950">{label}</td>
                                        {months.map((n, i) => (
                                            <td key={i} className={`px-3 py-3 text-right font-bold ${n < 0 ? 'text-danger' : 'text-sky-400'}`}>
                                                {fmt(n.toFixed(2))}
                                            </td>
                                        ))}
                                        <td className={`px-4 py-3 text-right font-bold ${total < 0 ? 'text-danger' : 'text-teal-400'}`}>
                                            {fmt(total.toFixed(2))}
                                        </td>
                                    </tr>
                                ))}
                            </tfoot>
                        </table>
                    </div>
                )}
            </div>
        </Layout>
    )
}

export default AnnualView
