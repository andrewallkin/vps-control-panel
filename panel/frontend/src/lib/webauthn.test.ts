import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  base64urlToBuffer,
  bufferToBase64url,
  isWebAuthnSupported,
  mapWebAuthnError,
  startPasskeyAuthentication,
  startPasskeyRegistration,
} from './webauthn'

function mockSecureWebAuthn(
  createMock = vi.fn(),
  getMock = vi.fn(),
) {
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
      create: createMock,
      get: getMock,
    },
  })
}

describe('webauthn helpers', () => {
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

  it('round-trips base64url buffers', () => {
    const raw = new Uint8Array([0, 1, 254, 255, 62, 63, 128])
    const encoded = bufferToBase64url(raw.buffer)
    expect(encoded).not.toContain('+')
    expect(encoded).not.toContain('/')
    expect(encoded).not.toContain('=')
    expect(new Uint8Array(base64urlToBuffer(encoded))).toEqual(raw)
  })

  it('detects secure WebAuthn availability accurately', () => {
    expect(isWebAuthnSupported()).toBe(false)
    mockSecureWebAuthn()
    expect(isWebAuthnSupported()).toBe(true)
  })

  it('serializes registration responses cleanly', async () => {
    const rawId = new Uint8Array([1, 2, 3, 4]).buffer
    const clientData = new Uint8Array([5, 6]).buffer
    const attestation = new Uint8Array([7, 8]).buffer
    const createMock = vi.fn().mockResolvedValue({
      id: bufferToBase64url(rawId),
      rawId,
      type: 'public-key',
      authenticatorAttachment: 'platform',
      response: {
        clientDataJSON: clientData,
        attestationObject: attestation,
        getTransports: () => ['internal', 'hybrid'],
      },
    })
    mockSecureWebAuthn(createMock)

    const result = await startPasskeyRegistration({
      challenge: bufferToBase64url(new Uint8Array([9, 10]).buffer),
      rp: { id: 'panel.example.com', name: 'VPS Control Panel' },
      user: {
        id: bufferToBase64url(new Uint8Array([49]).buffer),
        name: 'admin',
        displayName: 'admin',
      },
      pubKeyCredParams: [{ alg: -7, type: 'public-key' }],
    })

    expect(createMock).toHaveBeenCalledTimes(1)
    expect(result.id).toBe(bufferToBase64url(rawId))
    expect((result.response as Record<string, unknown>).transports).toEqual([
      'internal',
      'hybrid',
    ])
  })

  it('serializes authentication assertions cleanly', async () => {
    const rawId = new Uint8Array([11, 12, 13]).buffer
    const getMock = vi.fn().mockResolvedValue({
      id: bufferToBase64url(rawId),
      rawId,
      type: 'public-key',
      authenticatorAttachment: 'platform',
      response: {
        clientDataJSON: new Uint8Array([1]).buffer,
        authenticatorData: new Uint8Array([2]).buffer,
        signature: new Uint8Array([3]).buffer,
        userHandle: new Uint8Array([4]).buffer,
      },
    })
    mockSecureWebAuthn(vi.fn(), getMock)

    const result = await startPasskeyAuthentication({
      challenge: bufferToBase64url(new Uint8Array([14, 15]).buffer),
      rpId: 'panel.example.com',
    })

    expect(getMock).toHaveBeenCalledTimes(1)
    expect(result.id).toBe(bufferToBase64url(rawId))
    expect((result.response as Record<string, unknown>).signature).toBe(
      bufferToBase64url(new Uint8Array([3]).buffer),
    )
  })

  it('maps WebAuthn DOMException names to friendly messages', () => {
    expect(mapWebAuthnError(new DOMException('cancelled', 'NotAllowedError'))).toMatch(
      /cancelled or timed out/i,
    )
    expect(mapWebAuthnError(new DOMException('dup', 'InvalidStateError'))).toMatch(
      /already registered/i,
    )
    expect(mapWebAuthnError(new DOMException('sec', 'SecurityError'))).toMatch(/https/i)
  })
})
