// components/BankFeedSyncProvider.tsx
//
// Purpose: Runs bank feed syncs and holds their progress and results.
//          Renders at the app root (not in BankFeedsPage) so a running
//          "Sync all" keeps its state when the user visits another page: on
//          return it still shows progress and can't be started a second time.
//
// It runs in the browser, so closing or reloading the tab does stop it (after
// the account being synced, which the server finishes). The browser asks
// first while Sync all is running.

import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import axios from 'axios'
import { annualPlanCache } from '../lib/annualPlanCache'
import { getApiBaseUrl } from '../lib/api'
import { authHeaders, BankFeedSyncContext, errorDetail } from '../lib/bankFeedSync'
import type { BankFeedSync, SyncableLink } from '../lib/bankFeedSync'
import { wait } from '../lib/wait'

type SyncResult = {
    created: number
    skipped_duplicates: number
}

// Gap between the end of one of Sync all's syncs and the start of the next for
// the same provider, where the provider rate-limits. BankSync allows 10 requests/min; 7s matches the daily job.
const SYNC_ALL_GAP_MS: Record<string, number> = { banksync: 7000 }

const isLoggedIn = () => localStorage.getItem('access_token') !== null
// Not the token itself: that is silently replaced when it nears expiry.
const currentUser = () => localStorage.getItem('user_email')

function BankFeedSyncProvider({ children }: { children: ReactNode }) {
    const [syncingIds, setSyncingIds] = useState<BankFeedSync['syncingIds']>(new Set())
    const [syncingAll, setSyncingAll] = useState<BankFeedSync['syncingAll']>(null)
    const [messages, setMessages] = useState<BankFeedSync['messages']>({})
    // Syncs and Sync alls in progress. A ref, so clearMessagesIfIdle reads
    // the current value when called from a page's unmount.
    const runningRef = useRef(0)

    const setMessage = useCallback((linkId: string, text: string, isError: boolean) =>
        setMessages(prev => ({
            ...prev,
            [linkId]: { text, isError, at: new Date().toISOString(), syncedAt: prev[linkId]?.syncedAt },
        })), [])

    // Called when leaving Bank Feeds. With nothing running, every result has
    // been seen. During a sync they're kept, to be shown on return (unless
    // the account has been synced again since: see currentMessage).
    const clearMessagesIfIdle = useCallback(() => {
        if (runningRef.current === 0) setMessages({})
    }, [])

    // Syncs one account and records the outcome for its row. Returns the HTTP
    // status of a failure (undefined on success) so Sync all can stop at a 429.
    const syncOne = async (linkId: string): Promise<number | undefined> => {
        runningRef.current++
        setSyncingIds(prev => new Set(prev).add(linkId))
        try {
            const res = await axios.post(
                `${getApiBaseUrl()}/api/v1/bank-feeds/links/${linkId}/sync`,
                {},
                authHeaders(),
            )
            const result: SyncResult = res.data
            if (result.created > 0) annualPlanCache.clear()
            const now = new Date().toISOString()
            setMessages(prev => ({
                ...prev,
                [linkId]: {
                    text: `${result.created} new, ${result.skipped_duplicates} already imported`,
                    isError: false,
                    at: now,
                    syncedAt: now,
                },
            }))
            return undefined
        } catch (err) {
            setMessage(linkId, errorDetail(err, 'Sync failed. Please try again.'), true)
            return (err as { response?: { status?: number } })?.response?.status ?? 0
        } finally {
            runningRef.current--
            setSyncingIds(prev => {
                const next = new Set(prev)
                next.delete(linkId)
                return next
            })
        }
    }

    // One account at a time, through the same endpoint as Sync now, so each
    // row gets its own result. A rate-limited provider's syncs are spaced
    // SYNC_ALL_GAP_MS apart. A failure moves on to the next account, except
    // a rate limit (429): that provider's remaining accounts would fail too,
    // so they're skipped and say so; other providers carry on. Linking,
    // refreshing and removing are disabled meanwhile, so the list stays valid.
    // Logging out ends the run: the rest must not go out as another user.
    const syncAll = async (links: SyncableLink[]) => {
        const total = links.length
        const user = currentUser()
        const synced = new Set<string>()  // providers synced at least once this run
        const rateLimited = new Set<string>()
        runningRef.current++
        setSyncingAll({ done: 0, total })
        try {
            for (const [i, { id, provider }] of links.entries()) {
                if (rateLimited.has(provider)) {
                    setMessage(id, 'Not synced: rate limit reached. Try again in a minute.', true)
                } else {
                    // A full gap after the previous sync ends: one sync can be several pages.
                    const gap = SYNC_ALL_GAP_MS[provider]
                    if (gap && synced.has(provider)) await wait(gap)
                    if (!isLoggedIn() || currentUser() !== user) return
                    synced.add(provider)
                    if (await syncOne(id) === 429) rateLimited.add(provider)
                }
                setSyncingAll({ done: i + 1, total })
            }
        } finally {
            runningRef.current--
            setSyncingAll(null)
        }
    }

    const runningAll = syncingAll !== null
    useEffect(() => {
        if (!runningAll) return
        const warn = (event: BeforeUnloadEvent) => {
            // Logged out (e.g. session expired, being sent to /login): nothing left to lose.
            if (isLoggedIn()) event.preventDefault()
        }
        window.addEventListener('beforeunload', warn)
        return () => window.removeEventListener('beforeunload', warn)
    }, [runningAll])

    return (
        <BankFeedSyncContext.Provider
            value={{ syncingIds, syncingAll, messages, setMessage, syncOne, syncAll, clearMessagesIfIdle }}
        >
            {children}
        </BankFeedSyncContext.Provider>
    )
}

export default BankFeedSyncProvider
