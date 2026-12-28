import { Fingerprint } from '@phosphor-icons/react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState, type FormEvent } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import { Alert, Button, Card, CardBody, Field, Input, ProductLogo } from '../components/ui'
import {
  ApiError,
  fetchMe,
  loginPasskeyRequest,
  loginPasswordRequest,
  loginRequest,
  loginTotpRequest,
  type PasswordLoginResponse,
} from '../lib/api'
import { authQueryKey } from '../lib/auth'
import { hasLoginFieldErrors, validateLoginForm } from '../lib/loginValidation'
import {
  isWebAuthnSupported,
  mapWebAuthnError,
  startPasskeyAuthentication,
} from '../lib/webauthn'
import { isAuthenticated, useAuthMe } from '../hooks/useAuthMe'

type LockoutState = {
  retryAfterSeconds: number
}

type MfaPhaseState = {
  mfaToken: string
  options: Record<string, unknown> | null
  rpIdMismatch: boolean
  mode: 'passkey' | 'totp'
}

function parseLockout(error: ApiError): LockoutState | null {
  if (error.status !== 429) {
    return null
  }
  const body = error.body as { detail?: string; retry_after_seconds?: number }
  if (body?.detail !== 'locked') {
    return null
  }
  const seconds =
    typeof body.retry_after_seconds === 'number' ? body.retry_after_seconds : 0
  return { retryAfterSeconds: Math.max(0, seconds) }
}

