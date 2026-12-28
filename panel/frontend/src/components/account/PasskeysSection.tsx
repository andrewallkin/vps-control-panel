import { Key, PencilSimple, Plus, Trash } from '@phosphor-icons/react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import {
  renameAccountPasskey,
  type AccountPasskey,
  type AccountPasskeysResponse,
} from '../../lib/accountApi'
import { formatDateTime } from '../../lib/format'
import { isWebAuthnSupported } from '../../lib/webauthn'
import { Alert, Badge, Button, Input, Skeleton, useToast } from '../ui'

export interface PasskeysSectionProps {
  data: AccountPasskeysResponse | undefined
  isPending: boolean
  isError: boolean
  registerBusy: boolean
  deleteBusyId: number | null
  error: string | null
  onRegister: (name: string) => void
  onDelete: (passkey: AccountPasskey) => void
}

function unavailableMessage(
  webAuthnSupported: boolean,
  data: AccountPasskeysResponse | undefined,
): string | null {
  if (!webAuthnSupported) {
    return 'Passkeys require a secure HTTPS context in a WebAuthn-capable browser. Your authenticator app remains active.'
  }
  if (!data || data.can_register) {
    return null
  }
  if (data.unavailable_reason === 'panel_hostname_not_configured') {
    return 'Configure a panel hostname with HTTPS before registering passkeys.'
  }
  if (data.unavailable_reason === 'origin_mismatch' && data.rp_id) {
    return `Open the panel at https://${data.rp_id} to register passkeys.`
  }
  if (data.unavailable_reason === 'insecure_context') {
    return 'Passkeys require HTTPS. Open the panel over HTTPS to register passkeys.'
  }
  return 'Passkeys are unavailable on this origin.'
}

