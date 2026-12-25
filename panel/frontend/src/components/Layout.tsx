import {
  CloudArrowUp,
  Database,
  Desktop,
  DotsThreeOutline,
  Funnel,
  Gauge,
  Gear,
  Globe,
  List,
  Moon,
  Scroll,
  Shield,
  SignOut,
  Stack,
  Sun,
  X,
} from '@phosphor-icons/react'
import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { logoutRequest } from '../lib/api'
import { cn } from '../lib/cn'
import { useTheme, type ThemeMode } from '../lib/theme'
import {
  CommandPalette,
  CommandPaletteSearchButton,
  useCommandPaletteHotkeys,
} from './CommandPalette'
import { ProductLogo } from './ui'

const MORE_ROUTES = ['/domains', '/rules', '/firewall', '/audit', '/settings']

const THEME_LABELS: Record<ThemeMode, string> = {
  system: 'System',
  light: 'Light',
  dark: 'Dark',
}

function ThemeModeIcon({ mode, className }: { mode: ThemeMode; className?: string }) {
  if (mode === 'dark') {
    return <Moon weight="regular" aria-hidden className={className} />
  }
  if (mode === 'light') {
    return <Sun weight="regular" aria-hidden className={className} />
  }
  return <Desktop weight="regular" aria-hidden className={className} />
}

