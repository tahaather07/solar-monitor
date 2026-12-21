import { useEffect, useRef, useState, type TouchEvent } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  BarChart3,
  Command as CommandIcon,
  Cpu,
  Home,
  Maximize2,
  Moon,
  Radio,
  Router,
  Settings2,
  Sliders,
  Sun,
  Sunrise,
  Zap,
} from 'lucide-react';
import type { HomeTabId, PageId, Sample, WorkspaceId } from '../types';

const NAV_ITEMS: { id: PageId; label: string; icon: typeof Zap; accent: string }[] = [
  { id: 'overview', label: 'Overview', icon: Zap, accent: 'var(--solar)' },
  { id: 'planner', label: 'Planner', icon: Sunrise, accent: 'var(--battery)' },
  { id: 'history', label: 'History', icon: BarChart3, accent: 'var(--load)' },
  { id: 'inverter', label: 'Inverter', icon: Cpu, accent: 'var(--charge)' },
  { id: 'system', label: 'System', icon: Settings2, accent: 'var(--grid)' },
];

const HOME_NAV_ITEMS: { id: HomeTabId; label: string; icon: typeof Sliders; accent: string }[] = [
  { id: 'remotes', label: 'Remotes', icon: Sliders, accent: 'var(--battery)' },
  { id: 'learn', label: 'Learn', icon: Radio, accent: 'var(--solar)' },
  { id: 'hubs', label: 'Hubs', icon: Router, accent: 'var(--grid)' },
];

export interface StatusInfo {
  tone: 'live' | 'warn' | 'offline';
  desktopLabel: string;
  mobileLabel: string;
  subtitle: string;
}

export interface NavShellProps {
  workspace: WorkspaceId;
  onSelectWorkspace: (w: WorkspaceId) => void;
  page: PageId;
  onSelect: (p: PageId) => void;
  homeTab: HomeTabId;
  onSelectHomeTab: (t: HomeTabId) => void;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  status: StatusInfo;
  brandSub: string;
  sample?: Sample | null;
  onOpenCmd: () => void;
  onOpenKiosk: () => void;
}

function fmtCompactW(w: number | null | undefined): string {
  if (w === null || w === undefined || Number.isNaN(w)) return '—';
  const abs = Math.abs(w);
  if (abs >= 1000) return `${(abs / 1000).toFixed(1)}kW`;
  return `${Math.round(abs)}W`;
}

function BrandSolarTile({ size = 38 }: { size?: number }) {
  return (
    <motion.div
      whileHover={{ scale: 1.05 }}
      transition={{ type: 'spring', stiffness: 380, damping: 22 }}
      style={{ width: size, height: size }}
      className="rounded-[12px] overflow-hidden border border-white/20 shadow-[0_8px_22px_-8px_rgba(255,179,64,0.4),inset_0_1px_0_rgba(255,255,255,0.32)] shrink-0"
    >
      <img
        src="/icon.svg"
        alt="Solara"
        width={size}
        height={size}
        className="w-full h-full block select-none pointer-events-none"
      />
    </motion.div>
  );
}

