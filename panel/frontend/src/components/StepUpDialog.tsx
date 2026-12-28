import { Fingerprint } from '@phosphor-icons/react'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import {
  ApiError,
  fetchSecondFactors,
  stepUpChallengeRequest,
  stepUpPasskeyRequest,
  stepUpRequest,
} from '../lib/api'
import {
  isWebAuthnSupported,
  mapWebAuthnError,
  startPasskeyAuthentication,
} from '../lib/webauthn'
import { Button } from './ui/Button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from './ui/Dialog'
import { Input } from './ui/Input'

export interface StepUpDialogProps {
  open: boolean
  title?: string
  description?: string
  busy?: boolean
  onVerified: () => void
  onCancel: () => void
}

export function StepUpDialog({
  open,
  title = 'Confirm with authenticator',
  description = 'Enter the current 6-digit code from your authenticator app to continue.',
  busy = false,
  onVerified,
  onCancel,
}: StepUpDialogProps) {
  const titleId = useId()
  const descId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const webAuthnSupported = isWebAuthnSupported()

  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [forceTotp, setForceTotp] = useState(false)

  const secondFactorsQuery = useQuery({
    queryKey: ['auth', 'second-factors'],
    queryFn: fetchSecondFactors,
    enabled: open && webAuthnSupported,
    staleTime: 30_000,
    refetchIntervalInBackground: false,
  })

  const passkeyAvailable = webAuthnSupported && secondFactorsQuery.data?.passkey === true
  const usingPasskey = passkeyAvailable && !forceTotp

  useEffect(() => {
    if (!open || usingPasskey) {
      return
    }
    inputRef.current?.focus()
  }, [open, usingPasskey])

  const disabled = busy || submitting

  const onTotpSubmit = async (event: FormEvent) => {
    event.preventDefault()
    setError(null)
    setSubmitting(true)
    try {
      await stepUpRequest(code.trim())
      setCode('')
      onVerified()
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setError('Invalid code. Try again.')
      } else {
        setError('Could not verify. Try again.')
      }
    } finally {
      setSubmitting(false)
    }
  }

  const onPasskeyVerify = async () => {
    setError(null)
    setSubmitting(true)
    try {
      const challenge = await stepUpChallengeRequest()
      const credential = await startPasskeyAuthentication(challenge.options)
      await stepUpPasskeyRequest({
        challenge_token: challenge.challenge_token,
        credential,
      })
      onVerified()
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 401) {
          setError('Passkey verification failed. Try again or use an authenticator code.')
        } else {
          setError('Could not verify. Try again.')
        }
      } else {
        setError(mapWebAuthnError(err))
      }
    } finally {
      setSubmitting(false)
    }
  }

  const effectiveDescription = usingPasskey
    ? 'Verify with your passkey or switch to your authenticator app to continue.'
    : description

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !disabled) {
          onCancel()
        }
      }}
    >
      <DialogContent
        busy={disabled}
        role="dialog"
        aria-labelledby={titleId}
        aria-describedby={descId}
        onOpenAutoFocus={(event) => {
          if (!usingPasskey) {
            event.preventDefault()
            inputRef.current?.focus()
          }
        }}
      >
        {usingPasskey ? (
          <div>
            <DialogTitle id={titleId}>{title}</DialogTitle>
            <DialogDescription id={descId}>{effectiveDescription}</DialogDescription>
            <div className="mt-4 space-y-3">
              <Button
                type="button"
                className="w-full"
                loading={submitting}
                disabled={disabled}
                leftIcon={<Fingerprint weight="regular" aria-hidden className="size-4" />}
                onClick={() => void onPasskeyVerify()}
              >
                {submitting ? 'Waiting for passkey…' : 'Use Face ID / passkey'}
              </Button>
              {error ? (
                <p className="text-sm text-destructive" role="alert">
                  {error}
                </p>
              ) : null}
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                disabled={disabled}
                onClick={() => {
                  setError(null)
                  setForceTotp(true)
                }}
              >
                Use authenticator code
              </Button>
              <Button type="button" variant="secondary" disabled={disabled} onClick={onCancel}>
                Cancel
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form onSubmit={(event) => void onTotpSubmit(event)}>
            <DialogTitle id={titleId}>{title}</DialogTitle>
            <DialogDescription id={descId}>{effectiveDescription}</DialogDescription>
            <div className="mt-4 space-y-2">
              <label htmlFor="step-up-code" className="text-sm font-medium">
                Authenticator code
              </label>
              <Input
                ref={inputRef}
                id="step-up-code"
                name="code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={code}
                disabled={disabled}
                mono
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? 'step-up-code-error' : undefined}
                onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))}
              />
              {error ? (
                <p id="step-up-code-error" className="text-sm text-destructive" role="alert">
                  {error}
                </p>
              ) : null}
            </div>
            <DialogFooter>
              {passkeyAvailable ? (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={disabled}
                  onClick={() => {
                    setError(null)
                    setForceTotp(false)
                  }}
                >
                  Use passkey
                </Button>
              ) : null}
              <Button type="button" variant="secondary" disabled={disabled} onClick={onCancel}>
                Cancel
              </Button>
              <Button
                type="submit"
                loading={submitting}
                disabled={disabled || code.trim().length !== 6}
              >
                Verify
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
