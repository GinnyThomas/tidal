// pages/DebtPage.tsx
//
// Purpose: Every credit card and loan in one view — what's owed, at what
//          interest rate (APR), any 0% promotions on it, and a note.
//
// Data: GET /api/v1/debts (amounts as strings, totals per currency so £ and €
// are never added together). Promotions come from the Promotions page, linked
// by account. The APR and the note are the account's own fields: edited here
// in place and saved with PUT /api/v1/accounts/{id} when the field loses focus
// (the same as the Annual view's tracking-start date). Nothing is saved when
// the value hasn't changed.

import axios from 'axios'
import { useEffect, useId, useState } from 'react'
import { Link } from 'react-router-dom'
import Layout from '../components/Layout'
import { getApiBaseUrl } from '../lib/api'
import { fmtMoney } from '../lib/formatting'

type DebtPromotion = {
    id: string
    name: string
    promotion_type: string
    interest_rate: string
    remaining_balance: string
    end_date: string
    days_remaining: number
    urgency: string
}

type DebtAccount = {
    account_id: string
    name: string
    account_type: string
    institution: string | null
    currency: string
    amount_owed: string
    interest_rate: string | null
    note: string | null
    promotions: DebtPromotion[]
}

type DebtTotal = { currency: string; amount_owed: string }

const SECTIONS: { type: string; title: string }[] = [
    { type: 'credit_card', title: 'Credit cards' },
    { type: 'loan', title: 'Loans' },
]

// Same colours as the urgency badges on the Promotions page
const URGENCY_STYLE: Record<string, string> = {
    critical: 'bg-danger/20 text-danger border-danger/30',
    warning: 'bg-warning/20 text-warning border-warning/30',
    caution: 'bg-amber-500/20 text-amber-400 border-amber-500/30',
    ok: 'bg-teal-500/20 text-teal-400 border-teal-500/30',
    expired: 'bg-slate-500/20 text-slate-400 border-slate-500/30',
}

const dateFormatter = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })

/** "2027-03-03" → "3 Mar 2027". Built from parts so the time zone can't shift the day. */
function fmtDate(iso: string): string {
    const [y, m, d] = iso.split('-').map(Number)
    return dateFormatter.format(new Date(y, m - 1, d))
}

/** "24.90" → "24.9", "0.00" → "0". */
function fmtRate(rate: string): string {
    return String(parseFloat(rate))
}

function authHeaders() {
    return { headers: { Authorization: `Bearer ${localStorage.getItem('access_token')}` } }
}

function PromotionBadge({ promo, currency }: { promo: DebtPromotion; currency: string }) {
    const rate = `${fmtRate(promo.interest_rate)}%`
    const text = promo.urgency === 'expired'
        ? `${rate} ended ${fmtDate(promo.end_date)}`
        : `${rate} until ${fmtDate(promo.end_date)} · ${fmtMoney(parseFloat(promo.remaining_balance), currency)} left · ${promo.days_remaining} days`
    return (
        <li aria-label={promo.name} className={`text-sm border rounded-lg px-3 py-2 ${URGENCY_STYLE[promo.urgency] ?? URGENCY_STYLE.ok}`}>
            <span className="font-medium">{promo.name}</span>
            <span className="block sm:inline sm:ml-2">{text}</span>
        </li>
    )
}

