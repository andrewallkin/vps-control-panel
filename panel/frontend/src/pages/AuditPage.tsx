import { CheckCircle, FunnelSimple, MagnifyingGlass, XCircle } from '@phosphor-icons/react'
import { useInfiniteQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState } from 'react'
import { TableSkeletonRows } from '../components/dashboard/TableSkeletonRows'
import {
  Badge,
  Button,
  EmptyState,
  Input,
  type InputProps,
  PageHeader,
  Select,
  Spinner,
  Table,
  TableContainer,
  TBody,
  TD,
  TH,
  THead,
  TR,
} from '../components/ui'
import { cn } from '../lib/cn'
import { useTickingNow } from '../hooks/useTickingNow'
import { fetchAudit, type AuditEntry } from '../lib/auditApi'
import { formatDateTime, formatRelativeTime } from '../lib/format'

const AUDIT_SOURCE_LABELS: Record<string, string> = {
  panel: 'Panel',
  agent: 'Agent',
}

function auditSourceLabel(source: string): string {
  return AUDIT_SOURCE_LABELS[source.toLowerCase()] ?? source
}

function AuditDateTimeFilterInput({
  className,
  value,
  onFocus,
  onBlur,
  ...props
}: InputProps) {
  const [focused, setFocused] = useState(false)
  const showEmptyOverlay = value === '' && !focused

  return (
    <div className="relative">
      <Input
        type="datetime-local"
        value={value}
        onFocus={(event) => {
          setFocused(true)
          onFocus?.(event)
        }}
        onBlur={(event) => {
          setFocused(false)
          onBlur?.(event)
        }}
        className={cn(showEmptyOverlay && 'text-transparent', className)}
        {...props}
      />
      {showEmptyOverlay ? (
        <span
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-base text-muted-foreground"
        >
          Any time
        </span>
      ) : null}
    </div>
  )
}

function AuditResultBadge({ ok }: { ok: boolean }) {
  if (ok) {
    return (
      <Badge tone="success" dot>
        <CheckCircle weight="regular" aria-hidden className="size-4 shrink-0" />
        Success
      </Badge>
    )
  }
  return (
    <Badge tone="danger" dot>
      <XCircle weight="regular" aria-hidden className="size-4 shrink-0" />
      Failed
    </Badge>
  )
}

function AuditRow({ entry, nowMs }: { entry: AuditEntry; nowMs: number }) {
  return (
    <TR className="flex flex-col gap-2 px-4 py-3.5 md:table-row md:p-0">
      <TD className="flex items-center justify-between gap-2 p-0 font-mono text-xs text-muted-foreground md:table-cell md:whitespace-nowrap md:px-4 md:py-3 md:text-sm">
        <span aria-hidden="true" className="font-sans md:hidden">Time</span>
        <time dateTime={entry.time} title={formatDateTime(entry.time)}>
          {formatRelativeTime(entry.time, nowMs)}
        </time>
      </TD>
      <TD className="flex items-center justify-between gap-2 p-0 text-sm md:table-cell md:px-4 md:py-3">
        <span aria-hidden="true" className="text-xs text-muted-foreground md:hidden">Source</span>
        <span>{auditSourceLabel(entry.source)}</span>
      </TD>
      <TD className="flex items-center justify-between gap-2 p-0 font-mono text-sm md:table-cell md:px-4 md:py-3">
        <span aria-hidden="true" className="font-sans text-xs text-muted-foreground md:hidden">Operation</span>
        <span className="truncate font-semibold md:font-normal">{entry.operation}</span>
      </TD>
      <TD className="p-0 md:table-cell md:px-4 md:py-3">
        <details>
          <summary className="cursor-pointer text-sm text-muted-foreground">Params</summary>
          <pre className="mt-2 max-h-40 overflow-auto rounded-lg border border-border bg-zinc-950 p-3 font-mono text-xs leading-relaxed text-zinc-200 sm:text-sm">
            {JSON.stringify(entry.params, null, 2)}
          </pre>
        </details>
      </TD>
      <TD className="flex items-center justify-between gap-2 p-0 md:table-cell md:px-4 md:py-3">
        <span aria-hidden="true" className="text-xs text-muted-foreground md:hidden">Result</span>
        <AuditResultBadge ok={entry.ok} />
      </TD>
      <TD className="flex items-center justify-between gap-2 p-0 font-mono text-sm tabular-nums md:table-cell md:whitespace-nowrap md:px-4 md:py-3 md:text-right">
        <span aria-hidden="true" className="font-sans text-xs text-muted-foreground md:hidden">Duration</span>
        <span>{entry.duration_ms} ms</span>
      </TD>
    </TR>
  )
}

