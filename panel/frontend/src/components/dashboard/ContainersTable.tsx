import { MagnifyingGlass, Package } from '@phosphor-icons/react'
import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  groupContainersByProject,
  sortGroupedContainers,
  type ContainerSortKey,
  type SortDirection,
} from '../../lib/containersSort'
import type { ContainerMetrics } from '../../lib/dashboardTypes'
import {
  formatBytes,
  formatPercent,
  formatSecondsAgo,
} from '../../lib/format'
import { useQueryStale } from '../../hooks/useQueryStale'
import { useTickingNow } from '../../hooks/useTickingNow'
import { StaleBadge } from '../StatusBadge'
import {
  Badge,
  Button,
  Card,
  CardBody,
  EmptyState,
  Input,
  Table,
  TableContainer,
  TBody,
  TD,
  TH,
  THead,
  TR,
} from '../ui'
import { TableSkeletonRows } from './TableSkeletonRows'

export interface ContainersTableProps {
  containers: ContainerMetrics[] | undefined
  dataUpdatedAt: number
  isLoading: boolean
  projectSlugs?: Set<string>
}

function SortHeaderButton({
  label,
  active,
  direction,
  onClick,
}: {
  label: string
  active: boolean
  direction: SortDirection
  onClick: () => void
}) {
  const suffix = active ? (direction === 'asc' ? ' ↑' : ' ↓') : ''
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="h-auto w-full justify-end px-1 py-0.5 text-xs font-semibold uppercase tracking-wide"
      onClick={onClick}
    >
      {label}
      {suffix}
    </Button>
  )
}

