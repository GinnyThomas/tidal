// pages/SnapshotsPage.tsx
//
// Purpose: Take a snapshot, and list the ones already taken.
//
// A snapshot is a dated, read-only copy of a year's plan and every account
// balance. It can be deleted but not edited. Opening one (SnapshotPage)
// compares it with today. Reached from the Annual view, which passes ?year=.

import axios from 'axios'
import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import Layout from '../components/Layout'
import { getApiBaseUrl } from '../lib/api'
import { fmtSnapshotDate, snapshotTitle } from '../lib/snapshotComparison'
import type { SnapshotSummary } from '../lib/snapshotComparison'
import { intParam } from '../lib/urlParams'

function authHeaders() {
    return { headers: { Authorization: `Bearer ${localStorage.getItem('access_token')}` } }
}

function SnapshotsPage() {
    const [searchParams] = useSearchParams()
    const [snapshots, setSnapshots] = useState<SnapshotSummary[]>([])
    const [loading, setLoading] = useState(true)
    const [loadError, setLoadError] = useState<string | null>(null)
    const [label, setLabel] = useState('')
    const [year, setYear] = useState(() =>
        String(intParam(searchParams, 'year', 2000, 2100) ?? new Date().getFullYear()))
    const [taking, setTaking] = useState(false)
    const [actionError, setActionError] = useState<string | null>(null)

    useEffect(() => {
        axios.get(`${getApiBaseUrl()}/api/v1/snapshots`, authHeaders())
            .then(res => setSnapshots(res.data))
            .catch(() => setLoadError('Could not load your snapshots. Please try again.'))
            .finally(() => setLoading(false))
    }, [])

    const handleTake = async (e: FormEvent) => {
        e.preventDefault()
        setTaking(true)
        setActionError(null)
        try {
            const res = await axios.post(
                `${getApiBaseUrl()}/api/v1/snapshots`, { year: Number(year), label }, authHeaders(),
            )
            setSnapshots(prev => [res.data, ...prev])
            setLabel('')
        } catch {
            setActionError('Could not take the snapshot. Please try again.')
        } finally {
            setTaking(false)
        }
    }

    const handleDelete = async (snapshot: SnapshotSummary) => {
        if (!window.confirm(`Delete "${snapshotTitle(snapshot)}"? This cannot be undone.`)) return
        setActionError(null)
        try {
            await axios.delete(`${getApiBaseUrl()}/api/v1/snapshots/${snapshot.id}`, authHeaders())
            setSnapshots(prev => prev.filter(s => s.id !== snapshot.id))
        } catch {
            setActionError('Could not delete the snapshot. Please try again.')
        }
    }

    if (loading) return <Layout><p className="text-slate-400 text-center py-20 text-lg">Loading...</p></Layout>
    if (loadError) return <Layout><p role="alert" className="text-coral-400 text-center py-20">{loadError}</p></Layout>

    return (
        <Layout>
            <div className="max-w-4xl mx-auto">
                <h2 className="text-2xl font-bold text-slate-100 mb-2">Snapshots</h2>
                <p className="text-slate-400 mb-6">
                    A snapshot keeps a copy of a year's plan and your account balances as they are now.
                    Later changes don't affect it, so you can look back and compare.
                </p>

                <form onSubmit={handleTake} className="bg-ocean-800 border border-ocean-700 rounded-xl p-5 mb-8">
                    <div className="grid grid-cols-1 sm:grid-cols-[1fr_7rem_auto] gap-3 items-end">
                        <div>
                            <label htmlFor="snapshotLabel" className="label-base">Label (optional)</label>
                            <input
                                id="snapshotLabel"
                                type="text"
                                maxLength={100}
                                placeholder={`e.g. Start of ${year}`}
                                value={label}
                                onChange={e => setLabel(e.target.value)}
                                className="input-base"
                            />
                        </div>
                        <div>
                            <label htmlFor="snapshotYear" className="label-base">Plan year</label>
                            <input
                                id="snapshotYear"
                                type="number"
                                required
                                min={2000}
                                max={2100}
                                value={year}
                                onChange={e => setYear(e.target.value)}
                                className="input-base"
                            />
                        </div>
                        <button type="submit" disabled={taking} className="btn-primary py-2.5 cursor-pointer disabled:opacity-50">
                            {taking ? 'Taking…' : 'Take snapshot'}
                        </button>
                    </div>
                    {actionError && <p role="alert" className="text-danger text-sm mt-3">{actionError}</p>}
                </form>

                {snapshots.length === 0 ? (
                    <div className="text-center py-12">
                        <p aria-hidden="true" className="text-5xl mb-4">📸</p>
                        <p className="text-slate-400 text-lg">
                            No snapshots yet. A good time to take one is when your budgets for the year are set.
                        </p>
                    </div>
                ) : (
                    <ul className="space-y-3">
                        {snapshots.map(s => (
                            <li key={s.id} className="card-hover flex items-center justify-between gap-4">
                                <div className="min-w-0">
                                    <Link to={`/snapshots/${s.id}`} className="font-semibold text-slate-100 hover:text-sky-400 break-words">
                                        {snapshotTitle(s)}
                                    </Link>
                                    <p className="text-sm text-slate-400">{s.year} plan · taken {fmtSnapshotDate(s.taken_at)}</p>
                                </div>
                                <button
                                    onClick={() => handleDelete(s)}
                                    aria-label={`Delete ${snapshotTitle(s)}`}
                                    className="text-xs px-2.5 py-1 rounded border border-ocean-600 text-slate-400 hover:text-coral-400 hover:border-coral-500 transition-colors cursor-pointer"
                                >
                                    Delete
                                </button>
                            </li>
                        ))}
                    </ul>
                )}
            </div>
        </Layout>
    )
}

export default SnapshotsPage
