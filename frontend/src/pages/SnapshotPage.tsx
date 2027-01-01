// pages/SnapshotPage.tsx
//
// Purpose: One snapshot compared with today: the account balances then and
//          now, and the original plan against the plan now and the actuals.
//
// The snapshot itself never changes; the "now" side is fetched live from
// /accounts and /plan/{year}. The maths is in lib/snapshotComparison.ts.
//
// The plan can be read for the whole year, one month, or "finished months":
// the only fair plan-vs-actual comparison while the year is still running.

import axios from 'axios'
import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import Layout from '../components/Layout'
import { getApiBaseUrl } from '../lib/api'
import { fmtMoney } from '../lib/formatting'
import type { AnnualPlan } from '../lib/planTypes'
import {
    balanceTotals, compareBalances, comparePlans, finishedMonths, fmtSnapshotDate, snapshotTitle,
} from '../lib/snapshotComparison'
import type {
    BalanceRow, LiveAccount, PlanComparisonRow, PlanComparisonSection, PlanFigures, Snapshot,
} from '../lib/snapshotComparison'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const WHOLE_YEAR = 'year'
const FINISHED = 'finished'

type Loaded = { snapshot: Snapshot; accounts: LiveAccount[]; plan: AnnualPlan }

function authHeaders() {
    return { headers: { Authorization: `Bearer ${localStorage.getItem('access_token')}` } }
}

/** "+£20.00", "-£5.00", or a dash for no change. */
function fmtChange(from: number, to: number, currency: string): string {
    const change = Math.round((to - from) * 100) / 100
    if (change === 0) return '—'
    return `${change > 0 ? '+' : ''}${fmtMoney(change, currency)}`
}

/** "Mar–Jun", or "Mar" for a single month. Finished months never have gaps. */
function monthRange(months: number[]): string {
    const first = MONTHS[months[0]]
    const last = MONTHS[months[months.length - 1]]
    return first === last ? first : `${first}–${last}`
}

const NUMBER_CELL = 'px-3 py-2 text-right tabular-nums whitespace-nowrap'

// On phones each balance row stacks: the name on top, its three figures below.
// (plan-table, used for the plan, does the same for four.)
const BALANCE_ROW = 'max-sm:grid max-sm:grid-cols-3'
const BALANCE_NAME = 'px-3 py-2 max-sm:col-span-3 max-sm:pb-0 break-words'

function BalanceTable({ title, rows, currency, total }: {
    title: string
    rows: BalanceRow[]
    currency: string
    total: { then: number; now: number }
}) {
    if (rows.length === 0) return null
    const cell = (n: number | null) => (n === null ? '—' : fmtMoney(n, currency))
    return (
        <table aria-label={`${title} (${currency})`} className="w-full table-fixed text-sm text-slate-200 mb-4 max-sm:block">
            <thead className="max-sm:block">
                <tr className={`${BALANCE_ROW} text-slate-400 border-b border-ocean-700`}>
                    <th scope="col" className={`${BALANCE_NAME} text-left font-medium`}>{title}</th>
                    <th scope="col" className={`${NUMBER_CELL} font-medium`}>Then</th>
                    <th scope="col" className={`${NUMBER_CELL} font-medium`}>Now</th>
                    <th scope="col" className={`${NUMBER_CELL} font-medium`}>Change</th>
                </tr>
            </thead>
            <tbody className="max-sm:block">
                {rows.map(r => (
                    <tr key={r.key} className={`${BALANCE_ROW} border-b border-ocean-700/50`}>
                        <td className={BALANCE_NAME}>{r.name}</td>
                        <td className={NUMBER_CELL}>{cell(r.then)}</td>
                        <td className={NUMBER_CELL}>{cell(r.now)}</td>
                        <td className={`${NUMBER_CELL} text-slate-400`}>{fmtChange(r.then ?? 0, r.now ?? 0, currency)}</td>
                    </tr>
                ))}
            </tbody>
            <tfoot className="max-sm:block">
                <tr className={`${BALANCE_ROW} font-semibold`}>
                    <td className={BALANCE_NAME}>Total</td>
                    <td className={NUMBER_CELL}>{fmtMoney(total.then, currency)}</td>
                    <td className={NUMBER_CELL}>{fmtMoney(total.now, currency)}</td>
                    <td className={NUMBER_CELL}>{fmtChange(total.then, total.now, currency)}</td>
                </tr>
            </tfoot>
        </table>
    )
}