export function ContainersTable({
  containers,
  dataUpdatedAt,
  isLoading,
  projectSlugs,
}: ContainersTableProps) {
  const [sortKey, setSortKey] = useState<ContainerSortKey>('cpu_percent')
  const [sortDirection, setSortDirection] = useState<SortDirection>('desc')
  const [filter, setFilter] = useState('')
  const now = useTickingNow()
  const isStale = useQueryStale(dataUpdatedAt)

  const filteredContainers = useMemo(() => {
    if (!containers?.length) {
      return []
    }
    const q = filter.trim().toLowerCase()
    if (!q) {
      return containers
    }
    return containers.filter(
      (row) =>
        row.name.toLowerCase().includes(q) ||
        (row.project ?? '').toLowerCase().includes(q),
    )
  }, [containers, filter])

  const grouped = useMemo(() => {
    if (!filteredContainers.length) {
      return []
    }
    const groups = groupContainersByProject(filteredContainers)
    return sortGroupedContainers(groups, sortKey, sortDirection)
  }, [filteredContainers, sortKey, sortDirection])

  function toggleSort(key: ContainerSortKey) {
    if (sortKey === key) {
      setSortDirection((d) => (d === 'asc' ? 'desc' : 'asc'))
    } else {
      setSortKey(key)
      setSortDirection('desc')
    }
  }

  function isLinkableProject(project: string): boolean {
    if (!project || project === 'Other') {
      return false
    }
    if (projectSlugs) {
      return projectSlugs.has(project)
    }
    return project !== 'vpscp'
  }

  return (
    <Card className="overflow-hidden shadow-[var(--shadow-card)]">
      <CardBody className="space-y-0 p-0">
        <div className="flex flex-col gap-3 border-b border-border px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-semibold sm:text-xl">Containers</h2>
            {containers ? (
              <Badge tone="neutral">{containers.length}</Badge>
            ) : null}
            <div className="flex items-center gap-2 text-xs text-muted-foreground sm:text-sm">
              <span>updated {formatSecondsAgo(dataUpdatedAt, now)}</span>
              {isStale ? <StaleBadge /> : null}
            </div>
          </div>

          {containers && containers.length > 0 ? (
            <div className="flex items-center gap-2">
              <div className="relative min-w-0 flex-1 sm:w-64 sm:flex-none">
                <MagnifyingGlass
                  weight="regular"
                  aria-hidden
                  className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
                />
                <Input
                  type="search"
                  aria-label="Filter containers"
                  placeholder="Filter containers…"
                  value={filter}
                  onChange={(event) => setFilter(event.target.value)}
                  className="h-9 pl-9 text-sm"
                />
              </div>
              <div className="flex shrink-0 items-center gap-1 md:hidden">
                <Button
                  type="button"
                  variant={sortKey === 'cpu_percent' ? 'secondary' : 'ghost'}
                  size="sm"
                  className="h-9 px-2.5 text-xs"
                  onClick={() => toggleSort('cpu_percent')}
                >
                  CPU{sortKey === 'cpu_percent' ? (sortDirection === 'asc' ? ' ↑' : ' ↓') : ''}
                </Button>
                <Button
                  type="button"
                  variant={sortKey === 'mem_percent' ? 'secondary' : 'ghost'}
                  size="sm"
                  className="h-9 px-2.5 text-xs"
                  onClick={() => toggleSort('mem_percent')}
                >
                  Mem{sortKey === 'mem_percent' ? (sortDirection === 'asc' ? ' ↑' : ' ↓') : ''}
                </Button>
              </div>
            </div>
          ) : null}
        </div>

        {isLoading && !containers ? (
          <TableContainer contained={false}>
            <Table className="text-base">
              <THead>
                <TR className="hover:bg-transparent text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  <TH scope="col" className="w-[1%] whitespace-nowrap px-6 py-3">
                    Project
                  </TH>
                  <TH scope="col" className="px-4 py-3">
                    Name
                  </TH>
                  <TH scope="col" className="whitespace-nowrap px-4 py-3">
                    Status
                  </TH>
                  <TH scope="col" className="w-28 whitespace-nowrap px-4 py-3 text-right">
                    CPU
                  </TH>
                  <TH scope="col" className="w-64 whitespace-nowrap px-6 py-3 text-right">
                    Memory
                  </TH>
                </TR>
              </THead>
              <TBody>
                <TableSkeletonRows columns={5} />
              </TBody>
            </Table>
          </TableContainer>
        ) : !containers?.length ? (
          <div className="px-6 py-6">
            <EmptyState
              icon={<Package weight="regular" className="size-8" aria-hidden />}
              title="No containers yet."
            />
          </div>
        ) : grouped.length === 0 ? (
          <div className="px-6 py-8 text-center text-sm text-muted-foreground">
            No containers match &ldquo;{filter}&rdquo;.
          </div>
        ) : (
          <>
            {/* Mobile grouped card list */}
            <div className="divide-y divide-border md:hidden">
              {grouped.map((group) => {
                const linkable = isLinkableProject(group.project)
                return (
                  <div key={group.project} className="space-y-2.5 p-4">
                    <div className="flex items-center justify-between gap-2">
                      {linkable ? (
                        <Link
                          to={`/projects/${encodeURIComponent(group.project)}`}
                          className="text-xs font-semibold uppercase tracking-wider text-accent hover:underline"
                        >
                          {group.project}
                        </Link>
                      ) : (
                        <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                          {group.project}
                        </span>
                      )}
                      {linkable ? (
                        <Link
                          to={`/projects/${encodeURIComponent(group.project)}#logs`}
                          className="text-xs font-medium text-muted-foreground hover:text-accent"
                        >
                          Logs
                        </Link>
                      ) : null}
                    </div>
                    <ul className="space-y-2">
                      {group.containers.map((row) => (
                        <li
                          key={`${group.project}-${row.name}`}
                          className="rounded-xl border border-border bg-muted/30 px-3 py-2.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="min-w-0 truncate font-mono text-sm font-medium text-foreground">
                              {row.name}
                            </span>
                            <Badge tone="success" dot className="shrink-0 text-xs">
                              Running
                            </Badge>
                          </div>
                          <div className="mt-1.5 flex items-center justify-between gap-3 text-xs text-muted-foreground tabular-nums">
                            <span>
                              CPU{' '}
                              <strong className="font-mono font-medium text-foreground">
                                {formatPercent(row.cpu_percent)}
                              </strong>
                            </span>
                            <span className="font-mono">
                              <strong className="font-medium text-foreground">
                                {formatBytes(row.mem_used)}
                              </strong>{' '}
                              ({formatPercent(row.mem_percent)})
                            </span>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                )
              })}
            </div>

            {/* Desktop table */}
            <div className="hidden md:block">
              <TableContainer contained={false}>
                <Table className="text-sm lg:text-[15px]">
                  <THead>
                    <TR className="border-b border-border bg-muted/30 hover:bg-muted/30 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      <TH scope="col" className="w-[1%] whitespace-nowrap px-6 py-3">
                        Project
                      </TH>
                      <TH scope="col" className="px-4 py-3">
                        Name
                      </TH>
                      <TH scope="col" className="whitespace-nowrap px-4 py-3">
                        Status
                      </TH>
                      <TH scope="col" className="w-28 whitespace-nowrap px-4 py-3 text-right">
                        <SortHeaderButton
                          label="CPU"
                          active={sortKey === 'cpu_percent'}
                          direction={sortDirection}
                          onClick={() => toggleSort('cpu_percent')}
                        />
                      </TH>
                      <TH scope="col" className="w-64 whitespace-nowrap px-6 py-3 text-right">
                        <SortHeaderButton
                          label="Memory"
                          active={sortKey === 'mem_percent'}
                          direction={sortDirection}
                          onClick={() => toggleSort('mem_percent')}
                        />
                      </TH>
                    </TR>
                  </THead>
                  <TBody>
                    {grouped.map((group) => {
                      const linkable = isLinkableProject(group.project)
                      return group.containers.map((row, index) => (
                        <TR key={`${group.project}-${row.name}`} className="hover:bg-accent-soft/45">
                          <TD className="whitespace-nowrap px-6 py-3.5 text-muted-foreground">
                            {index === 0 ? (
                              linkable ? (
                                <Link
                                  to={`/projects/${encodeURIComponent(group.project)}`}
                                  className="font-medium text-accent hover:underline"
                                >
                                  {group.project}
                                </Link>
                              ) : (
                                group.project
                              )
                            ) : (
                              ''
                            )}
                          </TD>
                          <TD className="px-4 py-3.5 font-mono text-sm font-medium">
                            {row.name}
                          </TD>
                          <TD className="whitespace-nowrap px-4 py-3.5">
                            <Badge tone="success" dot>
                              Running
                            </Badge>
                          </TD>
                          <TD className="whitespace-nowrap px-4 py-3.5 text-right font-mono tabular-nums">
                            {formatPercent(row.cpu_percent)}
                          </TD>
                          <TD className="whitespace-nowrap px-6 py-3.5 text-right font-mono tabular-nums">
                            {formatBytes(row.mem_used)}{' '}
                            <span className="text-muted-foreground">
                              / {formatBytes(row.mem_limit)} ({formatPercent(row.mem_percent)})
                            </span>
                          </TD>
                        </TR>
                      ))
                    })}
                  </TBody>
                </Table>
              </TableContainer>
            </div>
          </>
        )}
      </CardBody>
    </Card>
  )
}
