// components/Layout.test.tsx
//
// The nav bar stays pinned to the top of the viewport while the page scrolls.
// jsdom does no layout, so we can't scroll and measure — instead we check the
// nav carries the Tailwind classes that make it sticky and keep it above page
// content (e.g. the Annual view's sticky table header, which uses z-10/z-20).

import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, it, expect } from 'vitest'
import { DEMO_EMAIL } from '../lib/demo'
import Layout from './Layout'

function renderLayout() {
    return render(
        <MemoryRouter>
            <Layout>
                <p>Page content</p>
            </Layout>
        </MemoryRouter>,
    )
}

describe('Layout', () => {
    afterEach(() => localStorage.clear())

    it('pins the navigation bar to the top of the viewport', () => {
        renderLayout()
        const nav = screen.getByRole('navigation')
        expect(nav).toHaveClass('sticky', 'top-0')
    })

    it('stacks the navigation bar above sticky page content', () => {
        renderLayout()
        expect(screen.getByRole('navigation')).toHaveClass('z-30')
    })

    // 100vh on mobile browsers includes the area behind the toolbar, so a menu
    // capped with it can still end off-screen. dvh is the visible viewport.
    it('caps the mobile menu to the visible (dynamic) viewport height', () => {
        renderLayout()
        fireEvent.click(screen.getByRole('button', { name: 'Toggle menu' }))
        const nav = screen.getByRole('navigation')
        const menu = nav.querySelector('.overflow-y-auto')
        expect(menu).toHaveClass('max-h-[calc(100dvh-4rem)]')
    })

    it('links to the Debt view from the nav bar', () => {
        renderLayout()
        const links = screen.getAllByRole('link', { name: 'Debt' })
        expect(links[0]).toHaveAttribute('href', '/debt')
    })

    it.each([
        ['ginny@example.com', 2], // desktop nav + mobile menu
        [DEMO_EMAIL, 0],          // shared account: the API refuses to change its password
    ])('shows %s %i Change Password links', (email, count) => {
        localStorage.setItem('user_email', email)
        renderLayout()
        fireEvent.click(screen.getByRole('button', { name: 'Toggle menu' }))
        expect(screen.queryAllByRole('link', { name: 'Change Password' })).toHaveLength(count)
    })
})
