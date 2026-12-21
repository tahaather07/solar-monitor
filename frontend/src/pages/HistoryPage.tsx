import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Clock,
  RotateCcw,
} from 'lucide-react';
import { GlassCard } from '../components/GlassCard';
import { SpringNumber } from '../components/SpringNumber';
import { SolarCalendarHeatmap } from '../components/SolarCalendarHeatmap';
import { EnergySankeyBar } from '../components/EnergySankeyBar';
import { DEFAULT_BATTERY_KWH } from '../config';
import type { HistoryResponse, SystemEvent, UserPrefs } from '../types';
import {
  calcCo2Kg,
  calcTrees,
  cn,
  fmtCurrencyAmount,
  fmtIsoDate,
  fmtKwh,
  fmtW,
  getEffectiveRate,
  isPeakHour,
} from '../utils';
import {
  computeLeftBounds,
  computeSocDomain,
  getVisibleSlice,
  PinnedLeftAxis,
  PinnedRightSocAxis,
  useScrollableChartZoom,
  useZoomSeries,
} from '../hooks/useChartZoom';
import { useChartTooltipGuard } from '../hooks/useChartTooltipGuard';

interface Props {
  apiFetch: <T>(path: string) => Promise<T>;
  events: SystemEvent[];
  prefs: UserPrefs;
  batteryKwh?: number;
}

const RANGES = ['day', 'month', 'year', 'total'] as const;
type RangeKey = (typeof RANGES)[number];

const SERIES_CFG = [
  { key: 'Solar', color: 'var(--solar)' },
  { key: 'Load', color: 'var(--load)' },
  { key: 'Charge', color: 'var(--charge)' },
  { key: 'Bat Use', color: 'var(--discharge)' },
  { key: 'Grid', color: 'var(--grid)' },
  { key: 'SOC %', color: 'var(--battery)' },
] as const;

type SeriesKey = (typeof SERIES_CFG)[number]['key'];

const EVENT_FILTERS = ['All', 'Outages', 'Battery', 'Mode', 'Faults'] as const;
type EventFilter = (typeof EVENT_FILTERS)[number];

function fmtDurationSeconds(sec: number | null | undefined): string {
  if (!sec || sec <= 0 || !Number.isFinite(sec)) return '—';
  const total = Math.round(sec);
  const d = Math.floor(total / 86400);
  const h = Math.floor((total % 86400) / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m > 0) return `${m}m ${s > 0 ? `${s}s` : ''}`.trim();
  return `${s}s`;
}

function fmtCo2(kg: number): string {
  if (!Number.isFinite(kg)) return '—';
  if (kg >= 1000) return `${(kg / 1000).toFixed(2)} t`;
  return `${kg >= 100 ? kg.toFixed(0) : kg.toFixed(1)} kg`;
}

function formatBestLabel(label: string | null | undefined, range: RangeKey): string {
  if (!label) return '—';
  if (range === 'day') return label.includes(':') ? label : `${label.padStart(2, '0')}:00`;
  if (range === 'month') return `Day ${label}`;
  return label;
}

