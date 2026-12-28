import {
  CheckCircle,
  Desktop,
  DeviceMobile,
  DeviceTablet,
  Fingerprint,
  SignOut,
  Trash,
} from '@phosphor-icons/react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState, type ReactNode } from 'react'
import { OtpQrCode } from '../components/account/OtpQrCode'
import { PasskeysSection } from '../components/account/PasskeysSection'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { SelfUpdateCard } from '../components/SelfUpdateCard'
import { StepUpDialog } from '../components/StepUpDialog'
import {
  Badge,
  Button,
  Card,
  CardBody,
  Input,
  PageHeader,
  Skeleton,
  useToast,
} from '../components/ui'
import {
  ApiError,
  fetchSecondFactors,
  isStepUpRequired,
  logoutRequest,
} from '../lib/api'
import {
  changeAccountPassword,
  confirmAccountTotp,
  deleteAccountPasskey,
  fetchAccountPasskeys,
  fetchAccountSessions,
  registerAccountPasskey,
  requestPasskeyRegistrationOptions,
  requestPasswordChangeChallenge,
  resetAccountTotp,
  revokeAccountSession,
  type AccountPasskey,
  type AccountSession,
} from '../lib/accountApi'
import {
  fetchCloudflareZones,
  fetchServerSettings,
  postCloudflareToken,
  updateServerSettings,
} from '../lib/domainsApi'
import { fetchAgentHealth, fetchPanelHealth } from '../lib/healthApi'
import { authQueryKey } from '../lib/auth'
import { formatDateTime } from '../lib/format'
import { fetchRegistryStatus, setRegistryCredentials } from '../lib/registryApi'
import { parseUserAgent } from '../lib/userAgent'
import {
  isWebAuthnSupported,
  mapWebAuthnError,
  startPasskeyAuthentication,
  startPasskeyRegistration,
} from '../lib/webauthn'

type PendingAction =
  | { kind: 'cloudflare-token'; token: string }
  | { kind: 'server-settings'; payload: { public_ipv4?: string; acme_email?: string } }
  | { kind: 'registry'; body: { username: string; token: string } }
  | { kind: 'totp-reset' }
  | { kind: 'passkey-register'; name: string }
  | { kind: 'passkey-delete'; passkey: AccountPasskey }
  | null

type SettingsSection = 'all' | 'account' | 'integrations' | 'server'

const VISIBLE_SESSIONS_DEFAULT = 5

function sortSessions(rows: AccountSession[]): AccountSession[] {
  return [...rows].sort((a, b) => {
    if (a.current !== b.current) {
      return a.current ? -1 : 1
    }
    return b.last_seen_at.localeCompare(a.last_seen_at)
  })
}

function SessionDeviceIcon({ device }: { device: 'mobile' | 'tablet' | 'desktop' }) {
  if (device === 'mobile') {
    return <DeviceMobile weight="regular" aria-hidden className="size-4 shrink-0 text-muted-foreground" />
  }
  if (device === 'tablet') {
    return <DeviceTablet weight="regular" aria-hidden className="size-4 shrink-0 text-muted-foreground" />
  }
  return <Desktop weight="regular" aria-hidden className="size-4 shrink-0 text-muted-foreground" />
}

function ConfiguredRow({
  label,
  detail,
  action,
}: {
  label: string
  detail: ReactNode
  action: ReactNode
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/30 px-3 py-3">
      <div className="flex min-w-0 items-center gap-3">
        <CheckCircle weight="regular" aria-hidden className="size-5 shrink-0 text-accent" />
        <div className="min-w-0">
          <p className="text-sm font-medium">{label}</p>
          <p className="text-sm break-all text-muted-foreground">{detail}</p>
        </div>
      </div>
      {action}
    </div>
  )
}