function Balances({ snapshot, accounts }: { snapshot: Snapshot; accounts: LiveAccount[] }) {
    const rows = compareBalances(snapshot.data.accounts, accounts)
    return (
        <section aria-labelledby="balances-heading" className="mb-10">
            <h3 id="balances-heading" className="text-lg font-semibold text-slate-200 mb-3">Balances</h3>
            {rows.length === 0 && <p className="text-slate-400">No accounts then or now.</p>}
            {balanceTotals(rows).map(({ currency, have, owe, net }) => {
                const inCurrency = rows.filter(r => r.currency === currency)
                return (
                    <div key={currency} className="bg-ocean-800 border border-ocean-700 rounded-xl p-3 sm:p-5 mb-4">
                        <p className="px-3 mb-4">
                            <span className="text-sm text-slate-400 block">Net: what you have minus what you owe</span>
                            <span className="text-xl font-bold text-slate-100">
                                <span className="whitespace-nowrap">{fmtMoney(net.then, currency)} →</span>{' '}
                                <span className="whitespace-nowrap">{fmtMoney(net.now, currency)}</span>
                            </span>
                            <span className={`ml-2 whitespace-nowrap ${net.now < net.then ? 'text-coral-400' : 'text-teal-400'}`}>
                                {net.now === net.then ? 'no change' : fmtChange(net.then, net.now, currency)}
                            </span>
                        </p>
                        <BalanceTable title="You have" rows={inCurrency.filter(r => !r.isDebt)} currency={currency} total={have} />
                        <BalanceTable title="You owe" rows={inCurrency.filter(r => r.isDebt)} currency={currency} total={owe} />
                    </div>
                )
            })}
        </section>
    )
}

function PlanCells({ figures, currency }: { figures: PlanFigures; currency: string }) {
    return (
        <>
            <td className={NUMBER_CELL}>{fmtMoney(figures.original, currency)}</td>
            <td className={NUMBER_CELL}>{fmtMoney(figures.now, currency)}</td>
            <td className={`${NUMBER_CELL} text-slate-400`}>{fmtChange(figures.original, figures.now, currency)}</td>
            <td className={NUMBER_CELL}>{fmtMoney(figures.actual, currency)}</td>
        </>
    )
}

function PlanHalf({ title, rows, total, currency }: {
    title: string
    rows: PlanComparisonRow[]
    total: PlanFigures
    currency: string
}) {
    if (rows.length === 0) return null
    return (
        <tbody>
            {rows.map(r => (
                <tr key={r.key} className="border-b border-ocean-700/50">
                    <td className="px-3 py-2">
                        {r.parentName && <span className="text-slate-400">{r.parentName} › </span>}
                        {r.name}
                    </td>
                    <PlanCells figures={r} currency={currency} />
                </tr>
            ))}
            <tr className="font-semibold border-b border-ocean-700 bg-ocean-900/40">
                <td className="px-3 py-2">{title}</td>
                <PlanCells figures={total} currency={currency} />
            </tr>
        </tbody>
    )
}

// plan-table stacks each row on phones: name on top, its four figures below
function PlanTable({ section }: { section: PlanComparisonSection }) {
    const { group, currency } = section
    return (
        <div className="mb-6">
            <h4 className="font-semibold text-slate-300 mb-2">{group} ({currency})</h4>
            <div className="bg-ocean-800 border border-ocean-700 rounded-xl overflow-x-auto">
                <table aria-label={`${group} plan (${currency})`} className="plan-table w-full text-sm text-slate-200">
                    <thead>
                        <tr className="text-slate-400 border-b border-ocean-700">
                            <th scope="col" className="px-3 py-2 text-left font-medium">Category</th>
                            <th scope="col" className={`${NUMBER_CELL} font-medium`}>Original</th>
                            <th scope="col" className={`${NUMBER_CELL} font-medium`}>Plan now</th>
                            <th scope="col" className={`${NUMBER_CELL} font-medium`}>Change</th>
                            <th scope="col" className={`${NUMBER_CELL} font-medium`}>Actual</th>
                        </tr>
                    </thead>
                    <PlanHalf title="Total expenses" rows={section.expenses} total={section.expensesTotal} currency={currency} />
                    <PlanHalf title="Total income" rows={section.income} total={section.incomeTotal} currency={currency} />
                    {section.income.length > 0 && section.expenses.length > 0 && (
                        <tfoot>
                            <tr className="font-semibold">
                                <td className="px-3 py-2">Net</td>
                                <PlanCells figures={section.net} currency={currency} />
                            </tr>
                        </tfoot>
                    )}
                </table>
            </div>
        </div>
    )
}

