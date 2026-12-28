import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SettingsPage } from './SettingsPage'
import { bufferToBase64url } from '../lib/webauthn'
import { renderWithProviders } from '../test/renderWithProviders'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('SettingsPage', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString()
        if (url.includes('/api/cloudflare/zones')) {
          return Promise.resolve(jsonResponse({ configured: false, zones: [] }))
        }
        if (url.includes('/api/server-settings')) {
          return Promise.resolve(jsonResponse({ acme_email: '', public_ipv4: '' }))
        }
        if (url.includes('/api/settings/registry')) {
          return Promise.resolve(jsonResponse({ configured: false }))
        }
        if (url.includes('/api/account/sessions')) {
          return Promise.resolve(jsonResponse([]))
        }
        if (url.includes('/api/health/agent')) {
          return Promise.resolve(
            jsonResponse({ status: 'ok', version: '0.2.0-agent' }),
          )
        }
        if (url.endsWith('/api/health') || url.includes('/api/health?')) {
          return Promise.resolve(
            jsonResponse({ status: 'ok', version: '0.1.0-panel' }),
          )
        }
        if (url.includes('/api/auth/me')) {
          return Promise.resolve(
            jsonResponse({
              username: 'admin',
              setup_complete: true,
              csrf_token: 'csrf',
              stepped_up_until: null,
            }),
          )
        }
        return Promise.resolve(jsonResponse({}))
      }),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('About section shows panel and agent version strings', async () => {
    renderWithProviders(<SettingsPage />)

    await waitFor(() => {
      expect(screen.getByText('0.1.0-panel')).toBeInTheDocument()
    })
    expect(screen.getByText('0.2.0-agent')).toBeInTheDocument()
  })

  it('password form includes current password and authenticator code fields', async () => {
    renderWithProviders(<SettingsPage />)

    await waitFor(() => {
      expect(screen.getByLabelText(/current password/i)).toBeInTheDocument()
    })
    expect(screen.getByLabelText(/authenticator code/i)).toBeInTheDocument()
  })

  it('uses the full content width', async () => {
    const { container } = renderWithProviders(<SettingsPage />)

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Settings' })).toBeInTheDocument()
    })

    const page = container.firstElementChild
    expect(page).toHaveClass('w-full')
    expect(page).not.toHaveClass('max-w-6xl')
  })

  it('keeps configured integrations as a status row until replace is opened', async () => {
    const user = userEvent.setup()
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString()
        if (url.includes('/api/cloudflare/zones')) {
          return Promise.resolve(jsonResponse({ configured: true, zones: [] }))
        }
        if (url.includes('/api/server-settings')) {
          return Promise.resolve(jsonResponse({ acme_email: '', public_ipv4: '' }))
        }
        if (url.includes('/api/settings/registry')) {
          return Promise.resolve(jsonResponse({ configured: true, username: 'andrewallkin' }))
        }
        if (url.includes('/api/account/sessions')) {
          return Promise.resolve(jsonResponse([]))
        }
        if (url.includes('/api/health/agent')) {
          return Promise.resolve(jsonResponse({ status: 'ok', version: '0.2.0-agent' }))
        }
        if (url.endsWith('/api/health') || url.includes('/api/health?')) {
          return Promise.resolve(jsonResponse({ status: 'ok', version: '0.1.0-panel' }))
        }
        if (url.includes('/api/auth/me')) {
          return Promise.resolve(
            jsonResponse({
              username: 'admin',
              setup_complete: true,
              csrf_token: 'csrf',
              stepped_up_until: null,
            }),
          )
        }
        return Promise.resolve(jsonResponse({}))
      }),
    )

    renderWithProviders(<SettingsPage />)

    await waitFor(() => {
      expect(screen.getByText('andrewallkin')).toBeInTheDocument()
    })
    expect(screen.getByText('API token stored')).toBeInTheDocument()
    expect(screen.queryByLabelText('API token')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Username')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Access token')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Replace credentials' }))
    expect(screen.getByLabelText('Username')).toBeInTheDocument()
    expect(screen.getByLabelText('Access token')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Replace token' }))
    expect(screen.getByLabelText('API token')).toBeInTheDocument()
  })

  it('places Reset authenticator inside the Authenticator (TOTP) section with cancel and confirm flow', async () => {
    const user = userEvent.setup()
    let steppedUp = false

    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString()
        const method = (init?.method ?? 'GET').toUpperCase()
        if (url.includes('/api/cloudflare/zones')) {
          return Promise.resolve(jsonResponse({ configured: false, zones: [] }))
        }
        if (url.includes('/api/server-settings')) {
          return Promise.resolve(jsonResponse({ acme_email: '', public_ipv4: '' }))
        }
        if (url.includes('/api/settings/registry')) {
          return Promise.resolve(jsonResponse({ configured: false }))
        }
        if (url.includes('/api/account/sessions')) {
          return Promise.resolve(jsonResponse([]))
        }
        if (url.includes('/api/account/passkeys')) {
          return Promise.resolve(
            jsonResponse({
              passkeys: [],
              rp_id: null,
              can_register: false,
              unavailable_reason: 'panel_hostname_not_configured',
              has_rp_id_mismatch: false,
            }),
          )
        }
        if (url.includes('/api/health/agent')) {
          return Promise.resolve(jsonResponse({ status: 'ok', version: '0.2.0-agent' }))
        }
        if (url.endsWith('/api/health') || url.includes('/api/health?')) {
          return Promise.resolve(jsonResponse({ status: 'ok', version: '0.1.0-panel' }))
        }
        if (url.includes('/api/auth/me')) {
          return Promise.resolve(
            jsonResponse({
              username: 'admin',
              setup_complete: true,
              csrf_token: 'csrf',
              stepped_up_until: steppedUp ? '2025-06-15T12:05:00+00:00' : null,
            }),
          )
        }
        if (url.endsWith('/api/auth/step-up') && method === 'POST') {
          steppedUp = true
          return Promise.resolve(jsonResponse({ stepped_up_until: '2025-06-15T12:05:00+00:00' }))
        }
        if (url.endsWith('/api/account/totp/reset') && method === 'POST') {
          return Promise.resolve(
            jsonResponse({
              secret: 'JBSWY3DPEHPK3PXP',
              otpauth_uri: 'otpauth://totp/vpscp:admin?secret=JBSWY3DPEHPK3PXP&issuer=vpscp',
            }),
          )
        }
        if (url.endsWith('/api/account/totp/confirm') && method === 'POST') {
          return Promise.resolve(jsonResponse({ ok: true }))
        }
        return Promise.resolve(jsonResponse({}))
      }),
    )

    renderWithProviders(<SettingsPage />)

    const accountHeading = await screen.findByRole('heading', { name: 'Account' })
    const accountCard = accountHeading.closest('section, div')?.parentElement
    expect(accountCard).not.toBeNull()
    expect(screen.queryByRole('heading', { name: /danger zone/i })).not.toBeInTheDocument()

    const resetBtn = within(accountCard as HTMLElement).getByRole('button', {
      name: /reset authenticator/i,
    })
    await user.click(resetBtn)

    const dialog = await screen.findByRole('dialog', { name: /confirm with authenticator/i })
    await user.type(within(dialog).getByLabelText(/authenticator code/i), '123456')
    await user.click(within(dialog).getByRole('button', { name: /^verify$/i }))

    expect(await screen.findByText('JBSWY3DPEHPK3PXP')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /reset authenticator/i }),
    ).not.toBeInTheDocument()

    // Cancel clears pending state and restores Reset authenticator button
    await user.click(screen.getByRole('button', { name: /^cancel$/i }))
    expect(screen.queryByText('JBSWY3DPEHPK3PXP')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /reset authenticator/i })).toBeInTheDocument()

    // Re-trigger and confirm
    await user.click(screen.getByRole('button', { name: /reset authenticator/i }))
    const dialog2 = await screen.findByRole('dialog', { name: /confirm with authenticator/i })
    await user.type(within(dialog2).getByLabelText(/authenticator code/i), '123456')
    await user.click(within(dialog2).getByRole('button', { name: /^verify$/i }))

    await user.type(await screen.findByLabelText(/confirmation code/i), '654321')
    await user.click(screen.getByRole('button', { name: /confirm new authenticator/i }))

    expect(
      await within(accountCard as HTMLElement).findByRole('status'),
    ).toHaveTextContent('Authenticator updated.')
    expect(screen.getByRole('button', { name: /reset authenticator/i })).toBeInTheDocument()
  })

  describe('passkey management', () => {
    afterEach(() => {
      Object.defineProperty(window, 'isSecureContext', {
        configurable: true,
        value: false,
      })
      Object.defineProperty(window, 'PublicKeyCredential', {
        configurable: true,
        value: undefined,
      })
      Object.defineProperty(navigator, 'credentials', {
        configurable: true,
        value: undefined,
      })
    })

    it('lists, registers (with step-up), renames, and removes passkeys', async () => {
      const rawId = new Uint8Array([1, 2, 3, 4]).buffer
      const createMock = vi.fn().mockResolvedValue({
        id: bufferToBase64url(rawId),
        rawId,
        type: 'public-key',
        authenticatorAttachment: 'platform',
        response: {
          clientDataJSON: new Uint8Array([5]).buffer,
          attestationObject: new Uint8Array([6]).buffer,
          getTransports: () => ['internal'],
        },
      })
      Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true })
      Object.defineProperty(window, 'PublicKeyCredential', {
        configurable: true,
        value: function PublicKeyCredential() {},
      })
      Object.defineProperty(navigator, 'credentials', {
        configurable: true,
        value: { create: createMock, get: vi.fn() },
      })

      let steppedUp = false
      let passkeys: Array<{
        id: number
        name: string
        rp_id: string
        rp_id_mismatch: boolean
        transports: string[]
        backup_eligible: boolean
        backup_state: boolean
        created_at: string
        last_used_at: string | null
      }> = []

      const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString()
        const method = (init?.method ?? 'GET').toUpperCase()
        if (url.includes('/api/cloudflare/zones')) {
          return Promise.resolve(jsonResponse({ configured: false, zones: [] }))
        }
        if (url.includes('/api/server-settings')) {
          return Promise.resolve(jsonResponse({ acme_email: '', public_ipv4: '' }))
        }
        if (url.includes('/api/settings/registry')) {
          return Promise.resolve(jsonResponse({ configured: false }))
        }
        if (url.includes('/api/account/sessions')) {
          return Promise.resolve(jsonResponse([]))
        }
        if (url.includes('/api/health/agent')) {
          return Promise.resolve(jsonResponse({ status: 'ok', version: '0.2.0-agent' }))
        }
        if (url.endsWith('/api/health') || url.includes('/api/health?')) {
          return Promise.resolve(jsonResponse({ status: 'ok', version: '0.1.0-panel' }))
        }
        if (url.includes('/api/auth/me')) {
          return Promise.resolve(
            jsonResponse({
              username: 'admin',
              setup_complete: true,
              csrf_token: 'csrf',
              stepped_up_until: steppedUp ? '2025-06-15T12:05:00+00:00' : null,
            }),
          )
        }
        if (url.includes('/api/auth/second-factors')) {
          return Promise.resolve(
            jsonResponse({
              totp: true,
              passkey: passkeys.length > 0,
              passkey_count: passkeys.length,
              rp_id: 'panel.example.com',
              rp_id_mismatch: false,
              unavailable_reason: null,
            }),
          )
        }
        if (url.endsWith('/api/auth/step-up') && method === 'POST') {
          steppedUp = true
          return Promise.resolve(jsonResponse({ stepped_up_until: '2025-06-15T12:05:00+00:00' }))
        }
        if (url.includes('/api/account/passkeys/options') && method === 'POST') {
          if (!steppedUp) {
            return Promise.resolve(jsonResponse({ detail: 'step_up_required' }, 403))
          }
          return Promise.resolve(
            jsonResponse({
              challenge_token: 'reg-tok',
              options: {
                challenge: bufferToBase64url(new Uint8Array([9, 10]).buffer),
                rp: { id: 'panel.example.com', name: 'VPS Control Panel' },
                user: {
                  id: bufferToBase64url(new Uint8Array([49]).buffer),
                  name: 'admin',
                  displayName: 'admin',
                },
                pubKeyCredParams: [{ alg: -7, type: 'public-key' }],
              },
            }),
          )
        }
        if (url.endsWith('/api/account/passkeys') && method === 'GET') {
          return Promise.resolve(
            jsonResponse({
              passkeys,
              rp_id: 'panel.example.com',
              can_register: true,
              unavailable_reason: null,
              has_rp_id_mismatch: false,
            }),
          )
        }
        if (url.endsWith('/api/account/passkeys') && method === 'POST') {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as { name: string }
          const created = {
            id: 7,
            name: parsed.name,
            rp_id: 'panel.example.com',
            rp_id_mismatch: false,
            transports: ['internal'],
            backup_eligible: true,
            backup_state: true,
            created_at: '2025-06-15T12:00:00+00:00',
            last_used_at: null,
          }
          passkeys = [created]
          return Promise.resolve(jsonResponse(created, 201))
        }
        if (url.includes('/api/account/passkeys/7') && method === 'PATCH') {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as { name: string }
          passkeys = passkeys.map((item) =>
            item.id === 7 ? { ...item, name: parsed.name } : item,
          )
          return Promise.resolve(jsonResponse(passkeys[0]))
        }
        if (url.includes('/api/account/passkeys/7') && method === 'DELETE') {
          passkeys = []
          return Promise.resolve(new Response(null, { status: 204 }))
        }
        return Promise.resolve(jsonResponse({}))
      })
      vi.stubGlobal('fetch', fetchMock)

      const user = userEvent.setup()
      renderWithProviders(<SettingsPage />)

      expect(await screen.findByText('No passkeys registered yet.')).toBeInTheDocument()

      // Open Add passkey form
      await user.click(screen.getByRole('button', { name: /add passkey/i }))
      await user.type(screen.getByLabelText(/passkey name/i), 'MacBook Pro')
      await user.click(screen.getByRole('button', { name: /register passkey/i }))

      // Triggers step-up dialog first
      const dialog = await screen.findByRole('dialog', { name: /confirm with authenticator/i })
      await user.type(within(dialog).getByLabelText(/authenticator code/i), '123456')
      await user.click(within(dialog).getByRole('button', { name: /^verify$/i }))

      expect(await screen.findByText('MacBook Pro')).toBeInTheDocument()
      expect(screen.getByText('Synced')).toBeInTheDocument()
      expect(createMock).toHaveBeenCalledTimes(1)

      // Rename
      await user.click(screen.getByRole('button', { name: /rename/i }))
      const editInput = screen.getByLabelText(/edit passkey name/i)
      await user.clear(editInput)
      await user.type(editInput, 'Work MacBook')
      await user.click(screen.getByRole('button', { name: /^save$/i }))

      expect(await screen.findByText('Work MacBook')).toBeInTheDocument()

      // Remove
      await user.click(screen.getByRole('button', { name: /remove/i }))
      expect(await screen.findByText('No passkeys registered yet.')).toBeInTheDocument()
    })
  })
})
