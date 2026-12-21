import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowUpRight,
  Download,
  Eye,
  EyeOff,
  LocateFixed,
  LogOut,
  Maximize2,
  Volume2,
} from 'lucide-react';
import { toast } from 'sonner';
import type { LiveSnapshot, Sample, UserPrefs } from '../types';
import { fmtBytes, fmtIsoDate, fmtUptime } from '../utils';
import { GlassCard } from '../components/GlassCard';

export interface SystemPageProps {
  snap: LiveSnapshot | null;
  liveSeries: Sample[];
  apiBase: string;
  apiToken: string;
  authEnabled: boolean;
  prefs: UserPrefs;
  wakeLockActive: boolean;
  wakeLockSupported: boolean;
  onToggleWakeLock: () => void;
  onOpenKiosk: () => void;
  onSaveConnection: (url: string, token: string) => void;
  onResetConnection: () => void;
  onSignOut: () => void;
  onSavePrefs: (next: UserPrefs) => void;
}

/** Synthesize a subtle, warm two-tone chime via Web Audio API */
function playOutageChime(): boolean {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return false;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    const notes = [
      { freq: 587.33, start: 0, dur: 0.32 }, // D5
      { freq: 440.0, start: 0.16, dur: 0.48 }, // A4
    ];

    for (const note of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(note.freq, now + note.start);

      gain.gain.setValueAtTime(0.0001, now + note.start);
      gain.gain.exponentialRampToValueAtTime(0.14, now + note.start + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + note.start + note.dur);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + note.start);
      osc.stop(now + note.start + note.dur + 0.02);
    }

    window.setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 900);
    return true;
  } catch {
    return false;
  }
}

interface SwitchProps {
  checked: boolean;
  disabled?: boolean;
  accent?: string;
  onChange: () => void;
  ariaLabel: string;
}

/** Tactile Dieter Rams / Braun hardware toggle switch */
function BraunSwitch({
  checked,
  disabled = false,
  accent = 'var(--battery)',
  onChange,
  ariaLabel,
}: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={onChange}
      className="relative w-11 h-6 rounded-full p-[3px] transition-colors duration-200 shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed border"
      style={{
        backgroundColor: checked ? accent : 'var(--surface-0)',
        borderColor: checked ? 'transparent' : 'var(--glass-border)',
      }}
    >
      <motion.span
        layout
        transition={{ type: 'spring', stiffness: 540, damping: 34 }}
        className="block w-4 h-4 rounded-full bg-white shadow-[0_1px_3px_rgba(0,0,0,0.4)]"
        style={{
          marginLeft: checked ? 'auto' : 0,
          marginRight: checked ? 0 : 'auto',
        }}
      />
    </button>
  );
}

