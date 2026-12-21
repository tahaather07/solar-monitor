import { useEffect, useState, type CSSProperties } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertTriangle,
  Maximize,
  Minimize,
  Monitor,
  X,
} from 'lucide-react';
import { DEFAULT_BATTERY_KWH } from '../config';
import type { LiveSnapshot, UserPrefs } from '../types';
import { fmtAge, fmtKwh, fmtMoney, fmtSignedW, fmtW } from '../utils';
import { FlowNumber, SpringNumber } from './SpringNumber';
import { LiquidBatteryTank } from './LiquidBatteryTank';
import { SunPathArc } from './SunPathArc';

export interface KioskOverlayProps {
  open: boolean;
  onClose: () => void;
  snap: LiveSnapshot | null;
  prefs: UserPrefs;
  wakeLockActive: boolean;
  onToggleWakeLock: () => void;
}

/** Force Machined Obsidian Swiss Hardware tokens inside Kiosk Mode even when app is Warm Alabaster */
const KIOSK_OBSIDIAN_VARS: CSSProperties = {
  '--surface-0': '#0b0b0f',
  '--surface-1': '#111116',
  '--surface-2': '#17171e',
  '--txt-1': '#f4f4f6',
  '--txt-2': 'rgba(244, 244, 246, 0.62)',
  '--txt-3': 'rgba(244, 244, 246, 0.38)',
  '--sep': 'rgba(255, 255, 255, 0.08)',
  '--glass': 'rgba(13, 13, 18, 0.92)',
  '--glass-strong': 'rgba(17, 17, 22, 0.96)',
  '--glass-pill': 'rgba(15, 15, 20, 0.86)',
  '--glass-active': 'rgba(255, 255, 255, 0.10)',
  '--glass-border': 'rgba(255, 255, 255, 0.095)',
  '--glass-highlight': 'rgba(255, 255, 255, 0.16)',
  '--solar': '#f59e0b',
  '--battery': '#10b981',
  '--load': '#38bdf8',
  '--grid': '#818cf8',
  '--charge': '#34d399',
  '--discharge': '#f43f5e',
  '--danger': '#ef4444',
} as CSSProperties;

