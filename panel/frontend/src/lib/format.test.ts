import { describe, expect, it } from 'vitest'
import {
  formatBytes,
  formatDateTime,
  formatDeployDuration,
  formatPercent,
  formatIsoRelative,
  formatRelativeTime,
  formatSecondsAgo,
  formatStartedAt,
  formatUptime,
} from './format'

describe('formatDateTime', () => {
  it('formats local date parts as day month year, HH:mm:ss', () => {
    const iso = new Date(2026, 9, 13, 15, 52, 2).toISOString()
    expect(formatDateTime(iso)).toBe('13 October 2026, 15:52:02')
  })

  it('returns the original string when not parseable', () => {
    expect(formatDateTime('not-a-date')).toBe('not-a-date')
  })
})

describe('formatStartedAt', () => {
  it('converts a UTC docker timestamp to SAST', () => {
    expect(formatStartedAt('2026-10-14 16:00:00 +0000 UTC')).toBe('14-10-2026 18:00:00 SAST')
  })

  it('keeps an already-SAST docker timestamp unchanged', () => {
    expect(formatStartedAt('2026-10-14 16:00:00 +0200 SAST')).toBe('14-10-2026 16:00:00 SAST')
  })

  it('returns the original string when not parseable', () => {
    expect(formatStartedAt('4 days ago')).toBe('4 days ago')
  })
})

describe('formatBytes', () => {
  it('formats zero and small values', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(512)).toBe('512 B')
  })

  it('formats binary steps', () => {
    expect(formatBytes(1024)).toBe('1 KiB')
    expect(formatBytes(1536)).toBe('1.5 KiB')
  })
})

describe('formatPercent', () => {
  it('formats with one decimal by default', () => {
    expect(formatPercent(42.456)).toBe('42.5%')
  })
})

describe('formatSecondsAgo', () => {
  it('returns never when not updated', () => {
    expect(formatSecondsAgo(0, 1000)).toBe('never')
  })

  it('computes elapsed seconds', () => {
    expect(formatSecondsAgo(1000, 5500)).toBe('4s ago')
  })
})

describe('formatUptime', () => {
  it('formats days hours minutes', () => {
    expect(formatUptime(90061)).toBe('1d 1h 1m')
  })

  it('formats sub-day uptime', () => {
    expect(formatUptime(3660)).toBe('1h 1m')
  })
})


describe('formatRelativeTime', () => {
  const now = Date.UTC(2026, 0, 15, 12, 0, 0)

  it('returns just now for sub-minute deltas', () => {
    const iso = new Date(now - 30_000).toISOString()
    expect(formatRelativeTime(iso, now)).toBe('just now')
  })

  it('returns minutes ago within an hour', () => {
    const iso = new Date(now - 5 * 60_000).toISOString()
    expect(formatRelativeTime(iso, now)).toBe('5m ago')
  })

  it('returns hours ago within two days', () => {
    const iso = new Date(now - 3 * 3_600_000).toISOString()
    expect(formatRelativeTime(iso, now)).toBe('3h ago')
  })

  it('falls back to absolute datetime for older timestamps', () => {
    const iso = new Date(now - 20 * 86_400_000).toISOString()
    expect(formatRelativeTime(iso, now)).toBe(formatDateTime(iso))
  })

  it('returns the original string when parsing fails', () => {
    expect(formatRelativeTime('not-a-date', now)).toBe('not-a-date')
  })

  it('treats offset-less timestamps as UTC', () => {
    // Backend timestamps without an offset are UTC; parsing them as browser
    // local time made a just-started deploy show as hours ago.
    const naive = '2026-01-15T11:55:00'
    expect(formatRelativeTime(naive, now)).toBe('5m ago')
  })

  it('returns just now for sub-minute future deltas', () => {
    const iso = new Date(now + 30_000).toISOString()
    expect(formatRelativeTime(iso, now)).toBe('just now')
  })

  it('returns in minutes for near-future timestamps', () => {
    const iso = new Date(now + 5 * 60_000).toISOString()
    expect(formatRelativeTime(iso, now)).toBe('in 5m')
  })

  it('returns in hours for future timestamps within two days', () => {
    const iso = new Date(now + 3 * 3_600_000).toISOString()
    expect(formatRelativeTime(iso, now)).toBe('in 3h')
  })

  it('returns in days for future timestamps within two weeks', () => {
    const iso = new Date(now + 10 * 86_400_000).toISOString()
    expect(formatRelativeTime(iso, now)).toBe('in 10d')
  })

  it('falls back to absolute datetime for far-future timestamps', () => {
    const iso = new Date(now + 57 * 86_400_000).toISOString()
    expect(formatRelativeTime(iso, now)).toBe(formatDateTime(iso))
  })
})

describe('formatIsoRelative', () => {
  const now = Date.UTC(2026, 0, 15, 12, 0, 0)

  it('formats future deltas like formatRelativeTime', () => {
    const iso = new Date(now + 57 * 86_400_000).toISOString()
    expect(formatIsoRelative(iso, now)).toBe(formatDateTime(iso))
    expect(formatIsoRelative(new Date(now + 5 * 60_000).toISOString(), now)).toBe(
      'in 5m',
    )
  })

  it('returns em dash when parsing fails', () => {
    expect(formatIsoRelative('not-a-date', now)).toBe('—')
  })

  it('treats offset-less timestamps as UTC', () => {
    const naive = '2026-01-15T11:55:00'
    expect(formatIsoRelative(naive, now)).toBe('5m ago')
    expect(formatIsoRelative(naive, now)).toBe(
      formatIsoRelative('2026-01-15T11:55:00Z', now),
    )
    expect(formatIsoRelative(`${naive}.123456`, now)).toBe(
      formatIsoRelative('2026-01-15T11:55:00.123456Z', now),
    )
  })
})

describe('formatDeployDuration', () => {
  const now = Date.UTC(2026, 0, 15, 12, 5, 0)

  it('treats offset-less timestamps as UTC', () => {
    expect(formatDeployDuration('2026-01-15T12:00:00', null, now)).toBe('5m')
    expect(
      formatDeployDuration('2026-01-15T12:00:00', '2026-01-15T12:04:30', now),
    ).toBe('4m 30s')
  })
})