function DebtAccountCard({ account }: { account: DebtAccount }) {
    const id = useId()
    const [savedNote, setSavedNote] = useState(account.note ?? '')
    const [noteDraft, setNoteDraft] = useState(account.note ?? '')
    const [savedRate, setSavedRate] = useState(account.interest_rate === null ? '' : fmtRate(account.interest_rate))
    const [rateDraft, setRateDraft] = useState(savedRate)
    const [status, setStatus] = useState<{ kind: 'saved' | 'error'; message: string } | null>(null)

    const owed = parseFloat(account.amount_owed)

    const save = async (body: Record<string, string | null>): Promise<boolean> => {
        try {
            await axios.put(`${getApiBaseUrl()}/api/v1/accounts/${account.account_id}`, body, authHeaders())
            setStatus({ kind: 'saved', message: 'Saved' })
            return true
        } catch {
            setStatus({ kind: 'error', message: "Couldn't save. Please try again." })
            return false
        }
    }

    const commitNote = async () => {
        if (noteDraft === savedNote) return
        if (await save({ note: noteDraft.trim() === '' ? null : noteDraft })) setSavedNote(noteDraft)
    }

    const commitRate = async (input: HTMLInputElement) => {
        const draft = rateDraft.trim()
        // Text a number input can't parse (e.g. "24..9") reads as '', just like
        // a cleared field. Only a truly empty field clears the APR; this reverts.
        if (draft === '' && input.validity?.badInput) {
            setRateDraft(savedRate)
            setStatus({ kind: 'error', message: 'APR must be between 0 and 100.' })
            return
        }
        if (draft === savedRate) return
        if (draft === '') {
            if (await save({ interest_rate: null })) setSavedRate('')
            return
        }
        const n = Number(draft)
        if (Number.isNaN(n) || n < 0 || n > 100) {
            setStatus({ kind: 'error', message: 'APR must be between 0 and 100.' })
            return
        }
        if (savedRate !== '' && n === Number(savedRate)) return
        if (await save({ interest_rate: draft })) setSavedRate(draft)
    }

    return (
        <div className="bg-ocean-800 border border-ocean-700 rounded-xl p-5">
            <div className="flex items-start justify-between gap-4 mb-3">
                <div>
                    <Link
                        to={`/transactions?account_id=${account.account_id}`}
                        className="text-lg font-semibold text-slate-100 hover:text-sky-400"
                    >
                        {account.name}
                    </Link>
                    {account.institution && <p className="text-sm text-slate-400">{account.institution}</p>}
                </div>
                <div className="text-right">
                    {owed < 0 ? (
                        <p className="text-xl font-bold text-teal-400">{fmtMoney(-owed, account.currency)} in credit</p>
                    ) : (
                        <p className="text-xl font-bold text-coral-400">{fmtMoney(owed, account.currency)}</p>
                    )}
                </div>
            </div>

            {account.promotions.length > 0 && (
                <ul className="space-y-2 mb-3">
                    {account.promotions.map(p => <PromotionBadge key={p.id} promo={p} currency={account.currency} />)}
                </ul>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-[8rem_1fr] gap-3">
                <div>
                    <label htmlFor={`${id}-rate`} className="label-base">APR %</label>
                    <input
                        id={`${id}-rate`}
                        aria-label={`APR % for ${account.name}`}
                        type="number"
                        inputMode="decimal"
                        step="0.01"
                        min={0}
                        max={100}
                        placeholder="Not set"
                        value={rateDraft}
                        onChange={e => { setRateDraft(e.target.value); setStatus(null) }}
                        onBlur={e => commitRate(e.currentTarget)}
                        onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }}
                        className="input-base"
                    />
                </div>
                <div>
                    <label htmlFor={`${id}-note`} className="label-base">Notes</label>
                    <textarea
                        id={`${id}-note`}
                        aria-label={`Notes for ${account.name}`}
                        rows={2}
                        placeholder="e.g. minimum payment, when to move the balance…"
                        value={noteDraft}
                        onChange={e => { setNoteDraft(e.target.value); setStatus(null) }}
                        onBlur={commitNote}
                        className="input-base resize-y"
                    />
                </div>
            </div>
            {status && (
                <p role={status.kind === 'error' ? 'alert' : 'status'}
                   className={`text-xs mt-2 ${status.kind === 'error' ? 'text-danger' : 'text-teal-400'}`}>
                    {status.message}
                </p>
            )}
        </div>
    )
}

function DebtPage() {
    const [accounts, setAccounts] = useState<DebtAccount[]>([])
    const [totals, setTotals] = useState<DebtTotal[]>([])
    const [loading, setLoading] = useState(true)
    const [error, setError] = useState<string | null>(null)

    useEffect(() => {
        axios.get(`${getApiBaseUrl()}/api/v1/debts`, authHeaders())
            .then(res => {
                setAccounts(res.data.accounts)
                setTotals(res.data.totals)
            })
            .catch(() => setError('Could not load your debts. Please try again.'))
            .finally(() => setLoading(false))
    }, [])

    if (loading) return <Layout><p className="text-slate-400 text-center py-20 text-lg">Loading...</p></Layout>
    if (error) return <Layout><p className="text-coral-400 text-center py-20">{error}</p></Layout>

    return (
        <Layout>
            <div className="max-w-4xl mx-auto">
                <h2 className="text-2xl font-bold text-slate-100 mb-6">Debt</h2>

                {accounts.length === 0 ? (
                    <div className="text-center py-20">
                        <p aria-hidden="true" className="text-5xl mb-4">💳</p>
                        <p className="text-slate-400 text-lg">
                            No credit cards or loans yet. Add one on the <Link to="/accounts" className="text-sky-400 hover:underline">Accounts</Link> page.
                        </p>
                    </div>
                ) : (
                    <>
                        {totals.length > 0 && (
                            <section aria-label="Total owed" className="bg-ocean-800 border border-ocean-700 rounded-xl p-5 mb-6">
                                <p className="text-sm text-slate-400 mb-1">Total owed</p>
                                <div className="flex flex-wrap gap-x-8 gap-y-1">
                                    {totals.map(t => (
                                        <p key={t.currency} className="text-3xl font-bold text-coral-400">
                                            {fmtMoney(parseFloat(t.amount_owed), t.currency)}
                                        </p>
                                    ))}
                                </div>
                            </section>
                        )}

                        {SECTIONS.map(({ type, title }) => {
                            const inSection = accounts.filter(a => a.account_type === type)
                            if (inSection.length === 0) return null
                            const headingId = `debt-section-${type}`
                            return (
                                <section key={type} aria-labelledby={headingId} className="mb-8">
                                    <h3 id={headingId} className="text-lg font-semibold text-slate-200 mb-3">{title}</h3>
                                    <div className="space-y-4">
                                        {inSection.map(a => <DebtAccountCard key={a.account_id} account={a} />)}
                                    </div>
                                </section>
                            )
                        })}
                    </>
                )}
            </div>
        </Layout>
    )
}

export default DebtPage
