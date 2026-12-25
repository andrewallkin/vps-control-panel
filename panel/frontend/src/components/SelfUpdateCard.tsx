import { ArrowClockwise } from '@phosphor-icons/react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { ApiError, apiErrorDetail, isStepUpRequired } from '../lib/api'
import { fetchPanelHealth } from '../lib/healthApi'
import { fetchSelfUpdateStatus, startSelfUpdate } from '../lib/selfUpdateApi'
import { ConfirmDialog } from './ConfirmDialog'
import { StepUpDialog } from './StepUpDialog'
import { Alert, Badge, Button, Card, CardBody } from './ui'

type Phase = 'idle' | 'updating' | 'reconnecting' | 'complete' | 'failed' | 'stale'

const LOG_POLL_MS = 2000
const HEALTH_POLL_MS = 3000
const RECONNECT_TIMEOUT_MS = 10 * 60 * 1000
const MAX_LOG_LINES = 500

function appendLines(previous: string[], added: string[]): string[] {
  const combined = [...previous, ...added]
  return combined.length > MAX_LOG_LINES ? combined.slice(-MAX_LOG_LINES) : combined
}

function endsWithError(lines: string[]): boolean {
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim()
    if (line) {
      return line.startsWith('error:')
    }
  }
  return false
}

export function SelfUpdateCard() {
  const queryClient = useQueryClient()
  const [phase, setPhase] = useState<Phase>('idle')
  const [lines, setLines] = useState<string[]>([])
  const [version, setVersion] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [stepUpOpen, setStepUpOpen] = useState(false)
  const nextOffset = useRef(0)
  const startedAt = useRef(0)
  const logRef = useRef<HTMLPreElement>(null)

  const busy = phase === 'updating' || phase === 'reconnecting'

  useEffect(() => {
    if (lines.length === 0) {
      return
    }
    const node = logRef.current
    if (node) {
      node.scrollTop = node.scrollHeight
    }
  }, [lines])

  useEffect(() => {
    if (phase !== 'updating') {
      return
    }
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const poll = async () => {
      try {
        const status = await fetchSelfUpdateStatus(nextOffset.current)
        if (cancelled) {
          return
        }
        nextOffset.current = status.next
        const combined = appendLines(lines, status.lines)
        setLines(combined)
        if (!status.running) {
          // The panel is still reachable, so the rebuild did not drop us:
          // the run finished (or failed before reaching the rebuild).
          setPhase(endsWithError(combined) ? 'failed' : 'complete')
          return
        }
        timer = setTimeout(() => void poll(), LOG_POLL_MS)
      } catch {
        if (!cancelled) {
          setPhase('reconnecting')
        }
      }
    }
    void poll()
    return () => {
      cancelled = true
      if (timer) {
        clearTimeout(timer)
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase])

  useEffect(() => {
    if (phase !== 'reconnecting') {
      return
    }
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const poll = async () => {
      if (Date.now() - startedAt.current > RECONNECT_TIMEOUT_MS) {
        if (!cancelled) {
          setPhase('stale')
        }
        return
      }
      try {
        const health = await fetchPanelHealth()
        if (cancelled) {
          return
        }
        setVersion(health.version)
        let failed = false
        try {
          const status = await fetchSelfUpdateStatus(nextOffset.current)
          if (cancelled) {
            return
          }
          nextOffset.current = status.next
          const combined = appendLines(lines, status.lines)
          setLines(combined)
          failed = endsWithError(combined)
        } catch {
          // The panel answered health but not the agent; treat the update as
          // finished — health only returns once the rebuilt stack is up.
        }
        setPhase(failed ? 'failed' : 'complete')
      } catch {
        timer = setTimeout(() => void poll(), HEALTH_POLL_MS)
      }
    }
    void poll()
    return () => {
      cancelled = true
      if (timer) {
        clearTimeout(timer)
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase])

  useEffect(() => {
    if (phase !== 'complete' && phase !== 'failed') {
      return
    }
    void queryClient.invalidateQueries({ queryKey: ['health'] })
  }, [phase, queryClient])

  const startMutation = useMutation({
    mutationFn: startSelfUpdate,
    onSuccess: () => {
      startedAt.current = Date.now()
      nextOffset.current = 0
      setVersion(null)
      setLines([])
      setActionError(null)
      setPhase('updating')
    },
    onError: (error) => {
      if (isStepUpRequired(error)) {
        setStepUpOpen(true)
        return
      }
      if (error instanceof ApiError && error.status === 409) {
        setActionError(
          apiErrorDetail(error) ||
            'Another update is already running, or agent jobs are still running.',
        )
        return
      }
      setActionError('Could not start the update.')
    },
  })

  const confirm = () => {
    setConfirmOpen(false)
    setActionError(null)
    startMutation.mutate()
  }

  return (
    <Card aria-labelledby="update-heading">
      <CardBody className="space-y-3 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="update-heading" className="text-xl font-semibold">
            Software update
          </h2>
          {busy ? (
            <Badge tone="info" dot>
              Update in progress
            </Badge>
          ) : null}
        </div>
        <p className="text-sm text-muted-foreground">
          Pulls the latest code from main, snapshots the databases, restarts the agent, and
          rebuilds the panel on this host.
        </p>
        {actionError ? (
          <Alert tone="danger">{actionError}</Alert>
        ) : null}
        {phase === 'updating' ? (
          <Alert tone="info">
            Update running. The agent restarts and the panel rebuilds mid-way, so the connection
            will drop and reconnect automatically.
          </Alert>
        ) : null}
        {phase === 'reconnecting' ? (
          <Alert tone="warning">
            Connection lost while the panel rebuilds. Waiting for it to come back…
          </Alert>
        ) : null}
        {phase === 'complete' ? (
          <Alert
            tone="success"
            title="Update finished."
            action={
              <Button size="sm" variant="secondary" onClick={() => window.location.reload()}>
                Reload page
              </Button>
            }
          >
            The panel is back online{version ? ` on version ${version}` : ''}. Reload the page to
            load the new UI.
          </Alert>
        ) : null}
        {phase === 'failed' ? (
          <Alert tone="danger" title="Update failed.">
            Review the log below. To recover, connect over SSH and run `sudo ./update.sh` in the
            repository checkout.
          </Alert>
        ) : null}
        {phase === 'stale' ? (
          <Alert tone="danger" title="The panel has not come back yet.">
            Check the host over SSH: `docker compose -f /srv/vpscp/stack/docker-compose.yml ps`,
            then finish with `sudo ./update.sh` if needed.
          </Alert>
        ) : null}
        {lines.length > 0 ? (
          <div className="overflow-hidden rounded-md border border-border bg-muted/30">
            <pre
              ref={logRef}
              className="max-h-64 overflow-y-auto px-3 py-2 font-mono text-xs leading-5 break-all whitespace-pre-wrap"
              aria-label="Self-update log"
            >
              {lines.join('\n')}
            </pre>
          </div>
        ) : null}
        <div>
          <Button
            variant="secondary"
            loading={startMutation.isPending}
            disabled={busy}
            leftIcon={<ArrowClockwise weight="regular" aria-hidden className="size-4" />}
            onClick={() => setConfirmOpen(true)}
          >
            Update now
          </Button>
        </div>
      </CardBody>
      <ConfirmDialog
        open={confirmOpen}
        title="Run the self-update?"
        description="This pulls the latest code, restarts the agent, and rebuilds the panel. Running agent jobs (deploys, backups, restores) are killed and their logs are lost. This page loses connection and reconnects automatically when the update finishes."
        confirmLabel="Update now"
        busy={startMutation.isPending}
        onConfirm={confirm}
        onCancel={() => setConfirmOpen(false)}
      />
      <StepUpDialog
        key={stepUpOpen ? 'update-step-up-open' : 'update-step-up-closed'}
        open={stepUpOpen}
        description="Enter the current 6-digit code from your authenticator app to start the update."
        busy={startMutation.isPending}
        onVerified={() => {
          setStepUpOpen(false)
          startMutation.mutate()
        }}
        onCancel={() => setStepUpOpen(false)}
      />
    </Card>
  )
}
