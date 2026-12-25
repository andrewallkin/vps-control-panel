import { describe, expect, it } from 'vitest'
import { parseUserAgent } from './userAgent'

describe('parseUserAgent', () => {
  it('parses iPhone Safari', () => {
    const res = parseUserAgent(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Mobile/15E148 Safari/604.1',
    )
    expect(res).toEqual({
      browser: 'Safari',
      os: 'iPhone',
      device: 'mobile',
      label: 'Safari · iPhone',
    })
  })

  it('parses macOS Chrome', () => {
    const res = parseUserAgent(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    )
    expect(res).toEqual({
      browser: 'Chrome',
      os: 'macOS',
      device: 'desktop',
      label: 'Chrome · macOS',
    })
  })

  it('parses Windows Edge and Linux Firefox', () => {
    expect(
      parseUserAgent(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0',
      ).label,
    ).toBe('Edge · Windows')

    expect(
      parseUserAgent(
        'Mozilla/5.0 (X11; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0',
      ).label,
    ).toBe('Firefox · Linux')
  })

  it('handles empty or null user agents gracefully', () => {
    expect(parseUserAgent(null).label).toBe('Unknown device')
    expect(parseUserAgent('').label).toBe('Unknown device')
  })
})
