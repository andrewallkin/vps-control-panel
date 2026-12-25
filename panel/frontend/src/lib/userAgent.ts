export interface ParsedUserAgent {
  browser: string
  os: string
  device: 'mobile' | 'tablet' | 'desktop'
  label: string
}

export function parseUserAgent(ua: string | null | undefined): ParsedUserAgent {
  const raw = (ua ?? '').trim()
  if (!raw) {
    return { browser: 'Unknown browser', os: 'Unknown OS', device: 'desktop', label: 'Unknown device' }
  }

  let device: 'mobile' | 'tablet' | 'desktop' = 'desktop'
  let os = 'Unknown OS'

  if (/iPhone/i.test(raw)) {
    os = 'iPhone'
    device = 'mobile'
  } else if (/iPad/i.test(raw)) {
    os = 'iPad'
    device = 'tablet'
  } else if (/Android/i.test(raw)) {
    os = /Mobile/i.test(raw) ? 'Android' : 'Android tablet'
    device = /Mobile/i.test(raw) ? 'mobile' : 'tablet'
  } else if (/Macintosh|Mac OS X/i.test(raw)) {
    os = 'macOS'
  } else if (/Windows NT/i.test(raw)) {
    os = 'Windows'
  } else if (/CrOS/i.test(raw)) {
    os = 'ChromeOS'
  } else if (/Linux/i.test(raw)) {
    os = 'Linux'
  }

  let browser = 'Browser'
  if (/curl\//i.test(raw)) {
    browser = 'curl'
  } else if (/python-httpx|python-requests|urllib/i.test(raw)) {
    browser = 'Python client'
  } else if (/EdgA?|EdgiOS/i.test(raw)) {
    browser = 'Edge'
  } else if (/OPR\/|Opera/i.test(raw)) {
    browser = 'Opera'
  } else if (/Firefox\/|FxiOS/i.test(raw)) {
    browser = 'Firefox'
  } else if (/CriOS|Chrome\//i.test(raw)) {
    browser = 'Chrome'
  } else if (/Safari\//i.test(raw)) {
    browser = 'Safari'
  }

  const label = os !== 'Unknown OS' ? `${browser} · ${os}` : browser
  return { browser, os, device, label }
}
