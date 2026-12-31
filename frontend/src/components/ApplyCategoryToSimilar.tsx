// components/ApplyCategoryToSimilar.tsx
//
// Purpose: After a transaction is edited, offer to give its category to the
// user's other uncategorised transactions from the same payee — the quick way
// to tidy up a batch of imports.
//
// Matching (same normalised payee, same expense/income type, uncategorised,
// not split; same amount too when the payee has several categories) lives in the backend: services/category_suggestions.py. Asks for
// the count on mount and renders nothing when there is nothing to offer, or
// when the count can't be fetched (it's a convenience, not an error).
//
// Props:
//   transactionId — the transaction just edited (its category is the one given)
//   payee         — shown in the prompt
//   onApplied     — called after the category was applied (page re-fetches)
//   onDismiss     — "No thanks", or closing the confirmation

import { useEffect, useState } from 'react'
import axios from 'axios'
import { getApiBaseUrl } from '../lib/api'

type Props = {
    transactionId: string
    payee: string | null
    onApplied: () => void
    onDismiss: () => void
}

type Similar = { count: number; category_name: string | null; same_amount_only?: boolean }

function authHeaders() {
    return { Authorization: `Bearer ${localStorage.getItem('access_token')}` }
}

function plural(n: number, word: string): string {
    return `${n} ${word}${n === 1 ? '' : 's'}`
}

function ApplyCategoryToSimilar({ transactionId, payee, onApplied, onDismiss }: Props) {
    const [similar, setSimilar] = useState<Similar | null>(null)
    const [applying, setApplying] = useState(false)
    const [updated, setUpdated] = useState<number | null>(null)
    const [error, setError] = useState<string | null>(null)

    useEffect(() => {
        let cancelled = false
        axios
            .get(`${getApiBaseUrl()}/api/v1/transactions/${transactionId}/similar-uncategorised`, {
                headers: authHeaders(),
            })
            .then(res => { if (!cancelled) setSimilar(res.data as Similar) })
            .catch(() => { /* no prompt */ })
        return () => { cancelled = true }
    }, [transactionId])

    const handleApply = async () => {
        setApplying(true)
        setError(null)
        try {
            const res = await axios.post(
                `${getApiBaseUrl()}/api/v1/transactions/${transactionId}/apply-category-to-similar`,
                {},
                { headers: authHeaders() },
            )
            setUpdated((res.data as { updated: number }).updated)
            onApplied()
        } catch {
            setError("Couldn't apply the category. Please try again.")
        } finally {
            setApplying(false)
        }
    }

    if (updated !== null) {
        return (
            <div role="status" className="card mb-4 flex items-center justify-between gap-4 text-sm">
                <span className="text-slate-300">Categorised {plural(updated, 'transaction')}.</span>
                <button onClick={onDismiss} className="btn-secondary cursor-pointer" aria-label="Close">
                    ×
                </button>
            </div>
        )
    }

    if (!similar || similar.count === 0) return null

    return (
        <div role="region" aria-label="Apply category to similar transactions" className="card mb-4 text-sm">
            <p className="text-slate-300">
                Also give <span className="font-medium text-sky-400">{similar.category_name ?? 'this category'}</span> to
                the {plural(similar.count, 'other uncategorised transaction')} from{' '}
                <span className="font-medium text-slate-100">{payee ?? 'this payee'}</span>
                {similar.same_amount_only && ' for the same amount'}?
            </p>
            {error && <p className="text-coral-400 mt-2">{error}</p>}
            <div className="flex gap-3 mt-3">
                <button onClick={handleApply} disabled={applying} className="btn-primary cursor-pointer">
                    {applying ? 'Applying…' : `Apply to ${similar.count}`}
                </button>
                <button onClick={onDismiss} disabled={applying} className="btn-secondary cursor-pointer">
                    No thanks
                </button>
            </div>
        </div>
    )
}

export default ApplyCategoryToSimilar
