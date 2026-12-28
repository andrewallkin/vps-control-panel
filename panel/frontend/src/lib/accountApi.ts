import { ApiError, apiFetch, apiJson, type WebAuthnChallengeResponse } from './api'

export interface AccountSession {
  id: number
  created_at: string
  last_seen_at: string
  ip: string | null
  user_agent: string | null
  current: boolean
}

export interface AccountPasskey {
  id: number
  name: string
  rp_id: string
  rp_id_mismatch: boolean
  transports: string[]
  backup_eligible: boolean
  backup_state: boolean
  created_at: string
  last_used_at: string | null
}

export interface AccountPasskeysResponse {
  passkeys: AccountPasskey[]
  rp_id: string | null
  can_register: boolean
  unavailable_reason: string | null
  has_rp_id_mismatch: boolean
}

export async function requestPasswordChangeChallenge(): Promise<WebAuthnChallengeResponse> {
  return apiJson<WebAuthnChallengeResponse>('/api/account/password/challenge', {
    method: 'POST',
  })
}

export async function changeAccountPassword(
  body:
    | {
        current_password: string
        new_password: string
        code: string
      }
    | {
        current_password: string
        new_password: string
        challenge_token: string
        credential: Record<string, unknown>
      },
): Promise<{ ok: boolean }> {
  return apiJson('/api/account/password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

export async function fetchAccountPasskeys(): Promise<AccountPasskeysResponse> {
  return apiJson<AccountPasskeysResponse>('/api/account/passkeys')
}

export async function requestPasskeyRegistrationOptions(): Promise<WebAuthnChallengeResponse> {
  return apiJson<WebAuthnChallengeResponse>('/api/account/passkeys/options', {
    method: 'POST',
  })
}

export async function registerAccountPasskey(body: {
  challenge_token: string
  credential: Record<string, unknown>
  name: string
}): Promise<AccountPasskey> {
  return apiJson<AccountPasskey>('/api/account/passkeys', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

export async function renameAccountPasskey(
  passkeyId: number,
  body: { name: string },
): Promise<AccountPasskey> {
  return apiJson<AccountPasskey>(`/api/account/passkeys/${passkeyId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

export async function deleteAccountPasskey(passkeyId: number): Promise<void> {
  const response = await apiFetch(`/api/account/passkeys/${passkeyId}`, { method: 'DELETE' })
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null)
    throw new ApiError(response.status, body)
  }
}

export async function resetAccountTotp(): Promise<{ secret: string; otpauth_uri: string }> {
  return apiJson('/api/account/totp/reset', {
    method: 'POST',
  })
}

export async function confirmAccountTotp(body: { code: string }): Promise<{ ok: boolean }> {
  return apiJson('/api/account/totp/confirm', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

export async function fetchAccountSessions(): Promise<AccountSession[]> {
  return apiJson<AccountSession[]>('/api/account/sessions')
}

export async function revokeAccountSession(sessionId: number): Promise<void> {
  const response = await apiFetch(`/api/account/sessions/${sessionId}`, { method: 'DELETE' })
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null)
    throw new ApiError(response.status, body)
  }
}