export function NavShell({
  workspace,
  onSelectWorkspace,
  page,
  onSelect,
  homeTab,
  onSelectHomeTab,
  theme,
  onToggleTheme,
  status,
  brandSub,
  sample,
  onOpenCmd,
  onOpenKiosk,
}: NavShellProps) {
  const [scrolled, setScrolled] = useState(false);
  const [scrubbingDock, setScrubbingDock] = useState(false);
  const dockRef = useRef<HTMLElement | null>(null);
  const scrubActiveRef = useRef(false);
  const lastScrubPageRef = useRef<string>(page);

  useEffect(() => {
    lastScrubPageRef.current = workspace === 'solar' ? page : homeTab;
  }, [workspace, page, homeTab]);

  function scrubToClientX(clientX: number) {
    const el = dockRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const rel = Math.max(0, Math.min(0.9999, (clientX - rect.left) / rect.width));
    if (workspace === 'solar') {
      const idx = Math.floor(rel * NAV_ITEMS.length);
      const target = NAV_ITEMS[idx]?.id;
      if (target && target !== lastScrubPageRef.current) {
        lastScrubPageRef.current = target;
        try {
          navigator.vibrate?.(6);
        } catch {
          // haptics optional
        }
        onSelect(target);
      }
    } else {
      const idx = Math.floor(rel * HOME_NAV_ITEMS.length);
      const target = HOME_NAV_ITEMS[idx]?.id;
      if (target && target !== lastScrubPageRef.current) {
        lastScrubPageRef.current = target;
        try {
          navigator.vibrate?.(6);
        } catch {
          // haptics optional
        }
        onSelectHomeTab(target);
      }
    }
  }

  function handleDockTouchStart(e: TouchEvent<HTMLElement>) {
    if (e.touches.length !== 1) return;
    scrubActiveRef.current = true;
    setScrubbingDock(true);
  }

  function handleDockTouchMove(e: TouchEvent<HTMLElement>) {
    if (!scrubActiveRef.current || e.touches.length !== 1) return;
    scrubToClientX(e.touches[0].clientX);
  }

  function handleDockTouchEnd() {
    scrubActiveRef.current = false;
    setScrubbingDock(false);
  }

  useEffect(() => {
    function onScroll() {
      const next = window.scrollY > 210;
      setScrolled((prev) => (prev === next ? prev : next));
    }
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  const dotColor =
    status.tone === 'live'
      ? 'bg-[var(--battery)] shadow-[0_0_6px_var(--battery)]'
      : status.tone === 'warn'
        ? 'bg-[var(--solar)] shadow-[0_0_8px_var(--solar)] animate-warn-dot'
        : 'bg-[var(--danger)] shadow-[0_0_8px_var(--danger)]';

  const showTicker = scrolled && Boolean(sample);

  return (
    <>
      {/* DESKTOP FLOATING APPLE LIQUID GLASS TOP BAR + CENTER PILL */}
      <header className="hidden md:grid grid-cols-[1fr_auto_1fr] items-center gap-3 sticky top-0 z-40 py-4">
        {/* Left: Brand Identity + Compact Workspace Switcher (Solar | Home) */}
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={() => {
              onSelectWorkspace('solar');
              onSelect('overview');
            }}
            className="flex items-center gap-2.5 min-w-0 text-left cursor-pointer group"
          >
            <BrandSolarTile />
            <div className="min-w-0 hidden lg:block">
              <div className="font-display text-[16px] font-semibold tracking-tight leading-tight text-[var(--txt-1)]">
                Solara
              </div>
              <AnimatePresence mode="wait" initial={false}>
                {showTicker && sample ? (
                  <motion.div
                    key="desk-ticker"
                    initial={{ opacity: 0, y: 3 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -3 }}
                    transition={{ duration: 0.16 }}
                    className="mono text-[10.5px] flex items-center gap-1.5 truncate mt-0.5"
                  >
                    <span className="text-[var(--solar)]">{fmtCompactW(sample.pv_w)}</span>
                    <span className="text-[var(--txt-3)]">·</span>
                    <span className="text-[var(--battery)]">{Math.round(sample.bat_soc)}%</span>
                    <span className="text-[var(--txt-3)]">·</span>
                    <span className="text-[var(--load)]">{fmtCompactW(sample.load_w)}</span>
                  </motion.div>
                ) : (
                  <motion.div
                    key="desk-brand-sub"
                    initial={{ opacity: 0, y: -3 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: 3 }}
                    transition={{ duration: 0.16 }}
                    className="text-[11px] text-[var(--txt-3)] mono truncate"
                  >
                    {brandSub}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </button>

          {/* Workspace Switcher Pill: Solar | Home */}
          <div
            className="glass-pill rounded-full p-0.5 inline-flex items-center shrink-0"
            role="tablist"
            aria-label="Workspace"
          >
            {(
              [
                { id: 'solar' as const, label: 'Solar', icon: Zap, accent: 'var(--solar)' },
                { id: 'home' as const, label: 'Home', icon: Home, accent: 'var(--battery)' },
              ] as const
            ).map((ws) => {
              const active = workspace === ws.id;
              const WsIcon = ws.icon;
              return (
                <button
                  key={ws.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => onSelectWorkspace(ws.id)}
                  className={`relative z-10 px-2.5 py-1 rounded-full text-[11.5px] font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors ${
                    active ? 'text-[var(--txt-1)]' : 'text-[var(--txt-3)] hover:text-[var(--txt-1)]'
                  }`}
                >
                  {active && (
                    <motion.div
                      layoutId="desktop-workspace-pill"
                      transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                      className="absolute inset-0 rounded-full glass-capsule -z-10"
                    />
                  )}
                  <WsIcon
                    className="w-3 h-3"
                    style={{ color: active ? ws.accent : undefined }}
                  />
                  <span>{ws.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Center: Floating Liquid Glass Segmented Pill */}
        <nav
          className="glass-pill rounded-full p-1 inline-flex items-center relative"
          aria-label="Main navigation"
        >
          {workspace === 'solar'
            ? NAV_ITEMS.map((item) => {
                const active = page === item.id;
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onSelect(item.id)}
                    aria-current={active ? 'page' : undefined}
                    className={`relative z-10 px-4 py-1.5 rounded-full text-[13px] font-semibold tracking-tight flex items-center gap-1.5 cursor-pointer transition-colors ${
                      active ? 'text-[var(--txt-1)]' : 'text-[var(--txt-2)] hover:text-[var(--txt-1)]'
                    }`}
                  >
                    {active && (
                      <motion.div
                        layoutId="desktop-nav-pill"
                        transition={{ type: 'spring', stiffness: 390, damping: 30, mass: 0.8 }}
                        className="absolute inset-0 rounded-full glass-capsule -z-10"
                      />
                    )}
                    <motion.span
                      animate={active ? { scale: [1, 1.22, 1] } : { scale: 1 }}
                      transition={{ duration: 0.32, ease: [0.16, 1, 0.3, 1] }}
                      className="inline-flex"
                    >
                      <Icon
                        className="w-3.5 h-3.5 transition-colors"
                        style={{ color: active ? item.accent : undefined, opacity: active ? 1 : 0.8 }}
                      />
                    </motion.span>
                    <span>{item.label}</span>
                  </button>
                );
              })
            : HOME_NAV_ITEMS.map((item) => {
                const active = homeTab === item.id;
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onSelectHomeTab(item.id)}
                    aria-current={active ? 'page' : undefined}
                    className={`relative z-10 px-4 py-1.5 rounded-full text-[13px] font-semibold tracking-tight flex items-center gap-1.5 cursor-pointer transition-colors ${
                      active ? 'text-[var(--txt-1)]' : 'text-[var(--txt-2)] hover:text-[var(--txt-1)]'
                    }`}
                  >
                    {active && (
                      <motion.div
                        layoutId="desktop-home-pill"
                        transition={{ type: 'spring', stiffness: 390, damping: 30, mass: 0.8 }}
                        className="absolute inset-0 rounded-full glass-capsule -z-10"
                      />
                    )}
                    <Icon
                      className="w-3.5 h-3.5 transition-colors"
                      style={{ color: active ? item.accent : undefined, opacity: active ? 1 : 0.8 }}
                    />
                    <span>{item.label}</span>
                  </button>
                );
              })}
        </nav>

        {/* Right: Live Pill + ⌘K + Kiosk + Theme */}
        <div className="flex items-center justify-end gap-2 shrink-0">
          <div
            className="glass-pill rounded-full px-3 h-9 inline-flex items-center gap-2 text-[11.5px] font-medium text-[var(--txt-2)] mono whitespace-nowrap"
            title={status.subtitle}
          >
            <span className={`w-2 h-2 rounded-full shrink-0 ${dotColor}`} />
            <span>{status.desktopLabel}</span>
          </div>

          <motion.button
            whileTap={{ scale: 0.92 }}
            type="button"
            onClick={onOpenCmd}
            aria-label="Command Palette (⌘K)"
            title="Command Palette (⌘K)"
            className="glass-pill h-9 px-2.5 rounded-full inline-flex items-center gap-1 text-[11px] mono text-[var(--txt-2)] hover:text-[var(--txt-1)] cursor-pointer shrink-0"
          >
            <CommandIcon className="w-3.5 h-3.5" />
            <span className="hidden xl:inline">K</span>
          </motion.button>

          <motion.button
            whileTap={{ scale: 0.92 }}
            type="button"
            onClick={onOpenKiosk}
            aria-label="Ambient Kiosk Display"
            title="Ambient Kiosk Display"
            className="glass-pill w-9 h-9 rounded-full grid place-items-center text-[var(--txt-2)] hover:text-[var(--solar)] cursor-pointer shrink-0"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </motion.button>

          <motion.button
            whileTap={{ scale: 0.9 }}
            type="button"
            onClick={onToggleTheme}
            aria-label="Toggle Dark or Light Glass"
            className="glass-pill w-9 h-9 rounded-full grid place-items-center text-[var(--txt-2)] hover:text-[var(--txt-1)] cursor-pointer shrink-0"
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </motion.button>
        </div>
      </header>

      {/* MOBILE iOS 26 PROGRESSIVE-BLUR FLOATING HEADER */}
      <div className="md:hidden fixed top-0 left-0 right-0 z-40 pointer-events-none">
        <div
          className="ios-top-blur absolute inset-x-0 top-0 h-[calc(86px+env(safe-area-inset-top,0px))]"
          aria-hidden="true"
        />
        <header className="relative flex items-center justify-between gap-2 px-4 pt-[calc(10px+env(safe-area-inset-top,0px))] pb-2.5">
          {/* Left: Compact iOS Liquid Glass Workspace Switcher (Solar | Home) */}
          <div
            className="glass-pill pointer-events-auto rounded-full p-1 h-10 inline-flex items-center shrink-0"
            role="tablist"
            aria-label="Workspace"
          >
            {(
              [
                { id: 'solar' as const, label: 'Solar', icon: Zap, accent: 'var(--solar)' },
                { id: 'home' as const, label: 'Home', icon: Home, accent: 'var(--battery)' },
              ] as const
            ).map((ws) => {
              const active = workspace === ws.id;
              const WsIcon = ws.icon;
              return (
                <button
                  key={ws.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => onSelectWorkspace(ws.id)}
                  className={`relative z-10 h-8 px-3 rounded-full text-[12.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                    active ? 'text-[var(--txt-1)]' : 'text-[var(--txt-2)]'
                  }`}
                >
                  {active && (
                    <motion.div
                      layoutId="mobile-workspace-pill"
                      transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                      className="absolute inset-0 rounded-full glass-capsule -z-10"
                    />
                  )}
                  <WsIcon
                    className="w-3.5 h-3.5"
                    style={{ color: active ? ws.accent : undefined }}
                  />
                  <span>{ws.label}</span>
                </button>
              );
            })}
          </div>

          {/* Right: Compact Live Pill + Kiosk + Theme Circle Pills */}
          <div className="flex items-center gap-1.5 shrink-0 pointer-events-auto">
            <div className="glass-pill rounded-full px-2.5 h-10 inline-flex items-center gap-1.5 text-[11px] font-semibold text-[var(--txt-2)] mono whitespace-nowrap shrink-0">
              <span className={`w-2 h-2 rounded-full shrink-0 ${dotColor}`} />
              <span>{status.mobileLabel}</span>
            </div>
            <motion.button
              whileTap={{ scale: 0.9 }}
              type="button"
              onClick={onOpenKiosk}
              aria-label="Wall Kiosk Display"
              className="glass-pill w-10 h-10 rounded-full grid place-items-center text-[var(--txt-2)] active:text-[var(--solar)] cursor-pointer shrink-0"
            >
              <Maximize2 className="w-[15px] h-[15px]" />
            </motion.button>
            <motion.button
              whileTap={{ scale: 0.9 }}
              type="button"
              onClick={onToggleTheme}
              aria-label="Toggle theme"
              className="glass-pill w-10 h-10 rounded-full grid place-items-center text-[var(--txt-2)] active:text-[var(--txt-1)] cursor-pointer shrink-0"
            >
              {theme === 'dark' ? (
                <Sun className="w-[17px] h-[17px]" />
              ) : (
                <Moon className="w-[17px] h-[17px]" />
              )}
            </motion.button>
          </div>
        </header>
      </div>
      {/* Mobile spacer matching fixed floating header height */}
      <div className="md:hidden h-[calc(64px+env(safe-area-inset-top,0px))]" aria-hidden="true" />

      {/* MOBILE FLOATING BOTTOM LIQUID GLASS DOCK (iOS 26 · Tap or Slide Thumb to Swipe Tabs) */}
      <div className="md:hidden fixed left-3 right-3 bottom-[calc(12px+env(safe-area-inset-bottom,0px))] z-50 flex justify-center pointer-events-none">
        <nav
          ref={dockRef}
          onTouchStart={handleDockTouchStart}
          onTouchMove={handleDockTouchMove}
          onTouchEnd={handleDockTouchEnd}
          onTouchCancel={handleDockTouchEnd}
          className={`glass-pill pointer-events-auto w-full rounded-[28px] p-1.5 grid gap-0.5 relative touch-none select-none ${
            workspace === 'solar' ? 'max-w-[440px] grid-cols-5' : 'max-w-[320px] grid-cols-3'
          }`}
          aria-label="Mobile navigation"
        >
          {workspace === 'solar'
            ? NAV_ITEMS.map((item) => {
                const active = page === item.id;
                const Icon = item.icon;
                return (
                  <motion.button
                    key={item.id}
                    type="button"
                    whileTap={{ scale: 0.94 }}
                    onClick={() => onSelect(item.id)}
                    aria-current={active ? 'page' : undefined}
                    className={`relative z-10 min-h-[52px] rounded-[22px] flex flex-col items-center justify-center gap-0.5 text-[10.5px] font-semibold tracking-tight cursor-pointer transition-colors ${
                      active ? 'text-[var(--txt-1)]' : 'text-[var(--txt-2)]'
                    }`}
                  >
                    {active && (
                      <motion.div
                        layoutId="mobile-nav-pill"
                        animate={{ scale: scrubbingDock ? 1.06 : 1 }}
                        transition={{ type: 'spring', stiffness: 380, damping: 28, mass: 0.78 }}
                        className="absolute inset-0 rounded-[22px] glass-capsule -z-10"
                      />
                    )}
                    <motion.span
                      animate={active ? { scale: scrubbingDock ? 1.15 : 1.05 } : { scale: 1 }}
                      transition={{ type: 'spring', stiffness: 420, damping: 26 }}
                      className="inline-flex"
                    >
                      <Icon
                        className="w-[19px] h-[19px] transition-colors"
                        strokeWidth={active ? 2.3 : 1.85}
                        style={{ color: active ? item.accent : undefined }}
                      />
                    </motion.span>
                    <span className="leading-none">{item.label}</span>
                  </motion.button>
                );
              })
            : HOME_NAV_ITEMS.map((item) => {
                const active = homeTab === item.id;
                const Icon = item.icon;
                return (
                  <motion.button
                    key={item.id}
                    type="button"
                    whileTap={{ scale: 0.94 }}
                    onClick={() => onSelectHomeTab(item.id)}
                    aria-current={active ? 'page' : undefined}
                    className={`relative z-10 min-h-[52px] rounded-[22px] flex flex-col items-center justify-center gap-0.5 text-[10.5px] font-semibold tracking-tight cursor-pointer transition-colors ${
                      active ? 'text-[var(--txt-1)]' : 'text-[var(--txt-2)]'
                    }`}
                  >
                    {active && (
                      <motion.div
                        layoutId="mobile-home-pill"
                        animate={{ scale: scrubbingDock ? 1.06 : 1 }}
                        transition={{ type: 'spring', stiffness: 380, damping: 28, mass: 0.78 }}
                        className="absolute inset-0 rounded-[22px] glass-capsule -z-10"
                      />
                    )}
                    <motion.span
                      animate={active ? { scale: scrubbingDock ? 1.15 : 1.05 } : { scale: 1 }}
                      transition={{ type: 'spring', stiffness: 420, damping: 26 }}
                      className="inline-flex"
                    >
                      <Icon
                        className="w-[19px] h-[19px] transition-colors"
                        strokeWidth={active ? 2.3 : 1.85}
                        style={{ color: active ? item.accent : undefined }}
                      />
                    </motion.span>
                    <span className="leading-none">{item.label}</span>
                  </motion.button>
                );
              })}
        </nav>
      </div>
    </>
  );
}
