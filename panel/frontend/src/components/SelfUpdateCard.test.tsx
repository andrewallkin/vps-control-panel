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
            exit_code: 0,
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

  it('reports failure when the update exits non-zero even without an error: prefix', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.includes('/api/update/self')) {
        return Promise.resolve(jsonResponse({ status: 'started' }))
      }
      if (url.includes('/api/update/status')) {
        return Promise.resolve(
          jsonResponse({
            running: false,
            exit_code: 128,
            lines: [
              "fatal: detected dubious ownership in repository at '/home/andrew/vps-control-panel'",
              'To add an exception for this directory, call:',
              '',
              '    git config --global --add safe.directory /home/andrew/vps-control-panel',
            ],
            next: 4,
          }),
        )
      }
      return Promise.resolve(jsonResponse({}))
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()
    renderWithProviders(<SelfUpdateCard />)

    await user.click(screen.getByRole('button', { name: /update now/i }))
    await user.click(await screen.findByRole('button', { name: 'Update now' }))

    expect(await screen.findByText('Update failed.')).toBeVisible()
    expect(screen.getByText(/exited with code 128/)).toBeVisible()
    expect(screen.getByText(/dubious ownership/)).toBeVisible()
    expect(screen.queryByText('Update finished.')).toBeNull()
  })

  it('reports failure when the update stops without recording an exit code', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.includes('/api/update/self')) {
        return Promise.resolve(jsonResponse({ status: 'started' }))
      }
      if (url.includes('/api/update/status')) {
        return Promise.resolve(
          jsonResponse({
            running: false,
            exit_code: null,
            lines: ['==> Pulling latest code'],
            next: 1,
          }),
        )
      }
      return Promise.resolve(jsonResponse({}))
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()
    renderWithProviders(<SelfUpdateCard />)

    await user.click(screen.getByRole('button', { name: /update now/i }))
    await user.click(await screen.findByRole('button', { name: 'Update now' }))

    expect(await screen.findByText('Update failed.')).toBeVisible()
    expect(screen.queryByText('Update finished.')).toBeNull()
  })

  it('accumulates log lines across multiple polls and resumes after an agent restart', async () => {
    let statusCalls = 0
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.includes('/api/update/self')) {
        return Promise.resolve(jsonResponse({ status: 'started' }))
      }
      if (url.includes('/api/health')) {
        return Promise.resolve(jsonResponse({ ok: true, version: '0.2.0' }))
      }
      if (url.includes('/api/update/status')) {
        statusCalls += 1
        if (statusCalls === 1) {
          return Promise.resolve(
            jsonResponse({
              running: true,
              exit_code: null,
              lines: ['==> Pulling latest code', '==> Updating agent'],
              next: 2,
            }),
          )
        }
        if (statusCalls === 2) {
          // Agent socket briefly unavailable while vpscp-agent restarts.
          return Promise.resolve(jsonResponse({ detail: 'agent unavailable' }, 502))
        }
        if (statusCalls === 3) {
          // Agent is back up, but update.sh is still rebuilding the panel.
          return Promise.resolve(
            jsonResponse({
              running: true,
              exit_code: null,
              lines: ['==> Rebuilding panel stack'],
              next: 3,
            }),
          )
        }
        return Promise.resolve(
          jsonResponse({
            running: false,
            exit_code: 0,
            lines: ['==> Done'],
            next: 4,
          }),
        )
      }
      return Promise.resolve(jsonResponse({}))
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()
    renderWithProviders(<SelfUpdateCard />)

    await user.click(screen.getByRole('button', { name: /update now/i }))
    await user.click(await screen.findByRole('button', { name: 'Update now' }))

    expect(await screen.findByText('Update finished.', {}, { timeout: 10000 })).toBeVisible()
    const log = screen.getByLabelText('Self-update log')
    expect(log.textContent).toContain('==> Pulling latest code')
    expect(log.textContent).toContain('==> Updating agent')
    expect(log.textContent).toContain('==> Rebuilding panel stack')
    expect(log.textContent).toContain('==> Done')
    expect(statusCalls).toBe(4)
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
