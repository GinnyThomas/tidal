// lib/axiosConfig.ts
//
// Purpose: Global axios interceptors for token expiry and silent refresh.
//
// Initialisation:
//   Import this file once in main.tsx — the import registers interceptors.

import axios from 'axios'
import type { AxiosError } from 'axios'
import { getApiBaseUrl } from './api'

let isRefreshing = false

/**
 * Decode a JWT payload without verifying the signature.
 */
export function decodeJwtPayload(token: string): { exp?: number; iat?: number } | null {
    try {
        const parts = token.split('.')
        if (parts.length !== 3) return null
        const json = atob(parts[1].replace(/-/g, '+').replace(/_/g, '/'))
        return JSON.parse(json)
    } catch {
        return null
    }
}

/**
 * Renew the token once it's past half its life.
 *
 * Half, rather than a fixed time before expiry, because lifetimes differ: a
 * 30-minute token renews in its last 15 minutes, and a 30-day one ("Keep me
 * signed in") in its last 15 days, so opening the app now and then is enough.
 * Tokens without `iat` were issued before it was added: 15 minutes, as then.
 */
export function checkAndRefreshToken(): void {
    const token = localStorage.getItem('access_token')
    if (!token || isRefreshing) return

    const payload = decodeJwtPayload(token)
    if (!payload?.exp) return

    const secondsUntilExpiry = payload.exp - Date.now() / 1000
    const renewWithin = payload.iat ? (payload.exp - payload.iat) / 2 : 900
    if (secondsUntilExpiry < renewWithin) {
        isRefreshing = true
        axios.post(`${getApiBaseUrl()}/api/v1/auth/refresh`, null, {
            headers: { Authorization: `Bearer ${token}` },
        }).then(res => {
            const newToken = res.data?.access_token
            // Skip it if the user logged out or changed their password meanwhile:
            // storing it would undo that.
            const unchanged = localStorage.getItem('access_token') === token
            if (newToken && unchanged) localStorage.setItem('access_token', newToken)
        }).catch(() => {}).finally(() => {
            isRefreshing = false
        })
    }
}

/**
 * Did this error end the current session? If so the user must log in again.
 *
 * A 401 only counts if the request carried the token we hold now. A slow
 * request sent with an older one says nothing about its replacement.
 */
export function endsSession(error: AxiosError): boolean {
    const url = error.config?.url ?? ''
    if (error.response?.status !== 401) return false
    if (url.includes('/auth/login') || url.includes('/auth/register')) return false

    const sent = error.config?.headers?.Authorization
    const stored = localStorage.getItem('access_token')
    if (sent) return sent === `Bearer ${stored}`
    return stored !== null
}

// --- Register interceptors (side effect on import) ---
// Only register if not in a test environment — interceptors on the global
// axios instance interfere with vi.mock('axios') in other test files.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
if (!(import.meta as any).env?.VITEST) {
    // Success: trigger silent refresh on non-auth responses
    axios.interceptors.response.use(
        (response) => {
            const url: string = response.config?.url ?? ''
            if (!url.includes('/auth/')) checkAndRefreshToken()
            return response
        },
        // Error: redirect on 401
        (error) => {
            if (endsSession(error)) {
                localStorage.removeItem('access_token')
                localStorage.removeItem('user_email')
                window.location.href = '/login'
            }
            return Promise.reject(error)
        }
    )
}
