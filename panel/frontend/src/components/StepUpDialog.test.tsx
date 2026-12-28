import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { StepUpDialog } from './StepUpDialog'
import { bufferToBase64url } from '../lib/webauthn'
import { renderWithProviders } from '../test/renderWithProviders'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function enableSecureWebAuthn(getMock: ReturnType<typeof vi.fn>) {
  Object.defineProperty(window, 'isSecureContext', {
    configurable: true,
    value: true,
  })
  Object.defineProperty(window, 'PublicKeyCredential', {
    configurable: true,
    value: function PublicKeyCredential() {},
  })
  Object.defineProperty(navigator, 'credentials', {
    configurable: true,
    value: {
      create: vi.fn(),
      get: getMock,
    },
  })
}

describe('StepUpDialog passkey support', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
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

  it('defaults to passkey verification when passkeys are available and completes step-up', async () => {
    const rawId = new Uint8Array([1, 2, 3]).buffer
    const getMock = vi.fn().mockResolvedValue({
      id: bufferToBase64url(rawId),
      rawId,
      type: 'public-key',
      authenticatorAttachment: 'platform',
      response: {
        clientDataJSON: new Uint8Array([4]).buffer,
        authenticatorData: new Uint8Array([5]).buffer,
        signature: new Uint8Array([6]).buffer,
        userHandle: null,
      },
    })
    enableSecureWebAuthn(getMock)

    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.includes('/api/auth/second-factors')) {
        return Promise.resolve(
          jsonResponse({
            totp: true,
            passkey: true,
            passkey_count: 1,
            rp_id: 'panel.example.com',
            rp_id_mismatch: false,
            unavailable_reason: null,
          }),
        )
      }
      if (url.includes('/api/auth/step-up/challenge')) {
        return Promise.resolve(
          jsonResponse({
            challenge_token: 'ch-tok',
            options: {
              challenge: bufferToBase64url(new Uint8Array([7, 8]).buffer),
              rpId: 'panel.example.com',
            },
          }),
        )
      }
      if (url.includes('/api/auth/step-up/passkey')) {
        return Promise.resolve(jsonResponse({ stepped_up_until: '2025-06-15T12:05:00+00:00' }))
      }
      return Promise.resolve(jsonResponse({}))
    })
    vi.stubGlobal('fetch', fetchMock)

    const onVerified = vi.fn()
    const user = userEvent.setup()
    renderWithProviders(
      <StepUpDialog open onVerified={onVerified} onCancel={vi.fn()} />,
    )

    const passkeyButton = await screen.findByRole('button', { name: /use face id \/ passkey/i })
    await user.click(passkeyButton)

    await waitFor(() => {
      expect(onVerified).toHaveBeenCalledTimes(1)
    })
    expect(getMock).toHaveBeenCalledTimes(1)
  })

  it('allows switching from passkey to authenticator code fallback', async () => {
    const getMock = vi
      .fn()
      .mockRejectedValue(new DOMException('cancelled', 'NotAllowedError'))
    enableSecureWebAuthn(getMock)

    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.includes('/api/auth/second-factors')) {
        return Promise.resolve(
          jsonResponse({
            totp: true,
            passkey: true,
            passkey_count: 1,
            rp_id: 'panel.example.com',
            rp_id_mismatch: false,
            unavailable_reason: null,
          }),
        )
      }
      if (url.includes('/api/auth/step-up/challenge')) {
        return Promise.resolve(
          jsonResponse({
            challenge_token: 'ch-tok',
            options: {
              challenge: bufferToBase64url(new Uint8Array([7, 8]).buffer),
              rpId: 'panel.example.com',
            },
          }),
        )
      }
      if (url.endsWith('/api/auth/step-up')) {
        return Promise.resolve(jsonResponse({ stepped_up_until: '2025-06-15T12:05:00+00:00' }))
      }
      return Promise.resolve(jsonResponse({}))
    })
    vi.stubGlobal('fetch', fetchMock)

    const onVerified = vi.fn()
    const user = userEvent.setup()
    renderWithProviders(
      <StepUpDialog open onVerified={onVerified} onCancel={vi.fn()} />,
    )

    await user.click(await screen.findByRole('button', { name: /use face id \/ passkey/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/cancelled or timed out/i)

    await user.click(screen.getByRole('button', { name: /use authenticator code/i }))
    await user.type(screen.getByLabelText(/authenticator code/i), '123456')
    await user.click(screen.getByRole('button', { name: /^verify$/i }))

    await waitFor(() => {
      expect(onVerified).toHaveBeenCalledTimes(1)
    })
  })
})
