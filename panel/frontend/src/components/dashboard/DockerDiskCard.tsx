import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { ApiError } from '../../lib/api'
import { pruneBuildCache, pruneUnusedImages } from '../../lib/dashboardApi'
import type { DockerDf } from '../../lib/dashboardTypes'
import { formatBytes } from '../../lib/format'
import { SLOW_POLL_STALE_MS, useQueryStale } from '../../hooks/useQueryStale'
import { useTickingNow } from '../../hooks/useTickingNow'
import { formatSecondsAgo } from '../../lib/format'
import { ConfirmDialog } from '../ConfirmDialog'
import { StaleBadge } from '../StatusBadge'
import { Alert, Button, Card, CardBody, Skeleton, useToast } from '../ui'
import { cn } from '../../lib/cn'

export interface DockerDiskCardProps {
  df: DockerDf | undefined
  dataUpdatedAt: number
  isLoading: boolean
  className?: string
}

export function DockerDiskCard({
  df,
  dataUpdatedAt,
  isLoading,
  className = '',
}: DockerDiskCardProps) {
  const [imagesConfirmOpen, setImagesConfirmOpen] = useState(false)
  const [buildCacheConfirmOpen, setBuildCacheConfirmOpen] = useState(false)
  const [inlineError, setInlineError] = useState<string | null>(null)
  const { toast } = useToast()
  const queryClient = useQueryClient()
  const now = useTickingNow()
  const isStale = useQueryStale(dataUpdatedAt, SLOW_POLL_STALE_MS)

  const pruneImagesMutation = useMutation({
    mutationFn: pruneUnusedImages,
    onSuccess: (result) => {
      setImagesConfirmOpen(false)
      setInlineError(null)
      toast({
        title: 'Docker images pruned',
        description: `Reclaimed ${formatBytes(result.reclaimed_bytes)}`,
      })
      void queryClient.invalidateQueries({ queryKey: ['docker', 'df'] })
    },
    onError: (error: unknown) => {
      if (error instanceof ApiError) {
        const body = error.body as { detail?: string }
        setInlineError(body?.detail ?? error.message)
      } else {
        setInlineError('Prune failed')
      }
    },
  })

  const pruneBuildCacheMutation = useMutation({
    mutationFn: pruneBuildCache,
    onSuccess: (result) => {
      setBuildCacheConfirmOpen(false)
      setInlineError(null)
      toast({
        title: 'Build cache pruned',
        description: `Reclaimed ${formatBytes(result.reclaimed_bytes)}`,
      })
      void queryClient.invalidateQueries({ queryKey: ['docker', 'df'] })
    },
    onError: (error: unknown) => {
      if (error instanceof ApiError) {
        const body = error.body as { detail?: string }
        setInlineError(body?.detail ?? error.message)
      } else {
        setInlineError('Prune failed')
      }
    },
  })

  const anyPrunePending =
    pruneImagesMutation.isPending || pruneBuildCacheMutation.isPending

  const rows = df
    ? [
        { label: 'Images', data: df.images },
        { label: 'Containers', data: df.containers },
        { label: 'Volumes', data: df.volumes },
        { label: 'Build cache', data: df.build_cache },
      ]
    : []

  return (
    <>
      <Card className={cn('flex h-full min-h-0 flex-col', className)}>
        <CardBody className="flex min-h-0 flex-1 flex-col gap-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <h2 className="text-xl font-semibold text-foreground">Docker disk</h2>
            <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <span>updated {formatSecondsAgo(dataUpdatedAt, now)}</span>
              {isStale ? <StaleBadge /> : null}
            </div>
          </div>
          {isLoading && !df ? (
            <div className="grid flex-1 grid-cols-2 grid-rows-2 gap-3" aria-busy>
              {Array.from({ length: 4 }, (_, index) => (
                <Skeleton key={index} className="h-full min-h-24 w-full" />
              ))}
              <span className="sr-only">Loading…</span>
            </div>
          ) : (
            <ul className="grid min-h-0 flex-1 grid-cols-2 grid-rows-2 gap-3">
              {rows.map(({ label, data }) => {
                const reclaimable = data.reclaimable_bytes > 0
                return (
                  <li
                    key={label}
                    className="min-w-0 flex flex-col justify-center rounded-xl bg-muted/50 px-3 py-3 sm:px-4"
                  >
                    <span className="truncate text-xs text-muted-foreground sm:text-sm">{label}</span>
                    <span className="mt-1 truncate font-mono text-base font-semibold tabular-nums sm:text-xl">
                      {formatBytes(data.size_bytes)}
                      <span className="ml-1 text-xs font-medium text-muted-foreground sm:text-base">
                        ({data.count})
                      </span>
                    </span>
                    <span
                      className={cn(
                        'mt-1 truncate font-mono text-xs tabular-nums sm:text-sm',
                        reclaimable ? 'font-medium text-warning' : 'text-muted-foreground',
                      )}
                    >
                      {formatBytes(data.reclaimable_bytes)} reclaimable
                    </span>
                  </li>
                )
              })}
            </ul>
          )}
          <div className="mt-auto flex flex-wrap gap-2">
            <Button
              type="button"
              variant="secondary"
              disabled={anyPrunePending}
              onClick={() => {
                if (anyPrunePending) {
                  return
                }
                setInlineError(null)
                setImagesConfirmOpen(true)
              }}
            >
              Prune unused images
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={anyPrunePending}
              onClick={() => {
                if (anyPrunePending) {
                  return
                }
                setInlineError(null)
                setBuildCacheConfirmOpen(true)
              }}
            >
              Prune build cache
            </Button>
          </div>
          {inlineError ? <Alert tone="danger">{inlineError}</Alert> : null}
        </CardBody>
      </Card>
      <ConfirmDialog
        open={imagesConfirmOpen}
        title="Prune unused images"
        description="This deletes unused Docker images older than 24 hours. Running containers are not affected."
        confirmLabel="Prune images"
        busy={pruneImagesMutation.isPending}
        onCancel={() => {
          if (!pruneImagesMutation.isPending) {
            setImagesConfirmOpen(false)
          }
        }}
        onConfirm={() => pruneImagesMutation.mutate()}
      />
      <ConfirmDialog
        open={buildCacheConfirmOpen}
        title="Prune build cache"
        description="This deletes unused Docker build cache older than 24 hours. Images and running containers are not affected."
        confirmLabel="Prune build cache"
        busy={pruneBuildCacheMutation.isPending}
        onCancel={() => {
          if (!pruneBuildCacheMutation.isPending) {
            setBuildCacheConfirmOpen(false)
          }
        }}
        onConfirm={() => pruneBuildCacheMutation.mutate()}
      />
    </>
  )
}
