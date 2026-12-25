import type { DeployRow, ProjectServiceTags, RegistryTagOption } from './projectDeployTypes'

export interface SharedCommitOption {
  key: string
  label: string
  pushedAt: string | null
  tagsByEnvVar: Record<string, string>
}

export interface DeployTagPill {
  service: string
  tag: string
  full: string
}

function normalizeTagOptions(tags: RegistryTagOption[] | string[]): RegistryTagOption[] {
  return tags.map((tag) =>
    typeof tag === 'string' ? { name: tag, sha: '', pushed_at: null } : tag,
  )
}

/**
 * Extracts a commit/release identifier for matching tags across multiple
 * services of the same project (e.g. `backend-a1b2c3d` & `frontend-a1b2c3d`,
 * or matching `sha` values from the registry).
 */
export function tagVersionKey(tag: RegistryTagOption, tagPrefix?: string): string | null {
  const name = tag.name.trim()
  if (tagPrefix) {
    const cleanedPrefix = tagPrefix.replace(/[-_]+$/, '')
    const re = new RegExp(`^${cleanedPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[-_](.+)$`, 'i')
    const match = name.match(re)
    if (match?.[1]) {
      return match[1]
    }
  }
  const shaMatch = name.match(/(?:^|[-_])([0-9a-f]{7,40})$/i)
  if (shaMatch?.[1]) {
    return shaMatch[1].toLowerCase()
  }
  if (tag.sha && tag.sha.trim().length > 0) {
    return tag.sha.trim()
  }
  return null
}

/**
 * Finds tag versions that exist across ALL image services of a multi-service
 * project so the user can deploy a single commit in sync with one click.
 */
export function findSharedCommits(services: ProjectServiceTags[]): SharedCommitOption[] {
  if (services.length < 2) {
    return []
  }

  const maps = services.map((svc) => {
    const byKey = new Map<string, RegistryTagOption>()
    for (const raw of normalizeTagOptions(svc.tags)) {
      const key = tagVersionKey(raw, svc.service)
      if (key && !byKey.has(key)) {
        byKey.set(key, raw)
      }
    }
    return { envVar: svc.image_env_var, byKey }
  })

  const first = maps[0]!
  const results: SharedCommitOption[] = []

  for (const [key, firstTag] of first.byKey.entries()) {
    const tagsByEnvVar: Record<string, string> = { [first.envVar]: firstTag.name }
    let matchedAll = true
    let latestPushedAt = firstTag.pushed_at ?? null

    for (let i = 1; i < maps.length; i += 1) {
      const found = maps[i]!.byKey.get(key)
      if (!found) {
        matchedAll = false
        break
      }
      tagsByEnvVar[maps[i]!.envVar] = found.name
      if (found.pushed_at && (!latestPushedAt || found.pushed_at > latestPushedAt)) {
        latestPushedAt = found.pushed_at
      }
    }

    if (matchedAll) {
      results.push({
        key,
        label: key.length > 12 && /^[0-9a-f]+$/i.test(key) ? key.slice(0, 10) : key,
        pushedAt: latestPushedAt,
        tagsByEnvVar,
      })
    }
  }

  return results
}

function shortServiceLabel(envVar: string): string {
  const stripped = envVar
    .replace(/^DOCKER_IMAGE_/i, '')
    .replace(/^IMAGE_/i, '')
    .replace(/_IMAGE$/i, '')
    .replace(/_TAG$/i, '')
  return stripped.toLowerCase() || envVar.toLowerCase()
}

function shortTagValue(service: string, tag: string): string {
  const re = new RegExp(`^${service.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[-_]`, 'i')
  const trimmed = tag.replace(re, '')
  if (/^[0-9a-f]{12,40}$/i.test(trimmed)) {
    return trimmed.slice(0, 8)
  }
  return trimmed
}

export function formatDeployTagPills(row: DeployRow): DeployTagPill[] {
  const entries = Object.entries(row.tags)
  if (entries.length > 0) {
    return entries.map(([envVar, value]) => {
      const service = shortServiceLabel(envVar)
      return {
        service,
        tag: shortTagValue(service, value),
        full: `${envVar}=${value}`,
      }
    })
  }
  if (row.commit) {
    return [
      {
        service: 'commit',
        tag: row.commit.slice(0, 10),
        full: row.commit,
      },
    ]
  }
  return []
}
