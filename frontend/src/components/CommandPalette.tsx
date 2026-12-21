import { useEffect } from 'react';
import { Command } from 'cmdk';
import { AnimatePresence, motion } from 'framer-motion';
import {
  BarChart3,
  Cpu,
  Download,
  Home,
  Maximize2,
  Monitor,
  Moon,
  Search,
  Settings2,
  Sun,
  Sunrise,
  Zap,
} from 'lucide-react';
import type { PageId, WorkspaceId } from '../types';

export interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspace: WorkspaceId;
  onSelectWorkspace: (w: WorkspaceId) => void;
  page: PageId;
  onSelectPage: (p: PageId) => void;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  onOpenKiosk: () => void;
  wakeLockActive: boolean;
  onToggleWakeLock: () => void;
  onExportCsv: () => void;
}

const NAV_COMMANDS: {
  id: PageId;
  label: string;
  subtitle: string;
  keywords: string;
  icon: typeof Zap;
  accent: string;
  shortcut: string;
}[] = [
  {
    id: 'overview',
    label: 'Overview',
    subtitle: 'Live energy flow, battery & solar forecast',
    keywords: 'home dashboard live power pv battery grid load',
    icon: Zap,
    accent: 'var(--solar)',
    shortcut: '1',
  },
  {
    id: 'planner',
    label: 'Sunrise Energy Planner',
    subtitle: 'Spike-filtered 7d/30d baseline & overnight load budget',
    keywords: 'planner sunrise budget headroom spikes overnight ac water heater battery',
    icon: Sunrise,
    accent: 'var(--battery)',
    shortcut: '2',
  },
  {
    id: 'history',
    label: 'History & Analytics',
    subtitle: 'Daily, monthly & ROI savings charts',
    keywords: 'charts analytics energy kwh savings money co2 roi',
    icon: BarChart3,
    accent: 'var(--load)',
    shortcut: '3',
  },
  {
    id: 'inverter',
    label: 'Inverter Telemetry Studio',
    subtitle: 'MPPT strings, AC metrics & thermal sensors',
    keywords: 'inverter mppt strings voltage current thermal studio',
    icon: Cpu,
    accent: 'var(--charge)',
    shortcut: '4',
  },
  {
    id: 'system',
    label: 'System & Settings',
    subtitle: 'Control center, tariffs, alerts & connection',
    keywords: 'settings preferences tariff peak tailscale logger sqlite',
    icon: Settings2,
    accent: 'var(--grid)',
    shortcut: '5',
  },
];