function parseNumConfig(val: string | number | undefined, fallback: number): number {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const n = parseFloat(val);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

export function KioskOverlay({
  open,
  onClose,
  snap,
  prefs,
  wakeLockActive,
  onToggleWakeLock,
}: KioskOverlayProps) {
  const [now, setNow] = useState(() => new Date());
  const [isFullscreen, setIsFullscreen] = useState(false);

  // Live 1s clock while open
  useEffect(() => {
    if (!open) return;
    setNow(new Date());
    const id = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(id);
  }, [open]);

  // Escape key & scroll lock while open
  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (document.fullscreenElement) {
          document.exitFullscreen().catch(() => {});
        }
        onClose();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose]);

  // Sync browser fullscreen state
  useEffect(() => {
    function onFsChange() {
      setIsFullscreen(Boolean(document.fullscreenElement));
    }
    document.addEventListener('fullscreenchange', onFsChange);
    onFsChange();
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  async function toggleFullscreen() {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Some mobile browsers (e.g. iOS Safari) disallow Fullscreen API
    }
  }

  function handleExit() {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
    onClose();
  }

  const s = snap?.sample ?? null;
  const batteryKwh = snap?.system?.battery_kwh ?? DEFAULT_BATTERY_KWH;
  const isOutage = Boolean((s && s.grid_v < 80) || snap?.grid_outage?.active);
  const pvW = s?.pv_w ?? 0;
  const loadW = s?.load_w ?? 0;
  const batW = s?.bat_w ?? 0;
  const batSoc = s?.bat_soc ?? 0;
  const gridW = s?.grid_w ?? 0;

  const isCharging = batW > 30;
  const isDischarging = batW < -30;
  const batAccent = isDischarging ? 'var(--discharge)' : 'var(--battery)';

  const todaySummary = snap?.today?.summary;
  const todayPvKwh = todaySummary?.pv_kwh ?? s?.day_kwh ?? 0;
  const selfPoweredPct = todaySummary?.self_powered_pct ?? 0;

  const cfg = snap?.inverter?.config;
  const reserveSoc = parseNumConfig(cfg?.back_to_grid_soc ?? cfg?.reserve_soc, 20);
  const cutoffSoc = parseNumConfig(cfg?.cutoff_soc ?? cfg?.low_dc_cutoff_soc, 10);

  const timeStr = now.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
  const secondsStr = String(now.getSeconds()).padStart(2, '0');
  const dateStr = now.toLocaleDateString([], {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });

  const outageAgeSec =
    isOutage && snap?.grid_outage?.since
      ? Math.max(0, Math.floor(Date.now() / 1000 - snap.grid_outage.since))
      : null;

  const pvCapPct = prefs.kwp > 0 ? Math.min(100, Math.round((pvW / (prefs.kwp * 1000)) * 100)) : 0;

  // Ultra-subtle disciplined horizon light (zero neon fog blobs)
  const horizonTint = isOutage
    ? 'rgba(239, 68, 68, 0.11)'
    : pvW > 300
      ? 'rgba(245, 158, 11, 0.075)'
      : isDischarging
        ? 'rgba(16, 185, 129, 0.065)'
        : 'rgba(56, 189, 248, 0.05)';

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.28 }}
          style={{
            ...KIOSK_OBSIDIAN_VARS,
            backgroundColor: '#050507',
            backgroundImage: `radial-gradient(60% 34% at 50% 0%, ${horizonTint}, transparent 70%)`,
            color: '#f4f4f6',
          }}
          className="fixed inset-0 z-[70] flex flex-col overflow-y-auto overflow-x-hidden select-none"
          role="dialog"
          aria-modal="true"
          aria-label="Solara Ambient Kiosk Display"
        >
          {/* Architectural Frame */}
          <div className="relative z-10 flex flex-col justify-between min-h-full w-full max-w-[1440px] mx-auto px-4 sm:px-7 lg:px-10 py-5 sm:py-7 gap-5">
            {/* TOP BAR: Live Swiss Clock + Hardware Status (Left) & Minimal Hairline Controls (Right) */}
            <header className="flex items-start sm:items-center justify-between gap-4 flex-wrap pb-4 border-b border-[var(--sep)]">
              <div className="flex items-center gap-3.5 min-w-0">
                <img
                  src="/icon.svg"
                  alt="Solara"
                  width={38}
                  height={38}
                  className="w-9 h-9 sm:w-10 sm:h-10 rounded-[10px] border border-white/12 shrink-0"
                />
                <div className="min-w-0">
                  <div className="flex items-baseline gap-2">
                    <span className="font-display text-[26px] sm:text-[34px] font-semibold tracking-tight leading-none tabular text-[#f4f4f6]">
                      {timeStr}
                    </span>
                    <span className="mono text-[12px] text-white/35 tabular">:{secondsStr}</span>
                  </div>
                  <div className="flex items-center gap-2.5 mt-1.5 mono text-[11px] text-white/50 flex-wrap">
                    <span className="uppercase tracking-[0.06em]">{dateStr}</span>
                    <span className="text-white/20">/</span>
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          isOutage
                            ? 'bg-[var(--danger)] animate-warn-dot'
                            : snap?.connected
                              ? 'bg-[var(--battery)] animate-live-dot'
                              : 'bg-[var(--solar)] animate-warn-dot'
                        }`}
                      />
                      <span
                        className={
                          isOutage ? 'text-[var(--danger)] font-semibold' : 'text-white/65'
                        }
                      >
                        {isOutage
                          ? 'GRID OUTAGE · ON BATTERY'
                          : s?.mode_label || (snap?.connected ? 'Live Telemetry' : 'Reconnecting…')}
                      </span>
                    </span>
                  </div>
                </div>
              </div>

              {/* Clean Minimal Hardware Controls */}
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={onToggleWakeLock}
                  className="h-9 px-3 rounded-lg border bg-[#0b0b0f] inline-flex items-center gap-1.5 mono text-[11px] font-medium cursor-pointer transition-colors"
                  style={{
                    color: wakeLockActive ? 'var(--battery)' : 'rgba(244, 244, 246, 0.65)',
                    borderColor: wakeLockActive
                      ? 'rgba(16, 185, 129, 0.42)'
                      : 'rgba(255, 255, 255, 0.10)',
                  }}
                  title="Keep screen awake"
                >
                  <Monitor className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">{wakeLockActive ? 'Awake' : 'Wake Lock'}</span>
                </button>

                <button
                  type="button"
                  onClick={toggleFullscreen}
                  className="h-9 px-3 rounded-lg border border-white/10 bg-[#0b0b0f] hover:border-white/20 inline-flex items-center gap-1.5 mono text-[11px] font-medium text-white/70 hover:text-white cursor-pointer transition-colors"
                  title={isFullscreen ? 'Exit Fullscreen' : 'Enter Fullscreen'}
                >
                  {isFullscreen ? (
                    <Minimize className="w-3.5 h-3.5" />
                  ) : (
                    <Maximize className="w-3.5 h-3.5" />
                  )}
                  <span className="hidden sm:inline">{isFullscreen ? 'Windowed' : 'Fullscreen'}</span>
                </button>

                <button
                  type="button"
                  onClick={handleExit}
                  className="h-9 px-3 rounded-lg border border-white/10 bg-[#0b0b0f] hover:border-white/25 inline-flex items-center gap-1.5 mono text-[11px] font-medium text-white/75 hover:text-white cursor-pointer transition-colors"
                  aria-label="Exit Kiosk Mode"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>ESC</span>
                </button>
              </div>
            </header>

            {/* MAIN ARCHITECTURAL GRID: Hairline-Divided 4 Telemetry Pillars + Reserve Tank & Solar Arc */}
            <main className="my-auto rounded-[18px] border border-[var(--glass-border)] bg-[var(--surface-0)] overflow-hidden grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-[var(--sep)]">
              {/* Left 7 cols: 2×2 Hairline Telemetry Matrix */}
              <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-2">
                {/* 1. SOLAR PV */}
                <div className="p-6 sm:p-7 flex flex-col justify-between min-h-[192px] border-b border-[var(--sep)] sm:border-r">
                  <div className="flex items-center justify-between gap-2">
                    <span className="kicker inline-flex items-center gap-2">
                      <span className="w-1.5 h-1.5 rounded-full bg-[var(--solar)]" />
                      Solar PV
                    </span>
                    <span className="mono text-[11px] text-[var(--solar)]">{pvCapPct}% array</span>
                  </div>
                  <div className="my-4">
                    <SpringNumber
                      value={s ? pvW : null}
                      format={fmtW}
                      className="font-display text-5xl md:text-6xl font-semibold tracking-tight leading-none text-[var(--solar)]"
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2 mono text-[12px] text-white/48 pt-3 border-t border-[var(--sep)]">
                    <span>MPPT1 {s ? fmtW(s.pv1_w) : '—'}</span>
                    <span>MPPT2 {s ? fmtW(s.pv2_w) : '—'}</span>
                  </div>
                </div>

                {/* 2. HOME LOAD */}
                <div className="p-6 sm:p-7 flex flex-col justify-between min-h-[192px] border-b border-[var(--sep)]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="kicker inline-flex items-center gap-2">
                      <span className="w-1.5 h-1.5 rounded-full bg-[var(--load)]" />
                      Home Load
                    </span>
                    <span className="mono text-[11px] text-[var(--load)]">
                      {s ? `${Math.round(s.load_pct)}% cap` : '—'}
                    </span>
                  </div>
                  <div className="my-4">
                    <SpringNumber
                      value={s ? loadW : null}
                      format={fmtW}
                      className="font-display text-5xl md:text-6xl font-semibold tracking-tight leading-none text-[#f4f4f6]"
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2 mono text-[12px] text-white/48 pt-3 border-t border-[var(--sep)]">
                    <span>{s ? `${s.out_v.toFixed(0)} V AC` : '—'}</span>
                    <span>{s ? `${s.out_hz.toFixed(1)} Hz` : '—'}</span>
                  </div>
                </div>

                {/* 3. BATTERY POWER & SOC% */}
                <div className="p-6 sm:p-7 flex flex-col justify-between min-h-[192px] border-b sm:border-b-0 sm:border-r border-[var(--sep)]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="kicker inline-flex items-center gap-2">
                      <span className="w-1.5 h-1.5 rounded-full" style={{ background: batAccent }} />
                      Battery Flow
                    </span>
                    <span className="mono text-[12px] font-semibold" style={{ color: batAccent }}>
                      <FlowNumber value={s ? Math.round(batSoc) : null} suffix="% SOC" />
                    </span>
                  </div>
                  <div
                    className="my-4"
                    style={{
                      color: isCharging
                        ? 'var(--battery)'
                        : isDischarging
                          ? 'var(--discharge)'
                          : '#f4f4f6',
                    }}
                  >
                    <SpringNumber
                      value={s ? batW : null}
                      format={fmtSignedW}
                      className="font-display text-5xl md:text-6xl font-semibold tracking-tight leading-none"
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2 mono text-[12px] text-white/48 pt-3 border-t border-[var(--sep)]">
                    <span style={{ color: batAccent }}>
                      {isCharging ? 'Charging' : isDischarging ? 'Discharging' : 'Standby'}
                    </span>
                    <span className="truncate">
                      {s?.bat_est || (s ? `${s.bat_v.toFixed(1)} V` : '—')}
                    </span>
                  </div>
                </div>

                {/* 4. UTILITY GRID (Disciplined Crimson Alert on Outage) */}
                <div
                  className="p-6 sm:p-7 flex flex-col justify-between min-h-[192px] transition-colors duration-300"
                  style={
                    isOutage
                      ? {
                          background: 'rgba(239, 68, 68, 0.10)',
                          boxShadow: 'inset 3px 0 0 var(--danger)',
                        }
                      : undefined
                  }
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="kicker inline-flex items-center gap-2">
                      {isOutage ? (
                        <AlertTriangle className="w-3.5 h-3.5 text-[var(--danger)] animate-warn-dot" />
                      ) : (
                        <span className="w-1.5 h-1.5 rounded-full bg-[var(--grid)]" />
                      )}
                      Utility Grid
                    </span>
                    <span
                      className="mono text-[11px] font-medium"
                      style={{ color: isOutage ? 'var(--danger)' : 'var(--grid)' }}
                    >
                      {isOutage ? 'NO AC' : s ? `${s.grid_v.toFixed(0)} V` : '—'}
                    </span>
                  </div>

                  <div className="my-4">
                    {isOutage ? (
                      <span className="font-display text-5xl md:text-6xl font-semibold tracking-tight leading-none text-[var(--danger)]">
                        OUTAGE
                      </span>
                    ) : (
                      <SpringNumber
                        value={s ? gridW : null}
                        format={fmtW}
                        className="font-display text-5xl md:text-6xl font-semibold tracking-tight leading-none text-[var(--grid)]"
                      />
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-2 mono text-[12px] pt-3 border-t border-[var(--sep)]">
                    {isOutage ? (
                      <>
                        <span className="text-[#fca5a5] font-medium">Running on Backup</span>
                        <span className="text-white/65">
                          {outageAgeSec !== null ? fmtAge(outageAgeSec) : '0 V'}
                        </span>
                      </>
                    ) : (
                      <>
                        <span className="text-white/48">
                          {gridW > 20 ? 'Importing' : gridW < -20 ? 'Exporting' : 'Idle'}
                        </span>
                        <span className="text-white/48">
                          {s ? `${s.grid_hz.toFixed(1)} Hz` : '—'}
                        </span>
                      </>
                    )}
                  </div>
                </div>
              </div>

              {/* Right 5 cols: Reserve Tank + Solar Trajectory Arc */}
              <div className="lg:col-span-5 flex flex-col divide-y divide-[var(--sep)]">
                <div className="p-6 sm:p-7 flex items-center justify-center sm:justify-start gap-6 flex-1">
                  <LiquidBatteryTank
                    soc={batSoc}
                    watts={batW}
                    reserveSoc={reserveSoc}
                    cutoffSoc={cutoffSoc}
                    width={112}
                    height={166}
                  />
                  <div className="min-w-0">
                    <div className="kicker">{batteryKwh} KWH LIFEPO4 PACK</div>
                    <div className="font-display text-5xl md:text-6xl font-semibold tracking-tight leading-none text-[#f4f4f6] mt-2">
                      <FlowNumber value={s ? Math.round(batSoc) : null} suffix="%" />
                    </div>
                    <div className="mono text-[12px] text-white/60 mt-2.5">
                      {s
                        ? `${s.bat_v.toFixed(2)} V · ${s.bat_a > 0 ? '+' : ''}${s.bat_a.toFixed(1)} A`
                        : 'Awaiting telemetry'}
                    </div>
                    <div className="mono text-[11px] text-white/38 mt-1">
                      Reserve {reserveSoc}% · Cutoff {cutoffSoc}%
                    </div>
                  </div>
                </div>

                <div className="p-6 sm:p-7">
                  <div className="flex items-center justify-between gap-2 mb-2.5">
                    <span className="kicker">SOLAR TRAJECTORY · {prefs.city || 'LOCAL'}</span>
                    <span className="mono text-[11px] text-white/45">{prefs.kwp} kWp</span>
                  </div>
                  <SunPathArc lat={prefs.lat} lon={prefs.lon} pvW={pvW} kwp={prefs.kwp} />
                </div>
              </div>
            </main>

            {/* FOOTER BAR: Hairline-Divided 3-Column Daily Totals */}
            <footer className="rounded-[18px] border border-[var(--glass-border)] bg-[var(--surface-0)] grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-[var(--sep)] overflow-hidden">
              <div className="px-6 py-4 flex sm:flex-col items-baseline sm:items-start justify-between gap-1.5">
                <span className="kicker">TODAY GENERATED</span>
                <SpringNumber
                  value={todayPvKwh}
                  format={fmtKwh}
                  className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-[var(--solar)]"
                />
              </div>

              <div className="px-6 py-4 flex sm:flex-col items-baseline sm:items-center justify-between gap-1.5">
                <span className="kicker">SELF-POWERED</span>
                <FlowNumber
                  value={Math.round(selfPoweredPct)}
                  suffix="%"
                  className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-[var(--battery)]"
                />
              </div>

              <div className="px-6 py-4 flex sm:flex-col items-baseline sm:items-end justify-between gap-1.5">
                <span className="kicker">MONEY SAVED TODAY</span>
                <SpringNumber
                  value={todayPvKwh}
                  format={(v) => fmtMoney(v, prefs)}
                  className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-[#f4f4f6]"
                />
              </div>
            </footer>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
