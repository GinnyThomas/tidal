// components/Layout.test.tsx
//
// The nav bar stays pinned to the top of the viewport while the page scrolls.
// jsdom does no layout, so we can't scroll and measure — instead we check the
// nav carries the Tailwind classes that make it sticky and keep it above page
// content (e.g. the Annual view's sticky table header, which uses z-10/z-20).

import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, it, expect } from 'vitest'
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
    it('pins the navigation bar to the top of the viewport', () => {
        renderLayout()
        const nav = screen.getByRole('navigation')
        expect(nav).toHaveClass('sticky', 'top-0')
    })

    it('stacks the navigation bar above sticky page content', () => {
        renderLayout()
        expect(screen.getByRole('navigation')).toHaveClass('z-30')
    })
})
