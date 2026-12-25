import { useQuery } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { ContainersTable } from '../components/dashboard/ContainersTable'
import { DockerDiskCard } from '../components/dashboard/DockerDiskCard'
import { KpiStatRow } from '../components/dashboard/KpiStatRow'
import { MetricCard } from '../components/dashboard/MetricCard'
import { StatusStrip } from '../components/dashboard/StatusStrip'
import { WarningsList } from '../components/dashboard/WarningsList'
import { CHART_PRIMARY, CHART_SECONDARY } from '../components/dashboard/chartColors'
import { percentStressClass } from '../components/dashboard/metricThresholds'
import { Alert } from '../components/ui'
import { PageHeader } from '../components/ui/PageHeader'
import {
  useContainerMetricsQuery,
  useCurrentMetricsQuery,
  useDashboardSummaryQuery,
  useDockerDfQuery,
  useMetricsHistoryQuery,
  type MetricsHistoryHours,
} from '../hooks/useDashboardQueries'
import { cn } from '../lib/cn'
import {
  chartTableRows,
  cpuHistoryChart,
  diskHistoryChart,
  memoryHistoryChart,
  percentChartFormatter,
} from '../lib/chartData'
import { diskMountLabel } from '../lib/diskLabel'
import { formatBytes, formatPercent } from '../lib/format'
import { fetchProjects } from '../lib/projectsApi'

const TIMEFRAME_OPTIONS: { hours: MetricsHistoryHours; label: string }[] = [
  { hours: 1, label: '1h' },
  { hours: 6, label: '6h' },
  { hours: 24, label: '24h' },
  { hours: 168, label: '7d' },
]

