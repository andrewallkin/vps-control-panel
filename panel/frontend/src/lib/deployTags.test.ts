import { describe, expect, it } from 'vitest'
import { findSharedCommits, formatDeployTagPills, tagVersionKey } from './deployTags'
import type { DeployRow, ProjectServiceTags } from './projectDeployTypes'

describe('deployTags', () => {
  it('extracts shared commit keys from service-prefixed tags', () => {
    expect(
      tagVersionKey(
        { name: 'backend-main-0f3933b95899', sha: '0f3933b95899', pushed_at: null },
        'backend',
      ),
    ).toBe('main-0f3933b95899')
    expect(
      tagVersionKey(
        { name: 'frontend-main-0f3933b95899', sha: '0f3933b95899', pushed_at: null },
        'frontend',
      ),
    ).toBe('main-0f3933b95899')
  })

  it('finds commits present across all multi-service images', () => {
    const services: ProjectServiceTags[] = [
      {
        service: 'backend',
        image_env_var: 'DOCKER_IMAGE_BACKEND',
        tags: [
          { name: 'backend-main-aaaa111', sha: 'aaaa111', pushed_at: '2026-12-01T10:00:00Z' },
          { name: 'backend-main-bbbb222', sha: 'bbbb222', pushed_at: '2026-11-30T10:00:00Z' },
        ],
      },
      {
        service: 'frontend',
        image_env_var: 'DOCKER_IMAGE_FRONTEND',
        tags: [
          { name: 'frontend-main-bbbb222', sha: 'bbbb222', pushed_at: '2026-11-30T10:01:00Z' },
          { name: 'frontend-main-cccc333', sha: 'cccc333', pushed_at: '2026-11-29T10:00:00Z' },
        ],
      },
    ]

    const shared = findSharedCommits(services)
    expect(shared).toHaveLength(1)
    expect(shared[0]).toEqual({
      key: 'main-bbbb222',
      label: 'main-bbbb222',
      pushedAt: '2026-11-30T10:01:00Z',
      tagsByEnvVar: {
        DOCKER_IMAGE_BACKEND: 'backend-main-bbbb222',
        DOCKER_IMAGE_FRONTEND: 'frontend-main-bbbb222',
      },
    })
  })

  it('formats deploy rows into compact readable pills', () => {
    const row: DeployRow = {
      id: 12,
      status: 'succeeded',
      trigger: 'deploy',
      tags: {
        DOCKER_IMAGE_BACKEND: 'backend-main-0f3933b95899',
        DOCKER_IMAGE_FRONTEND: 'frontend-main-0f3933b95899',
      },
      commit: null,
      started_at: '2026-12-01T10:00:00Z',
      finished_at: '2026-12-01T10:01:00Z',
      log: '',
      job_id: null,
    }
    expect(formatDeployTagPills(row)).toEqual([
      {
        service: 'backend',
        tag: 'main-0f3933b95899',
        full: 'DOCKER_IMAGE_BACKEND=backend-main-0f3933b95899',
      },
      {
        service: 'frontend',
        tag: 'main-0f3933b95899',
        full: 'DOCKER_IMAGE_FRONTEND=frontend-main-0f3933b95899',
      },
    ])
  })
})
