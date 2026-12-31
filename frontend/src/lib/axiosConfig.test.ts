// lib/axiosConfig.test.ts
//
// Purpose: Tests for the JWT decode and refresh logic.
//
// Strategy: Test the exported helper functions directly rather than
// interceptor side effects, to avoid polluting the global axios state
// for other test files.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import axios, { AxiosError, AxiosHeaders } from 'axios'
import type { InternalAxiosRequestConfig } from 'axios'
import { decodeJwtPayload, checkAndRefreshToken, endsSession } from './axiosConfig'
import { getApiBaseUrl } from './api'

/**
 * Build a fake JWT with a specific exp timestamp.
 */
function fakeJwt(expUnix: number, iatUnix?: number): string {
    const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
    const payload = btoa(JSON.stringify({ sub: 'user-123', exp: expUnix, iat: iatUnix }))
    return `${header}.${payload}.fakesignature`
}

const DAY = 24 * 60 * 60

describe('axiosConfig', () => {
    beforeEach(() => {
        localStorage.clear()
    })

    afterEach(() => {
        localStorage.clear()
        vi.restoreAllMocks()
    })

    // =========================================================================
    // JWT decode
    // =========================================================================

    it('decodeJwtPayload returns exp from a valid JWT', () => {
        const token = fakeJwt(1700000000)
        const payload = decodeJwtPayload(token)
        expect(payload?.exp).toBe(1700000000)
    })

    it('decodeJwtPayload returns null for malformed tokens', () => {
        expect(decodeJwtPayload('not-a-jwt')).toBeNull()
        expect(decodeJwtPayload('')).toBeNull()
    })

    // =========================================================================
    // Token refresh logic
    // =========================================================================

    it('does not call refresh when token has > 15 minutes remaining', () => {
        const token = fakeJwt(Date.now() / 1000 + 3600) // 60 min remaining
        localStorage.setItem('access_token', token)

        const postSpy = vi.spyOn(axios, 'post')

        checkAndRefreshToken()

        const refreshCalls = postSpy.mock.calls.filter(
            ([url]) => String(url).includes('/auth/refresh')
        )
        expect(refreshCalls.length).toBe(0)
    })

    it('calls refresh when token has < 15 minutes remaining', async () => {
        const oldToken = fakeJwt(Date.now() / 1000 + 300) // 5 min remaining
        localStorage.setItem('access_token', oldToken)

        const newToken = fakeJwt(Date.now() / 1000 + 3600)

        const postSpy = vi.spyOn(axios, 'post').mockResolvedValueOnce({
            data: { access_token: newToken, token_type: 'bearer' },
        })

        checkAndRefreshToken()

        // Wait for the async refresh to complete
        await new Promise(r => setTimeout(r, 50))

        const refreshCalls = postSpy.mock.calls.filter(
            ([url]) => String(url).includes('/auth/refresh')
        )
        expect(refreshCalls.length).toBe(1)
        expect(refreshCalls[0][0]).toBe(`${getApiBaseUrl()}/api/v1/auth/refresh`)

        // New token should be stored
        expect(localStorage.getItem('access_token')).toBe(newToken)
    })

    it('leaves a 30-day token alone during the first half of its life', () => {
        const now = Date.now() / 1000
        localStorage.setItem('access_token', fakeJwt(now + 20 * DAY, now - 10 * DAY))
        const postSpy = vi.spyOn(axios, 'post')

        checkAndRefreshToken()

        expect(postSpy).not.toHaveBeenCalled()
    })

    it('renews a 30-day token once past half its life, long before it expires', () => {
        // Waiting for the last 15 minutes would sign out anyone who didn't
        // happen to open the app in that window.
        const now = Date.now() / 1000
        localStorage.setItem('access_token', fakeJwt(now + 14 * DAY, now - 16 * DAY))
        const postSpy = vi.spyOn(axios, 'post').mockResolvedValueOnce({ data: {} })

        checkAndRefreshToken()

        expect(postSpy).toHaveBeenCalledTimes(1)
    })

    it('does not call refresh when no token in localStorage', () => {
        const postSpy = vi.spyOn(axios, 'post')

        checkAndRefreshToken()

        expect(postSpy).not.toHaveBeenCalled()
    })

    // The user can log out, or change their password, while a refresh is in flight.
    it.each([
        ['logging out', null],
        ['a password change', 'token-from-password-change'],
    ])('a late refresh response does not undo %s', async (_what, storedMeanwhile) => {
        localStorage.setItem('access_token', fakeJwt(Date.now() / 1000 + 300))
        let respond!: (response: unknown) => void
        vi.spyOn(axios, 'post').mockReturnValueOnce(new Promise(resolve => { respond = resolve }))

        checkAndRefreshToken()
        if (storedMeanwhile) localStorage.setItem('access_token', storedMeanwhile)
        else localStorage.removeItem('access_token')
        respond({ data: { access_token: 'late-token' } })
        await new Promise(r => setTimeout(r, 0))

        expect(localStorage.getItem('access_token')).toBe(storedMeanwhile)
    })

    // =========================================================================
    // Which errors end the session
    // =========================================================================

    function failedRequest(status: number, sentToken: string | null, path = '/accounts'): AxiosError {
        const config: InternalAxiosRequestConfig = {
            url: `${getApiBaseUrl()}/api/v1${path}`,
            headers: new AxiosHeaders({ Authorization: `Bearer ${sentToken}` }),
        }
        const response = { status, data: {}, statusText: '', headers: {}, config }
        return new AxiosError('failed', undefined, config, undefined, response)
    }

    it('a 401 for the stored token ends the session', () => {
        localStorage.setItem('access_token', 'current')
        expect(endsSession(failedRequest(401, 'current'))).toBe(true)
    })

    it('a 401 for a token that has since been replaced does not', () => {
        localStorage.setItem('access_token', 'new')
        expect(endsSession(failedRequest(401, 'old'))).toBe(false)
    })

    it('a 401 with no token stored does: they logged out in another tab', () => {
        // Pages build the header from localStorage, so this sends "Bearer null".
        expect(endsSession(failedRequest(401, null))).toBe(true)
    })

    it('other errors, and a wrong password at login, do not', () => {
        localStorage.setItem('access_token', 'current')
        expect(endsSession(failedRequest(500, 'current'))).toBe(false)
        expect(endsSession(failedRequest(401, 'current', '/auth/login'))).toBe(false)
    })
})