export function DashboardPage() {
  const [historyHours, setHistoryHours] = useState<MetricsHistoryHours>(24)
  const currentQuery = useCurrentMetricsQuery()
  const historyQuery = useMetricsHistoryQuery(historyHours)
  const containersQuery = useContainerMetricsQuery()
  const dockerDfQuery = useDockerDfQuery()
  const summaryQuery = useDashboardSummaryQuery()
  const projectsQuery = useQuery({
    queryKey: ['projects'],
    queryFn: fetchProjects,
    refetchIntervalInBackground: false,
  })

  const projectSlugs = useMemo(
    () =>
      projectsQuery.data
        ? new Set(projectsQuery.data.map((project) => project.slug))
        : undefined,
    [projectsQuery.data],
  )

  const current = currentQuery.data
  const historyPoints = historyQuery.data

  const cpuChart = useMemo(
    () => cpuHistoryChart(historyPoints ?? []),
    [historyPoints],
  )
  const memChart = useMemo(
    () => memoryHistoryChart(historyPoints ?? []),
    [historyPoints],
  )
  const primaryDisk = current?.disks[0]?.path
  const diskChart = useMemo(
    () =>
      primaryDisk && historyPoints
        ? diskHistoryChart(historyPoints, primaryDisk)
        : [],
    [historyPoints, primaryDisk],
  )

  const memPercent =
    current && current.mem_total > 0
      ? (current.mem_used / current.mem_total) * 100
      : Number.NaN

  return (
    <div className="flex w-full flex-col gap-6 sm:gap-8">
      <PageHeader
        title="Dashboard"
        description="Live host metrics, Docker disk usage, and container resource consumption."
        actions={
          <div
            role="group"
            aria-label="Metrics history range"
            className="inline-flex items-center gap-0.5 rounded-xl border border-border bg-card p-1 shadow-xs"
          >
            {TIMEFRAME_OPTIONS.map((option) => (
              <button
                key={option.hours}
                type="button"
                aria-pressed={historyHours === option.hours}
                onClick={() => setHistoryHours(option.hours)}
                className={cn(
                  'min-h-8 rounded-lg px-3 text-xs font-semibold transition-colors cursor-pointer sm:text-sm',
                  historyHours === option.hours
                    ? 'bg-accent text-accent-foreground'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                )}
              >
                {option.label}
              </button>
            ))}
          </div>
        }
      />

      <KpiStatRow current={current} loading={currentQuery.isPending} />

      <StatusStrip
        summary={summaryQuery.data}
        loading={summaryQuery.isPending}
      />
      <WarningsList warnings={summaryQuery.data?.warnings ?? []} />

      <div className="grid items-stretch gap-5 lg:grid-cols-2 lg:gap-6">
        <MetricCard
          title="CPU"
          dataUpdatedAt={currentQuery.dataUpdatedAt}
          historyDataUpdatedAt={historyQuery.dataUpdatedAt}
          chartData={cpuChart}
          chartValueFormatter={percentChartFormatter}
          chartColor={CHART_PRIMARY}
          chartYDomain={[0, 100]}
          tableHeaders={['Time', 'CPU %']}
          tableRows={chartTableRows(cpuChart, percentChartFormatter)}
        >
          {current ? (
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
              <div>
                <dt className="text-sm text-muted-foreground">Load (1m)</dt>
                <dd className="font-mono tabular-nums">{current.load1.toFixed(2)}</dd>
              </div>
              <div>
                <dt className="text-sm text-muted-foreground">Load (5m)</dt>
                <dd className="font-mono tabular-nums">{current.load5.toFixed(2)}</dd>
              </div>
              <div>
                <dt className="text-sm text-muted-foreground">Load (15m)</dt>
                <dd className="font-mono tabular-nums">{current.load15.toFixed(2)}</dd>
              </div>
              <div>
                <dt className="text-sm text-muted-foreground">Usage</dt>
                <dd
                  className={`font-mono text-xl font-semibold tabular-nums ${percentStressClass(current.cpu_percent)}`}
                >
                  {formatPercent(current.cpu_percent)}
                </dd>
              </div>
            </dl>
          ) : (
            '—'
          )}
        </MetricCard>

        <MetricCard
          title="Memory"
          dataUpdatedAt={currentQuery.dataUpdatedAt}
          historyDataUpdatedAt={historyQuery.dataUpdatedAt}
          chartData={memChart}
          chartValueFormatter={percentChartFormatter}
          chartColor={CHART_SECONDARY}
          chartYDomain={[0, 100]}
          tableHeaders={['Time', 'Used %']}
          tableRows={chartTableRows(memChart, percentChartFormatter)}
        >
          {current ? (
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
              <div>
                <dt className="text-sm text-muted-foreground">Available</dt>
                <dd className="font-mono tabular-nums">{formatBytes(current.mem_available)}</dd>
              </div>
              <div>
                <dt className="text-sm text-muted-foreground">Swap</dt>
                <dd className="font-mono tabular-nums">
                  {formatBytes(current.swap_used)} / {formatBytes(current.swap_total)}
                </dd>
              </div>
              <div className="col-span-2">
                <dt className="text-sm text-muted-foreground">Used</dt>
                <dd
                  className={`font-mono text-xl font-semibold tabular-nums ${percentStressClass(memPercent)}`}
                >
                  {formatBytes(current.mem_used)}
                  <span className="text-base text-muted-foreground">
                    {' '}
                    / {formatBytes(current.mem_total)}
                  </span>
                </dd>
              </div>
            </dl>
          ) : (
            '—'
          )}
        </MetricCard>

        <MetricCard
          title="Disk"
          dataUpdatedAt={currentQuery.dataUpdatedAt}
          historyDataUpdatedAt={historyQuery.dataUpdatedAt}
          chartData={diskChart}
          chartValueFormatter={percentChartFormatter}
          chartColor={CHART_PRIMARY}
          chartYDomain={[0, 100]}
          tableHeaders={['Time', 'Used %']}
          tableRows={chartTableRows(diskChart, percentChartFormatter)}
        >
          {current?.disks.length ? (
            <ul className="space-y-3">
              {current.disks.map((disk) => (
                <li key={disk.path} className="space-y-1.5">
                  <p className="text-sm text-muted-foreground">
                    {diskMountLabel(disk.path)}
                    <span className="sr-only"> ({disk.path})</span>
                  </p>
                  <p
                    className={`font-mono text-xl font-semibold tabular-nums ${percentStressClass(disk.percent)}`}
                  >
                    {formatPercent(disk.percent)}
                  </p>
                  <dl className="grid grid-cols-2 gap-x-4 text-sm">
                    <div>
                      <dt className="text-sm text-muted-foreground">Used</dt>
                      <dd className="font-mono tabular-nums">{formatBytes(disk.used)}</dd>
                    </div>
                    <div>
                      <dt className="text-sm text-muted-foreground">Free</dt>
                      <dd className="font-mono tabular-nums">{formatBytes(disk.free)}</dd>
                    </div>
                  </dl>
                </li>
              ))}
            </ul>
          ) : (
            '—'
          )}
        </MetricCard>

        <DockerDiskCard
          df={dockerDfQuery.data}
          dataUpdatedAt={dockerDfQuery.dataUpdatedAt}
          isLoading={dockerDfQuery.isLoading}
          className="h-full"
        />
      </div>

      <ContainersTable
        containers={containersQuery.data}
        dataUpdatedAt={containersQuery.dataUpdatedAt}
        isLoading={containersQuery.isLoading}
        projectSlugs={projectSlugs}
      />

      {(currentQuery.isError ||
        historyQuery.isError ||
        containersQuery.isError ||
        dockerDfQuery.isError ||
        summaryQuery.isError) && (
        <Alert tone="danger">
          Some dashboard data could not be loaded. Values may be outdated.
        </Alert>
      )}
    </div>
  )
}
