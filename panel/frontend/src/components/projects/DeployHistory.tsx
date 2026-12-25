import { CaretDown, CaretUp } from '@phosphor-icons/react'
import { Fragment, useState } from 'react'
import { Badge, Button, Card, Table, TableContainer, TBody, TD, TH, THead, TR } from '../ui'
import { deployStatusLabel, deployStatusTone } from '../../lib/deployStatus'
import { formatDeployTagPills } from '../../lib/deployTags'
import { formatDateTime, formatDeployDuration, formatIsoRelative } from '../../lib/format'
import type { DeployRow } from '../../lib/projectDeployTypes'

export interface DeployHistoryProps {
  deploys: DeployRow[]
  isPending: boolean
  redeployPending: boolean
  onRedeploy: (deployId: number) => void
}

export function DeployHistory({
  deploys,
  isPending,
  redeployPending,
  onRedeploy,
}: DeployHistoryProps) {
  const [open, setOpen] = useState(true)
  const [expandedId, setExpandedId] = useState<number | null>(null)
  const [nowMs] = useState(() => Date.now())

  return (
    <section className="space-y-3">
      <button
        type="button"
        className="inline-flex cursor-pointer items-center gap-2 text-xl font-semibold tracking-tight text-foreground"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        Deploy history
        <span className="text-sm font-normal text-muted-foreground">({deploys.length})</span>
        {open ? (
          <CaretUp weight="regular" aria-hidden className="size-4" />
        ) : (
          <CaretDown weight="regular" aria-hidden className="size-4" />
        )}
      </button>

      {open ? (
        <Card className="overflow-hidden p-0">
          {!isPending && deploys.length === 0 ? (
            <p className="px-4 py-4 text-sm text-muted-foreground">No deploys yet.</p>
          ) : null}
          {deploys.length > 0 ? (
            <TableContainer className="border-0 rounded-none">
              <Table className="block md:table">
                <THead className="hidden border-b border-border bg-muted/40 md:table-header-group">
                  <TR className="hover:bg-transparent">
                    <TH scope="col" className="normal-case tracking-normal">Deploy</TH>
                    <TH scope="col" className="normal-case tracking-normal">Status</TH>
                    <TH scope="col" className="normal-case tracking-normal">Started</TH>
                    <TH scope="col" className="normal-case tracking-normal">Duration</TH>
                    <TH scope="col" className="normal-case tracking-normal">Tags / commit</TH>
                    <TH scope="col" className="text-right normal-case tracking-normal">Actions</TH>
                  </TR>
                </THead>
                <TBody className="block divide-y divide-border md:table-row-group">
                  {deploys.map((row) => {
                    const expanded = expandedId === row.id
                    const logId = `deploy-log-${row.id}`
                    const pills = formatDeployTagPills(row)
                    return (
                      <Fragment key={row.id}>
                        <TR className="flex flex-col gap-2 px-4 py-3 md:table-row md:p-0">
                          <TD className="flex items-center justify-between gap-2 p-0 font-mono md:table-cell md:px-4 md:py-3">
                            <span className="text-xs text-muted-foreground md:hidden">Deploy</span>
                            <span className="font-semibold md:font-normal">#{row.id}</span>
                          </TD>
                          <TD className="flex items-center justify-between gap-2 p-0 md:table-cell md:px-4 md:py-3">
                            <span className="text-xs text-muted-foreground md:hidden">Status</span>
                            <Badge tone={deployStatusTone(row.status)}>
                              {deployStatusLabel(row.status)}
                            </Badge>
                          </TD>
                          <TD className="flex items-center justify-between gap-2 p-0 md:table-cell md:px-4 md:py-3">
                            <span className="text-xs text-muted-foreground md:hidden">Started</span>
                            <time
                              dateTime={row.started_at}
                              title={formatDateTime(row.started_at)}
                              className="whitespace-nowrap text-muted-foreground"
                            >
                              {formatIsoRelative(row.started_at, nowMs)}
                            </time>
                          </TD>
                          <TD className="flex items-center justify-between gap-2 p-0 text-muted-foreground md:table-cell md:px-4 md:py-3">
                            <span className="text-xs md:hidden">Duration</span>
                            <span className="whitespace-nowrap font-mono text-xs md:text-sm">
                              {formatDeployDuration(row.started_at, row.finished_at, nowMs)}
                            </span>
                          </TD>
                          <TD className="flex flex-col gap-1 p-0 md:table-cell md:max-w-xs md:px-4 md:py-3">
                            <span className="text-xs text-muted-foreground md:hidden">Tags / commit</span>
                            {pills.length > 0 ? (
                              <div className="flex flex-wrap gap-1">
                                {pills.map((pill) => (
                                  <span
                                    key={pill.full}
                                    title={pill.full}
                                    className="inline-flex max-w-full items-center gap-1 rounded-md border border-border bg-muted px-1.5 py-0.5 font-mono text-xs"
                                  >
                                    <span className="text-muted-foreground">{pill.service}</span>
                                    <span className="truncate text-foreground">{pill.tag}</span>
                                  </span>
                                ))}
                              </div>
                            ) : (
                              <span className="font-mono text-sm text-muted-foreground">—</span>
                            )}
                          </TD>
                          <TD className="flex items-center justify-end gap-2 p-0 pt-1 md:table-cell md:px-4 md:py-3 md:text-right">
                            <div className="inline-flex flex-wrap justify-end gap-2">
                              {row.log ? (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  aria-expanded={expanded}
                                  aria-controls={logId}
                                  onClick={() => setExpandedId(expanded ? null : row.id)}
                                >
                                  {expanded ? 'Hide log' : 'Log'}
                                </Button>
                              ) : null}
                              {row.status === 'succeeded' ? (
                                <Button
                                  type="button"
                                  variant="secondary"
                                  size="sm"
                                  disabled={redeployPending}
                                  onClick={() => onRedeploy(row.id)}
                                >
                                  Redeploy
                                </Button>
                              ) : null}
                            </div>
                          </TD>
                        </TR>
                        {expanded && row.log ? (
                          <TR key={`${row.id}-log`} className="block md:table-row">
                            <TD colSpan={6} className="block bg-muted/20 p-3 md:table-cell">
                              <pre
                                id={logId}
                                aria-label={`Deploy log #${row.id}`}
                                className="max-h-64 overflow-auto rounded-xl border border-border bg-zinc-950 p-4 font-mono text-xs leading-relaxed text-zinc-200 sm:text-sm"
                              >
                                {row.log}
                              </pre>
                            </TD>
                          </TR>
                        ) : null}
                      </Fragment>
                    )
                  })}
                </TBody>
              </Table>
            </TableContainer>
          ) : null}
        </Card>
      ) : null}
    </section>
  )
}
