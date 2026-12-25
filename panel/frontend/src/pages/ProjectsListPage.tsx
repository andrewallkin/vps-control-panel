import { MagnifyingGlass, Plus, X } from '@phosphor-icons/react'
import { useQueries, useQuery } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { ProjectListRow } from '../components/projects/ProjectListRow'
import { buttonClasses, Card, EmptyState, Input, PageHeader, Spinner } from '../components/ui'
import {
  fetchProjectDeploys,
  fetchProjects,
  type ProjectSummary,
} from '../lib/projectsApi'

function listIncludesLastDeploy(project: ProjectSummary): boolean {
  return Object.prototype.hasOwnProperty.call(project, 'last_deploy')
}

type StatusFilter = 'all' | 'running' | 'attention'

export function ProjectsListPage() {
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')

  const projectsQuery = useQuery({
    queryKey: ['projects'],
    queryFn: fetchProjects,
    refetchIntervalInBackground: false,
  })

  const projects = projectsQuery.data ?? []
  const projectsMissingLastDeploy = projects.filter(
    (project) =>
      project.creation_state.status === 'ready' && !listIncludesLastDeploy(project),
  )
  const deployQueries = useQueries({
    queries: projectsMissingLastDeploy.map((project) => ({
      queryKey: ['projects', project.slug, 'deploys'],
      queryFn: () => fetchProjectDeploys(project.slug),
    })),
  })
  const projectsWithDeploys = projects.map((project) => {
    if (listIncludesLastDeploy(project)) {
      return project
    }
    const index = projectsMissingLastDeploy.findIndex((row) => row.slug === project.slug)
    const deployQuery = index >= 0 ? deployQueries[index] : undefined
    if (!deployQuery || deployQuery.isPending || deployQuery.isError || !deployQuery.data) {
      return project
    }
    const latest = deployQuery.data[0]
    return {
      ...project,
      last_deploy: latest
        ? {
            id: latest.id,
            status: latest.status,
            started_at: latest.started_at,
            finished_at: latest.finished_at,
          }
        : null,
    }
  })

  const filteredProjects = useMemo(() => {
    const q = search.trim().toLowerCase()
    return projectsWithDeploys.filter((project) => {
      if (statusFilter === 'running' && project.runtime_status !== 'running') {
        return false
      }
      if (
        statusFilter === 'attention' &&
        project.creation_state.status === 'ready' &&
        project.runtime_status === 'running'
      ) {
        return false
      }
      if (!q) return true
      return (
        project.display_name.toLowerCase().includes(q) ||
        project.slug.toLowerCase().includes(q) ||
        project.branch.toLowerCase().includes(q) ||
        (project.primary_url ?? '').toLowerCase().includes(q)
      )
    })
  }, [projectsWithDeploys, search, statusFilter])

  const attentionCount = useMemo(
    () =>
      projectsWithDeploys.filter(
        (p) => p.creation_state.status !== 'ready' || p.runtime_status !== 'running',
      ).length,
    [projectsWithDeploys],
  )
  const runningCount = projectsWithDeploys.length - attentionCount

  const [nowMs] = useState(() => Date.now())

  return (
    <div className="flex w-full flex-col gap-6">
      <PageHeader
        className="w-full"
        title="Projects"
        description="Deploy and manage application stacks on this server."
        actions={
          <Link to="/projects/new" className={buttonClasses()}>
            <Plus weight="regular" aria-hidden className="size-4" />
            New project
          </Link>
        }
      />

      {projectsQuery.isPending ? (
        <p className="inline-flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner />
          Loading projects…
        </p>
      ) : null}

      {projectsQuery.isError ? (
        <p className="text-sm text-destructive" role="alert">Could not load projects.</p>
      ) : null}

      {!projectsQuery.isPending && !projectsQuery.isError && projects.length === 0 ? (
        <Card>
          <EmptyState
            title="There are no projects yet."
            action={
              <Link
                to="/projects/new"
                className="text-sm font-medium underline-offset-2 hover:underline cursor-pointer text-accent"
              >
                Create your first project
              </Link>
            }
          />
        </Card>
      ) : null}

      {projects.length > 0 ? (
        <>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="relative w-full sm:max-w-xs">
              <MagnifyingGlass
                weight="regular"
                aria-hidden
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                type="search"
                aria-label="Filter projects"
                placeholder="Filter projects…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="h-9 pl-9 pr-8 text-sm"
              />
              {search ? (
                <button
                  type="button"
                  aria-label="Clear project filter"
                  onClick={() => setSearch('')}
                  className="absolute top-1/2 right-2.5 -translate-y-1/2 cursor-pointer text-muted-foreground hover:text-foreground"
                >
                  <X weight="regular" className="size-3.5" />
                </button>
              ) : null}
            </div>
            {attentionCount > 0 ? (
              <div className="inline-flex flex-wrap items-center gap-1 rounded-xl border border-border bg-card p-1">
                {(
                  [
                    { id: 'all', label: `All (${projectsWithDeploys.length})` },
                    { id: 'running', label: `Running (${runningCount})` },
                    { id: 'attention', label: `Attention (${attentionCount})` },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setStatusFilter(tab.id as StatusFilter)}
                    className={`cursor-pointer rounded-lg px-2.5 py-1 text-xs font-medium transition-colors ${
                      statusFilter === tab.id
                        ? 'bg-accent text-accent-foreground'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          {filteredProjects.length === 0 ? (
            <Card>
              <EmptyState
                title="No matching projects"
                description="Try clearing the search query or status filter."
              />
            </Card>
          ) : (
            <ul className="grid w-full gap-4 sm:grid-cols-1 lg:grid-cols-2">
              {filteredProjects.map((project) => (
                <li key={project.slug}>
                  <ProjectListRow project={project} nowMs={nowMs} />
                </li>
              ))}
            </ul>
          )}
        </>
      ) : null}
    </div>
  )
}