export function Layout() {
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [signingOut, setSigningOut] = useState(false)
  const drawerTitleId = useId()
  const menuButtonRef = useRef<HTMLButtonElement>(null)
  const drawerPanelRef = useRef<HTMLDivElement>(null)
  const mainRef = useRef<HTMLElement>(null)
  const location = useLocation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { mode, setMode, cycleMode } = useTheme()
  const openPalette = useCallback(() => setPaletteOpen(true), [])

  useCommandPaletteHotkeys(openPalette)

  useEffect(() => {
    const el = mainRef.current
    if (!el) return
    if (typeof el.scrollTo === 'function') {
      el.scrollTo({ top: 0 })
    } else {
      el.scrollTop = 0
    }
  }, [location.pathname])

  useEffect(() => {
    if (!drawerOpen) {
      return
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setDrawerOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [drawerOpen])

  useEffect(() => {
    if (!drawerOpen) {
      return
    }
    const id = window.requestAnimationFrame(() => {
      const panel = drawerPanelRef.current
      if (!panel) {
        return
      }
      const focusable = panel.querySelector<HTMLElement>(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
      )
      focusable?.focus()
    })
    return () => window.cancelAnimationFrame(id)
  }, [drawerOpen])

  const closeDrawer = () => {
    setDrawerOpen(false)
    window.requestAnimationFrame(() => {
      menuButtonRef.current?.focus()
    })
  }

  const handleSignOut = async () => {
    if (signingOut) {
      return
    }
    setSigningOut(true)
    setDrawerOpen(false)
    try {
      await logoutRequest()
    } finally {
      queryClient.clear()
      navigate('/login', { replace: true })
      setSigningOut(false)
    }
  }

  const moreActive = MORE_ROUTES.some((prefix) => location.pathname.startsWith(prefix))

  const desktopNavLinkClass = ({ isActive }: { isActive: boolean }) =>
    cn(
      'rounded-lg px-2.5 py-1.5 text-sm transition-colors duration-150 cursor-pointer xl:px-3 xl:py-2 xl:text-[15px]',
      isActive
        ? 'bg-accent-soft font-semibold text-accent'
        : 'font-medium text-muted-foreground hover:bg-muted/70 hover:text-foreground',
    )

  const drawerNavLinkClass = ({ isActive }: { isActive: boolean }) =>
    cn(
      'flex min-h-11 items-center gap-3 rounded-xl px-3 py-2 text-[15px] font-medium transition-colors duration-150 cursor-pointer',
      isActive
        ? 'bg-accent-soft font-semibold text-accent'
        : 'text-muted-foreground hover:bg-muted/70 hover:text-foreground',
    )

  const bottomNavLinkClass = ({ isActive }: { isActive: boolean }) =>
    cn(
      'flex min-h-12 flex-1 flex-col items-center justify-center gap-0.5 rounded-lg px-1 py-1.5 text-[11px] font-medium transition-colors duration-150 cursor-pointer',
      isActive ? 'text-accent font-semibold' : 'text-muted-foreground hover:text-foreground',
    )

  const drawerGroups = [
    {
      heading: 'Overview',
      items: [
        { to: '/', end: true, label: 'Dashboard', icon: Gauge },
        { to: '/projects', label: 'Projects', icon: Stack },
      ],
    },
    {
      heading: 'Networking & Security',
      items: [
        { to: '/domains', label: 'Domains', icon: Globe },
        { to: '/rules', label: 'Rules', icon: Funnel },
        { to: '/firewall', label: 'Firewall', icon: Shield },
      ],
    },
    {
      heading: 'Data & System',
      items: [
        { to: '/backups', label: 'Backups', icon: CloudArrowUp },
        { to: '/database', label: 'Database', icon: Database },
        { to: '/audit', label: 'Audit', icon: Scroll },
        { to: '/settings', label: 'Settings', icon: Gear },
      ],
    },
  ]

  const desktopNav = (
    <>
      <NavLink to="/" end className={desktopNavLinkClass}>
        Dashboard
      </NavLink>
      <NavLink to="/projects" className={desktopNavLinkClass}>
        Projects
      </NavLink>
      <NavLink to="/domains" className={desktopNavLinkClass}>
        Domains
      </NavLink>
      <NavLink to="/rules" className={desktopNavLinkClass}>
        Rules
      </NavLink>
      <NavLink to="/firewall" className={desktopNavLinkClass}>
        Firewall
      </NavLink>
      <NavLink to="/backups" className={desktopNavLinkClass}>
        Backups
      </NavLink>
      <NavLink to="/database" className={desktopNavLinkClass}>
        Database
      </NavLink>
      <NavLink to="/audit" className={desktopNavLinkClass}>
        Audit
      </NavLink>
      <NavLink to="/settings" className={desktopNavLinkClass}>
        Settings
      </NavLink>
    </>
  )

  return (
    <div className="fixed inset-0 flex flex-col overflow-hidden overscroll-none bg-background text-foreground">
      <a
        href="#main-content"
        onClick={(event) => {
          event.preventDefault()
          document.getElementById('main-content')?.focus()
        }}
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-card focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:shadow-popover"
      >
        Skip to content
      </a>
      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
      <header className="z-20 shrink-0 border-b border-border bg-card/90 backdrop-blur-xl">
        <div className="mx-auto flex w-full max-w-[1440px] items-center justify-between gap-2 px-4 py-2.5 sm:px-6 lg:px-8">
          <div className="flex shrink-0 items-center gap-2.5">
            <button
              ref={menuButtonRef}
              type="button"
              className="flex size-10 items-center justify-center rounded-xl text-foreground transition-colors duration-150 hover:bg-muted cursor-pointer lg:hidden"
              aria-expanded={drawerOpen}
              aria-controls="mobile-nav-drawer"
              onClick={() => setDrawerOpen(true)}
            >
              <span className="sr-only">Open navigation menu</span>
              <List weight="regular" aria-hidden className="size-5" />
            </button>
            <Link to="/" className="cursor-pointer">
              <ProductLogo size="sm" showName nameClassName="tracking-tight" />
            </Link>
          </div>

          <nav className="hidden flex-1 justify-center gap-0.5 lg:flex" aria-label="Main">
            {desktopNav}
          </nav>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            <CommandPaletteSearchButton onClick={openPalette} />
            <button
              type="button"
              onClick={cycleMode}
              aria-label={`Theme: ${THEME_LABELS[mode]}. Click to switch theme`}
              title={`Theme: ${THEME_LABELS[mode]}`}
              className="flex size-10 items-center justify-center rounded-xl border border-border bg-muted/40 text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground cursor-pointer"
            >
              <ThemeModeIcon mode={mode} className="size-4" />
            </button>
            <button
              type="button"
              disabled={signingOut}
              onClick={() => void handleSignOut()}
              aria-label="Sign out"
              title="Sign out"
              className="hidden size-10 items-center justify-center rounded-xl border border-border bg-muted/40 text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground cursor-pointer disabled:opacity-50 sm:flex"
            >
              <SignOut weight="regular" aria-hidden className="size-4" />
            </button>
          </div>
        </div>
      </header>

      {drawerOpen ? (
        <div className="fixed inset-0 z-40 lg:hidden">
          <button
            type="button"
            className="absolute inset-0 bg-background/75 backdrop-blur-xs cursor-pointer"
            aria-label="Dismiss navigation menu"
            onClick={closeDrawer}
          />
          <div
            ref={drawerPanelRef}
            id="mobile-nav-drawer"
            role="dialog"
            aria-modal="true"
            aria-labelledby={drawerTitleId}
            className="relative z-10 flex h-full w-76 max-w-[85vw] flex-col border-r border-border bg-card shadow-popover"
          >
            <div className="flex items-center justify-between border-b border-border px-4 py-3">
              <p id={drawerTitleId} className="text-sm font-semibold">
                Menu
              </p>
              <button
                type="button"
                className="flex size-10 items-center justify-center rounded-xl transition-colors duration-150 hover:bg-muted cursor-pointer"
                onClick={closeDrawer}
              >
                <span className="sr-only">Close navigation menu</span>
                <X weight="regular" aria-hidden className="size-5" />
              </button>
            </div>
            <nav
              className="flex flex-1 flex-col gap-5 overflow-y-auto px-3 py-4"
              aria-label="Main"
            >
              {drawerGroups.map((group) => (
                <div key={group.heading} className="space-y-1">
                  <p className="px-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    {group.heading}
                  </p>
                  {group.items.map(({ to, end, label, icon: Icon }) => (
                    <NavLink
                      key={to}
                      to={to}
                      end={end}
                      className={drawerNavLinkClass}
                      onClick={() => setDrawerOpen(false)}
                    >
                      <Icon weight="regular" aria-hidden className="size-5 shrink-0" />
                      {label}
                    </NavLink>
                  ))}
                </div>
              ))}
            </nav>
            <div className="pb-safe space-y-3 border-t border-border p-3">
              <div className="space-y-1.5">
                <p className="px-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Theme
                </p>
                <div
                  role="group"
                  aria-label="Theme preference"
                  className="grid grid-cols-3 gap-1 rounded-xl bg-muted p-1"
                >
                  {(['system', 'light', 'dark'] as const).map((option) => (
                    <button
                      key={option}
                      type="button"
                      aria-pressed={mode === option}
                      onClick={() => setMode(option)}
                      className={cn(
                        'flex min-h-9 items-center justify-center gap-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer',
                        mode === option
                          ? 'bg-card text-foreground shadow-xs'
                          : 'text-muted-foreground hover:text-foreground',
                      )}
                    >
                      <ThemeModeIcon mode={option} className="size-3.5" />
                      {THEME_LABELS[option]}
                    </button>
                  ))}
                </div>
              </div>
              <button
                type="button"
                disabled={signingOut}
                onClick={() => void handleSignOut()}
                className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-border bg-background px-3 text-sm font-medium text-foreground transition-colors hover:bg-muted cursor-pointer disabled:opacity-50"
              >
                <SignOut weight="regular" aria-hidden className="size-4" />
                Sign out
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <main
        ref={mainRef}
        id="main-content"
        tabIndex={-1}
        className="min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain px-4 pt-4 pb-24 sm:px-6 sm:pt-6 lg:px-8 lg:py-8"
      >
        <div className="mx-auto w-full max-w-[1400px]">
          <Outlet />
        </div>
      </main>

      <nav
        aria-label="Mobile navigation"
        className="pb-safe z-20 shrink-0 border-t border-border bg-card/95 backdrop-blur-xl lg:hidden"
      >
        <div className="mx-auto flex max-w-lg items-center justify-around px-2 py-1">
          <NavLink to="/" end className={bottomNavLinkClass}>
            <Gauge weight="regular" aria-hidden className="size-5" />
            <span>Dashboard</span>
          </NavLink>
          <NavLink to="/projects" className={bottomNavLinkClass}>
            <Stack weight="regular" aria-hidden className="size-5" />
            <span>Projects</span>
          </NavLink>
          <NavLink to="/backups" className={bottomNavLinkClass}>
            <CloudArrowUp weight="regular" aria-hidden className="size-5" />
            <span>Backups</span>
          </NavLink>
          <NavLink to="/database" className={bottomNavLinkClass}>
            <Database weight="regular" aria-hidden className="size-5" />
            <span>Database</span>
          </NavLink>
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            aria-label="More navigation"
            aria-expanded={drawerOpen}
            className={cn(
              'flex min-h-12 flex-1 flex-col items-center justify-center gap-0.5 rounded-lg px-1 py-1.5 text-[11px] font-medium transition-colors duration-150 cursor-pointer',
              moreActive || drawerOpen
                ? 'text-accent font-semibold'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <DotsThreeOutline weight="regular" aria-hidden className="size-5" />
            <span>More</span>
          </button>
        </div>
      </nav>
    </div>
  )
}
