import type { ReactNode } from 'react'
import type { CurrentMetrics } from '../../lib/dashboardTypes'
import { formatBytes, formatPercent, formatUptime } from '../../lib/format'
import { Card, CardBody, Skeleton } from '../ui'
import { diskMountLabel } from '../../lib/diskLabel'
import { cn } from '../../lib/cn'
import { percentStressClass } from './metricThresholds'

export interface KpiStatRowProps {
  current: CurrentMetrics | undefined
  loading?: boolean
}

interface KpiTileProps {
  label: string
  value: ReactNode
  detail?: string
  valueClassName?: string
  barPercent?: number
}

function barColorClass(percent: number): string {
  if (percent >= 90) {
    return 'bg-destructive'
  }
  if (percent >= 75) {
    return 'bg-warning'
  }
  return 'bg-accent'
}

function KpiTile({
  label,
  value,
  detail,
  valueClassName = 'text-foreground',
  barPercent,
}: KpiTileProps) {
  const clamped =
    barPercent !== undefined && Number.isFinite(barPercent)
      ? Math.max(0, Math.min(100, barPercent))
      : null
  return (
    <Card className="min-w-0 overflow-hidden shadow-[var(--shadow-card)]">
      <CardBody className="flex flex-col gap-2 p-4 sm:p-5 lg:p-6">
        <p className="truncate text-xs font-medium text-muted-foreground sm:text-sm">{label}</p>
        <p
          className={cn(
            'min-w-0 break-words text-2xl font-semibold leading-tight tabular-nums tracking-tight sm:text-3xl xl:text-[36px]',
            valueClassName,
          )}
        >
          {value}
        </p>
        {clamped !== null ? (
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden>
            <div
              className={cn('h-full rounded-full transition-all duration-300', barColorClass(clamped))}
              style={{ width: `${clamped}%` }}
            />
          </div>
        ) : null}
        {detail ? <p className="truncate text-xs text-muted-foreground sm:text-sm">{detail}</p> : null}
      </CardBody>
    </Card>
  )
}

function KpiSkeleton() {
  return (
    <Card>
      <CardBody className="space-y-2 p-4 sm:p-6">
        <Skeleton className="h-3 w-16" />
        <Skeleton className="h-8 w-24" />
        <Skeleton className="h-3 w-20" />
      </CardBody>
    </Card>
  )
}

export function KpiStatRow({ current, loading }: KpiStatRowProps) {
  if (loading && !current) {
    return (
      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        {Array.from({ length: 4 }, (_, index) => (
          <KpiSkeleton key={index} />
        ))}
      </div>
    )
  }

  const primaryDisk = current?.disks[0]
  const memPercent =
    current && current.mem_total > 0
      ? (current.mem_used / current.mem_total) * 100
      : Number.NaN

  return (
    <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4" aria-label="Host summary">
      <KpiTile
        label="CPU"
        value={current ? formatPercent(current.cpu_percent) : '—'}
        valueClassName={current ? percentStressClass(current.cpu_percent) : 'text-foreground'}
        barPercent={current?.cpu_percent}
        detail={current ? `${current.cpu_count} cores` : undefined}
      />
      <KpiTile
        label="Memory"
        value={
          current ? (
            <span className="inline-flex flex-wrap items-baseline gap-x-1">
              <span>{formatBytes(current.mem_used)}</span>
              <span className="whitespace-nowrap text-sm font-medium text-muted-foreground sm:text-lg">
                / {formatBytes(current.mem_total)}
              </span>
            </span>
          ) : (
            '—'
          )
        }
        valueClassName={current ? percentStressClass(memPercent) : 'text-foreground'}
        barPercent={memPercent}
        detail={current ? `${formatPercent(memPercent)} used` : undefined}
      />
      <KpiTile
        label={primaryDisk ? `Disk (${diskMountLabel(primaryDisk.path)})` : 'Disk'}
        value={primaryDisk ? formatPercent(primaryDisk.percent) : '—'}
        valueClassName={primaryDisk ? percentStressClass(primaryDisk.percent) : 'text-foreground'}
        barPercent={primaryDisk?.percent}
        detail={
          primaryDisk
            ? `${formatBytes(primaryDisk.free)} free`
            : undefined
        }
      />
      <KpiTile
        label="Uptime"
        value={
          current?.uptime_seconds !== undefined ? (
            <span className="text-xl font-semibold leading-tight tabular-nums tracking-tight sm:text-2xl xl:text-[32px]">
              {formatUptime(current.uptime_seconds)}
            </span>
          ) : (
            '—'
          )
        }
        detail="Since last boot"
      />
    </div>
  )
}