export function LoginPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { data: me, error, isPending } = useAuthMe()
  const authState = isAuthenticated(me, error, isPending)
  const webAuthnSupported = isWebAuthnSupported()

  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [lockout, setLockout] = useState<LockoutState | null>(null)
  const [mfaPhase, setMfaPhase] = useState<MfaPhaseState | null>(null)

  const lockoutSeconds = lockout?.retryAfterSeconds ?? 0

  useEffect(() => {
    if (lockoutSeconds <= 0) {
      return
    }
    const timer = window.setInterval(() => {
      setLockout((current) => {
        if (!current) {
          return null
        }
        const next = current.retryAfterSeconds - 1
        if (next <= 0) {
          return null
        }
        return { retryAfterSeconds: next }
      })
    }, 1000)
    return () => window.clearInterval(timer)
  }, [lockoutSeconds])

  const completeSession = async () => {
    try {
      await queryClient.invalidateQueries({ queryKey: authQueryKey })
      const refreshed = await queryClient.fetchQuery({
        queryKey: authQueryKey,
        queryFn: fetchMe,
      })
      navigate(refreshed.setup_complete ? '/' : '/setup', { replace: true })
    } catch {
      setSubmitError(
        'Sign-in succeeded, but the session could not be established. Your browser may be blocking the session cookie (Safari over http://localhost) — try Chrome or Firefox, or open the panel over HTTPS.',
      )
    }
  }

  const handleApiError = (err: unknown) => {
    if (!(err instanceof ApiError)) {
      setSubmitError('Something went wrong. Try again.')
      return
    }
    const lock = parseLockout(err)
    if (lock) {
      setLockout(lock)
      setSubmitError(null)
      return
    }
    if (err.status === 401) {
      const body = err.body as { detail?: string }
      if (body?.detail === 'invalid_credentials') {
        setSubmitError('Invalid credentials.')
        return
      }
    }
    setSubmitError('Something went wrong. Try again.')
  }

  const loginMutation = useMutation({
    mutationFn: loginRequest,
    onSuccess: () => void completeSession(),
    onError: handleApiError,
  })

  const passkeyMutation = useMutation({
    mutationFn: async (phase: { mfaToken: string; options: Record<string, unknown> }) => {
      const credential = await startPasskeyAuthentication(phase.options)
      return loginPasskeyRequest({ mfa_token: phase.mfaToken, credential })
    },
    onSuccess: () => void completeSession(),
    onError: (err: unknown) => {
      if (err instanceof ApiError) {
        // Server consumed the single-use login challenge on verification failure;
        // reset to credentials so the next attempt gets a fresh challenge.
        setMfaPhase(null)
        handleApiError(err)
        return
      }
      setSubmitError(mapWebAuthnError(err))
    },
  })

  const passwordPhaseMutation = useMutation({
    mutationFn: loginPasswordRequest,
    onSuccess: (result: PasswordLoginResponse) => {
      setSubmitError(null)
      setCode('')
      setFieldErrors({})
      const hasPasskey = result.second_factor === 'passkey_or_totp' && result.options !== null
      setMfaPhase({
        mfaToken: result.mfa_token,
        options: result.options,
        rpIdMismatch: result.rp_id_mismatch,
        mode: hasPasskey ? 'passkey' : 'totp',
      })
    },
    onError: handleApiError,
  })

  const totpPhaseMutation = useMutation({
    mutationFn: loginTotpRequest,
    onSuccess: () => void completeSession(),
    onError: handleApiError,
  })

  if (authState === null) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-background px-4">
        <p className="text-base text-muted-foreground">Loading…</p>
      </div>
    )
  }

  if (authState === true && me) {
    return <Navigate to={me.setup_complete ? '/' : '/setup'} replace />
  }

  const locked = lockout !== null && lockout.retryAfterSeconds > 0
  const busy =
    loginMutation.isPending ||
    passwordPhaseMutation.isPending ||
    passkeyMutation.isPending ||
    totpPhaseMutation.isPending

  function handleCombinedSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (locked || busy) {
      return
    }
    setSubmitError(null)
    const errors = validateLoginForm({ username, password, code })
    if (hasLoginFieldErrors(errors)) {
      setFieldErrors(errors)
      return
    }
    setFieldErrors({})
    loginMutation.mutate({
      username: username.trim(),
      password,
      code: code.trim(),
    })
  }

  function handlePasswordPhaseSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (locked || busy) {
      return
    }
    setSubmitError(null)
    const errors: Record<string, string> = {}
    if (!username.trim()) {
      errors.username = 'Username is required'
    }
    if (!password) {
      errors.password = 'Password is required'
    }
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors)
      return
    }
    setFieldErrors({})
    passwordPhaseMutation.mutate({
      username: username.trim(),
      password,
    })
  }

  function handleTotpPhaseSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (locked || busy || !mfaPhase) {
      return
    }
    setSubmitError(null)
    const trimmed = code.trim()
    if (!trimmed) {
      setFieldErrors({ code: 'Authentication code is required' })
      return
    }
    if (!/^\d{6}$/.test(trimmed)) {
      setFieldErrors({ code: 'Code must be exactly 6 digits' })
      return
    }
    setFieldErrors({})
    totpPhaseMutation.mutate({
      mfa_token: mfaPhase.mfaToken,
      code: trimmed,
    })
  }

  function triggerPasskeyAssertion() {
    if (locked || busy || !mfaPhase || !mfaPhase.options) {
      return
    }
    setSubmitError(null)
    passkeyMutation.mutate({
      mfaToken: mfaPhase.mfaToken,
      options: mfaPhase.options,
    })
  }

  return (
    <div className="flex min-h-dvh items-center justify-center bg-background px-4 py-10 sm:px-6">
      <Card className="w-full max-w-md border-border shadow-card">
        <CardBody className="space-y-8 p-8">
          <div className="flex justify-center">
            <ProductLogo
              size="md"
              showName="below"
              nameClassName="tracking-tight text-foreground"
            />
          </div>

          <div className="space-y-2 text-center sm:text-left">
            <h1 className="text-2xl font-semibold tracking-tight text-foreground">Sign in</h1>
            <p className="text-base text-muted-foreground">
              {!webAuthnSupported
                ? 'Username, password, and authenticator code'
                : mfaPhase === null
                  ? 'Enter your username and password to continue'
                  : mfaPhase.mode === 'passkey'
                    ? 'Verify with your passkey to finish signing in'
                    : 'Enter the 6-digit code from your authenticator app'}
            </p>
          </div>

          {!webAuthnSupported ? (
            <form className="space-y-5" onSubmit={handleCombinedSubmit} noValidate>
              <Field label="Username" error={fieldErrors.username}>
                {(control) => (
                  <Input
                    {...control}
                    name="username"
                    type="text"
                    autoComplete="username"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                  />
                )}
              </Field>

              <Field label="Password" error={fieldErrors.password}>
                {(control) => (
                  <Input
                    {...control}
                    name="password"
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                )}
              </Field>

              <Field label="Authenticator code" error={fieldErrors.code}>
                {(control) => (
                  <Input
                    {...control}
                    name="code"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    mono
                    className="tracking-widest"
                    value={code}
                    onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  />
                )}
              </Field>

              {submitError ? <Alert tone="danger">{submitError}</Alert> : null}

              {locked ? (
                <Alert tone="warning">
                  Too many attempts. Try again in {lockout.retryAfterSeconds} seconds.
                </Alert>
              ) : null}

              <Button
                type="submit"
                className="w-full"
                disabled={locked}
                loading={loginMutation.isPending}
              >
                {loginMutation.isPending ? 'Signing in…' : 'Sign in'}
              </Button>
            </form>
          ) : mfaPhase === null ? (
            <form className="space-y-5" onSubmit={handlePasswordPhaseSubmit} noValidate>
              <Field label="Username" error={fieldErrors.username}>
                {(control) => (
                  <Input
                    {...control}
                    name="username"
                    type="text"
                    autoComplete="username"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                  />
                )}
              </Field>

              <Field label="Password" error={fieldErrors.password}>
                {(control) => (
                  <Input
                    {...control}
                    name="password"
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                )}
              </Field>

              {submitError ? <Alert tone="danger">{submitError}</Alert> : null}

              {locked ? (
                <Alert tone="warning">
                  Too many attempts. Try again in {lockout.retryAfterSeconds} seconds.
                </Alert>
              ) : null}

              <Button
                type="submit"
                className="w-full"
                disabled={locked}
                loading={passwordPhaseMutation.isPending}
              >
                {passwordPhaseMutation.isPending ? 'Checking…' : 'Continue'}
              </Button>
            </form>
          ) : mfaPhase.mode === 'passkey' ? (
            <div className="space-y-5">
              {mfaPhase.rpIdMismatch ? (
                <Alert tone="warning">
                  Some passkeys were registered for a previous panel hostname and need to be
                  re-registered in Settings.
                </Alert>
              ) : null}

              {submitError ? <Alert tone="danger">{submitError}</Alert> : null}

              {locked ? (
                <Alert tone="warning">
                  Too many attempts. Try again in {lockout.retryAfterSeconds} seconds.
                </Alert>
              ) : null}

              <Button
                type="button"
                className="w-full"
                disabled={locked}
                loading={passkeyMutation.isPending}
                leftIcon={<Fingerprint weight="regular" aria-hidden className="size-4" />}
                onClick={triggerPasskeyAssertion}
              >
                {passkeyMutation.isPending ? 'Waiting for passkey…' : 'Use Face ID / passkey'}
              </Button>

              <div className="flex flex-col gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  className="w-full"
                  disabled={busy}
                  onClick={() => {
                    setSubmitError(null)
                    setFieldErrors({})
                    setMfaPhase({ ...mfaPhase, mode: 'totp' })
                  }}
                >
                  Use authenticator code instead
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  className="w-full"
                  disabled={busy}
                  onClick={() => {
                    setSubmitError(null)
                    setFieldErrors({})
                    setMfaPhase(null)
                  }}
                >
                  Back
                </Button>
              </div>
            </div>
          ) : (
            <form className="space-y-5" onSubmit={handleTotpPhaseSubmit} noValidate>
              {mfaPhase.rpIdMismatch ? (
                <Alert tone="warning">
                  Your panel hostname changed since your passkeys were registered. Sign in with
                  your authenticator code and re-register your passkeys in Settings.
                </Alert>
              ) : null}

              <Field label="Authenticator code" error={fieldErrors.code}>
                {(control) => (
                  <Input
                    {...control}
                    name="code"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    mono
                    className="tracking-widest"
                    value={code}
                    onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  />
                )}
              </Field>

              {submitError ? <Alert tone="danger">{submitError}</Alert> : null}

              {locked ? (
                <Alert tone="warning">
                  Too many attempts. Try again in {lockout.retryAfterSeconds} seconds.
                </Alert>
              ) : null}

              <Button
                type="submit"
                className="w-full"
                disabled={locked}
                loading={totpPhaseMutation.isPending}
              >
                {totpPhaseMutation.isPending ? 'Signing in…' : 'Sign in'}
              </Button>

              <div className="flex flex-col gap-2">
                {mfaPhase.options ? (
                  <Button
                    type="button"
                    variant="secondary"
                    className="w-full"
                    disabled={busy}
                    onClick={() => {
                      setSubmitError(null)
                      setFieldErrors({})
                      setMfaPhase({ ...mfaPhase, mode: 'passkey' })
                    }}
                  >
                    Use Face ID / passkey instead
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="ghost"
                  className="w-full"
                  disabled={busy}
                  onClick={() => {
                    setSubmitError(null)
                    setFieldErrors({})
                    setMfaPhase(null)
                  }}
                >
                  Back
                </Button>
              </div>
            </form>
          )}
        </CardBody>
      </Card>
    </div>
  )
}