export function CommandPalette({
  open,
  onOpenChange,
  workspace,
  onSelectWorkspace,
  page,
  onSelectPage,
  theme,
  onToggleTheme,
  onOpenKiosk,
  wakeLockActive,
  onToggleWakeLock,
  onExportCsv,
}: CommandPaletteProps) {
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        onOpenChange(!open);
      } else if (open && e.key === 'Escape') {
        e.preventDefault();
        onOpenChange(false);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onOpenChange]);

  function runAndClose(fn: () => void) {
    onOpenChange(false);
    fn();
  }

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
          onClick={() => onOpenChange(false)}
          className="fixed inset-0 z-[60] flex items-start justify-center px-4 pt-[12vh] sm:pt-[15vh]"
          style={{
            background: theme === 'dark' ? 'rgba(3, 4, 7, 0.62)' : 'rgba(15, 18, 28, 0.28)',
            WebkitBackdropFilter: 'blur(18px) saturate(160%)',
            backdropFilter: 'blur(18px) saturate(160%)',
          }}
          role="dialog"
          aria-modal="true"
          aria-label="Solara Command Palette"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: -10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: -8 }}
            transition={{ type: 'spring', stiffness: 440, damping: 32 }}
            onClick={(e) => e.stopPropagation()}
            className="glass w-full max-w-[540px] overflow-hidden"
            style={{
              background: theme === 'dark' ? 'rgba(18, 18, 22, 0.86)' : 'rgba(255, 255, 255, 0.88)',
            }}
          >
            <Command label="Solara Quick Commands" loop>
              {/* Search Header */}
              <div className="flex items-center gap-2.5 px-4 py-3.5 border-b border-[var(--sep)]">
                <Search className="w-4 h-4 text-[var(--txt-3)] shrink-0" />
                <Command.Input
                  autoFocus
                  placeholder="Jump to view, toggle display, or run action…"
                  className="w-full bg-transparent text-[14px] text-[var(--txt-1)] placeholder:text-[var(--txt-3)] outline-none"
                />
                <kbd className="mono text-[10px] font-semibold px-1.5 py-0.5 rounded-md border border-[var(--glass-border)] text-[var(--txt-3)] shrink-0">
                  ESC
                </kbd>
              </div>

              {/* Command List */}
              <Command.List className="max-h-[min(60vh,380px)] overflow-y-auto p-2 no-scrollbar">
                <Command.Empty className="py-10 text-center text-[13px] text-[var(--txt-3)]">
                  No matching commands found.
                </Command.Empty>

                <Command.Group heading="Navigate">
                  <Command.Item
                    value="Home Remotes AC TV Soundbar IR Blaster Universal Remote Smart Life"
                    onSelect={() => runAndClose(() => onSelectWorkspace('home'))}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span
                        className="w-8 h-8 rounded-xl grid place-items-center shrink-0 border border-[var(--sep)]"
                        style={{
                          background: workspace === 'home' ? 'var(--glass-active)' : 'var(--glass-strong)',
                          color: 'var(--battery)',
                        }}
                      >
                        <Home className="w-4 h-4" />
                      </span>
                      <div className="min-w-0">
                        <div className="font-semibold text-[13px] text-[var(--txt-1)] truncate">
                          Home Remotes
                        </div>
                        <div className="text-[11px] text-[var(--txt-3)] truncate">
                          AC thermostat, soundbar, local IR learn studio &amp; hubs
                        </div>
                      </div>
                    </div>
                    {workspace === 'home' && (
                      <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-semibold mono bg-[var(--glass-strong)] border border-[var(--sep)] text-[var(--txt-1)]">
                        <span className="w-1.5 h-1.5 rounded-full bg-[var(--battery)]" />
                        Active
                      </span>
                    )}
                  </Command.Item>

                  {NAV_COMMANDS.map((item) => {
                    const Icon = item.icon;
                    const active = workspace === 'solar' && page === item.id;
                    return (
                      <Command.Item
                        key={item.id}
                        value={`${item.label} ${item.subtitle} ${item.keywords}`}
                        onSelect={() => runAndClose(() => onSelectPage(item.id))}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <span
                            className="w-8 h-8 rounded-xl grid place-items-center shrink-0 border border-[var(--sep)]"
                            style={{
                              background: active ? 'var(--glass-active)' : 'var(--glass-strong)',
                              color: item.accent,
                            }}
                          >
                            <Icon className="w-4 h-4" />
                          </span>
                          <div className="min-w-0">
                            <div className="font-semibold text-[13px] text-[var(--txt-1)] truncate">
                              {item.label}
                            </div>
                            <div className="text-[11px] text-[var(--txt-3)] truncate">
                              {item.subtitle}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          {active && (
                            <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-semibold mono bg-[var(--glass-strong)] border border-[var(--sep)] text-[var(--txt-1)]">
                              <span
                                className="w-1.5 h-1.5 rounded-full"
                                style={{
                                  background: item.accent,
                                  boxShadow: `0 0 8px ${item.accent}`,
                                }}
                              />
                              Active
                            </span>
                          )}
                          <kbd className="hidden sm:inline-block mono text-[10px] px-1.5 py-0.5 rounded-md border border-[var(--sep)] text-[var(--txt-3)]">
                            {item.shortcut}
                          </kbd>
                        </div>
                      </Command.Item>
                    );
                  })}
                </Command.Group>

                <div className="my-1.5 border-t border-[var(--sep)]" />

                <Command.Group heading="Display & Actions">
                  <Command.Item
                    value="Launch Ambient Kiosk Mode wall display fullscreen ipad oled"
                    onSelect={() => runAndClose(onOpenKiosk)}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span
                        className="w-8 h-8 rounded-xl grid place-items-center shrink-0 border border-[var(--sep)]"
                        style={{
                          background: 'rgba(255, 179, 64, 0.14)',
                          color: 'var(--solar)',
                        }}
                      >
                        <Maximize2 className="w-4 h-4" />
                      </span>
                      <div className="min-w-0">
                        <div className="font-semibold text-[13px] text-[var(--txt-1)] truncate">
                          Launch Ambient Kiosk Mode
                        </div>
                        <div className="text-[11px] text-[var(--txt-3)] truncate">
                          Fullscreen OLED wall-mount &amp; iPad telemetry display
                        </div>
                      </div>
                    </div>
                    <span className="mono text-[10px] font-semibold px-2 py-0.5 rounded-full border border-[var(--sep)] text-[var(--solar)] shrink-0">
                      OLED
                    </span>
                  </Command.Item>

                  <Command.Item
                    value="Toggle Dark Light Liquid Glass theme appearance mode"
                    onSelect={() => runAndClose(onToggleTheme)}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span
                        className="w-8 h-8 rounded-xl grid place-items-center shrink-0 border border-[var(--sep)]"
                        style={{
                          background: 'rgba(165, 180, 252, 0.14)',
                          color: 'var(--grid)',
                        }}
                      >
                        {theme === 'dark' ? (
                          <Sun className="w-4 h-4" />
                        ) : (
                          <Moon className="w-4 h-4" />
                        )}
                      </span>
                      <div className="min-w-0">
                        <div className="font-semibold text-[13px] text-[var(--txt-1)] truncate">
                          Toggle Dark / Light Liquid Glass
                        </div>
                        <div className="text-[11px] text-[var(--txt-3)] truncate">
                          Switch to {theme === 'dark' ? 'Light Glass' : 'Pure OLED Dark'}
                        </div>
                      </div>
                    </div>
                    <span className="mono text-[10px] font-semibold px-2 py-0.5 rounded-full border border-[var(--sep)] text-[var(--txt-2)] shrink-0 capitalize">
                      {theme}
                    </span>
                  </Command.Item>

                  <Command.Item
                    value="Toggle Keep Screen Awake wake lock display sleep prevent"
                    onSelect={() => runAndClose(onToggleWakeLock)}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span
                        className="w-8 h-8 rounded-xl grid place-items-center shrink-0 border border-[var(--sep)]"
                        style={{
                          background: wakeLockActive
                            ? 'rgba(48, 209, 88, 0.16)'
                            : 'var(--glass-strong)',
                          color: wakeLockActive ? 'var(--battery)' : 'var(--txt-2)',
                        }}
                      >
                        <Monitor className="w-4 h-4" />
                      </span>
                      <div className="min-w-0">
                        <div className="font-semibold text-[13px] text-[var(--txt-1)] truncate">
                          Toggle Keep Screen Awake
                        </div>
                        <div className="text-[11px] text-[var(--txt-3)] truncate">
                          Prevent screen dimming during live monitoring
                        </div>
                      </div>
                    </div>
                    <span
                      className="mono text-[10px] font-semibold px-2 py-0.5 rounded-full border border-[var(--sep)] shrink-0"
                      style={{
                        color: wakeLockActive ? 'var(--battery)' : 'var(--txt-3)',
                      }}
                    >
                      {wakeLockActive ? 'Active' : 'Off'}
                    </span>
                  </Command.Item>

                  <Command.Item
                    value="Download SQLite CSV Backup export data history spreadsheet"
                    onSelect={() => runAndClose(onExportCsv)}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span
                        className="w-8 h-8 rounded-xl grid place-items-center shrink-0 border border-[var(--sep)]"
                        style={{
                          background: 'rgba(100, 210, 255, 0.14)',
                          color: 'var(--load)',
                        }}
                      >
                        <Download className="w-4 h-4" />
                      </span>
                      <div className="min-w-0">
                        <div className="font-semibold text-[13px] text-[var(--txt-1)] truncate">
                          Download SQLite CSV Backup
                        </div>
                        <div className="text-[11px] text-[var(--txt-3)] truncate">
                          Export full solar &amp; battery telemetry archive
                        </div>
                      </div>
                    </div>
                    <span className="mono text-[10px] font-semibold px-2 py-0.5 rounded-full border border-[var(--sep)] text-[var(--load)] shrink-0">
                      .CSV
                    </span>
                  </Command.Item>
                </Command.Group>
              </Command.List>

              {/* Footer Hints */}
              <div className="flex items-center justify-between gap-2 px-4 py-2.5 border-t border-[var(--sep)] text-[10.5px] text-[var(--txt-3)] mono">
                <div className="flex items-center gap-3">
                  <span>↑↓ Navigate</span>
                  <span>↵ Run</span>
                </div>
                <span>Solara Quick Palette</span>
              </div>
            </Command>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