export function AuditPage() {
  const nowMs = useTickingNow(30_000)
  const [operationInput, setOperationInput] = useState('')
  const [operationFilter, setOperationFilter] = useState('')
  const [okFilter, setOkFilter] = useState<'all' | 'ok' | 'failed'>('all')
  const [sinceFilter, setSinceFilter] = useState('')
  const [untilFilter, setUntilFilter] = useState('')
  const loadMoreRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const timer = window.setTimeout(() => setOperationFilter(operationInput.trim()), 300)
    return () => window.clearTimeout(timer)
  }, [operationInput])

  const okParam = okFilter === 'all' ? undefined : okFilter === 'ok'
  const rangeInvalid =
    sinceFilter !== '' && untilFilter !== '' && new Date(sinceFilter) > new Date(untilFilter)
  const filtersActive =
    operationInput !== '' || okFilter !== 'all' || sinceFilter !== '' || untilFilter !== ''

  const clearFilters = () => {
    setOperationInput('')
    setOperationFilter('')
    setOkFilter('all')
    setSinceFilter('')
    setUntilFilter('')
  }

  const auditQuery = useInfiniteQuery({
    queryKey: ['audit', operationFilter, okFilter, sinceFilter, untilFilter],
    queryFn: ({ pageParam }) =>
      fetchAudit({
        limit: 50,
        cursor: pageParam,
        operation: operationFilter || undefined,
        ok: okParam,
        since: sinceFilter ? new Date(sinceFilter).toISOString() : undefined,
        until: untilFilter ? new Date(untilFilter).toISOString() : undefined,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.next_cursor ?? undefined,
    refetchIntervalInBackground: false,
    enabled: !rangeInvalid,
  })

  const entries = useMemo(
    () => auditQuery.data?.pages.flatMap((page) => page.entries) ?? [],
    [auditQuery.data],
  )

  useEffect(() => {
    const node = loadMoreRef.current
    if (!node || !auditQuery.hasNextPage || auditQuery.isFetchingNextPage) {
      return
    }
    const observer = new IntersectionObserver(
      (records) => {
        if (records[0]?.isIntersecting) {
          void auditQuery.fetchNextPage()
        }
      },
      { rootMargin: '120px' },
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [auditQuery])

  return (
    <div className="flex w-full flex-col gap-6">
      <PageHeader title="Audit" description="Merged panel and agent operation history." />

      <section className="space-y-3" aria-labelledby="audit-filters-heading">
        <nav className="flex items-center justify-between gap-3">
          <div>
            <h2 id="audit-filters-heading" className="text-xl font-semibold">
              Filters
            </h2>
            <p className="mt-0.5 text-sm text-muted-foreground">
              Narrow events by operation, result, or time range.
            </p>
          </div>
          {filtersActive ? (
            <Button variant="ghost" size="sm" className="h-auto px-0" onClick={clearFilters}>
              Clear
            </Button>
          ) : null}
        </nav>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-[minmax(0,1.6fr)_minmax(9rem,0.7fr)_minmax(0,1fr)_minmax(0,1fr)] xl:items-end">
          <div className="min-w-0 space-y-1 sm:col-span-2 xl:col-span-1">
            <label htmlFor="audit-filter-operation" className="block text-sm font-medium">
              Operation
            </label>
            <div className="relative">
              <MagnifyingGlass
                weight="regular"
                aria-hidden
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                id="audit-filter-operation"
                type="search"
                value={operationInput}
                placeholder="Exact operation name"
                className="pl-9 font-mono"
                onChange={(event) => setOperationInput(event.target.value)}
              />
            </div>
          </div>
          <div className="min-w-0 space-y-1">
            <label htmlFor="audit-filter-ok" className="block text-sm font-medium">
              Result
            </label>
            <Select
              id="audit-filter-ok"
              value={okFilter}
              onChange={(event) =>
                setOkFilter(event.target.value as 'all' | 'ok' | 'failed')
              }
            >
              <option value="all">All</option>
              <option value="ok">Success</option>
              <option value="failed">Failed</option>
            </Select>
          </div>
          <div className="min-w-0 space-y-1">
            <label htmlFor="audit-filter-since" className="block text-sm font-medium">
              Since
            </label>
            <AuditDateTimeFilterInput
              id="audit-filter-since"
              value={sinceFilter}
              onChange={(event) => setSinceFilter(event.target.value)}
            />
          </div>
          <div className="min-w-0 space-y-1">
            <label htmlFor="audit-filter-until" className="block text-sm font-medium">
              Until
            </label>
            <AuditDateTimeFilterInput
              id="audit-filter-until"
              value={untilFilter}
              aria-invalid={rangeInvalid}
              invalid={rangeInvalid}
              onChange={(event) => setUntilFilter(event.target.value)}
            />
          </div>
        </div>
        {rangeInvalid ? (
          <p className="text-sm text-destructive" role="alert">
            Since must be earlier than until.
          </p>
        ) : null}
      </section>

      {auditQuery.isError ? (
        <p className="text-sm text-destructive" role="alert">
          Could not load audit log.
        </p>
      ) : (
        <section className="space-y-3" aria-labelledby="audit-log-heading">
          <h2 id="audit-log-heading" className="text-xl font-semibold">
            Events
          </h2>
          <TableContainer>
            <Table className="block md:table">
              <THead className="hidden md:table-header-group">
                <TR className="border-b border-border bg-muted/40 hover:bg-muted/40">
                  <TH scope="col" className="font-medium normal-case tracking-normal">Time</TH>
                  <TH scope="col" className="font-medium normal-case tracking-normal">Source</TH>
                  <TH scope="col" className="font-medium normal-case tracking-normal">Operation</TH>
                  <TH scope="col" className="font-medium normal-case tracking-normal">Params</TH>
                  <TH scope="col" className="font-medium normal-case tracking-normal">Result</TH>
                  <TH scope="col" className="text-right font-medium normal-case tracking-normal">
                    Duration
                  </TH>
                </TR>
              </THead>
              <TBody className="block divide-y divide-border md:table-row-group">
                {auditQuery.isPending ? (
                  <TableSkeletonRows columns={6} rows={6} />
                ) : entries.length === 0 ? (
                  <TR className="block hover:bg-transparent md:table-row">
                    <TD colSpan={6} className="block md:table-cell">
                      <EmptyState
                        icon={<FunnelSimple weight="regular" className="size-8" aria-hidden />}
                        title="No audit entries match these filters."
                      />
                    </TD>
                  </TR>
                ) : (
                  entries.map((entry, index) => (
                    <AuditRow key={`${entry.time}-${entry.operation}-${index}`} entry={entry} nowMs={nowMs} />
                  ))
                )}
              </TBody>
            </Table>
          </TableContainer>
          <div ref={loadMoreRef} className="h-4" aria-hidden />
          {auditQuery.isFetchingNextPage ? (
            <p className="inline-flex items-center gap-2 text-sm text-muted-foreground">
              <Spinner />
              Loading more…
            </p>
          ) : null}
        </section>
      )}
    </div>
  )
}