export function SettingsPage() {
  const { toast } = useToast()
  const queryClient = useQueryClient()
  const [section, setSection] = useState<SettingsSection>('all')
  const [showAllSessions, setShowAllSessions] = useState(false)
  const [revokeOthersOpen, setRevokeOthersOpen] = useState(false)
  const [signingOut, setSigningOut] = useState(false)

  const [tokenDraft, setTokenDraft] = useState('')
  const [replaceOpen, setReplaceOpen] = useState(false)
  const [stepUpOpen, setStepUpOpen] = useState(false)
  const [pendingAction, setPendingAction] = useState<PendingAction>(null)
  const [acmeOverride, setAcmeOverride] = useState<string | null>(null)
  const [ipv4Override, setIpv4Override] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)

  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [passwordCode, setPasswordCode] = useState('')
  const [passwordError, setPasswordError] = useState<string | null>(null)

  const [totpPending, setTotpPending] = useState<{ secret: string; otpauth_uri: string } | null>(
    null,
  )
  const [totpConfirmCode, setTotpConfirmCode] = useState('')
  const [totpError, setTotpError] = useState<string | null>(null)
  const [totpSuccess, setTotpSuccess] = useState<string | null>(null)
  const [passkeyError, setPasskeyError] = useState<string | null>(null)
  const [passkeyRegisterBusy, setPasskeyRegisterBusy] = useState(false)
  const [passkeyDeleteBusyId, setPasskeyDeleteBusyId] = useState<number | null>(null)

  const [registryUsername, setRegistryUsername] = useState('')
  const [registryToken, setRegistryToken] = useState('')
  const [registryFormOpen, setRegistryFormOpen] = useState(false)
  const [registryError, setRegistryError] = useState<string | null>(null)
  const webAuthnSupported = isWebAuthnSupported()

  const zonesQuery = useQuery({
    queryKey: ['cloudflare', 'zones'],
    queryFn: fetchCloudflareZones,
    refetchIntervalInBackground: false,
  })

  const settingsQuery = useQuery({
    queryKey: ['server-settings'],
    queryFn: fetchServerSettings,
    refetchIntervalInBackground: false,
  })

  const registryQuery = useQuery({
    queryKey: ['registry', 'status'],
    queryFn: fetchRegistryStatus,
    refetchIntervalInBackground: false,
  })

  const sessionsQuery = useQuery({
    queryKey: ['account', 'sessions'],
    queryFn: fetchAccountSessions,
    refetchIntervalInBackground: false,
  })

  const passkeysQuery = useQuery({
    queryKey: ['account', 'passkeys'],
    queryFn: fetchAccountPasskeys,
    refetchIntervalInBackground: false,
  })

  const secondFactorsQuery = useQuery({
    queryKey: ['auth', 'second-factors'],
    queryFn: fetchSecondFactors,
    enabled: webAuthnSupported,
    refetchIntervalInBackground: false,
  })

  const panelHealthQuery = useQuery({
    queryKey: ['health', 'panel'],
    queryFn: fetchPanelHealth,
    refetchIntervalInBackground: false,
  })

  const agentHealthQuery = useQuery({
    queryKey: ['health', 'agent'],
    queryFn: fetchAgentHealth,
    refetchIntervalInBackground: false,
  })

  const cloudflareConfigured = zonesQuery.data?.configured === true
  const registryConfigured = registryQuery.data?.configured === true

  const sortedSessions = useMemo(
    () => sortSessions(sessionsQuery.data ?? []),
    [sessionsQuery.data],
  )
  const otherSessions = useMemo(
    () => sortedSessions.filter((row) => !row.current),
    [sortedSessions],
  )
  const visibleSessions = showAllSessions
    ? sortedSessions
    : sortedSessions.slice(0, VISIBLE_SESSIONS_DEFAULT)

  const runPending = async (action: PendingAction) => {
    if (!action) {
      return
    }
    setFormError(null)
    setRegistryError(null)
    setTotpError(null)
    setPasskeyError(null)
    try {
      if (action.kind === 'cloudflare-token') {
        await postCloudflareToken(action.token)
        setTokenDraft('')
        setReplaceOpen(false)
        toast({ title: 'Cloudflare token updated.' })
        await queryClient.invalidateQueries({ queryKey: ['cloudflare', 'zones'] })
      } else if (action.kind === 'server-settings') {
        await updateServerSettings(action.payload)
        toast({ title: 'Server settings saved.' })
        setAcmeOverride(null)
        setIpv4Override(null)
        await queryClient.invalidateQueries({ queryKey: ['server-settings'] })
      } else if (action.kind === 'registry') {
        await setRegistryCredentials(action.body)
        toast({ title: 'Docker Hub credentials saved.' })
        setRegistryUsername('')
        setRegistryToken('')
        setRegistryFormOpen(false)
        await queryClient.invalidateQueries({ queryKey: ['registry', 'status'] })
      } else if (action.kind === 'totp-reset') {
        const result = await resetAccountTotp()
        setTotpPending(result)
        setTotpConfirmCode('')
        setTotpSuccess('Scan the QR code and confirm with a code from your authenticator.')
        toast({ title: 'Scan the new authenticator QR code.' })
      } else if (action.kind === 'passkey-register') {
        setPasskeyRegisterBusy(true)
        try {
          const { challenge_token, options } = await requestPasskeyRegistrationOptions()
          const credential = await startPasskeyRegistration(options)
          await registerAccountPasskey({
            challenge_token,
            credential,
            name: action.name,
          })
          toast({ title: 'Passkey registered.' })
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: ['account', 'passkeys'] }),
            queryClient.invalidateQueries({ queryKey: ['auth', 'second-factors'] }),
          ])
        } finally {
          setPasskeyRegisterBusy(false)
        }
      } else if (action.kind === 'passkey-delete') {
        setPasskeyDeleteBusyId(action.passkey.id)
        try {
          await deleteAccountPasskey(action.passkey.id)
          toast({ title: 'Passkey removed.' })
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: ['account', 'passkeys'] }),
            queryClient.invalidateQueries({ queryKey: ['auth', 'second-factors'] }),
          ])
        } finally {
          setPasskeyDeleteBusyId(null)
        }
      }
      await queryClient.invalidateQueries({ queryKey: authQueryKey })
    } catch (error) {
      if (isStepUpRequired(error)) {
        setPendingAction(action)
        setStepUpOpen(true)
        return
      }
      if (action.kind === 'registry') {
        setRegistryError('Could not save Docker Hub credentials.')
      } else if (action.kind === 'totp-reset') {
        setTotpError('Could not start TOTP reset.')
      } else if (action.kind === 'passkey-register') {
        if (error instanceof ApiError) {
          const detail = (error.body as { detail?: string } | null)?.detail
          if (detail === 'credential_already_registered') {
            setPasskeyError('This passkey is already registered on this account.')
          } else {
            setPasskeyError('Could not register passkey.')
          }
        } else {
          setPasskeyError(mapWebAuthnError(error))
        }
      } else if (action.kind === 'passkey-delete') {
        setPasskeyError('Could not remove passkey.')
      } else {
        setFormError('Could not save settings.')
      }
    }
  }

  const tokenMutation = useMutation({
    mutationFn: (token: string) => runPending({ kind: 'cloudflare-token', token }),
  })

  const settingsMutation = useMutation({
    mutationFn: (payload: { public_ipv4?: string; acme_email?: string }) =>
      runPending({ kind: 'server-settings', payload }),
  })

  const registryMutation = useMutation({
    mutationFn: (body: { username: string; token: string }) =>
      runPending({ kind: 'registry', body }),
  })

  const passwordMutation = useMutation({
    mutationFn: () =>
      changeAccountPassword({
        current_password: currentPassword,
        new_password: newPassword,
        code: passwordCode,
      }),
    onSuccess: () => {
      toast({ title: 'Password updated.' })
      setPasswordError(null)
      setCurrentPassword('')
      setNewPassword('')
      setPasswordCode('')
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 401) {
        setPasswordError('Current password or authenticator code is incorrect.')
        return
      }
      setPasswordError('Could not change password.')
    },
  })

  const passwordPasskeyMutation = useMutation({
    mutationFn: async () => {
      const challenge = await requestPasswordChangeChallenge()
      const credential = await startPasskeyAuthentication(challenge.options)
      return changeAccountPassword({
        current_password: currentPassword,
        new_password: newPassword,
        challenge_token: challenge.challenge_token,
        credential,
      })
    },
    onSuccess: () => {
      toast({ title: 'Password updated.' })
      setPasswordError(null)
      setCurrentPassword('')
      setNewPassword('')
      setPasswordCode('')
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 401) {
        setPasswordError('Current password or passkey verification failed.')
        return
      }
      if (!(error instanceof ApiError)) {
        setPasswordError(mapWebAuthnError(error))
        return
      }
      setPasswordError('Could not change password.')
    },
  })

  const totpConfirmMutation = useMutation({
    mutationFn: () => confirmAccountTotp({ code: totpConfirmCode.trim() }),
    onSuccess: async () => {
      toast({ title: 'Authenticator updated.' })
      setTotpError(null)
      setTotpSuccess('Authenticator updated.')
      setTotpPending(null)
      setTotpConfirmCode('')
      await queryClient.invalidateQueries({ queryKey: authQueryKey })
    },
    onError: () => {
      setTotpError('Invalid confirmation code.')
    },
  })

  const revokeSessionMutation = useMutation({
    mutationFn: (sessionId: number) => revokeAccountSession(sessionId),
    onSuccess: async (_data, sessionId) => {
      const revokedCurrent = sessionsQuery.data?.some(
        (row) => row.id === sessionId && row.current,
      )
      if (revokedCurrent) {
        window.location.assign('/login')
        return
      }
      toast({ title: 'Session revoked.' })
      await queryClient.invalidateQueries({ queryKey: ['account', 'sessions'] })
    },
    onError: () => {
      setFormError('Could not revoke session.')
    },
  })

  const revokeOthersMutation = useMutation({
    mutationFn: async (ids: number[]) => {
      await Promise.all(ids.map((id) => revokeAccountSession(id)))
    },
    onSuccess: async (_data, ids) => {
      setRevokeOthersOpen(false)
      toast({
        title: `Revoked ${ids.length} other ${ids.length === 1 ? 'session' : 'sessions'}.`,
        tone: 'success',
      })
      await queryClient.invalidateQueries({ queryKey: ['account', 'sessions'] })
    },
    onError: () => {
      setRevokeOthersOpen(false)
      setFormError('Could not revoke all other sessions.')
    },
  })

  const handleSignOut = async () => {
    setSigningOut(true)
    try {
      await logoutRequest()
    } finally {
      window.location.assign('/login')
    }
  }

  const acmeEmail = acmeOverride ?? settingsQuery.data?.acme_email ?? ''
  const publicIpv4 = ipv4Override ?? settingsQuery.data?.public_ipv4 ?? ''

  const passkeyAvailableForFactor =
    webAuthnSupported && secondFactorsQuery.data?.passkey === true
  const passwordPairValid = currentPassword.length > 0 && newPassword.length >= 12
  const passwordValid = passwordPairValid && passwordCode.trim().length > 0

  const showAccount = section === 'all' || section === 'account'
  const showIntegrations = section === 'all' || section === 'integrations'
  const showServer = section === 'all' || section === 'server'

  return (
    <div className="flex w-full flex-col gap-6">
      <PageHeader
        title="Settings"
        description="Account security, integrations, and server configuration."
        actions={
          <Button
            type="button"
            variant="secondary"
            size="sm"
            loading={signingOut}
            leftIcon={<SignOut weight="regular" aria-hidden className="size-4" />}
            onClick={() => void handleSignOut()}
          >
            Sign out
          </Button>
        }
      />

      <div
        role="tablist"
        aria-label="Settings sections"
        className="flex flex-nowrap items-center gap-1 overflow-x-auto no-scrollbar rounded-xl border border-border bg-card p-1 sm:self-start"
      >
        {(
          [
            { id: 'all', label: 'All' },
            { id: 'account', label: 'Account & Sessions' },
            { id: 'integrations', label: 'Integrations' },
            { id: 'server', label: 'Server & Updates' },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={section === tab.id}
            onClick={() => setSection(tab.id)}
            className={`shrink-0 cursor-pointer whitespace-nowrap rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
              section === tab.id
                ? 'bg-accent text-accent-foreground'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {formError ? (
        <p className="text-sm text-destructive" role="alert">
          {formError}
        </p>
      ) : null}

      {showAccount ? (
        <Card aria-labelledby="account-settings-heading">
          <CardBody className="space-y-4 sm:p-6">
            <h2 id="account-settings-heading" className="text-xl font-semibold">
              Account
            </h2>
            <p className="text-sm text-muted-foreground">
              Password, two-factor authentication, and active sessions for this user.
            </p>

            <div className="space-y-3">
              <h3 className="text-sm font-semibold">Password</h3>
              {passwordError ? (
                <p className="text-sm text-destructive" role="alert">
                  {passwordError}
                </p>
              ) : null}
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label htmlFor="settings-current-password" className="block text-sm font-medium">
                    Current password
                  </label>
                  <Input
                    id="settings-current-password"
                    type="password"
                    autoComplete="current-password"
                    value={currentPassword}
                    className="mt-1"
                    onChange={(event) => setCurrentPassword(event.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="settings-new-password" className="block text-sm font-medium">
                    New password
                  </label>
                  <Input
                    id="settings-new-password"
                    type="password"
                    autoComplete="new-password"
                    value={newPassword}
                    className="mt-1"
                    onChange={(event) => setNewPassword(event.target.value)}
                  />
                </div>
              </div>
              <div className="space-y-1">
                <label htmlFor="settings-password-code" className="block text-sm font-medium">
                  Authenticator code
                </label>
                <Input
                  id="settings-password-code"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  value={passwordCode}
                  mono
                  className="mt-1 max-w-xs"
                  onChange={(event) => setPasswordCode(event.target.value)}
                />
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  loading={passwordMutation.isPending}
                  disabled={!passwordValid || passwordPasskeyMutation.isPending}
                  onClick={() => passwordMutation.mutate()}
                >
                  Change password
                </Button>
                {passkeyAvailableForFactor ? (
                  <Button
                    type="button"
                    variant="secondary"
                    loading={passwordPasskeyMutation.isPending}
                    disabled={!passwordPairValid || passwordMutation.isPending}
                    leftIcon={<Fingerprint weight="regular" aria-hidden className="size-4" />}
                    onClick={() => passwordPasskeyMutation.mutate()}
                  >
                    Change password with passkey
                  </Button>
                ) : null}
              </div>
            </div>

            <PasskeysSection
              data={passkeysQuery.data}
              isPending={passkeysQuery.isPending}
              isError={passkeysQuery.isError}
              registerBusy={passkeyRegisterBusy}
              deleteBusyId={passkeyDeleteBusyId}
              error={passkeyError}
              onRegister={(name) => {
                void runPending({ kind: 'passkey-register', name })
              }}
              onDelete={(passkey) => {
                void runPending({ kind: 'passkey-delete', passkey })
              }}
            />

            <div className="space-y-3 border-t border-border pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">Authenticator (TOTP)</h3>
                {!totpPending ? (
                  <Button
                    type="button"
                    variant="danger"
                    size="sm"
                    onClick={() => {
                      setTotpError(null)
                      setTotpSuccess(null)
                      setPendingAction({ kind: 'totp-reset' })
                      setStepUpOpen(true)
                    }}
                  >
                    Reset authenticator
                  </Button>
                ) : null}
              </div>
              {totpError ? (
                <p className="text-sm text-destructive" role="alert">
                  {totpError}
                </p>
              ) : null}
              {totpSuccess && !totpPending ? (
                <p className="inline-flex items-center gap-2 text-sm text-accent" role="status">
                  <CheckCircle weight="regular" aria-hidden className="size-4" />
                  {totpSuccess}
                </p>
              ) : null}
              {!totpPending ? (
                <p className="text-sm text-muted-foreground">
                  Replace your authenticator app by scanning a new QR code.
                </p>
              ) : (
                <div className="space-y-3">
                  {totpSuccess ? <p className="text-sm text-muted-foreground">{totpSuccess}</p> : null}
                  <p className="text-sm">
                    Secret:{' '}
                    <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-sm">
                      {totpPending.secret}
                    </code>
                  </p>
                  <OtpQrCode uri={totpPending.otpauth_uri} />
                  <div className="space-y-1">
                    <label htmlFor="settings-totp-confirm" className="block text-sm font-medium">
                      Confirmation code
                    </label>
                    <Input
                      id="settings-totp-confirm"
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      value={totpConfirmCode}
                      mono
                      className="mt-1 max-w-xs"
                      onChange={(event) => setTotpConfirmCode(event.target.value)}
                    />
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={totpConfirmMutation.isPending}
                      onClick={() => {
                        setTotpPending(null)
                        setTotpConfirmCode('')
                        setTotpError(null)
                        setTotpSuccess(null)
                      }}
                    >
                      Cancel
                    </Button>
                    <Button
                      loading={totpConfirmMutation.isPending}
                      disabled={!totpConfirmCode.trim()}
                      onClick={() => totpConfirmMutation.mutate()}
                    >
                      Confirm new authenticator
                    </Button>
                  </div>
                </div>
              )}
            </div>

            <div className="space-y-3 border-t border-border pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-semibold">Sessions</h3>
                  {sortedSessions.length > 0 ? (
                    <Badge tone="neutral">{sortedSessions.length}</Badge>
                  ) : null}
                </div>
                {otherSessions.length > 0 ? (
                  <Button
                    type="button"
                    variant="danger"
                    size="sm"
                    disabled={revokeOthersMutation.isPending || revokeSessionMutation.isPending}
                    onClick={() => setRevokeOthersOpen(true)}
                  >
                    Revoke all other ({otherSessions.length})
                  </Button>
                ) : null}
              </div>

              {sessionsQuery.isError ? (
                <p className="text-sm text-destructive" role="alert">
                  Could not load sessions.
                </p>
              ) : sessionsQuery.isPending ? (
                <div className="space-y-2" aria-busy>
                  <Skeleton className="h-16 w-full" />
                  <Skeleton className="h-16 w-full" />
                  <span className="sr-only">Loading sessions…</span>
                </div>
              ) : (
                <>
                  <ul className="divide-y divide-border rounded-xl border border-border">
                    {sortedSessions.length === 0 ? (
                      <li className="px-3 py-3 text-sm text-muted-foreground">No sessions yet.</li>
                    ) : null}
                    {visibleSessions.map((row) => {
                      const parsed = parseUserAgent(row.user_agent)
                      return (
                        <li
                          key={row.id}
                          className="flex flex-wrap items-start justify-between gap-3 px-3.5 py-3 text-sm"
                        >
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <SessionDeviceIcon device={parsed.device} />
                              <span className="font-medium text-foreground">{parsed.label}</span>
                              {row.current ? (
                                <Badge tone="success" dot>
                                  Current
                                </Badge>
                              ) : null}
                            </div>
                            <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground sm:text-sm">
                              <span className="font-mono">{row.ip ?? 'Unknown IP'}</span>
                              <span aria-hidden>·</span>
                              <span>Last seen {formatDateTime(row.last_seen_at)}</span>
                            </p>
                            {row.user_agent ? (
                              <p
                                className="truncate font-mono text-xs text-muted-foreground/75"
                                title={row.user_agent}
                              >
                                {row.user_agent}
                              </p>
                            ) : null}
                          </div>
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={revokeSessionMutation.isPending || revokeOthersMutation.isPending}
                            leftIcon={<Trash weight="regular" aria-hidden className="size-3.5" />}
                            onClick={() => revokeSessionMutation.mutate(row.id)}
                          >
                            Revoke
                          </Button>
                        </li>
                      )
                    })}
                  </ul>
                  {sortedSessions.length > VISIBLE_SESSIONS_DEFAULT ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setShowAllSessions((v) => !v)}
                    >
                      {showAllSessions
                        ? 'Show fewer sessions'
                        : `Show all ${sortedSessions.length} sessions`}
                    </Button>
                  ) : null}
                </>
              )}
            </div>
          </CardBody>
        </Card>
      ) : null}

      {showIntegrations ? (
        <div className="grid gap-6 xl:grid-cols-2">
          <Card aria-labelledby="cf-settings-heading">
            <CardBody className="space-y-3 sm:p-6">
              <h2 id="cf-settings-heading" className="text-xl font-semibold">
                Cloudflare API token
              </h2>
              <p className="text-sm text-muted-foreground">
                Required for DNS, certificates, and WAF rules across your zones.
              </p>
              {cloudflareConfigured ? (
                <ConfiguredRow
                  label="Configured"
                  detail="API token stored"
                  action={
                    !replaceOpen ? (
                      <Button
                        variant="secondary"
                        className="shrink-0"
                        onClick={() => {
                          setReplaceOpen(true)
                          setFormError(null)
                        }}
                      >
                        Replace token
                      </Button>
                    ) : null
                  }
                />
              ) : (
                <p className="text-sm text-muted-foreground">Not configured</p>
              )}
              {!cloudflareConfigured && !replaceOpen ? (
                <Button
                  variant="secondary"
                  onClick={() => {
                    setReplaceOpen(true)
                    setFormError(null)
                  }}
                >
                  Add token
                </Button>
              ) : null}
              {replaceOpen ? (
                <div className="space-y-3">
                  <p className="text-sm text-muted-foreground">
                    Required permissions: Zone:Read, DNS:Edit, and Zone WAF Edit for your zones. Zone
                    Settings:Read is optional (SSL mode warnings).
                  </p>
                  <label htmlFor="settings-cf-token" className="block text-sm font-medium">
                    API token
                  </label>
                  <Input
                    id="settings-cf-token"
                    type="password"
                    autoComplete="off"
                    value={tokenDraft}
                    className="mt-1"
                    onChange={(event) => setTokenDraft(event.target.value)}
                  />
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="secondary"
                      onClick={() => {
                        setReplaceOpen(false)
                        setTokenDraft('')
                      }}
                    >
                      Cancel
                    </Button>
                    <Button
                      loading={tokenMutation.isPending}
                      disabled={!tokenDraft.trim()}
                      onClick={() => {
                        const token = tokenDraft.trim()
                        if (cloudflareConfigured) {
                          setPendingAction({ kind: 'cloudflare-token', token })
                          setStepUpOpen(true)
                          return
                        }
                        tokenMutation.mutate(token)
                      }}
                    >
                      Save token
                    </Button>
                  </div>
                </div>
              ) : null}
            </CardBody>
          </Card>

          <Card aria-labelledby="registry-settings-heading">
            <CardBody className="space-y-3 sm:p-6">
              <h2 id="registry-settings-heading" className="text-xl font-semibold">
                Docker Hub
              </h2>
              <p className="text-sm text-muted-foreground">
                Registry credentials used when projects pull private images.
              </p>
              {registryConfigured ? (
                <ConfiguredRow
                  label="Configured"
                  detail={
                    <span className="font-mono">
                      {registryQuery.data?.username ?? 'Username unavailable'}
                    </span>
                  }
                  action={
                    !registryFormOpen ? (
                      <Button
                        variant="secondary"
                        className="shrink-0"
                        onClick={() => {
                          setRegistryFormOpen(true)
                          setRegistryError(null)
                        }}
                      >
                        Replace credentials
                      </Button>
                    ) : null
                  }
                />
              ) : (
                <p className="text-sm text-muted-foreground">Not configured</p>
              )}
              {registryError ? (
                <p className="text-sm text-destructive" role="alert">
                  {registryError}
                </p>
              ) : null}
              {!registryConfigured || registryFormOpen ? (
                <>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label htmlFor="settings-registry-username" className="block text-sm font-medium">
                        Username
                      </label>
                      <Input
                        id="settings-registry-username"
                        type="text"
                        autoComplete="username"
                        value={registryUsername}
                        className="mt-1"
                        onChange={(event) => setRegistryUsername(event.target.value)}
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="settings-registry-token" className="block text-sm font-medium">
                        Access token
                      </label>
                      <Input
                        id="settings-registry-token"
                        type="password"
                        autoComplete="new-password"
                        value={registryToken}
                        className="mt-1"
                        onChange={(event) => setRegistryToken(event.target.value)}
                      />
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {registryConfigured ? (
                      <Button
                        variant="secondary"
                        onClick={() => {
                          setRegistryFormOpen(false)
                          setRegistryUsername('')
                          setRegistryToken('')
                        }}
                      >
                        Cancel
                      </Button>
                    ) : null}
                    <Button
                      loading={registryMutation.isPending}
                      disabled={!registryUsername.trim() || !registryToken.trim()}
                      onClick={() => {
                        const body = { username: registryUsername.trim(), token: registryToken.trim() }
                        setPendingAction({ kind: 'registry', body })
                        setStepUpOpen(true)
                      }}
                    >
                      Save Docker Hub credentials
                    </Button>
                  </div>
                </>
              ) : null}
            </CardBody>
          </Card>
        </div>
      ) : null}

      {showServer ? (
        <>
          <div className="grid gap-6 xl:grid-cols-2">
            <Card aria-labelledby="server-settings-heading">
              <CardBody className="space-y-3 sm:p-6">
                <h2 id="server-settings-heading" className="text-xl font-semibold">
                  Server settings
                </h2>
                <p className="text-sm text-muted-foreground">
                  Contact email for ACME and the public IPv4 published to DNS records.
                </p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label htmlFor="settings-acme-email" className="block text-sm font-medium">
                      ACME email
                    </label>
                    <Input
                      id="settings-acme-email"
                      type="email"
                      value={acmeEmail}
                      disabled={settingsQuery.isPending}
                      className="mt-1"
                      onChange={(event) => setAcmeOverride(event.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="settings-public-ipv4" className="block text-sm font-medium">
                      Server public IPv4
                    </label>
                    <Input
                      id="settings-public-ipv4"
                      type="text"
                      inputMode="decimal"
                      value={publicIpv4}
                      disabled={settingsQuery.isPending}
                      mono
                      className="mt-1"
                      onChange={(event) => setIpv4Override(event.target.value)}
                    />
                  </div>
                </div>
                <Button
                  loading={settingsMutation.isPending}
                  onClick={() =>
                    settingsMutation.mutate({
                      acme_email: acmeEmail.trim(),
                      public_ipv4: publicIpv4.trim(),
                    })
                  }
                >
                  Save server settings
                </Button>
              </CardBody>
            </Card>

            <Card aria-labelledby="about-settings-heading">
              <CardBody className="space-y-3 sm:p-6">
                <h2 id="about-settings-heading" className="text-xl font-semibold">
                  About
                </h2>
                <p className="text-sm text-muted-foreground">Versions running on this host.</p>
                <dl className="grid gap-2 text-sm sm:grid-cols-2">
                  <div>
                    <dt className="text-muted-foreground">Panel version</dt>
                    <dd className="font-mono">
                      {panelHealthQuery.data?.version ??
                        (panelHealthQuery.isError ? '—' : 'Loading…')}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Agent version</dt>
                    <dd className="font-mono">
                      {agentHealthQuery.data?.version ??
                        (agentHealthQuery.isError ? '—' : 'Loading…')}
                    </dd>
                  </div>
                </dl>
              </CardBody>
            </Card>
          </div>

          <SelfUpdateCard />
        </>
      ) : null}

      <ConfirmDialog
        open={revokeOthersOpen}
        title="Revoke all other sessions?"
        description={`This will sign out ${otherSessions.length} other active ${
          otherSessions.length === 1 ? 'session' : 'sessions'
        }. Your current session will stay signed in.`}
        confirmLabel="Revoke all other"
        cancelLabel="Cancel"
        busy={revokeOthersMutation.isPending}
        onConfirm={() => revokeOthersMutation.mutate(otherSessions.map((row) => row.id))}
        onCancel={() => setRevokeOthersOpen(false)}
      />

      <StepUpDialog
        key={stepUpOpen ? 'step-up-open' : 'step-up-closed'}
        open={stepUpOpen}
        onCancel={() => {
          setStepUpOpen(false)
          setPendingAction(null)
        }}
        onVerified={() => {
          setStepUpOpen(false)
          const action = pendingAction
          setPendingAction(null)
          void runPending(action)
        }}
      />
    </div>
  )
}
