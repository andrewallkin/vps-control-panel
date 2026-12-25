import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SelfUpdateCard } from './SelfUpdateCard'
import { renderWithProviders } from '../test/renderWithProviders'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('SelfUpdateCard', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(jsonResponse({}))))
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('warns about running jobs before starting the update', async () => {
    const user = userEvent.setup()
    renderWithProviders(<SelfUpdateCard />)

    await user.click(screen.getByRole('button', { name: /update now/i }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Run the self-update?' })
    expect(dialog.textContent).toContain('Running agent jobs')
    expect(
      vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('/api/update/self')),
    ).toBe(false)

    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  })

  it('tails the log and reports completion', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.includes('/api/update/self')) {
        expect(init?.method).toBe('POST')
        return Promise.resolve(jsonResponse({ status: 'started' }))
      }
      if (url.includes('/api/update/status')) {
        return Promise.resolve(
          jsonResponse({
            running: false,
            lines: ['==> Updating agent', '==> Rebuilding panel stack', '==> Done'],
            next: 3,
          }),
        )
      }
      return Promise.resolve(jsonResponse({}))
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()
    renderWithProviders(<SelfUpdateCard />)

    await user.click(screen.getByRole('button', { name: /update now/i }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Run the self-update?' })
    await user.click(within(dialog).getByRole('button', { name: 'Update now' }))

    expect(await screen.findByText('Update finished.')).toBeVisible()
    expect(screen.getByText(/==> Done/)).toBeVisible()
    expect(screen.getByRole('button', { name: 'Reload page' })).toBeVisible()
  })

  it('surfaces the running-jobs conflict from the API', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.includes('/api/update/self')) {
        return Promise.resolve(
          jsonResponse(
            { detail: 'agent jobs are running; wait for them to finish before updating' },
            409,
          ),
        )
      }
      return Promise.resolve(jsonResponse({}))
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()
    renderWithProviders(<SelfUpdateCard />)

    await user.click(screen.getByRole('button', { name: /update now/i }))
    await user.click(await screen.findByRole('button', { name: 'Update now' }))

    expect(await screen.findByText(/agent jobs are running/)).toBeVisible()
  })
})