export function PasskeysSection({
  data,
  isPending,
  isError,
  registerBusy,
  deleteBusyId,
  error,
  onRegister,
  onDelete,
}: PasskeysSectionProps) {
  const { toast } = useToast()
  const queryClient = useQueryClient()
  const webAuthnSupported = isWebAuthnSupported()

  const [addOpen, setAddOpen] = useState(false)
  const [newName, setNewName] = useState('')
  const [editingId, setEditingId] = useState<number | null>(null)
  const [editName, setEditName] = useState('')
  const [renameError, setRenameError] = useState<string | null>(null)

  const renameMutation = useMutation({
    mutationFn: ({ id, name }: { id: number; name: string }) =>
      renameAccountPasskey(id, { name }),
    onSuccess: async () => {
      setEditingId(null)
      setEditName('')
      setRenameError(null)
      toast({ title: 'Passkey renamed.' })
      await queryClient.invalidateQueries({ queryKey: ['account', 'passkeys'] })
    },
    onError: () => {
      setRenameError('Could not rename passkey.')
    },
  })

  const passkeys = data?.passkeys ?? []
  const canRegister = webAuthnSupported && data?.can_register === true
  const blockedNote = unavailableMessage(webAuthnSupported, data)

  const handleStartRegister = () => {
    const trimmed = newName.trim() || 'Passkey'
    onRegister(trimmed)
    setNewName('')
    setAddOpen(false)
  }

  return (
    <div className="space-y-3 border-t border-border pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-semibold">Passkeys</h3>
          {passkeys.length > 0 ? <Badge tone="neutral">{passkeys.length}</Badge> : null}
        </div>
        {canRegister && !addOpen ? (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            loading={registerBusy}
            leftIcon={<Plus weight="regular" aria-hidden className="size-3.5" />}
            onClick={() => setAddOpen(true)}
          >
            Add passkey
          </Button>
        ) : null}
      </div>

      <p className="text-sm text-muted-foreground">
        Use Face ID, Touch ID, or a security key as an alternative second factor alongside your
        authenticator app.
      </p>

      {data?.has_rp_id_mismatch ? (
        <Alert tone="warning">
          Your panel hostname changed{data.rp_id ? ` to ${data.rp_id}` : ''}. Passkeys registered
          for a previous hostname will not work — remove them and register a new passkey.
        </Alert>
      ) : null}

      {blockedNote ? (
        <p className="text-sm text-muted-foreground">{blockedNote}</p>
      ) : null}

      {error ? (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}

      {renameError ? (
        <p className="text-sm text-destructive" role="alert">
          {renameError}
        </p>
      ) : null}

      {addOpen ? (
        <div className="space-y-3 rounded-xl border border-border bg-muted/30 p-3.5">
          <div className="space-y-1">
            <label htmlFor="settings-passkey-name" className="block text-sm font-medium">
              Passkey name
            </label>
            <Input
              id="settings-passkey-name"
              type="text"
              placeholder="e.g. MacBook Pro"
              maxLength={80}
              value={newName}
              className="mt-1 max-w-sm"
              onChange={(event) => setNewName(event.target.value)}
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={registerBusy}
              onClick={() => {
                setAddOpen(false)
                setNewName('')
              }}
            >
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              loading={registerBusy}
              onClick={handleStartRegister}
            >
              Register passkey
            </Button>
          </div>
        </div>
      ) : null}

      {isError ? (
        <p className="text-sm text-destructive" role="alert">
          Could not load passkeys.
        </p>
      ) : isPending ? (
        <div className="space-y-2" aria-busy>
          <Skeleton className="h-14 w-full" />
          <span className="sr-only">Loading passkeys…</span>
        </div>
      ) : passkeys.length === 0 ? (
        <p className="text-sm text-muted-foreground">No passkeys registered yet.</p>
      ) : (
        <ul className="divide-y divide-border rounded-xl border border-border">
          {passkeys.map((row) => {
            const isEditing = editingId === row.id
            return (
              <li
                key={row.id}
                className="flex flex-wrap items-start justify-between gap-3 px-3.5 py-3 text-sm"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  {isEditing ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <Input
                        aria-label="Edit passkey name"
                        type="text"
                        maxLength={80}
                        value={editName}
                        className="max-w-xs"
                        onChange={(event) => setEditName(event.target.value)}
                      />
                      <Button
                        type="button"
                        size="sm"
                        loading={renameMutation.isPending}
                        disabled={!editName.trim()}
                        onClick={() =>
                          renameMutation.mutate({ id: row.id, name: editName.trim() })
                        }
                      >
                        Save
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={renameMutation.isPending}
                        onClick={() => {
                          setEditingId(null)
                          setEditName('')
                          setRenameError(null)
                        }}
                      >
                        Cancel
                      </Button>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2">
                      <Key
                        weight="regular"
                        aria-hidden
                        className="size-4 shrink-0 text-muted-foreground"
                      />
                      <span className="font-medium text-foreground">{row.name}</span>
                      {row.backup_state ? <Badge tone="neutral">Synced</Badge> : null}
                      {row.rp_id_mismatch ? (
                        <Badge tone="warning">Hostname mismatch</Badge>
                      ) : null}
                    </div>
                  )}
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground sm:text-sm">
                    <span>Added {formatDateTime(row.created_at)}</span>
                    <span aria-hidden>·</span>
                    <span>
                      {row.last_used_at
                        ? `Last used ${formatDateTime(row.last_used_at)}`
                        : 'Never used'}
                    </span>
                    <span aria-hidden>·</span>
                    <span className="font-mono">{row.rp_id}</span>
                  </p>
                </div>
                {!isEditing ? (
                  <div className="flex shrink-0 items-center gap-2">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={deleteBusyId !== null}
                      leftIcon={<PencilSimple weight="regular" aria-hidden className="size-3.5" />}
                      onClick={() => {
                        setEditingId(row.id)
                        setEditName(row.name)
                        setRenameError(null)
                      }}
                    >
                      Rename
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      loading={deleteBusyId === row.id}
                      disabled={deleteBusyId !== null}
                      leftIcon={<Trash weight="regular" aria-hidden className="size-3.5" />}
                      onClick={() => onDelete(row)}
                    >
                      Remove
                    </Button>
                  </div>
                ) : null}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
