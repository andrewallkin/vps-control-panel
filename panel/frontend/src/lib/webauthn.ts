export type WebAuthnJson = Record<string, unknown>

export function isWebAuthnSupported(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return false
  }
  return (
    window.isSecureContext === true &&
    typeof window.PublicKeyCredential === 'function' &&
    typeof navigator.credentials?.create === 'function' &&
    typeof navigator.credentials?.get === 'function'
  )
}

export function base64urlToBuffer(value: string): ArrayBuffer {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/')
  const padLength = (4 - (padded.length % 4)) % 4
  const base64 = padded + '='.repeat(padLength)
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes.buffer
}

export function bufferToBase64url(buffer: ArrayBuffer | ArrayBufferView): string {
  const bytes =
    buffer instanceof ArrayBuffer
      ? new Uint8Array(buffer)
      : new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

type JsonCredentialDescriptor = {
  id: string
  type: PublicKeyCredentialType
  transports?: AuthenticatorTransport[]
}

function decodeDescriptors(
  items: unknown,
): PublicKeyCredentialDescriptor[] | undefined {
  if (!Array.isArray(items) || items.length === 0) {
    return undefined
  }
  return (items as JsonCredentialDescriptor[]).map((item) => ({
    ...item,
    id: base64urlToBuffer(item.id),
  }))
}

export async function startPasskeyRegistration(
  optionsJson: WebAuthnJson,
): Promise<WebAuthnJson> {
  if (!isWebAuthnSupported()) {
    throw new DOMException('WebAuthn is not supported in this context.', 'NotSupportedError')
  }

  const user = optionsJson.user as { id: string; name: string; displayName: string }
  const publicKey: PublicKeyCredentialCreationOptions = {
    ...(optionsJson as unknown as PublicKeyCredentialCreationOptions),
    challenge: base64urlToBuffer(String(optionsJson.challenge)),
    user: {
      ...user,
      id: base64urlToBuffer(user.id),
    },
    excludeCredentials: decodeDescriptors(optionsJson.excludeCredentials),
  }

  const created = (await navigator.credentials.create({
    publicKey,
  })) as PublicKeyCredential | null

  if (!created) {
    throw new DOMException('No credential returned.', 'NotAllowedError')
  }

  const response = created.response as AuthenticatorAttestationResponse & {
    getTransports?: () => string[]
  }
  const transports =
    typeof response.getTransports === 'function' ? response.getTransports() : undefined

  return {
    id: created.id,
    rawId: bufferToBase64url(created.rawId),
    type: created.type,
    authenticatorAttachment: created.authenticatorAttachment ?? undefined,
    response: {
      clientDataJSON: bufferToBase64url(response.clientDataJSON),
      attestationObject: bufferToBase64url(response.attestationObject),
      ...(transports && transports.length > 0 ? { transports } : {}),
    },
  }
}

export async function startPasskeyAuthentication(
  optionsJson: WebAuthnJson,
): Promise<WebAuthnJson> {
  if (!isWebAuthnSupported()) {
    throw new DOMException('WebAuthn is not supported in this context.', 'NotSupportedError')
  }

  const allowCredentials = decodeDescriptors(optionsJson.allowCredentials)
  const publicKey: PublicKeyCredentialRequestOptions = {
    ...(optionsJson as unknown as PublicKeyCredentialRequestOptions),
    challenge: base64urlToBuffer(String(optionsJson.challenge)),
    ...(allowCredentials ? { allowCredentials } : { allowCredentials: [] }),
  }

  const assertion = (await navigator.credentials.get({
    publicKey,
  })) as PublicKeyCredential | null

  if (!assertion) {
    throw new DOMException('No credential returned.', 'NotAllowedError')
  }

  const response = assertion.response as AuthenticatorAssertionResponse
  return {
    id: assertion.id,
    rawId: bufferToBase64url(assertion.rawId),
    type: assertion.type,
    authenticatorAttachment: assertion.authenticatorAttachment ?? undefined,
    response: {
      clientDataJSON: bufferToBase64url(response.clientDataJSON),
      authenticatorData: bufferToBase64url(response.authenticatorData),
      signature: bufferToBase64url(response.signature),
      userHandle: response.userHandle ? bufferToBase64url(response.userHandle) : null,
    },
  }
}

export function mapWebAuthnError(error: unknown): string {
  const name =
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    typeof (error as { name: unknown }).name === 'string'
      ? (error as { name: string }).name
      : ''
  switch (name) {
    case 'NotAllowedError':
      return 'Passkey verification was cancelled or timed out. Try again or use your authenticator code.'
    case 'InvalidStateError':
      return 'This passkey is already registered on this account.'
    case 'SecurityError':
      return 'Passkeys require HTTPS on the configured panel hostname.'
    case 'NotSupportedError':
      return 'This browser or device does not support passkeys.'
    case 'AbortError':
      return 'Passkey request was cancelled.'
    default:
      return 'Passkey verification failed. Try again or use your authenticator code.'
  }
}