function HistoryTooltip({
  active,
  payload,
  label,
  unit = 'kWh',
  suppressed,
}: {
  active?: boolean;
  payload?: Array<{ name: string; value: number; color: string }>;
  label?: string;
  unit?: string;
  suppressed?: boolean;
}) {
  if (!active || suppressed || !payload?.length) return null;
  return (
    <div className="rounded-xl border border-[var(--glass-border)] bg-[var(--surface-elevated)] backdrop-blur-xl px-3.5 py-2.5 text-[11.5px] mono shadow-2xl min-w-[168px]">
      <div className="text-[var(--txt-1)] font-semibold mb-1.5 pb-1.5 border-b border-[var(--sep)] flex items-center justify-between gap-3">
        <span>{label}</span>
        <span className="kicker">{unit}</span>
      </div>
      <div className="flex flex-col gap-1">
        {payload.map((entry) => {
          const val = Number(entry.value);
          const display =
            entry.name === 'SOC %'
              ? `${Math.round(val)}%`
              : entry.name === 'Bat Use'
                ? `−${Math.abs(val).toFixed(2)} ${unit}`
                : `${entry.name === 'Charge' && val > 0 ? '+' : ''}${val.toFixed(2)} ${unit}`;
          return (
            <div key={entry.name} className="flex items-center justify-between gap-4">
              <span className="flex items-center gap-1.5 text-[var(--txt-2)]">
                <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: entry.color }} />
                {entry.name}
              </span>
              <span className="font-semibold text-[var(--txt-1)]">{display}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function classifyEvent(ev: SystemEvent): Exclude<EventFilter, 'All'> {
  const k = (ev.kind || '').toLowerCase();
  const t = (ev.title || '').toLowerCase();
  if (
    k.includes('outage') ||
    k.includes('restore') ||
    k.includes('grid') ||
    t.includes('outage') ||
    t.includes('grid lost') ||
    t.includes('grid restor')
  ) {
    return 'Outages';
  }
  if (k.includes('bat') || k.includes('soc') || t.includes('battery')) {
    return 'Battery';
  }
  if (k.includes('mode') || t.includes('switched to') || t.includes('mode')) {
    return 'Mode';
  }
  if (
    k.includes('fault') ||
    k.includes('warn') ||
    k.includes('high_load') ||
    t.includes('fault') ||
    ev.severity === 'danger'
  ) {
    return 'Faults';
  }
  return 'Mode';
}

function eventVisual(ev: SystemEvent) {
  const k = (ev.kind || '').toLowerCase();
  const t = (ev.title || '').toLowerCase();
  if (k.includes('outage') || t.includes('outage') || t.includes('grid lost')) {
    return { color: 'var(--danger)', badge: 'OUTAGE' };
  }
  if (k.includes('restore') || t.includes('restor') || t.includes('grid back')) {
    return { color: 'var(--battery)', badge: 'RESTORED' };
  }
  if (k.includes('bat') || k.includes('soc') || t.includes('battery')) {
    return { color: 'var(--solar)', badge: 'BATTERY' };
  }
  if (
    k.includes('fault') ||
    k.includes('warn') ||
    k.includes('high_load') ||
    t.includes('fault') ||
    ev.severity === 'danger' ||
    ev.severity === 'warning'
  ) {
    const danger = ev.severity === 'danger';
    return {
      color: danger ? 'var(--danger)' : 'var(--solar)',
      badge: danger ? 'FAULT' : 'WARNING',
    };
  }
  const ok = ev.severity === 'success';
  return {
    color: ok ? 'var(--battery)' : 'var(--load)',
    badge: ok ? 'OK' : 'MODE',
  };
}

export function HistoryPage({
  apiFetch,
  events,
  prefs,
  batteryKwh = DEFAULT_BATTERY_KWH,
}: Props) {
  const [range, setRange] = useState<RangeKey>('day');
  const [anchor, setAnchor] = useState(() => new Date());
  const [data, setData] = useState<HistoryResponse | null>(null);
  const [err, setErr] = useState('');
  const [eventFilter, setEventFilter] = useState<EventFilter>('All');
  const [active, setActive] = useState<Record<SeriesKey, boolean>>({
    Solar: true,
    Load: true,
    Charge: true,
    'Bat Use': true,
    Grid: true,
    'SOC %': true,
  });

  useEffect(() => {
    let cancelled = false;
    setErr('');
    apiFetch<HistoryResponse>(`/api/history?range=${range}&date=${fmtIsoDate(anchor)}`)
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((e: Error) => {
        if (!cancelled) setErr(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [apiFetch, range, anchor]);

  function shift(dir: number) {
    setAnchor((prev) => {
      const next = new Date(prev);
      if (range === 'day') next.setDate(next.getDate() + dir);
      else if (range === 'month') next.setMonth(next.getMonth() + dir);
      else if (range === 'year') next.setFullYear(next.getFullYear() + dir);
      return next;
    });
  }

  function jumpToToday() {
    setAnchor(new Date());
  }

  function handleHeatmapDrillDown(target: number) {
    if (range === 'month') {
      setAnchor(new Date(anchor.getFullYear(), anchor.getMonth(), target));
      setRange('day');
    } else if (range === 'year') {
      setAnchor(new Date(anchor.getFullYear(), Math.max(0, target - 1), 1));
      setRange('month');
    }
  }

  function toggleSeries(k: SeriesKey) {
    setActive((prev) => {
      const next = { ...prev, [k]: !prev[k] };
      return Object.values(next).some(Boolean) ? next : prev;
    });
  }

  const isHistoricalDate = useMemo(() => {
    if (range === 'total') return false;
    const now = new Date();
    if (range === 'day') return fmtIsoDate(anchor) !== fmtIsoDate(now);
    if (range === 'month') {
      return anchor.getFullYear() !== now.getFullYear() || anchor.getMonth() !== now.getMonth();
    }
    return anchor.getFullYear() !== now.getFullYear();
  }, [anchor, range]);

  const dateIso = fmtIsoDate(anchor);
  const zoom = useScrollableChartZoom(
    range === 'day' ? 240 : range === 'month' ? 180 : (data?.buckets.length ?? 24),
    `${range}-${dateIso}`,
    250,
    range === 'day' ? 16 : 10
  );
  const tooltipGuard = useChartTooltipGuard({
    scale: zoom.scale,
    scrollerRef: zoom.scrollerRef,
  });
  const { series: zoomSeries, badge: zoomBadge } = useZoomSeries(
    apiFetch,
    range,
    dateIso,
    zoom.scale,
    range === 'day' || range === 'month'
  );

  const chartData = useMemo(() => {
    if (zoomSeries && zoomSeries.buckets.length > 0) {
      return zoomSeries.buckets.map((b) => ({
        name: b.label,
        Solar: b.pv,
        Load: b.load,
        Charge: b.bat_chg,
        'Bat Use': b.bat_dis !== null ? -Math.abs(b.bat_dis) : null,
        Grid: b.grid,
        'SOC %': b.soc,
      }));
    }
    return (data?.buckets ?? []).map((b) => ({
      name: range === 'day' ? `${b.label}:00` : b.label,
      Solar: Number((b.pv || 0).toFixed(3)),
      Load: Number((b.load || 0).toFixed(3)),
      Charge: Number((b.bat_chg || 0).toFixed(3)),
      'Bat Use': -Number((b.bat_dis || 0).toFixed(3)),
      Grid: Number((b.grid || 0).toFixed(3)),
      'SOC %': b.min_soc !== null && b.max_soc !== null ? Math.round((b.min_soc + b.max_soc) / 2) : null,
    }));
  }, [data, range, zoomSeries]);

  const { leftDomain, leftTicks, socDomain } = useMemo(() => {
    const visible = getVisibleSlice(chartData, zoom.visStartFrac, zoom.visEndFrac);
    let hi = 0;
    let lo = 0;
    const socs: Array<number | null> = [];
    for (const d of visible) {
      if (active.Solar) hi = Math.max(hi, d.Solar || 0);
      if (active.Load) hi = Math.max(hi, d.Load || 0);
      if (active.Charge) hi = Math.max(hi, d.Charge || 0);
      if (active['Bat Use']) lo = Math.min(lo, d['Bat Use'] || 0);
      if (active.Grid) hi = Math.max(hi, d.Grid || 0);
      socs.push(d['SOC %']);
    }
    const lb = computeLeftBounds(lo, hi, 0.2);
    return {
      leftDomain: lb.domain,
      leftTicks: lb.ticks,
      socDomain: computeSocDomain(socs, zoom.isZoomed),
    };
  }, [active, chartData, zoom.isZoomed, zoom.visStartFrac, zoom.visEndFrac]);

  const sum = data?.summary;
  const selfKwh = sum ? Math.max(0, (sum.load_kwh || 0) - (sum.grid_kwh || 0)) : 0;

  // Financial, TOU Peak & Eco Intelligence
  const financials = useMemo(() => {
    const baseRate = prefs.rate || 0;
    const touActiveOnDay =
      range === 'day' && Boolean(prefs.touEnabled) && (data?.buckets?.length ?? 0) > 0;

    let moneySaved = selfKwh * baseRate;
    let gridBill = (sum?.grid_kwh ?? 0) * baseRate;
    let peakAvoidedKwh = 0;

    if (touActiveOnDay && data?.buckets) {
      let savedSum = 0;
      let billSum = 0;
      let peakAvoid = 0;
      for (const b of data.buckets) {
        const hr = parseInt(b.label, 10);
        if (!Number.isFinite(hr)) continue;
        const rate = getEffectiveRate(hr, prefs);
        const hrSelf = Math.max(0, (b.load || 0) - (b.grid || 0));
        savedSum += hrSelf * rate;
        billSum += (b.grid || 0) * rate;
        if (isPeakHour(hr, prefs)) {
          peakAvoid += hrSelf;
        }
      }
      moneySaved = savedSum;
      gridBill = billSum;
      peakAvoidedKwh = peakAvoid;
    }

    const cleanKwh = Math.max(sum?.pv_kwh ?? 0, selfKwh);
    const co2Kg = calcCo2Kg(cleanKwh);
    const trees = calcTrees(cleanKwh);

    const systemCost = prefs.systemCost && prefs.systemCost > 0 ? prefs.systemCost : 0;
    const roiPct = systemCost > 0 ? Math.min(100, (moneySaved / systemCost) * 100) : 0;
    const roiRemaining = systemCost > 0 ? Math.max(0, systemCost - moneySaved) : 0;

    return {
      touActiveOnDay,
      moneySaved,
      gridBill,
      peakAvoidedKwh,
      co2Kg,
      trees,
      systemCost,
      roiPct,
      roiRemaining,
    };
  }, [data?.buckets, prefs, range, selfKwh, sum?.grid_kwh, sum?.pv_kwh]);

  // Outage & System Events Intelligence
  const eventStats = useMemo(() => {
    let outageStarts = 0;
    let restoredCount = 0;
    let longestSec = 0;
    let totalSec = 0;

    const counts: Record<EventFilter, number> = {
      All: events.length,
      Outages: 0,
      Battery: 0,
      Mode: 0,
      Faults: 0,
    };

    for (const ev of events) {
      const cat = classifyEvent(ev);
      counts[cat] += 1;

      const k = (ev.kind || '').toLowerCase();
      const t = (ev.title || '').toLowerCase();
      if (k === 'grid_outage' || (k.includes('outage') && !k.includes('restore')) || t.includes('outage started')) {
        outageStarts += 1;
      }
      if (k === 'grid_restored' || k.includes('restore')) {
        restoredCount += 1;
        if (typeof ev.duration_s === 'number' && ev.duration_s > 0) {
          totalSec += ev.duration_s;
          if (ev.duration_s > longestSec) longestSec = ev.duration_s;
        }
      }
    }

    return {
      outagesLogged: Math.max(outageStarts, restoredCount),
      longestSec,
      totalSec,
      counts,
    };
  }, [events]);

  const filteredEvents = useMemo(() => {
    if (eventFilter === 'All') return events;
    return events.filter((ev) => classifyEvent(ev) === eventFilter);
  }, [eventFilter, events]);

  const showHeatmapRow = (range === 'month' || range === 'year') && (data?.buckets?.length ?? 0) > 0;

  return (
    <div className="flex flex-col gap-4 min-w-0">
      {/* 1. TOP COMMAND BAR: RANGE SEGMENTED SWITCH + DATE STEPPER */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2.5">
        <div className="rounded-xl border border-[var(--glass-border)] bg-[var(--surface-0)]/85 p-1 w-full md:w-auto grid grid-cols-4 md:inline-flex gap-0.5">
          {RANGES.map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => setRange(r)}
              className={cn(
                'relative px-3.5 py-2 md:py-1.5 min-h-[36px] md:min-h-0 rounded-lg text-[12px] font-semibold capitalize cursor-pointer transition-colors flex items-center justify-center',
                range === r ? 'text-[var(--txt-1)]' : 'text-[var(--txt-2)] hover:text-[var(--txt-1)]'
              )}
            >
              {range === r && (
                <motion.div
                  layoutId="hist-range-pill"
                  transition={{ type: 'spring', stiffness: 460, damping: 34 }}
                  className="absolute inset-0 rounded-lg glass-capsule -z-0"
                />
              )}
              <span className="relative z-10">{r}</span>
            </button>
          ))}
        </div>

        {range !== 'total' && (
          <div className="flex items-center gap-2 w-full md:w-auto">
            <div className="rounded-xl border border-[var(--glass-border)] bg-[var(--surface-0)]/85 p-1 flex-1 md:flex-initial flex items-center justify-between md:justify-center gap-1">
              <motion.button
                type="button"
                whileTap={{ scale: 0.9 }}
                onClick={() => shift(-1)}
                className="w-9 h-9 md:w-8 md:h-8 rounded-lg grid place-items-center text-[var(--txt-2)] hover:bg-[var(--glass-active)] hover:text-[var(--txt-1)] cursor-pointer shrink-0 transition-colors"
                aria-label="Previous"
              >
                <ChevronLeft className="w-4 h-4" />
              </motion.button>
              <span className="mono text-[12px] font-semibold min-w-[126px] text-center truncate px-2 text-[var(--txt-1)]">
                {data?.subtitle || 'Loading…'}
              </span>
              <motion.button
                type="button"
                whileTap={{ scale: 0.9 }}
                onClick={() => shift(1)}
                className="w-9 h-9 md:w-8 md:h-8 rounded-lg grid place-items-center text-[var(--txt-2)] hover:bg-[var(--glass-active)] hover:text-[var(--txt-1)] cursor-pointer shrink-0 transition-colors"
                aria-label="Next"
              >
                <ChevronRight className="w-4 h-4" />
              </motion.button>
            </div>

            <AnimatePresence>
              {isHistoricalDate && (
                <motion.button
                  type="button"
                  initial={{ opacity: 0, scale: 0.9, x: -6 }}
                  animate={{ opacity: 1, scale: 1, x: 0 }}
                  exit={{ opacity: 0, scale: 0.9, x: -6 }}
                  transition={{ type: 'spring', stiffness: 420, damping: 28 }}
                  whileTap={{ scale: 0.95 }}
                  onClick={jumpToToday}
                  className="rounded-xl border border-[var(--glass-border)] bg-[var(--surface-0)]/85 px-3.5 py-2 min-h-[40px] md:min-h-[38px] mono text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--solar)] inline-flex items-center gap-1.5 cursor-pointer hover:bg-[var(--glass-active)] shrink-0 transition-colors"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Today
                </motion.button>
              )}
            </AnimatePresence>
          </div>
        )}
      </div>

      {/* 2. HAIRLINE-DIVIDED 4-COLUMN KPI STRIP */}
      <GlassCard className="min-w-0 overflow-hidden">
        <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-[var(--sep)]">
          {/* Solar Yield */}
          <div className="p-4 md:p-5 min-w-0">
            <div className="kicker inline-flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: 'var(--solar)' }} />
              SOLAR YIELD
            </div>
            <div className="font-display text-[28px] lg:text-[32px] font-bold tracking-tight text-[var(--solar)] mt-2 leading-none tabular truncate">
              <SpringNumber value={sum?.pv_kwh} format={fmtKwh} />
            </div>
            <div className="mono text-[11px] text-[var(--txt-3)] mt-2 truncate">
              Peak {fmtW(sum?.peak_pv_w ?? 0)}
            </div>
          </div>

          {/* House Consumed */}
          <div className="p-4 md:p-5 min-w-0 border-l lg:border-l-0 border-[var(--sep)]">
            <div className="kicker inline-flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: 'var(--load)' }} />
              HOUSE CONSUMED
            </div>
            <div className="font-display text-[28px] lg:text-[32px] font-bold tracking-tight text-[var(--load)] mt-2 leading-none tabular truncate">
              <SpringNumber value={sum?.load_kwh} format={fmtKwh} />
            </div>
            <div className="mono text-[11px] text-[var(--txt-3)] mt-2 truncate">
              Peak {fmtW(sum?.peak_load_w ?? 0)}
            </div>
          </div>

          {/* Grid Import */}
          <div className="p-4 md:p-5 min-w-0">
            <div className="kicker inline-flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: 'var(--grid)' }} />
              GRID IMPORT
            </div>
            <div className="font-display text-[28px] lg:text-[32px] font-bold tracking-tight text-[var(--grid)] mt-2 leading-none tabular truncate">
              <SpringNumber value={sum?.grid_kwh} format={fmtKwh} />
            </div>
            <div className="mono text-[11px] text-[var(--txt-3)] mt-2 truncate">
              {sum?.grid_pct ?? 0}% of load
            </div>
          </div>

          {/* Self-Powered % */}
          <div className="p-4 md:p-5 min-w-0 border-l lg:border-l-0 border-[var(--sep)]">
            <div className="flex items-center justify-between gap-2">
              <span className="kicker inline-flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: 'var(--battery)' }} />
                SELF-POWERED
              </span>
              <span className="mono text-[10px] text-[var(--txt-3)]">
                {sum ? `${Math.round(sum.self_powered_pct)}%` : '—'}
              </span>
            </div>
            <div className="font-display text-[28px] lg:text-[32px] font-bold tracking-tight text-[var(--battery)] mt-2 leading-none tabular truncate">
              <SpringNumber
                value={sum?.self_powered_pct}
                format={(n) => `${n.toFixed(1)}%`}
              />
            </div>
            <div className="mono text-[11px] text-[var(--txt-3)] mt-2 truncate">
              {sum ? `Solar ${sum.direct_solar_pct}% · Bat ${sum.battery_pct}%` : 'Solar + Battery'}
            </div>
          </div>
        </div>
      </GlassCard>

      {/* 3. FULL-WIDTH PINCH-TO-ZOOM ENERGY & SOC LEDGER CHART */}
      <GlassCard data-no-page-swipe="true" className="p-4 md:p-5 min-w-0 overflow-hidden">
        <div className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-3 mb-4 pb-3.5 border-b border-[var(--sep)]">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="kicker">ENERGY LEDGER</span>
              {zoomBadge && (
                <span className="px-2 py-0.5 rounded-md border border-[var(--solar)]/30 bg-[var(--solar)]/10 text-[10px] mono font-semibold text-[var(--solar)] shrink-0">
                  {zoomBadge}
                </span>
              )}
              {zoom.isZoomed && (
                <button
                  type="button"
                  onClick={zoom.reset}
                  className="px-2 py-0.5 rounded-md border border-[var(--glass-border)] bg-[var(--surface-0)] text-[10px] mono font-semibold text-[var(--txt-1)] cursor-pointer shrink-0 hover:bg-[var(--glass-active)]"
                >
                  Reset {zoom.scale.toFixed(1)}×
                </button>
              )}
              {err && <span className="mono text-[11px] text-[var(--danger)]">({err})</span>}
            </div>
            <h2 className="font-display text-[17px] md:text-[19px] font-bold text-[var(--txt-1)] mt-1 leading-tight truncate">
              {data?.title || 'Energy & Battery SOC'}
            </h2>
          </div>

          <div
            data-no-page-swipe="true"
            className="flex items-center gap-1.5 flex-nowrap overflow-x-auto no-scrollbar w-full lg:w-auto pb-0.5"
          >
            {SERIES_CFG.map((s) => (
              <motion.button
                key={s.key}
                type="button"
                whileTap={{ scale: 0.95 }}
                onClick={() => toggleSeries(s.key)}
                className={cn(
                  'px-2.5 py-1 rounded-lg mono text-[11px] font-medium inline-flex items-center gap-1.5 cursor-pointer border transition-all shrink-0 whitespace-nowrap',
                  active[s.key]
                    ? 'border-[var(--glass-highlight)] bg-[var(--glass-active)] text-[var(--txt-1)] opacity-100'
                    : 'border-[var(--sep)] bg-transparent text-[var(--txt-3)] opacity-45 hover:opacity-75'
                )}
              >
                <i className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: s.color }} />
                {s.key}
              </motion.button>
            ))}
          </div>
        </div>

        <div
          {...tooltipGuard.bind}
          className="flex items-stretch w-full h-[255px] md:h-[300px] min-w-0"
        >
          <PinnedLeftAxis
            ticks={leftTicks}
            format={(v) => {
              if (v === 0) return '0';
              const sign = v < 0 ? '−' : '';
              const av = Math.abs(v);
              return `${sign}${av >= 1000 ? `${(av / 1000).toFixed(1)}k` : av < 1 ? av.toFixed(2) : av < 10 ? av.toFixed(1) : Math.round(av)}`;
            }}
          />
          <div
            ref={zoom.scrollerRef}
            data-no-page-swipe="true"
            className="flex-1 min-w-0 h-full overflow-x-auto overflow-y-hidden no-scrollbar select-none"
            style={{ touchAction: 'pan-x pan-y', WebkitOverflowScrolling: 'touch' }}
          >
            <div style={{ width: zoom.chartWidth, height: '100%' }}>
              <ComposedChart
                width={zoom.chartWidth}
                height={zoom.chartHeight}
                data={chartData}
                margin={{ top: 8, right: 6, left: 6, bottom: 2 }}
              >
                <defs>
                  <linearGradient id="hSolar" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--solar)" stopOpacity={0.3} />
                    <stop offset="100%" stopColor="var(--solar)" stopOpacity={0} />
                  </linearGradient>
                  <linearGradient id="hLoad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--load)" stopOpacity={0.2} />
                    <stop offset="100%" stopColor="var(--load)" stopOpacity={0} />
                  </linearGradient>
                  <linearGradient id="hChg" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--charge)" stopOpacity={0.22} />
                    <stop offset="100%" stopColor="var(--charge)" stopOpacity={0} />
                  </linearGradient>
                  <linearGradient id="hDis" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--discharge)" stopOpacity={0.04} />
                    <stop offset="100%" stopColor="var(--discharge)" stopOpacity={0.26} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke="var(--sep)" strokeDasharray="3 4" vertical={false} />
                <XAxis
                  dataKey="name"
                  tick={{ fill: 'var(--txt-3)', fontSize: 10.5 }}
                  tickLine={false}
                  axisLine={false}
                  minTickGap={22}
                />
                <YAxis yAxisId="kwh" hide domain={leftDomain} allowDataOverflow />
                {active['SOC %'] && (
                  <YAxis yAxisId="soc" orientation="right" hide domain={socDomain} allowDataOverflow />
                )}
                {leftDomain[0] < 0 && (
                  <ReferenceLine yAxisId="kwh" y={0} stroke="var(--txt-3)" strokeOpacity={0.38} strokeWidth={1} />
                )}
                {active['SOC %'] && socDomain[0] <= 20 && socDomain[1] >= 20 && (
                  <ReferenceLine
                    yAxisId="soc"
                    y={20}
                    stroke="var(--solar)"
                    strokeDasharray="4 4"
                    strokeOpacity={0.35}
                  />
                )}
                <Tooltip
                  active={tooltipGuard.tooltipActive}
                  content={
                    <HistoryTooltip
                      unit={zoomSeries?.unit || 'kWh'}
                      suppressed={tooltipGuard.suppressed}
                    />
                  }
                />
                {active.Solar && (
                  <Area
                    yAxisId="kwh"
                    type="monotone"
                    dataKey="Solar"
                    stroke="var(--solar)"
                    strokeWidth={2.2}
                    fill="url(#hSolar)"
                    baseValue={0}
                    dot={false}
                    isAnimationActive={false}
                  />
                )}
                {active.Load && (
                  <Area
                    yAxisId="kwh"
                    type="monotone"
                    dataKey="Load"
                    stroke="var(--load)"
                    strokeWidth={2}
                    fill="url(#hLoad)"
                    baseValue={0}
                    dot={false}
                    isAnimationActive={false}
                  />
                )}
                {active.Charge && (
                  <Area
                    yAxisId="kwh"
                    type="monotone"
                    dataKey="Charge"
                    stroke="var(--charge)"
                    strokeWidth={1.7}
                    fill="url(#hChg)"
                    baseValue={0}
                    dot={false}
                    isAnimationActive={false}
                  />
                )}
                {active['Bat Use'] && (
                  <Area
                    yAxisId="kwh"
                    type="monotone"
                    dataKey="Bat Use"
                    stroke="var(--discharge)"
                    strokeWidth={1.7}
                    fill="url(#hDis)"
                    baseValue={0}
                    dot={false}
                    isAnimationActive={false}
                  />
                )}
                {active.Grid && (
                  <Line
                    yAxisId="kwh"
                    type="monotone"
                    dataKey="Grid"
                    stroke="var(--grid)"
                    strokeWidth={1.8}
                    dot={false}
                    isAnimationActive={false}
                  />
                )}
                {active['SOC %'] && (
                  <Line
                    yAxisId="soc"
                    type="monotone"
                    dataKey="SOC %"
                    stroke="var(--battery)"
                    strokeWidth={2}
                    strokeDasharray="5 4"
                    dot={false}
                    connectNulls
                    isAnimationActive={false}
                  />
                )}
              </ComposedChart>
            </div>
          </div>
          {active['SOC %'] && <PinnedRightSocAxis domain={socDomain} />}
        </div>
      </GlassCard>

      {/* 4. ASYMMETRIC 12-COLUMN INTELLIGENCE ROW */}
      {showHeatmapRow ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch min-w-0">
          <div className="lg:col-span-7 min-w-0 flex flex-col">
            <SolarCalendarHeatmap
              mode={range}
              buckets={data?.buckets ?? []}
              anchorDate={anchor}
              subtitle={data?.subtitle}
              onDrillDown={handleHeatmapDrillDown}
              className="flex-1"
            />
          </div>
          {sum && (
            <div className="lg:col-span-5 min-w-0 flex flex-col">
              <EnergySankeyBar
                summary={sum}
                batteryCapacityKwh={batteryKwh}
                className="flex-1"
              />
            </div>
          )}
        </div>
      ) : (
        sum && <EnergySankeyBar summary={sum} batteryCapacityKwh={batteryKwh} />
      )}

      {/* 5. HAIRLINE FINANCIAL, TOU PEAK, ROI & CO2 LEDGER */}
      <GlassCard className="min-w-0 overflow-hidden">
        <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-[var(--sep)]">
          {/* Money Saved */}
          <div className="p-4 md:p-5 min-w-0 flex flex-col justify-between gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="kicker">MONEY SAVED</span>
              {financials.touActiveOnDay && (
                <span className="px-1.5 py-0.5 rounded border border-[var(--solar)]/35 bg-[var(--solar)]/10 mono text-[9px] font-semibold uppercase tracking-[0.08em] text-[var(--solar)] shrink-0">
                  TOU PEAK
                </span>
              )}
            </div>
            <div className="font-display text-[22px] lg:text-[25px] font-bold text-[var(--battery)] leading-none tabular truncate">
              <SpringNumber
                value={sum ? financials.moneySaved : null}
                format={(n) => fmtCurrencyAmount(n, prefs)}
              />
            </div>
            <div className="mono text-[11px] text-[var(--txt-3)] truncate">
              {financials.touActiveOnDay
                ? `Peak avoided: ${fmtKwh(financials.peakAvoidedKwh)}`
                : `${fmtKwh(selfKwh)} offset`}
            </div>
          </div>

          {/* Est. Grid Bill */}
          <div className="p-4 md:p-5 min-w-0 flex flex-col justify-between gap-2 border-l lg:border-l-0 border-[var(--sep)]">
            <span className="kicker">EST. GRID BILL</span>
            <div className="font-display text-[22px] lg:text-[25px] font-bold text-[var(--grid)] leading-none tabular truncate">
              <SpringNumber
                value={sum ? financials.gridBill : null}
                format={(n) => fmtCurrencyAmount(n, prefs)}
              />
            </div>
            <div className="mono text-[11px] text-[var(--txt-3)] truncate">
              {financials.touActiveOnDay
                ? `Peak ${prefs.peakStart ?? 18}:00–${prefs.peakEnd ?? 22}:00 weighted`
                : `${prefs.currency || 'USD'} ${prefs.rate || 0}/kWh tariff`}
            </div>
          </div>

          {/* Best Solar Period */}
          <div className="p-4 md:p-5 min-w-0 flex flex-col justify-between gap-2">
            <span className="kicker">BEST SOLAR PERIOD</span>
            <div className="font-display text-[22px] lg:text-[25px] font-bold text-[var(--solar)] leading-none tabular truncate">
              {sum?.best_label ? formatBestLabel(sum.best_label, range) : '—'}
            </div>
            <div className="mono text-[11px] text-[var(--txt-3)] truncate">
              {sum?.best_label
                ? `${fmtKwh(sum.best_pv_kwh)} · Peak ${fmtW(sum.peak_pv_w)}`
                : 'No solar logged'}
            </div>
          </div>

          {/* CO2 Avoided */}
          <div className="p-4 md:p-5 min-w-0 flex flex-col justify-between gap-2 border-l lg:border-l-0 border-[var(--sep)]">
            <span className="kicker">CO₂ AVOIDED</span>
            <div className="font-display text-[22px] lg:text-[25px] font-bold text-[var(--charge)] leading-none tabular truncate">
              <SpringNumber value={sum ? financials.co2Kg : null} format={fmtCo2} />
            </div>
            <div className="mono text-[11px] text-[var(--txt-3)] truncate">
              ≈ {financials.trees.toFixed(financials.trees >= 10 ? 1 : 2)} trees/yr eq.
            </div>
          </div>
        </div>

        {/* Integrated System Payback / ROI Bar */}
        {financials.systemCost > 0 ? (
          <div className="px-4 md:px-5 py-4 border-t border-[var(--sep)] bg-[var(--surface-0)]/45">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 mb-2.5">
              <div className="min-w-0">
                <span className="kicker">
                  {range === 'total' ? 'LIFETIME PAYBACK LEDGER' : 'SYSTEM ROI CONTRIBUTION'}
                </span>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <span className="mono text-[12px] font-semibold text-[var(--battery)]">
                  <SpringNumber
                    value={financials.roiPct}
                    format={(n) => `${n.toFixed(range === 'total' ? 1 : 2)}%`}
                  />
                  <span className="text-[var(--txt-3)] font-normal ml-1.5">
                    {range === 'total' ? 'recovered' : 'of cost'}
                  </span>
                </span>
                {range !== 'total' && (
                  <button
                    type="button"
                    onClick={() => setRange('total')}
                    className="px-2.5 py-1 rounded-lg border border-[var(--glass-border)] bg-[var(--surface-0)] mono text-[10.5px] font-semibold text-[var(--txt-1)] inline-flex items-center gap-1 cursor-pointer hover:bg-[var(--glass-active)] transition-colors"
                  >
                    Lifetime ROI
                    <ArrowRight className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>

            <div className="relative h-1.5 w-full rounded-full overflow-hidden bg-[var(--sep)]">
              <motion.div
                initial={{ width: 0 }}
                animate={{ width: `${Math.max(financials.roiPct > 0 ? 1.5 : 0, financials.roiPct)}%` }}
                transition={{ type: 'spring', stiffness: 120, damping: 24 }}
                className="h-full rounded-full"
                style={{
                  background: 'linear-gradient(90deg, var(--battery) 0%, var(--solar) 100%)',
                }}
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 mt-2.5 text-[11px] mono text-[var(--txt-3)]">
              <span>
                {range === 'total' ? 'Lifetime Saved: ' : 'Period Saved: '}
                <strong className="text-[var(--txt-1)]">
                  {fmtCurrencyAmount(financials.moneySaved, prefs)}
                </strong>
              </span>
              <span>
                {range === 'total' ? (
                  financials.roiRemaining <= 0 ? (
                    <span className="text-[var(--battery)] font-semibold">Paid Off · Net Positive</span>
                  ) : (
                    <>
                      Remaining:{' '}
                      <strong className="text-[var(--txt-2)]">
                        {fmtCurrencyAmount(financials.roiRemaining, prefs)}
                      </strong>
                      {' / '}
                      {fmtCurrencyAmount(financials.systemCost, prefs)}
                    </>
                  )
                ) : (
                  <>System Cost: {fmtCurrencyAmount(financials.systemCost, prefs)}</>
                )}
              </span>
            </div>
          </div>
        ) : (
          range === 'total' &&
          sum && (
            <div className="px-4 md:px-5 py-3.5 border-t border-[var(--sep)] bg-[var(--surface-0)]/45 flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
              <span className="mono font-semibold text-[var(--txt-1)]">
                Lifetime Savings: {fmtCurrencyAmount(financials.moneySaved, prefs)}
              </span>
              <span className="text-[var(--txt-3)]">
                Add total system investment in System Settings to enable payback tracking.
              </span>
            </div>
          )
        )}
      </GlassCard>

      {/* 6. OUTAGE & EVENT INTELLIGENCE LEDGER */}
      <GlassCard className="min-w-0 overflow-hidden">
        {/* Header */}
        <div className="px-4 md:px-5 pt-4 md:pt-5 pb-3.5 flex flex-wrap items-end justify-between gap-2">
          <div className="min-w-0">
            <div className="kicker">EVENT &amp; BLACKOUT LEDGER</div>
            <h2 className="font-display text-[17px] md:text-[18px] font-bold text-[var(--txt-1)] mt-1 leading-tight truncate">
              Grid Outages &amp; System Events
            </h2>
          </div>
          <span className="mono text-[11px] text-[var(--txt-3)] shrink-0">
            {events.length ? `${filteredEvents.length} / ${events.length} logged` : 'All nominal'}
          </span>
        </div>

        {/* 3-Stat Hairline Blackout Strip */}
        <div className="grid grid-cols-3 divide-x divide-[var(--sep)] border-y border-[var(--sep)] bg-[var(--surface-0)]/45">
          <div className="px-4 md:px-5 py-3.5 min-w-0">
            <div className="kicker">OUTAGES</div>
            <div className="font-display text-[20px] md:text-[24px] font-bold text-[var(--txt-1)] mt-1 leading-none tabular">
              {eventStats.outagesLogged}
            </div>
          </div>

          <div className="px-4 md:px-5 py-3.5 min-w-0">
            <div className="kicker">LONGEST</div>
            <div className="font-display text-[20px] md:text-[24px] font-bold text-[var(--solar)] mt-1 leading-none tabular truncate">
              {fmtDurationSeconds(eventStats.longestSec)}
            </div>
          </div>

          <div className="px-4 md:px-5 py-3.5 min-w-0">
            <div className="kicker">SURVIVED</div>
            <div className="font-display text-[20px] md:text-[24px] font-bold text-[var(--battery)] mt-1 leading-none tabular truncate">
              {fmtDurationSeconds(eventStats.totalSec)}
            </div>
          </div>
        </div>

        {/* Filter Tabs */}
        <div className="px-4 md:px-5 py-2.5 border-b border-[var(--sep)] flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          {EVENT_FILTERS.map((f) => {
            const selected = eventFilter === f;
            const count = eventStats.counts[f];
            return (
              <button
                key={f}
                type="button"
                onClick={() => setEventFilter(f)}
                className={cn(
                  'relative px-3 py-1.5 rounded-lg text-[11.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors shrink-0',
                  selected ? 'text-[var(--txt-1)]' : 'text-[var(--txt-2)] hover:text-[var(--txt-1)]'
                )}
              >
                {selected && (
                  <motion.div
                    layoutId="hist-event-filter"
                    transition={{ type: 'spring', stiffness: 460, damping: 32 }}
                    className="absolute inset-0 rounded-lg glass-capsule -z-0"
                  />
                )}
                <span className="relative z-10">{f}</span>
                {count > 0 && (
                  <span
                    className={cn(
                      'relative z-10 mono text-[10px]',
                      selected ? 'text-[var(--txt-1)]' : 'text-[var(--txt-3)]'
                    )}
                  >
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Clean Monospace-Timestamped Event Rows */}
        {filteredEvents.length === 0 ? (
          <div className="px-5 py-8 text-center mono text-[11.5px] text-[var(--txt-3)]">
            {events.length === 0
              ? 'No utility outages, low-battery warnings, or inverter faults recorded yet.'
              : `No ${eventFilter.toLowerCase()} events in recent logs.`}
          </div>
        ) : (
          <div className="max-h-[340px] overflow-y-auto divide-y divide-[var(--sep)]">
            {filteredEvents.map((ev) => {
              const { color, badge } = eventVisual(ev);
              return (
                <div
                  key={ev.id}
                  className="px-4 md:px-5 py-3.5 flex items-start gap-3 text-[12px] min-w-0 hover:bg-[var(--surface-2)]/40 transition-colors"
                >
                  <span
                    className="w-2 h-2 rounded-full shrink-0 mt-1.5"
                    style={{ backgroundColor: color }}
                  />
                  <div className="flex-1 min-w-0">
                    <div className="flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-1 sm:gap-3 min-w-0">
                      <div className="flex items-center flex-wrap gap-2 min-w-0">
                        <span className="font-semibold text-[var(--txt-1)] leading-snug break-words">
                          {ev.title}
                        </span>
                        <span
                          className="mono text-[9.5px] font-semibold tracking-[0.08em] px-1.5 py-0.5 rounded border shrink-0"
                          style={{
                            color,
                            borderColor: `color-mix(in srgb, ${color} 32%, transparent)`,
                            backgroundColor: `color-mix(in srgb, ${color} 10%, transparent)`,
                          }}
                        >
                          {badge}
                        </span>
                        {typeof ev.duration_s === 'number' && ev.duration_s > 0 && (
                          <span className="mono text-[10.5px] text-[var(--txt-2)] inline-flex items-center gap-1 shrink-0">
                            <Clock className="w-3 h-3 text-[var(--battery)]" />
                            {fmtDurationSeconds(ev.duration_s)}
                          </span>
                        )}
                      </div>
                      <span className="mono text-[10.5px] text-[var(--txt-3)] shrink-0 tabular">
                        {new Date(ev.ts * 1000).toLocaleString([], {
                          month: 'short',
                          day: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </div>
                    {ev.detail && (
                      <div className="text-[11.5px] text-[var(--txt-2)] mt-1 leading-relaxed break-words">
                        {ev.detail}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </GlassCard>
    </div>
  );
}