function Plan({ snapshot, plan }: { snapshot: Snapshot; plan: AnnualPlan }) {
    const finished = finishedMonths(plan)
    const [period, setPeriod] = useState(WHOLE_YEAR)
    const months = period === WHOLE_YEAR ? MONTHS.map((_, i) => i)
        : period === FINISHED ? finished
            : [Number(period)]
    const sections = comparePlans(snapshot.data, plan, months)
    const hasUnfinished = months.some(m => !finished.includes(m))

    return (
        <section aria-labelledby="plan-heading">
            <div className="flex flex-wrap items-end justify-between gap-3 mb-3">
                <h3 id="plan-heading" className="text-lg font-semibold text-slate-200">{snapshot.year} plan</h3>
                <div>
                    <label htmlFor="period" className="label-base">Period</label>
                    <select id="period" value={period} onChange={e => setPeriod(e.target.value)} className="input-base">
                        <option value={WHOLE_YEAR}>Whole year</option>
                        {finished.length > 0 && finished.length < 12 && (
                            <option value={FINISHED}>Finished months ({monthRange(finished)})</option>
                        )}
                        {MONTHS.map((name, i) => <option key={name} value={i}>{name}</option>)}
                    </select>
                </div>
            </div>
            {hasUnfinished && (
                <p className="text-sm text-slate-400 mb-3">
                    This period includes months that aren't finished or tracked, so Actual is only part of the picture.
                </p>
            )}
            {sections.length === 0
                ? <p className="text-slate-400">Nothing planned or spent in this period.</p>
                : sections.map(s => <PlanTable key={`${s.group}|${s.currency}`} section={s} />)}
        </section>
    )
}

function SnapshotPage() {
    const { id } = useParams()
    const [loaded, setLoaded] = useState<Loaded | null>(null)
    const [error, setError] = useState<string | null>(null)

    useEffect(() => {
        const api = `${getApiBaseUrl()}/api/v1`
        const load = async () => {
            try {
                const { data: snapshot } = await axios.get<Snapshot>(`${api}/snapshots/${id}`, authHeaders())
                const [accounts, plan] = await Promise.all([
                    axios.get<LiveAccount[]>(`${api}/accounts`, authHeaders()),
                    axios.get<AnnualPlan>(`${api}/plan/${snapshot.year}`, authHeaders()),
                ])
                setLoaded({ snapshot, accounts: accounts.data, plan: plan.data })
            } catch (err) {
                setError((err as { response?: { status?: number } })?.response?.status === 404
                    ? 'This snapshot no longer exists.'
                    : 'Could not load this snapshot. Please try again.')
            }
        }
        load()
    }, [id])

    return (
        <Layout>
            <div className="max-w-4xl mx-auto">
                <Link to="/snapshots" className="text-sm text-sky-400 hover:underline">← All snapshots</Link>
                {error && <p role="alert" className="text-coral-400 text-center py-20">{error}</p>}
                {!error && !loaded && <p className="text-slate-400 text-center py-20 text-lg">Loading...</p>}
                {loaded && (
                    <>
                        <h2 className="text-2xl font-bold text-slate-100 mt-2 break-words">{snapshotTitle(loaded.snapshot)}</h2>
                        <p className="text-slate-400 mb-6">Taken {fmtSnapshotDate(loaded.snapshot.taken_at)}, compared with today</p>
                        <Balances snapshot={loaded.snapshot} accounts={loaded.accounts} />
                        <Plan snapshot={loaded.snapshot} plan={loaded.plan} />
                    </>
                )}
            </div>
        </Layout>
    )
}

export default SnapshotPage