function RttSparkline({ values }: { values: number[] }) {
  const stats = useMemo(() => {
    const clean = values.filter((v) => Number.isFinite(v) && v >= 0);
    if (clean.length === 0) return null;
    const min = Math.min(...clean);
    const max = Math.max(...clean);
    const avg = clean.reduce((a, b) => a + b, 0) / clean.length;
    const live = clean[clean.length - 1];
    return { clean, min, max, avg, live };
  }, [values]);

  const width = 360;
  const height = 68;
  const padX = 4;
  const padY = 8;

  const geometry = useMemo(() => {
    if (!stats || stats.clean.length === 0) return null;
    const pts = stats.clean.slice(-48);
    const minV = Math.min(...pts);
    const maxV = Math.max(...pts);
    const span = Math.max(10, maxV - minV);
    const innerW = width - padX * 2;
    const innerH = height - padY * 2;

    const coords = pts.map((v, i) => {
      const x = pts.length === 1 ? width - padX : padX + (i / (pts.length - 1)) * innerW;
      const norm = (v - minV) / span;
      const y = height - padY - norm * innerH;
      return { x, y };
    });

    const linePath = coords
      .map((c, idx) => `${idx === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
      .join(' ');
    const last = coords[coords.length - 1];
    const first = coords[0];
    const areaPath = `${linePath} L ${last.x.toFixed(1)} ${height} L ${first.x.toFixed(1)} ${height} Z`;

    return { linePath, areaPath, last };
  }, [stats]);

  return (
    <div className="rounded-xl border border-[var(--sep)] bg-[var(--surface-0)]/65 p-3.5">
      <div className="flex items-baseline justify-between gap-2 mb-2.5 flex-wrap">
        <span className="kicker">RTT LATENCY SPARKLINE</span>
        <div className="flex items-center gap-2.5 mono text-[11px] tabular">
          <span className="text-[var(--txt-3)]">
            MIN <strong className="text-[var(--txt-1)]">{stats ? `${Math.round(stats.min)}ms` : '—'}</strong>
          </span>
          <span className="text-[var(--txt-3)]">
            AVG <strong className="text-[var(--txt-1)]">{stats ? `${Math.round(stats.avg)}ms` : '—'}</strong>
          </span>
          <span className="text-[var(--load)] font-semibold">
            LIVE {stats ? `${Math.round(stats.live)}ms` : '—'}
          </span>
        </div>
      </div>

      {geometry ? (
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full h-[68px] block overflow-visible"
          preserveAspectRatio="none"
          aria-label="Live round-trip latency sparkline"
        >
          <defs>
            <linearGradient id="rttSparkGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--load)" stopOpacity="0.28" />
              <stop offset="100%" stopColor="var(--load)" stopOpacity="0.0" />
            </linearGradient>
          </defs>
          <line
            x1="0"
            y1={height / 2}
            x2={width}
            y2={height / 2}
            stroke="var(--sep)"
            strokeDasharray="3 4"
            strokeWidth="1"
          />
          <path d={geometry.areaPath} fill="url(#rttSparkGrad)" />
          <path
            d={geometry.linePath}
            fill="none"
            stroke="var(--load)"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle
            cx={geometry.last.x}
            cy={geometry.last.y}
            r="3.2"
            fill="var(--load)"
            stroke="var(--surface-0)"
            strokeWidth="1.5"
          />
        </svg>
      ) : (
        <div className="h-[68px] flex items-center justify-center text-[11px] text-[var(--txt-3)] mono">
          Collecting live latency samples…
        </div>
      )}
    </div>
  );
}

const HOURS = Array.from({ length: 24 }, (_, i) => i);

function fmtHourLabel(h: number): string {
  const ampm = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 || 12;
  return `${String(h).padStart(2, '0')}:00 (${h12} ${ampm})`;
}

export function SystemPage({
  snap,
  liveSeries,
  apiBase,
  apiToken,
  authEnabled,
  prefs,
  wakeLockActive,
  wakeLockSupported,
  onToggleWakeLock,
  onOpenKiosk,
  onSaveConnection,
  onResetConnection,
  onSignOut,
  onSavePrefs,
}: SystemPageProps) {
  const [url, setUrl] = useState(apiBase);
  const [token, setToken] = useState(apiToken);
  const [showToken, setShowToken] = useState(false);

  const [curr, setCurr] = useState(prefs.currency);
  const [rate, setRate] = useState(String(prefs.rate));
  const [city, setCity] = useState(prefs.city);
  const [kwp, setKwp] = useState(String(prefs.kwp));
  const [touEnabled, setTouEnabled] = useState(Boolean(prefs.touEnabled));
  const [peakRate, setPeakRate] = useState(String(prefs.peakRate ?? 75));
  const [peakStart, setPeakStart] = useState(prefs.peakStart ?? 18);
  const [peakEnd, setPeakEnd] = useState(prefs.peakEnd ?? 22);
  const [systemCost, setSystemCost] = useState(
    prefs.systemCost && prefs.systemCost > 0 ? String(prefs.systemCost) : ''
  );
  const [exporting, setExporting] = useState(false);
  const [locating, setLocating] = useState(false);

  useEffect(() => {
    setUrl(apiBase);
    setToken(apiToken);
  }, [apiBase, apiToken]);

  const col = snap?.collector;
  const db = snap?.db;
  const rttValues = useMemo(() => liveSeries.map((p) => p.rtt_ms), [liveSeries]);

  const toastAlertsEnabled = prefs.toastAlerts ?? true;
  const soundAlertsEnabled = prefs.soundAlerts ?? false;

  async function handleExport() {
    if (exporting) return;
    setExporting(true);
    try {
      const headers: Record<string, string> = apiToken
        ? { Authorization: `Bearer ${apiToken}` }
        : {};
      const res = await fetch(`${apiBase}/api/export.csv`, { headers });
      if (!res.ok) throw new Error('Export failed');
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = `solar-history-${fmtIsoDate(new Date())}.csv`;
      a.click();
      URL.revokeObjectURL(objUrl);
      toast.success('SQLite CSV backup downloaded', {
        description: `solar-history-${fmtIsoDate(new Date())}.csv`,
      });
    } catch {
      toast.error('Failed to download CSV backup', {
        description: 'Check your backend connection and try again.',
      });
    } finally {
      setExporting(false);
    }
  }

  function handleSavePrefs() {
    let nextLat = prefs.lat;
    let nextLon = prefs.lon;
    let nextCity = city.trim() || 'Local';
    const m = nextCity.match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
    if (m) {
      nextLat = parseFloat(m[1]);
      nextLon = parseFloat(m[2]);
      nextCity = `${nextLat.toFixed(2)}, ${nextLon.toFixed(2)}`;
    }

    const parsedCost = parseFloat(systemCost);
    const nextCost = Number.isFinite(parsedCost) && parsedCost > 0 ? parsedCost : undefined;

    onSavePrefs({
      ...prefs,
      currency: (curr.trim() || 'USD').toUpperCase(),
      rate: Math.max(0, parseFloat(rate) || 0),
      city: nextCity,
      lat: nextLat,
      lon: nextLon,
      kwp: Math.max(1, parseFloat(kwp) || 5.0),
      touEnabled,
      peakRate: Math.max(0, parseFloat(peakRate) || 0.25),
      peakStart,
      peakEnd,
      systemCost: nextCost,
    });
    toast.success('Tariff & solar preferences saved', {
      description: touEnabled
        ? `Peak window ${String(peakStart).padStart(2, '0')}:00–${String(peakEnd).padStart(2, '0')}:00 active`
        : 'Standard flat rate active',
    });
  }

  function handleGeo() {
    if (!navigator.geolocation) {
      toast.error('Geolocation is unavailable in this browser');
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        const lat = +pos.coords.latitude.toFixed(4);
        const lon = +pos.coords.longitude.toFixed(4);
        const label = `${lat.toFixed(2)}, ${lon.toFixed(2)}`;
        setCity(label);
        onSavePrefs({ ...prefs, lat, lon, city: label });
        toast.success('Location updated for solar forecast', { description: label });
      },
      () => {
        setLocating(false);
        toast.error('Location permission denied');
      }
    );
  }

  function handleToggleToastAlerts() {
    const next = !toastAlertsEnabled;
    onSavePrefs({ ...prefs, toastAlerts: next });
    if (next) {
      toast.success('Live toast alerts enabled');
    } else {
      toast('Live toast alerts muted');
    }
  }

  function handleToggleSoundAlerts() {
    const next = !soundAlertsEnabled;
    onSavePrefs({ ...prefs, soundAlerts: next });
    if (next) {
      playOutageChime();
      toast.success('Subtle outage sound chime enabled');
    } else {
      toast('Outage sound chime disabled');
    }
  }

  function handleTestChime() {
    const ok = playOutageChime();
    if (ok) {
      toast.success('Played outage test chime');
    } else {
      toast.error('Web Audio is not supported in this browser');
    }
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 min-w-0">
      {/* 1. TELEMETRY & LATENCY DIAGNOSTICS (lg:col-span-7) */}
      <GlassCard className="lg:col-span-7 flex flex-col justify-between min-w-0 overflow-hidden">
        <div>
          <div className="px-4 md:px-5 pt-4 md:pt-5 pb-3.5 border-b border-[var(--sep)] flex flex-wrap items-end justify-between gap-3">
            <div className="min-w-0">
              <div className="kicker">TELEMETRY DIAGNOSTICS</div>
              <h2 className="font-display text-[17px] md:text-[18px] font-bold text-[var(--txt-1)] mt-1 leading-tight truncate">
                EyeBond Collector &amp; Storage
              </h2>
            </div>
            <div className="flex items-center gap-2 mono text-[11px] shrink-0">
              <span
                className="w-2 h-2 rounded-full animate-live-dot"
                style={{ backgroundColor: snap?.connected ? 'var(--battery)' : 'var(--solar)' }}
              />
              <span
                className="font-semibold"
                style={{ color: snap?.connected ? 'var(--battery)' : 'var(--solar)' }}
              >
                {snap?.connected ? 'Connected' : snap?.state || 'Connecting'}
              </span>
              <span className="text-[var(--txt-3)]">
                · Up {fmtUptime(snap?.uptime_s)} · {snap?.poll_interval ?? 2.0}s
              </span>
            </div>
          </div>

          <div className="p-4 md:p-5 space-y-4">
            {/* Live SVG RTT Latency Sparkline */}
            <RttSparkline values={rttValues} />

            {/* Dual-Socket & Read-Only Status Strip */}
            <div className="grid grid-cols-1 sm:grid-cols-2 divide-y sm:divide-y-0 sm:divide-x divide-[var(--sep)] rounded-xl border border-[var(--sep)] bg-[var(--surface-0)]/55 overflow-hidden">
              <div className="px-3.5 py-2.5 min-w-0">
                <div className="kicker">SMARTESS COEXISTENCE</div>
                <div className="mt-1 inline-flex items-center gap-1.5 mono text-[12px] font-semibold text-[var(--battery)]">
                  <span className="w-1.5 h-1.5 rounded-full bg-[var(--battery)]" />
                  Dual-Socket Active
                </div>
              </div>
              <div className="px-3.5 py-2.5 min-w-0">
                <div className="kicker">WRITE PROTECTION</div>
                <div className="mt-1 inline-flex items-center gap-1.5 mono text-[12px] font-semibold text-[var(--battery)]">
                  <span className="w-1.5 h-1.5 rounded-full bg-[var(--battery)]" />
                  Strictly Read-Only
                </div>
              </div>
            </div>

            {/* Logger & SQLite Diagnostics Ledger */}
            <div className="divide-y divide-[var(--sep)] border-t border-[var(--sep)] text-[12px] md:text-[12.5px]">
              {[
                ['Collector PN', col?.pn || '—'],
                ['Logger LAN IP', col?.logger_ip || '—'],
                [
                  'Firmware / Hardware',
                  col?.firmware ? `${col.firmware} / ${col.hardware || '—'}` : '—',
                ],
                ['Serial Link', col?.baudrate || '—'],
                ['SQLite Database Size', fmtBytes(db?.size_bytes)],
                [
                  'Automated Daily Backup',
                  db?.last_backup
                    ? `${db.last_backup.file} (${fmtBytes(db.last_backup.size_bytes)} · ${db.last_backup.count}/7 kept)`
                    : 'Scheduled (runs daily)',
                ],
                [
                  'Recorded Samples / Hours',
                  `${(db?.samples ?? 0).toLocaleString()} / ${(db?.hours ?? 0).toLocaleString()}h`,
                ],
                [
                  'Backend Release',
                  snap?.version?.sha
                    ? `${snap.version.sha}${snap.version.branch ? ` · ${snap.version.branch}` : ''}${
                        snap.version.deployed_at
                          ? ` (${new Date(snap.version.deployed_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })})`
                          : ''
                      }`
                    : '—',
                ],
              ].map(([k, v]) => (
                <div key={k} className="py-2.5 flex items-baseline justify-between gap-3 min-w-0">
                  <span className="text-[var(--txt-2)] leading-snug shrink-0">{k}</span>
                  <span className="font-medium mono text-right leading-snug text-[var(--txt-1)] min-w-0 break-words [overflow-wrap:anywhere]">
                    {v}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* CSV Export Footer */}
        <div className="px-4 md:px-5 py-3.5 border-t border-[var(--sep)] bg-[var(--surface-0)]/45 flex items-center justify-between gap-3 flex-wrap">
          <div className="min-w-0">
            <div className="kicker">ARCHIVE EXPORT</div>
            <div className="text-[12px] text-[var(--txt-2)] mt-0.5">
              Download full SQLite telemetry ledger as CSV
            </div>
          </div>
          <motion.button
            whileTap={{ scale: 0.96 }}
            type="button"
            onClick={handleExport}
            disabled={exporting}
            className="rounded-xl border border-[var(--glass-highlight)] bg-[var(--glass-active)] hover:bg-[var(--txt-1)] hover:text-[var(--canvas-1)] text-[var(--txt-1)] px-4 py-2 min-h-[38px] text-[12px] font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer shrink-0 disabled:opacity-50 transition-colors"
          >
            <Download className="w-3.5 h-3.5" />
            {exporting ? 'Exporting…' : 'Download CSV'}
          </motion.button>
        </div>
      </GlassCard>

      {/* 2. DISPLAY, WALL-MOUNT & ALERTS (lg:col-span-5) */}
      <GlassCard className="lg:col-span-5 flex flex-col justify-between min-w-0 overflow-hidden">
        <div>
          <div className="px-4 md:px-5 pt-4 md:pt-5 pb-3.5 border-b border-[var(--sep)]">
            <div className="kicker">SYSTEM CONTROL</div>
            <h2 className="font-display text-[17px] md:text-[18px] font-bold text-[var(--txt-1)] mt-1 leading-tight">
              Display, Wall-Mount &amp; Alerts
            </h2>
          </div>

          {/* Primary Launch Ambient Kiosk Action */}
          <div className="p-4 md:p-5 border-b border-[var(--sep)]">
            <motion.button
              whileTap={{ scale: 0.985 }}
              type="button"
              onClick={onOpenKiosk}
              className="w-full text-left rounded-xl border border-[var(--glass-highlight)] bg-[var(--surface-0)]/90 hover:border-[var(--solar)] p-4 cursor-pointer transition-colors group"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="kicker text-[var(--solar)] inline-flex items-center gap-1.5">
                    <Maximize2 className="w-3 h-3" />
                    AMBIENT WALL-MOUNT
                  </div>
                  <div className="font-display text-[16px] font-bold text-[var(--txt-1)] mt-1">
                    Launch Ambient Kiosk Mode
                  </div>
                  <div className="text-[12px] text-[var(--txt-2)] mt-1 leading-relaxed">
                    Full-screen OLED instrument cluster for iPad, tablet &amp; desktop displays.
                  </div>
                </div>
                <span className="w-8 h-8 rounded-lg border border-[var(--sep)] bg-[var(--surface-2)] grid place-items-center text-[var(--txt-1)] group-hover:bg-[var(--solar)] group-hover:text-black group-hover:border-transparent transition-colors shrink-0">
                  <ArrowUpRight className="w-4 h-4" />
                </span>
              </div>
            </motion.button>
          </div>

          {/* Tactile Braun Control Rows */}
          <div className="divide-y divide-[var(--sep)]">
            {/* Keep Screen Awake */}
            <div className="px-4 md:px-5 py-4 flex items-center justify-between gap-4">
              <div className="min-w-0">
                <div className="text-[13px] font-semibold text-[var(--txt-1)] leading-snug">
                  Keep Screen Awake
                </div>
                <div className="text-[11.5px] text-[var(--txt-2)] leading-snug mt-0.5">
                  {wakeLockSupported
                    ? wakeLockActive
                      ? 'Wake Lock active — display stays lit.'
                      : 'Prevent display auto-sleep while monitoring.'
                    : 'Wake Lock API unsupported in this browser context.'}
                </div>
              </div>
              <BraunSwitch
                checked={wakeLockActive}
                disabled={!wakeLockSupported}
                accent="var(--battery)"
                onChange={onToggleWakeLock}
                ariaLabel="Toggle Keep Screen Awake"
              />
            </div>

            {/* Live Toast Notifications */}
            <div className="px-4 md:px-5 py-4 flex items-center justify-between gap-4">
              <div className="min-w-0">
                <div className="text-[13px] font-semibold text-[var(--txt-1)] leading-snug">
                  Live Toast Notifications
                </div>
                <div className="text-[11.5px] text-[var(--txt-2)] leading-snug mt-0.5">
                  Instant alerts for grid outages, restoration &amp; solar milestones.
                </div>
              </div>
              <BraunSwitch
                checked={toastAlertsEnabled}
                accent="var(--solar)"
                onChange={handleToggleToastAlerts}
                ariaLabel="Toggle Live Toast Notifications"
              />
            </div>

            {/* Outage Audio Chime + Test Chime */}
            <div className="px-4 md:px-5 py-4 space-y-3">
              <div className="flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="text-[13px] font-semibold text-[var(--txt-1)] leading-snug">
                    Outage Audio Chime
                  </div>
                  <div className="text-[11.5px] text-[var(--txt-2)] leading-snug mt-0.5">
                    Soft two-tone Web Audio chime when utility grid drops or restores.
                  </div>
                </div>
                <BraunSwitch
                  checked={soundAlertsEnabled}
                  accent="var(--grid)"
                  onChange={handleToggleSoundAlerts}
                  ariaLabel="Toggle Outage Audio Chime"
                />
              </div>

              <div className="flex items-center justify-between pt-2.5 border-t border-[var(--sep)]">
                <span className="mono text-[10.5px] text-[var(--txt-3)]">
                  D5 → A4 · Web Audio Synth
                </span>
                <motion.button
                  whileTap={{ scale: 0.95 }}
                  type="button"
                  onClick={handleTestChime}
                  className="rounded-lg border border-[var(--glass-border)] hover:border-[var(--glass-highlight)] bg-[var(--surface-0)] px-3 py-1.5 mono text-[11px] font-semibold text-[var(--txt-2)] hover:text-[var(--txt-1)] inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                >
                  <Volume2 className="w-3.5 h-3.5 text-[var(--grid)]" />
                  Test Chime
                </motion.button>
              </div>
            </div>
          </div>
        </div>
      </GlassCard>

      {/* 3. TARIFF, PEAK HOURS & ROI (lg:col-span-7) */}
      <GlassCard className="lg:col-span-7 flex flex-col justify-between min-w-0 overflow-hidden">
        <div>
          <div className="px-4 md:px-5 pt-4 md:pt-5 pb-3.5 border-b border-[var(--sep)] flex flex-wrap items-end justify-between gap-2">
            <div className="min-w-0">
              <div className="kicker">TARIFF &amp; ROI ANALYTICS</div>
              <h2 className="font-display text-[17px] md:text-[18px] font-bold text-[var(--txt-1)] mt-1 leading-tight">
                Electricity Tariff, Peak Hours &amp; Payback
              </h2>
            </div>
            <span className="mono text-[10.5px] text-[var(--txt-3)] shrink-0">
              Stored locally in browser
            </span>
          </div>

          <div className="p-4 md:p-5 space-y-4">
            {/* Core Tariff, Location & kWp Form Grid */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div className="min-w-0">
                <label className="block kicker mb-1.5">CURRENCY</label>
                <input
                  className="glass-input min-h-[40px]"
                  value={curr}
                  onChange={(e) => setCurr(e.target.value)}
                  placeholder="USD"
                />
              </div>

              <div className="min-w-0">
                <label className="block kicker mb-1.5">STANDARD RATE / KWH</label>
                <input
                  className="glass-input min-h-[40px]"
                  type="number"
                  step="0.01"
                  value={rate}
                  onChange={(e) => setRate(e.target.value)}
                />
              </div>

              <div className="min-w-0">
                <label className="block kicker mb-1.5">CITY OR GPS (LAT, LON)</label>
                <div className="flex gap-2">
                  <input
                    className="glass-input min-h-[40px] flex-1 min-w-0"
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                    placeholder="London"
                  />
                  <motion.button
                    whileTap={{ scale: 0.95 }}
                    type="button"
                    onClick={handleGeo}
                    disabled={locating}
                    title="Use My Location"
                    className="rounded-[10px] border border-[var(--glass-border)] hover:border-[var(--solar)] bg-[var(--surface-0)] px-3 min-h-[40px] text-[11.5px] mono font-semibold text-[var(--txt-2)] hover:text-[var(--txt-1)] inline-flex items-center gap-1.5 cursor-pointer shrink-0 disabled:opacity-50 transition-colors"
                  >
                    <LocateFixed className="w-3.5 h-3.5 text-[var(--solar)]" />
                    <span className="hidden sm:inline">{locating ? 'Locating…' : 'Use GPS'}</span>
                  </motion.button>
                </div>
              </div>

              <div className="min-w-0">
                <label className="block kicker mb-1.5">ROOF ARRAY CAPACITY (KWP)</label>
                <input
                  className="glass-input min-h-[40px]"
                  type="number"
                  step="0.05"
                  value={kwp}
                  onChange={(e) => setKwp(e.target.value)}
                />
              </div>
            </div>

            {/* Expandable Time-of-Use Peak Tariff */}
            <div className="rounded-xl border border-[var(--sep)] bg-[var(--surface-0)]/55 p-4">
              <div className="flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="text-[13px] font-semibold text-[var(--txt-1)]">
                    Time-of-Use Peak Tariff
                  </div>
                  <div className="text-[11.5px] text-[var(--txt-3)] mt-0.5">
                    Apply peak pricing during utility evening hours (e.g. 18:00–22:00)
                  </div>
                </div>
                <BraunSwitch
                  checked={touEnabled}
                  accent="var(--solar)"
                  onChange={() => setTouEnabled((v) => !v)}
                  ariaLabel="Toggle Time-of-Use Peak Tariff"
                />
              </div>

              <AnimatePresence initial={false}>
                {touEnabled && (
                  <motion.div
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: 'auto' }}
                    exit={{ opacity: 0, height: 0 }}
                    transition={{ duration: 0.22 }}
                    className="overflow-hidden"
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-3.5 mt-3.5 border-t border-[var(--sep)]">
                      <div className="min-w-0">
                        <label className="block kicker mb-1.5">PEAK RATE / KWH</label>
                        <input
                          className="glass-input min-h-[38px]"
                          type="number"
                          step="0.01"
                          value={peakRate}
                          onChange={(e) => setPeakRate(e.target.value)}
                          placeholder="75"
                        />
                      </div>
                      <div className="min-w-0">
                        <label className="block kicker mb-1.5">PEAK START</label>
                        <select
                          className="glass-input min-h-[38px]"
                          value={peakStart}
                          onChange={(e) => setPeakStart(Number(e.target.value))}
                        >
                          {HOURS.map((h) => (
                            <option
                              key={h}
                              value={h}
                              className="bg-[var(--canvas-2)] text-[var(--txt-1)]"
                            >
                              {fmtHourLabel(h)}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="min-w-0">
                        <label className="block kicker mb-1.5">PEAK END</label>
                        <select
                          className="glass-input min-h-[38px]"
                          value={peakEnd}
                          onChange={(e) => setPeakEnd(Number(e.target.value))}
                        >
                          {HOURS.map((h) => (
                            <option
                              key={h}
                              value={h}
                              className="bg-[var(--canvas-2)] text-[var(--txt-1)]"
                            >
                              {fmtHourLabel(h)}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            {/* System Investment Cost (ROI Payback) */}
            <div className="rounded-xl border border-[var(--sep)] bg-[var(--surface-0)]/55 p-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-2.5">
                <div className="min-w-0">
                  <div className="text-[13px] font-semibold text-[var(--txt-1)]">
                    System Investment Cost ({(curr.trim() || 'USD').toUpperCase()})
                  </div>
                  <div className="text-[11.5px] text-[var(--txt-3)] mt-0.5">
                    Optional — unlocks ROI payback bar &amp; remaining breakeven on History
                  </div>
                </div>
              </div>
              <input
                className="glass-input min-h-[40px]"
                type="number"
                min="0"
                step="100"
                value={systemCost}
                onChange={(e) => setSystemCost(e.target.value)}
                placeholder="e.g. 12000 (leave blank to hide)"
              />
            </div>
          </div>
        </div>

        {/* Save Footer */}
        <div className="px-4 md:px-5 py-3.5 border-t border-[var(--sep)] bg-[var(--surface-0)]/45 flex items-center gap-2.5 flex-wrap">
          <motion.button
            whileTap={{ scale: 0.96 }}
            type="button"
            onClick={handleSavePrefs}
            className="rounded-xl bg-[var(--txt-1)] text-[var(--canvas-1)] hover:opacity-90 px-5 py-2 min-h-[40px] text-[12.5px] font-semibold cursor-pointer flex-1 sm:flex-initial inline-flex items-center justify-center transition-opacity"
          >
            Save Preferences
          </motion.button>
          <motion.button
            whileTap={{ scale: 0.96 }}
            type="button"
            onClick={handleGeo}
            disabled={locating}
            className="rounded-xl border border-[var(--glass-border)] hover:border-[var(--glass-highlight)] px-4 py-2 min-h-[40px] text-[12.5px] font-semibold text-[var(--txt-2)] hover:text-[var(--txt-1)] inline-flex items-center justify-center gap-1.5 cursor-pointer flex-1 sm:flex-initial disabled:opacity-50 transition-colors"
          >
            <LocateFixed className="w-3.5 h-3.5 text-[var(--solar)]" />
            {locating ? 'Locating…' : 'Use My Location'}
          </motion.button>
        </div>
      </GlassCard>

      {/* 4. REMOTE TAILSCALE CONNECTION (lg:col-span-5) */}
      <GlassCard className="lg:col-span-5 flex flex-col justify-between min-w-0 overflow-hidden">
        <div>
          <div className="px-4 md:px-5 pt-4 md:pt-5 pb-3.5 border-b border-[var(--sep)]">
            <div className="kicker">NETWORK UPLINK</div>
            <h2 className="font-display text-[17px] md:text-[18px] font-bold text-[var(--txt-1)] mt-1 leading-tight">
              Remote Tailscale Connection
            </h2>
            <div className="mono text-[11px] text-[var(--grid)] mt-1.5 break-all">
              {apiBase ? `Remote · ${apiBase}` : 'Active · Same-Origin LAN'}
            </div>
          </div>

          <div className="p-4 md:p-5 space-y-4">
            <p className="text-[12px] text-[var(--txt-2)] leading-relaxed">
              Connect a remotely hosted frontend (e.g. Vercel) to your home backend via{' '}
              <code className="mono break-all text-[var(--txt-1)]">
                Tailscale Funnel
              </code>{' '}
              or a reverse proxy, or leave blank for same-origin LAN access.
            </p>

            <div className="space-y-3.5">
              <div className="min-w-0">
                <label className="block kicker mb-1.5">BACKEND HTTPS URL</label>
                <input
                  className="glass-input min-h-[40px]"
                  type="url"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://your-host.your-tailnet.ts.net"
                />
              </div>

              <div className="min-w-0">
                <label className="block kicker mb-1.5">SESSION / API TOKEN</label>
                <div className="relative">
                  <input
                    className="glass-input min-h-[40px] pr-10"
                    type={showToken ? 'text' : 'password'}
                    value={token}
                    onChange={(e) => setToken(e.target.value)}
                    placeholder="Managed automatically by login"
                  />
                  <button
                    type="button"
                    onClick={() => setShowToken((v) => !v)}
                    aria-label={showToken ? 'Hide token' : 'Show token'}
                    className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 rounded-lg grid place-items-center text-[var(--txt-3)] hover:text-[var(--txt-1)] cursor-pointer transition-colors"
                  >
                    {showToken ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="px-4 md:px-5 py-3.5 border-t border-[var(--sep)] bg-[var(--surface-0)]/45 flex flex-col gap-2.5">
          <div className="flex items-center gap-2 flex-wrap">
            <motion.button
              whileTap={{ scale: 0.96 }}
              type="button"
              onClick={() => {
                const cleaned = url.trim().replace(/\/+$/, '');
                onSaveConnection(cleaned, token.trim());
                toast.success('Connection saved — reconnecting…', {
                  description: cleaned || 'Same-Origin LAN',
                });
              }}
              className="rounded-xl bg-[var(--txt-1)] text-[var(--canvas-1)] hover:opacity-90 px-4 py-2 min-h-[40px] text-[12.5px] font-semibold cursor-pointer flex-1 inline-flex items-center justify-center transition-opacity"
            >
              Save &amp; Reconnect
            </motion.button>

            <motion.button
              whileTap={{ scale: 0.96 }}
              type="button"
              onClick={() => {
                setUrl('');
                setToken('');
                onResetConnection();
                toast.info('Connection reset to default');
              }}
              className="rounded-xl border border-[var(--glass-border)] hover:border-[var(--glass-highlight)] px-4 py-2 min-h-[40px] text-[12.5px] font-semibold text-[var(--txt-2)] hover:text-[var(--txt-1)] cursor-pointer inline-flex items-center justify-center transition-colors"
            >
              Reset Default
            </motion.button>
          </div>

          {authEnabled && (
            <motion.button
              whileTap={{ scale: 0.97 }}
              type="button"
              onClick={() => {
                toast('Signed out of Solara');
                onSignOut();
              }}
              className="w-full rounded-xl border border-[var(--danger)]/30 hover:bg-[var(--danger)]/10 px-4 py-2 min-h-[38px] text-[12px] font-semibold text-[var(--danger)] inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign Out Session
            </motion.button>
          )}
        </div>
      </GlassCard>
    </div>
  );
}
