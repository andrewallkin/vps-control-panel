import { ArrowSquareOut } from '@phosphor-icons/react'
import { Link } from 'react-router-dom'
import { StatusBadge } from '../StatusBadge'
import { Badge, buttonClasses, Card } from '../ui'
import { deployStatusLabel, deployStatusTone } from '../../lib/deployStatus'
import { formatIsoRelative } from '../../lib/format'
import {
  projectCreationStatusLabel,
  type ProjectSummary,
} from '../../lib/projectsApi'
import {
  runtimeStatusLabel,
  runtimeStatusTone,
} from '../../lib/projectRuntime'

function creationStatusVariant(
  status: string,
): 'healthy' | 'warning' | 'critical' {
  if (status === 'ready') {
    return 'healthy'
  }
  if (status === 'failed') {
    return 'critical'
  }
  return 'warning'
}

function projectHref(project: ProjectSummary): string {
  const status = project.creation_state.status
  if (
    status === 'failed' ||
    status === 'awaiting_deploy_key' ||
    status === 'awaiting_ports' ||
    status === 'running'
  ) {
    return `/projects/new?slug=${encodeURIComponent(project.slug)}`
  }
  return `/projects/${encodeURIComponent(project.slug)}`
}

function lastDeployLine(
  lastDeploy: NonNullable<ProjectSummary['last_deploy']>,
  nowMs: number,
) {
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground sm:text-sm">
      <Badge tone={deployStatusTone(lastDeploy.status)}>
        {deployStatusLabel(lastDeploy.status)}
      </Badge>
      <time dateTime={lastDeploy.started_at} title={lastDeploy.started_at} className="whitespace-nowrap">
        {formatIsoRelative(lastDeploy.started_at, nowMs)}
      </time>
    </div>
  )
}

export function ProjectListRow({
  project,
  nowMs,
}: {
  project: ProjectSummary
  nowMs: number
}) {
  const creationStatus = project.creation_state.status
  const ready = creationStatus === 'ready'
  const href = projectHref(project)
  const lastDeploy = project.last_deploy

  return (
    <Card className="group flex h-full flex-col justify-between rounded-2xl p-4 transition-shadow hover:shadow-md sm:p-6">
      <div>
        <div className="flex items-start justify-between gap-3">
          <Link
            to={href}
            className="min-w-0 truncate text-lg font-semibold text-foreground underline-offset-2 hover:underline sm:text-xl"
          >
            {project.display_name}
          </Link>
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
            {ready && project.runtime_status ? (
              <Badge tone={runtimeStatusTone(project.runtime_status)} dot>
                {runtimeStatusLabel(project.runtime_status)}
              </Badge>
            ) : null}
            {!ready ? (
              <StatusBadge
                variant={creationStatusVariant(creationStatus)}
                label={projectCreationStatusLabel(creationStatus)}
              />
            ) : null}
          </div>
        </div>

        <p className="mt-1 truncate font-mono text-xs text-muted-foreground sm:text-sm">
          {project.slug} · {project.branch}
        </p>

        {project.primary_url ? (
          <a
            href={project.primary_url}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-2 inline-flex max-w-full items-center gap-1.5 text-sm font-medium text-accent hover:underline"
          >
            <ArrowSquareOut weight="regular" aria-hidden className="size-3.5 shrink-0" />
            <span className="truncate">{project.primary_url}</span>
          </a>
        ) : null}
      </div>

      {!ready && lastDeploy ? (
        <div className="mt-3 border-t border-border pt-3">{lastDeployLine(lastDeploy, nowMs)}</div>
      ) : null}

      {ready ? (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
          <div className="min-w-0">
            {lastDeploy ? (
              lastDeployLine(lastDeploy, nowMs)
            ) : project.last_deploy === null ? (
              <p className="text-xs text-muted-foreground sm:text-sm">No deploys yet</p>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Link
              to={`/projects/${encodeURIComponent(project.slug)}#logs`}
              className={buttonClasses({ variant: 'ghost', size: 'sm' })}
            >
              Logs
            </Link>
            <Link
              to={`/projects/${encodeURIComponent(project.slug)}#deploy`}
              className={`${buttonClasses({ variant: 'secondary', size: 'sm' })} shrink-0`}
            >
              Deploy
            </Link>
          </div>
        </div>
      ) : null}
    </Card>
  )
}
