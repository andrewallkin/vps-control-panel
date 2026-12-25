import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ThemeProvider, useTheme } from './theme'

function ThemeHarness() {
  const { mode, resolved, setMode, cycleMode } = useTheme()
  return (
    <div>
      <span data-testid="mode">{mode}</span>
      <span data-testid="resolved">{resolved}</span>
      <button type="button" onClick={() => setMode('dark')}>
        Set dark
      </button>
      <button type="button" onClick={() => setMode('light')}>
        Set light
      </button>
      <button type="button" onClick={cycleMode}>
        Cycle
      </button>
    </div>
  )
}

function createMemoryStorage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() {
      return map.size
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => [...map.keys()][index] ?? null,
    removeItem: (key: string) => {
      map.delete(key)
    },
    setItem: (key: string, value: string) => {
      map.set(key, String(value))
    },
  }
}

describe('ThemeProvider', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', createMemoryStorage())
    delete document.documentElement.dataset.theme
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('applies selected theme to document root and persists mode', async () => {
    const user = userEvent.setup()
    render(
      <ThemeProvider>
        <ThemeHarness />
      </ThemeProvider>,
    )

    await user.click(screen.getByRole('button', { name: 'Set dark' }))
    expect(screen.getByTestId('mode')).toHaveTextContent('dark')
    expect(screen.getByTestId('resolved')).toHaveTextContent('dark')
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(localStorage.getItem('vpscp-theme')).toBe('dark')

    await user.click(screen.getByRole('button', { name: 'Set light' }))
    expect(screen.getByTestId('mode')).toHaveTextContent('light')
    expect(screen.getByTestId('resolved')).toHaveTextContent('light')
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(localStorage.getItem('vpscp-theme')).toBe('light')
  })

  it('cycles through system -> light -> dark -> system', async () => {
    const user = userEvent.setup()
    render(
      <ThemeProvider>
        <ThemeHarness />
      </ThemeProvider>,
    )

    expect(screen.getByTestId('mode')).toHaveTextContent('system')
    await user.click(screen.getByRole('button', { name: 'Cycle' }))
    expect(screen.getByTestId('mode')).toHaveTextContent('light')
    await user.click(screen.getByRole('button', { name: 'Cycle' }))
    expect(screen.getByTestId('mode')).toHaveTextContent('dark')
    await user.click(screen.getByRole('button', { name: 'Cycle' }))
    expect(screen.getByTestId('mode')).toHaveTextContent('system')
  })
})
