// lib/bankFeedSync.ts
//
// Context and shared helpers for bank feed syncing. The state itself lives in
// components/BankFeedSyncProvider.tsx, above the routes; pages read it here.

import { createContext, useContext } from 'react'

export type SyncableLink = { id: string, provider: string }

export type SyncMessage = {
    text: string
    isError: boolean
    // When this message was recorded, to tell it from a later sync (e.g. the daily job).
    at: string
    // When this account last synced successfully in this session, if it has.
    syncedAt?: string
}

export type BankFeedSync = {
    // Every sync in flight: Sync now on several rows can overlap.
    syncingIds: ReadonlySet<string>
    // Progress of a running Sync all; null when none is running.
    syncingAll: { done: number, total: number } | null
    // Per bank-account messages, keyed by link id.
    messages: Record<string, SyncMessage>
    setMessage: (linkId: string, text: string, isError: boolean) => void
    syncOne: (linkId: string) => Promise<number | undefined>
    syncAll: (links: SyncableLink[]) => Promise<void>
    clearMessagesIfIdle: () => void
}

export const BankFeedSyncContext = createContext<BankFeedSync | null>(null)

export function useBankFeedSync(): BankFeedSync {
    const sync = useContext(BankFeedSyncContext)
    if (!sync) throw new Error('useBankFeedSync must be used inside BankFeedSyncProvider')
    return sync
}

export const authHeaders = () => ({ headers: { Authorization: `Bearer ${localStorage.getItem('access_token')}` } })

export function errorDetail(err: unknown, fallback: string): string {
    const detail = (err as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail
    return typeof detail === 'string' ? detail : fallback
}
