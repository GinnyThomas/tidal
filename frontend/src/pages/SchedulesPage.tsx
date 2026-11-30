// pages/SchedulesPage.tsx
//
// Purpose: The schedules list — all recurring schedule rules for the authenticated user.
//          Wrapped in Layout for navigation.
//
// Features:
//   - Fetch: accounts and schedules are loaded together on mount via Promise.all.
//     Re-fetches when refreshKey changes (after adding a schedule) or when
//     includeInactive is toggled.
//   - List: shows name, frequency, amount/currency, next occurrence, account,
//     category, and active status for each schedule.
//   - Active toggle: clicking the active/inactive badge calls
//     PATCH /api/v1/schedules/{id}/toggle-active and updates state optimistically.
//   - Show Inactive toggle: pill button passes ?include_inactive=true to the API.
//     Same pattern as CategoriesPage's "Show Hidden" button.
//   - Form: "Add Schedule" button opens AddScheduleForm.
//     Clicking again closes it.
//   - Re-fetch: after form submission succeeds, refreshKey increments which
//     triggers the useEffect dependency to re-run the full fetch.

import axios from 'axios'
import React, { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import Layout from '../components/Layout'
import AddScheduleForm from '../components/AddScheduleForm'
import AddTransactionForm from '../components/AddTransactionForm'
import { annualPlanCache } from '../lib/annualPlanCache'
import { getApiBaseUrl } from '../lib/api'
import { GROUP_ORDER } from '../lib/budgetGroups'

// --- TypeScript types ---

type Schedule = {
    id: string
    name: string
    account_id: string
    category_id: string
    category_name: string
    category_icon: string | null
    category_is_income: boolean
    schedule_type: string
    amount: string
    currency: string
    frequency: string
    interval: number
    day_of_month: number | null
    start_date: string
    end_date: string | null
    next_occurrence: string | null
    auto_generate: boolean
    active: boolean
    // When it was marked inactive (null while active). Read-only: set by the server
    deactivated_on?: string | null
    group: string | null
    payee: string | null
    note: string | null
}

type Account = {
    id: string
    name: string
}

// --- Badge colour maps ---
// Active badge is a <button> (for the inline toggle).

const ACTIVE_BADGE: Record<string, string> = {
    active:   'bg-teal-500/20 text-teal-400 border border-teal-500/30',
    inactive: 'bg-slate-500/20 text-slate-400 border border-slate-500/30',
}

// =============================================================================
// Component
// =============================================================================

function SchedulesPage() {
    const [searchParams, setSearchParams] = useSearchParams()
    const [accounts, setAccounts] = useState<Account[]>([])
    const [schedules, setSchedules] = useState<Schedule[]>([])
    const [loading, setLoading] = useState(true)
    const [error, setError] = useState<string | null>(null)
    // Derived from URL — not state. Stays in sync when the URL changes.
    const filterCategoryId = searchParams.get('category_id') ?? ''
    const [showAddForm, setShowAddForm] = useState(false)
    const [editingSchedule, setEditingSchedule] = useState<Schedule | null>(null)
    // "Add now" opens AddTransactionForm pre-populated from a schedule
    const [addNowSchedule, setAddNowSchedule] = useState<Schedule | null>(null)
    // A category drill-down (from the Annual / Monthly plan) starts with
    // inactive schedules shown: the plan still counts them for the months they
    // ran, so hiding them would hide part of the figure that was clicked.
    const [includeInactive, setIncludeInactive] = useState(() => searchParams.has('category_id'))
    // Name of the filtered category, for the chip and the empty state. Fetched
    // only when filtering: schedules carry their own category_name, but a
    // category with no schedules (e.g. budget-only) has none to borrow.
    const [filterCategoryLookup, setFilterCategoryLookup] = useState<{ id: string; name: string | null } | null>(null)
    const editFormRef = useRef<HTMLDivElement>(null)
    const addNowFormRef = useRef<HTMLDivElement>(null)
    // Client-side search across name, payee, note, category_name
    const [scheduleSearch, setScheduleSearch] = useState('')
    // Incrementing refreshKey re-triggers the effect without changing any filter.
    const [refreshKey, setRefreshKey] = useState(0)

    // Fetch accounts and schedules together.
    // Accounts are needed to resolve account names in the table.
    // Category names come directly from the API via category_name on each schedule.
    // Re-runs when includeInactive changes (Show Inactive toggle) or after a form add.
    useEffect(() => {
        const token = localStorage.getItem('access_token')
        const headers = { Authorization: `Bearer ${token}` }
        setLoading(true)
        setError(null)

        Promise.all([
            axios.get(`${getApiBaseUrl()}/api/v1/accounts`, { headers }),
            axios.get(`${getApiBaseUrl()}/api/v1/schedules`, {
                headers,
                params: { include_inactive: includeInactive },
            }),
        ]).then(([accountsRes, schedulesRes]) => {
            setAccounts(accountsRes.data)
            setSchedules(schedulesRes.data)
        }).catch(() => {
            setError('Could not load schedules. Please try again.')
        }).finally(() => {
            setLoading(false)
        })
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [includeInactive, refreshKey])

    // Look up the filtered category's name. Failure is fine: the page falls
    // back to "this category" rather than showing a raw id.
    useEffect(() => {
        if (!filterCategoryId) return
        let cancelled = false
        const token = localStorage.getItem('access_token')
        // include_hidden: a hidden category can still have budgets in the plan
        axios.get<{ id: string; name: string }[]>(`${getApiBaseUrl()}/api/v1/categories`, {
            headers: { Authorization: `Bearer ${token}` },
            params: { include_hidden: true },
        }).then(res => {
            if (cancelled) return
            const match = res.data.find(c => c.id === filterCategoryId)
            setFilterCategoryLookup({ id: filterCategoryId, name: match?.name ?? null })
        }).catch(() => {
            if (!cancelled) setFilterCategoryLookup({ id: filterCategoryId, name: null })
        })
        return () => { cancelled = true }
    }, [filterCategoryId])

    // Build lookup Map so each table row can resolve the account name in O(1).
    const accountById = new Map(accounts.map(a => [a.id, a.name]))

    const handleScheduleAdded = () => {
        setShowAddForm(false)
        setAddNowSchedule(null)
        setRefreshKey(k => k + 1)
        // Schedule changes affect planned amounts — invalidate annual plan cache
        annualPlanCache.clear()
    }

    const handleAddNow = (schedule: Schedule) => {
        setShowAddForm(false)
        setEditingSchedule(null)
        setAddNowSchedule(schedule)
        setTimeout(() => addNowFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50)
    }

    const handleAddNowComplete = () => {
        setAddNowSchedule(null)
        setRefreshKey(k => k + 1)
        annualPlanCache.clear()
    }

    const handleEditSchedule = (schedule: Schedule) => {
        setShowAddForm(false)
        setAddNowSchedule(null)
        setEditingSchedule(schedule)
        setTimeout(() => editFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50)
    }

    const handleScheduleUpdated = () => {
        setEditingSchedule(null)
        setRefreshKey(k => k + 1)
        annualPlanCache.clear()
    }

    const handleActiveToggle = async (schedule: Schedule) => {
        const token = localStorage.getItem('access_token')
        try {
            const res = await axios.patch<Schedule>(
                `${getApiBaseUrl()}/api/v1/schedules/${schedule.id}/toggle-active`,
                {},
                { headers: { Authorization: `Bearer ${token}` } }
            )
            // Replace the row with the server's copy (without a full re-fetch):
            // toggling also changes deactivated_on and next_occurrence, which
            // only the server computes.
            setSchedules(prev =>
                prev.map(s => s.id === schedule.id ? res.data : s)
            )
            // Active/inactive changes affect planned amounts in the annual plan
            annualPlanCache.clear()
        } catch {
            // Silent failure — a future improvement could show a toast here
        }
    }

    // --- Group sections ---
    // Group schedules by their group field ("UK", "España", or "General" for
    // null). Within each group, sort alphabetically by name. Only render
    // section headers when schedules span more than one group — a single
    // group would just add a redundant header row.
    // Same pattern as BudgetsPage group sections.
    // Apply client-side category filter from URL (drill-down from plan views)
    const searchFiltered = scheduleSearch
        ? schedules.filter(s => {
            const q = scheduleSearch.toLowerCase()
            return (
                s.name.toLowerCase().includes(q) ||
                (s.payee ?? '').toLowerCase().includes(q) ||
                (s.note ?? '').toLowerCase().includes(q) ||
                (s.category_name ?? '').toLowerCase().includes(q)
            )
        })
        : schedules
    const displayedSchedules = filterCategoryId
        ? searchFiltered.filter(s => s.category_id === filterCategoryId)
        : searchFiltered
    // Category name for the filter badge: the categories lookup, else any
    // schedule in that category (search may hide them), else a generic label.
    const filterCategoryName = !filterCategoryId ? ''
        : (filterCategoryLookup?.id === filterCategoryId ? filterCategoryLookup.name : null)
            ?? schedules.find(s => s.category_id === filterCategoryId)?.category_name
            ?? 'this category'

    const groupedSchedules: { group: string; items: Schedule[] }[] = []
    if (displayedSchedules.length > 0) {
        const byGroup = new Map<string, Schedule[]>()
        for (const s of displayedSchedules) {
            const g = s.group ?? 'General'
            if (!byGroup.has(g)) byGroup.set(g, [])
            byGroup.get(g)!.push(s)
        }
        // Alphabetical within each group
        for (const items of byGroup.values()) {
            items.sort((a, b) => a.name.localeCompare(b.name))
        }
        // Canonical order first (UK → España → General), then any extras
        for (const g of GROUP_ORDER) {
            const items = byGroup.get(g)
            if (items && items.length > 0) groupedSchedules.push({ group: g, items })
        }
        for (const [g, items] of byGroup) {
            if (!(GROUP_ORDER as readonly string[]).includes(g) && items.length > 0) {
                groupedSchedules.push({ group: g, items })
            }
        }
    }
    const showGroupSections = groupedSchedules.length > 1

    // Render one row for a schedule. Extracted so the grouped and flat
    // rendering paths can share the same markup.
    const renderScheduleRow = (s: Schedule) => (
        <tr
            key={s.id}
            className="border-b border-ocean-700/50 hover:bg-ocean-700/30 transition-colors cursor-pointer"
            onClick={() => handleEditSchedule(s)}
            aria-label="Click to edit"
        >
            <td className="px-4 py-3 text-slate-100 font-medium">{s.name}</td>
            <td className="px-4 py-3 text-slate-300">{s.frequency}</td>
            <td className="px-4 py-3 text-right text-sky-400 font-medium">
                {s.amount} {s.currency}
            </td>
            <td className="px-4 py-3 text-slate-300">
                {s.next_occurrence ?? <span className="text-slate-500 italic">—</span>}
            </td>
            <td className="px-4 py-3 text-slate-300">
                {accountById.get(s.account_id) ?? '—'}
            </td>
            <td className="px-4 py-3 text-slate-300">
                {s.category_icon && <span className="mr-1">{s.category_icon}</span>}
                {s.category_name || '—'}
            </td>
            <td className="px-4 py-3 text-center text-slate-400">
                {s.group ?? '—'}
            </td>
            <td className="px-4 py-3 text-center">
                {/* Button enables keyboard access and the click-to-toggle behaviour */}
                <button
                    onClick={(e) => { e.stopPropagation(); handleActiveToggle(s) }}
                    title={!s.active && s.deactivated_on ? `Inactive since ${s.deactivated_on}` : undefined}
                    className={`badge cursor-pointer hover:opacity-80 transition-opacity ${
                        s.active ? ACTIVE_BADGE.active : ACTIVE_BADGE.inactive
                    }`}
                >
                    {s.active ? 'Active' : 'Inactive'}
                </button>
            </td>
            <td className="px-4 py-3 text-center">
                <div className="flex items-center justify-center gap-2">
                    <button
                        onClick={(e) => { e.stopPropagation(); handleEditSchedule(s) }}
                        className="text-xs px-2.5 py-1 rounded border border-ocean-600 text-slate-400 hover:text-slate-200 hover:border-sky-500 transition-colors cursor-pointer"
                    >
                        Edit
                    </button>
                    <button
                        onClick={(e) => { e.stopPropagation(); handleAddNow(s) }}
                        disabled={s.schedule_type === 'transfer'}
                        className="text-xs px-2.5 py-1 rounded border border-ocean-600 text-slate-400 hover:text-teal-400 hover:border-teal-500 transition-colors cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
                        aria-label={`Add transaction from ${s.name}`}
                    >
                        Add now
                    </button>
                </div>
            </td>
        </tr>
    )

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

    return (
        <Layout>
            <div className="max-w-5xl mx-auto">

                {/* Page header */}
                <div className="flex items-center justify-between mb-6">
                    <h2 className="text-2xl font-bold text-slate-100">Schedules</h2>
                    <div className="flex items-center gap-3">
                        <button
                            onClick={() => { setShowAddForm((prev) => !prev); setEditingSchedule(null) }}
                            className="btn-primary cursor-pointer"
                        >
                            Add Schedule
                        </button>
                        {/* Pill toggle — exact button text required by tests */}
                        <button
                            onClick={() => setIncludeInactive((prev) => !prev)}
                            className="bg-ocean-700 hover:bg-ocean-600 border border-ocean-600 text-slate-300 hover:text-white px-4 py-2 rounded-full text-sm font-medium transition-colors cursor-pointer"
                        >
                            {includeInactive ? 'Hide Inactive' : 'Show Inactive'}
                        </button>
                    </div>
                </div>

                {/* Inline add form */}
                {showAddForm && (
                    <div className="mb-6">
                        <AddScheduleForm onScheduleAdded={handleScheduleAdded} />
                    </div>
                )}

                {/* Edit form — keyed on id so switching records remounts with fresh state */}
                {editingSchedule && (
                    <div ref={editFormRef} className="mb-6">
                        <AddScheduleForm
                            key={editingSchedule.id}
                            onScheduleAdded={() => {}}
                            editingSchedule={editingSchedule}
                            onScheduleUpdated={handleScheduleUpdated}
                        />
                    </div>
                )}

                {/* Add now form — pre-populated from a schedule, creates a one-off transaction */}
                {addNowSchedule && (
                    <div ref={addNowFormRef} className="mb-6">
                        <AddTransactionForm
                            key={`add-now-${addNowSchedule.id}`}
                            onTransactionAdded={handleAddNowComplete}
                            defaultAccountId={addNowSchedule.account_id}
                            defaultValues={{
                                categoryId: addNowSchedule.category_id,
                                amount: addNowSchedule.amount,
                                currency: addNowSchedule.currency,
                                payee: addNowSchedule.payee ?? '',
                                transactionType: addNowSchedule.category_is_income ? 'income' : 'expense',
                            }}
                        />
                    </div>
                )}

                {/* Search */}
                <div className="flex items-center gap-2 mb-4">
                    <div className="relative">
                        <input
                            type="text"
                            value={scheduleSearch}
                            onChange={(e) => setScheduleSearch(e.target.value)}
                            placeholder="Search schedules..."
                            className="input-base w-64 pr-8"
                            aria-label="Search schedules"
                        />
                        {scheduleSearch && (
                            <button
                                onClick={() => setScheduleSearch('')}
                                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white transition-colors cursor-pointer text-sm leading-none"
                                aria-label="Clear schedule search"
                            >
                                ×
                            </button>
                        )}
                    </div>
                </div>

                {/* Schedule list / empty state */}
                {/* Category filter badge — shown when drill-down from plan view */}
                {filterCategoryId && (
                    <div className="flex items-center gap-2 mb-4">
                        <span className="text-sm text-slate-400">Filtered by:</span>
                        <span className="badge bg-sky-500/20 text-sky-400 border border-sky-500/30">
                            {filterCategoryName}
                        </span>
                        <button
                            onClick={() => {
                                const next = new URLSearchParams(searchParams)
                                next.delete('category_id')
                                setSearchParams(next)
                            }}
                            className="text-slate-400 hover:text-white transition-colors cursor-pointer text-sm leading-none"
                            aria-label="Clear category filter"
                        >
                            ×
                        </button>
                    </div>
                )}

                {displayedSchedules.length === 0 ? (
                    <div className="text-center py-20">
                        <p aria-hidden="true" className="text-5xl mb-4">🔁</p>
                        <p className="text-slate-400 text-lg">
                            {scheduleSearch ? 'No matching schedules.'
                                : filterCategoryId ? `No schedules for ${filterCategoryName}.`
                                : 'No schedules yet. Add one to get started.'}
                        </p>
                        {/* A planned amount with no schedule behind it comes from a budget */}
                        {filterCategoryId && !scheduleSearch && (
                            <p className="text-slate-500 text-sm mt-2">
                                Its planned amount may come from a budget — see{' '}
                                <Link to="/budgets" className="text-sky-400 hover:underline">Budgets</Link>.
                            </p>
                        )}
                    </div>
                ) : (
                    <div className="overflow-x-auto rounded-xl border border-ocean-700 bg-ocean-800">
                        <table className="w-full text-sm min-w-[640px]">
                            <thead>
                                <tr className="border-b border-ocean-700 bg-ocean-950">
                                    <th className="text-left px-4 py-3 text-slate-400 font-medium">Name</th>
                                    <th className="text-left px-4 py-3 text-slate-400 font-medium">Frequency</th>
                                    <th className="text-right px-4 py-3 text-sky-400 font-medium">Amount</th>
                                    <th className="text-left px-4 py-3 text-slate-400 font-medium">Next</th>
                                    <th className="text-left px-4 py-3 text-slate-400 font-medium">Account</th>
                                    <th className="text-left px-4 py-3 text-slate-400 font-medium">Category</th>
                                    <th className="text-center px-4 py-3 text-slate-400 font-medium">Group</th>
                                    <th className="text-center px-4 py-3 text-slate-400 font-medium">Status</th>
                                    <th className="text-center px-4 py-3 text-slate-400 font-medium">Actions</th>
                                </tr>
                            </thead>
                            <tbody>
                                {showGroupSections ? (
                                    groupedSchedules.map(({ group: sectionGroup, items }) => (
                                        <React.Fragment key={sectionGroup}>
                                            <tr className="bg-ocean-950/60">
                                                <td colSpan={9} className="px-4 py-2 text-slate-500 text-xs font-semibold tracking-wider uppercase">
                                                    ── {sectionGroup} ──
                                                </td>
                                            </tr>
                                            {items.map(renderScheduleRow)}
                                        </React.Fragment>
                                    ))
                                ) : (
                                    // Single group (or zero — but empty state handles that):
                                    // render the one group's items, already sorted alphabetically.
                                    groupedSchedules[0]?.items.map(renderScheduleRow)
                                )}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>
        </Layout>
    )
}

export default SchedulesPage
