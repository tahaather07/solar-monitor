import { useCallback, useEffect, useId, useMemo, useState, type JSX } from 'react';
import { motion } from 'framer-motion';
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  RotateCcw,
  Zap,
} from 'lucide-react';
import { GlassCard } from './GlassCard';
import { FlowNumber, SpringNumber } from './SpringNumber';
import type {
  MpptCurvePoint,
  MpptDiagnosticsResponse,
  MpptShadingEvent,
} from '../types';
import { cn, fmtKwh, fmtW } from '../utils';
import { useChartTooltipGuard } from '../hooks/useChartTooltipGuard';

export interface MpptDiagnosticsPanelProps {
  apiFetch: <T>(path: string) => Promise<T>;
  kwp: number;
  rate?: number;
  currency?: string;
}

type ChartMode = 'w_panel' | 'total_w' | 'voltage';

const CHART_MODES: ReadonlyArray<{ id: ChartMode; label: string; shortLabel: string; unit: string }> = [
  { id: 'w_panel', label: 'W / Panel', shortLabel: 'W/Panel', unit: 'W/p' },
  { id: 'total_w', label: 'Total Watts', shortLabel: 'Watts', unit: 'W' },
  { id: 'voltage', label: 'String Voltage (V)', shortLabel: 'Voltage', unit: 'V' },
];

interface ShadedBand {
  x1: string;
  x2: string;
  string: 'pv1' | 'pv2';
  bypass: boolean;
}

function formatDateLabel(isoDate: string): string {
  const parts = isoDate.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return isoDate;
  const dt = new Date(parts[0], parts[1] - 1, parts[2]);
  if (Number.isNaN(dt.getTime())) return isoDate;
  const weekday = dt.toLocaleDateString(undefined, { weekday: 'short' });
  return `${isoDate} · ${weekday}`;
}

function formatDurationMin(min: number): string {
  if (!Number.isFinite(min) || min <= 0) return '0m';
  return `${Math.round(min)}m`;
}

function formatStringLabel(s: 'pv1' | 'pv2'): string {
  return s === 'pv1' ? 'MPPT 1' : 'MPPT 2';
}

function extractShadedBands(curve: MpptCurvePoint[]): ShadedBand[] {
  const bands: ShadedBand[] = [];
  let active: ShadedBand | null = null;

  for (let i = 0; i < curve.length; i += 1) {
    const pt = curve[i];
    const flagged = pt.bypass_diode ?? pt.shaded;
    const isBypass = pt.bypass_diode !== null;

    if (flagged) {
      if (active && active.string === flagged && active.bypass === isBypass) {
        active.x2 = pt.label;
      } else {
        if (active) bands.push(active);
        active = {
          x1: pt.label,
          x2: pt.label,
          string: flagged,
          bypass: isBypass,
        };
      }
    } else if (active) {
      bands.push(active);
      active = null;
    }
  }
  if (active) bands.push(active);

  // If a band is only 1 slot wide, widen x2 to the next slot if available so Recharts draws a visible ribbon
  const labelToIdx = new Map(curve.map((pt, idx) => [pt.label, idx]));
  return bands.map((b) => {
    if (b.x1 !== b.x2) return b;
    const idx = labelToIdx.get(b.x1);
    if (idx !== undefined && idx + 1 < curve.length) {
      return { ...b, x2: curve[idx + 1].label };
    }
    return b;
  });
}

interface MpptTooltipProps {
  active?: boolean;
  payload?: Array<{ payload?: MpptCurvePoint }>;
  mode: ChartMode;
  suppressed?: boolean;
}

function MpptTooltip({ active, payload, mode, suppressed }: MpptTooltipProps): JSX.Element | null {
  const pt = payload?.[0]?.payload;
  if (!active || suppressed || !pt) return null;

  const hasShading = pt.shaded !== null;
  const hasBypass = pt.bypass_diode !== null;
  const affectedString = pt.bypass_diode ?? pt.shaded;

  return (
    <div
      className={cn(
        'rounded-xl border bg-[var(--surface-elevated)] backdrop-blur-xl px-3.5 py-2.5 text-[11.5px] mono shadow-2xl min-w-[238px]',
        hasBypass
          ? 'border-[var(--danger)]/60'
          : hasShading
            ? 'border-[var(--solar)]/55'
            : 'border-[var(--glass-border)]'
      )}
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-3 pb-1.5 mb-2 border-b border-[var(--sep)]">
        <span className="text-[var(--txt-1)] font-semibold text-[12px]">{pt.label}</span>
        <div className="flex items-center gap-1.5">
          {hasBypass ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-[var(--danger)]/18 border border-[var(--danger)]/45 px-2 py-0.5 text-[9.5px] font-semibold uppercase tracking-[0.06em] text-[var(--danger)]">
              <Zap className="w-2.5 h-2.5" />
              Bypass Diode Active
            </span>
          ) : hasShading && affectedString ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-[var(--solar)]/16 border border-[var(--solar)]/40 px-2 py-0.5 text-[9.5px] font-semibold uppercase tracking-[0.06em] text-[var(--solar)]">
              {formatStringLabel(affectedString)} Shaded
            </span>
          ) : (
            <span className="kicker">
              {mode === 'w_panel' ? 'NORMALIZED' : mode === 'total_w' ? 'POWER' : 'VOLTAGE'}
            </span>
          )}
        </div>
      </div>

      {/* String rows */}
      <div className="flex flex-col gap-1.5">
        {/* MPPT 1 */}
        <div className="flex items-baseline justify-between gap-3">
          <span className="flex items-center gap-1.5 text-[var(--txt-2)]">
            <span
              className="w-1.5 h-1.5 rounded-full shrink-0"
              style={{ backgroundColor: 'var(--solar)' }}
            />
            MPPT 1
          </span>
          <div className="text-right tabular">
            <span
              className={cn(
                'font-semibold',
                mode === 'total_w' ? 'text-[var(--solar)]' : 'text-[var(--txt-1)]'
              )}
            >
              {Math.round(pt.pv1_w).toLocaleString()} W
            </span>
            <span className="text-[var(--txt-3)] mx-1.5">·</span>
            <span
              className={cn(
                mode === 'w_panel' ? 'font-semibold text-[var(--solar)]' : 'text-[var(--txt-2)]'
              )}
            >
              {Math.round(pt.pv1_w_panel)} W/p
            </span>
          </div>
        </div>
        <div className="flex items-center justify-between text-[10.5px] text-[var(--txt-3)] pl-3 -mt-0.5">
          <span>String V / I</span>
          <span
            className={cn(
              'tabular',
              mode === 'voltage' ? 'font-semibold text-[var(--solar)]' : 'text-[var(--txt-2)]'
            )}
          >
            {pt.pv1_v.toFixed(1)} V · {pt.pv1_a.toFixed(1)} A
          </span>
        </div>

        {/* MPPT 2 */}
        <div className="flex items-baseline justify-between gap-3 pt-1 border-t border-[var(--sep)]/60">
          <span className="flex items-center gap-1.5 text-[var(--txt-2)]">
            <span
              className="w-1.5 h-1.5 rounded-full shrink-0"
              style={{ backgroundColor: 'var(--load)' }}
            />
            MPPT 2
          </span>
          <div className="text-right tabular">
            <span
              className={cn(
                'font-semibold',
                mode === 'total_w' ? 'text-[var(--load)]' : 'text-[var(--txt-1)]'
              )}
            >
              {Math.round(pt.pv2_w).toLocaleString()} W
            </span>
            <span className="text-[var(--txt-3)] mx-1.5">·</span>
            <span
              className={cn(
                mode === 'w_panel' ? 'font-semibold text-[var(--load)]' : 'text-[var(--txt-2)]'
              )}
            >
              {Math.round(pt.pv2_w_panel)} W/p
            </span>
          </div>
        </div>
        <div className="flex items-center justify-between text-[10.5px] text-[var(--txt-3)] pl-3 -mt-0.5">
          <span>String V / I</span>
          <span
            className={cn(
              'tabular',
              mode === 'voltage' ? 'font-semibold text-[var(--load)]' : 'text-[var(--txt-2)]'
            )}
          >
            {pt.pv2_v.toFixed(1)} V · {pt.pv2_a.toFixed(1)} A
          </span>
        </div>
      </div>

      {/* Shading Deficit & Loss readout */}
      {(hasShading || hasBypass || pt.deficit_pct > 0 || pt.loss_wh > 0) && (
        <div className="mt-2 pt-2 border-t border-[var(--sep)] flex items-center justify-between gap-3 text-[11px]">
          <span className="text-[var(--txt-2)]">
            {affectedString ? `${formatStringLabel(affectedString)} Deficit` : 'Deficit'}
          </span>
          <div className="tabular font-semibold flex items-center gap-2">
            <span style={{ color: hasBypass ? 'var(--danger)' : 'var(--solar)' }}>
              −{Math.round(Math.abs(pt.deficit_pct))}%
            </span>
            <span className="text-[var(--txt-3)]">·</span>
            <span style={{ color: hasBypass ? 'var(--danger)' : 'var(--discharge)' }}>
              −{Math.round(Math.abs(pt.loss_wh))} Wh
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

export function MpptDiagnosticsPanel({
  apiFetch,
  kwp,
  rate = 0.15,
  currency = 'USD',
}: MpptDiagnosticsPanelProps): JSX.Element {
  const uid = useId().replace(/:/g, '');
  const [data, setData] = useState<MpptDiagnosticsResponse | null>(null);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [chartMode, setChartMode] = useState<ChartMode>('w_panel');
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState<number>(0);
  const tooltipGuard = useChartTooltipGuard();

  const safeKwp = Number.isFinite(kwp) && kwp > 0 ? kwp : 5;

  useEffect(() => {
    let cancelled = false;
    const isInitial = data === null;
    if (isInitial) {
      setLoading(true);
    } else {
      setRefreshing(true);
    }
    setError(null);

    const params = new URLSearchParams({
      days: '7',
      kwp: String(safeKwp),
    });
    if (selectedDate) {
      params.set('date', selectedDate);
    }
    if (reloadNonce > 0) {
      params.set('_r', String(reloadNonce));
    }

    apiFetch<MpptDiagnosticsResponse>(`/api/mppt?${params.toString()}`)
      .then((res) => {
        if (cancelled) return;
        setData(res);
        setLoading(false);
        setRefreshing(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : 'Unable to load MPPT diagnostics';
        setError(msg);
        setLoading(false);
        setRefreshing(false);
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiFetch, safeKwp, selectedDate, reloadNonce]);

  const sortedDates = useMemo(() => {
    const raw = data?.available_dates ?? [];
    return [...raw].sort((a, b) => a.localeCompare(b));
  }, [data?.available_dates]);

  const activeDate = data?.selected_date ?? selectedDate ?? '';
  const activeIdx = useMemo(
    () => (activeDate ? sortedDates.indexOf(activeDate) : -1),
    [activeDate, sortedDates]
  );

  const canPrev = activeIdx > 0;
  const canNext = activeIdx >= 0 && activeIdx < sortedDates.length - 1;
  const latestDate = sortedDates.length > 0 ? sortedDates[sortedDates.length - 1] : null;
  const isViewingHistory = Boolean(latestDate && activeDate && activeDate !== latestDate);

  const stepDate = useCallback(
    (delta: -1 | 1) => {
      if (activeIdx < 0) return;
      const nextIdx = activeIdx + delta;
      if (nextIdx >= 0 && nextIdx < sortedDates.length) {
        setSelectedDate(sortedDates[nextIdx]);
      }
    },
    [activeIdx, sortedDates]
  );

  const jumpLatest = useCallback(() => {
    if (latestDate) {
      setSelectedDate(latestDate);
    } else {
      setSelectedDate(null);
    }
  }, [latestDate]);

  const curve = useMemo(() => data?.curve ?? [], [data?.curve]);
  const shadedBands = useMemo(() => extractShadedBands(curve), [curve]);

  const shadingEvents: MpptShadingEvent[] = useMemo(
    () => data?.shading_events ?? [],
    [data?.shading_events]
  );

  const hasBypassEvent = useMemo(
    () => shadingEvents.some((ev) => ev.bypass_triggered),
    [shadingEvents]
  );

  // 7-day normalized string balance metrics
  const balanceMeta = useMemo(() => {
    const s1 = data?.window_summary.pv1_specific_yield ?? 0;
    const s2 = data?.window_summary.pv2_specific_yield ?? 0;
    const total = s1 + s2;
    const pv1SharePct = total > 0 ? (s1 / total) * 100 : 50;
    const maxS = Math.max(s1, s2);
    const diffPct = maxS > 0 ? ((s1 - s2) / maxS) * 100 : 0;
    const absDiffPct = Math.abs(diffPct);

    let statusLabel = 'Balanced';
    let statusColor = 'var(--battery)';
    if (total <= 0) {
      statusLabel = 'Awaiting data';
      statusColor = 'var(--txt-3)';
    } else if (absDiffPct >= 10) {
      statusLabel = diffPct > 0 ? `MPPT 2 −${absDiffPct.toFixed(1)}%` : `MPPT 1 −${absDiffPct.toFixed(1)}%`;
      statusColor = 'var(--solar)';
    } else if (absDiffPct >= 4) {
      statusLabel = diffPct > 0 ? `MPPT 1 +${absDiffPct.toFixed(1)}%` : `MPPT 2 +${absDiffPct.toFixed(1)}%`;
      statusColor = 'var(--load)';
    }

    return { s1, s2, pv1SharePct, absDiffPct, statusLabel, statusColor };
  }, [data?.window_summary.pv1_specific_yield, data?.window_summary.pv2_specific_yield]);

  // Dynamic Y-axis domain for Voltage mode so Vmp reference lines are always clearly framed
  const voltageDomain = useMemo<[number, number | 'auto']>(() => {
    if (!data) return [0, 'auto'];
    const vmpMax = Math.max(data.topology.pv1_vmp || 0, data.topology.pv2_vmp || 0);
    const dataMax = curve.reduce((m, pt) => Math.max(m, pt.pv1_v, pt.pv2_v), 0);
    const top = Math.max(vmpMax, dataMax);
    if (top <= 0) return [0, 'auto'];
    return [0, Math.ceil((top * 1.12) / 25) * 25];
  }, [curve, data]);

  // Initial Loading Skeleton
  if (loading && !data) {
    return (
      <div className="flex flex-col gap-4 min-w-0">
        <GlassCard className="p-5">
          <div className="flex flex-col gap-3 animate-pulse">
            <div className="h-3 w-40 rounded bg-[var(--sep)]" />
            <div className="h-6 w-64 rounded bg-[var(--sep)]" />
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 mt-1">
              <div className="h-11 rounded-xl bg-[var(--surface-0)]/70 border border-[var(--sep)]" />
              <div className="h-11 rounded-xl bg-[var(--surface-0)]/70 border border-[var(--sep)]" />
            </div>
          </div>
        </GlassCard>
        <GlassCard className="p-5">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 animate-pulse">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="space-y-2">
                <div className="h-2.5 w-24 rounded bg-[var(--sep)]" />
                <div className="h-8 w-28 rounded bg-[var(--sep)]" />
                <div className="h-3 w-32 rounded bg-[var(--sep)]" />
              </div>
            ))}
          </div>
        </GlassCard>
        <GlassCard className="p-5">
          <div className="h-[290px] rounded-xl bg-[var(--surface-0)]/50 border border-[var(--sep)] animate-pulse" />
        </GlassCard>
      </div>
    );
  }

  // Fatal initial error state
  if (error && !data) {
    return (
      <GlassCard className="p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="kicker" style={{ color: 'var(--danger)' }}>
              MPPT DIAGNOSTICS UNAVAILABLE
            </div>
            <div className="text-[15px] font-semibold text-[var(--txt-1)] mt-1">
              Unable to load dual-string telemetry
            </div>
            <p className="mono text-[12px] text-[var(--txt-3)] mt-1 break-words">{error}</p>
          </div>
          <button
            type="button"
            onClick={() => setReloadNonce((n) => n + 1)}
            className="rounded-xl border border-[var(--glass-border)] bg-[var(--surface-0)]/85 px-4 py-2 mono text-[11.5px] font-semibold text-[var(--txt-1)] hover:bg-[var(--glass-active)] inline-flex items-center gap-2 cursor-pointer transition-colors shrink-0 self-start sm:self-center"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Retry
          </button>
        </div>
      </GlassCard>
    );
  }

  if (!data) {
    return <></>;
  }

  const { topology, day_summary: daySum, window_summary: winSum } = data;
  const shadingLossKwh = daySum.shading_loss_kwh ?? 0;
  const isClearDay = shadingLossKwh <= 0.004;
  const lossAccent = isClearDay
    ? 'var(--battery)'
    : hasBypassEvent || shadingLossKwh >= 0.5
      ? 'var(--danger)'
      : 'var(--solar)';

  const pv1GradId = `mppt-pv1-${uid}`;
  const pv2GradId = `mppt-pv2-${uid}`;

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.28 }}
      className={cn('flex flex-col gap-4 min-w-0 transition-opacity duration-200', refreshing && 'opacity-75')}
    >
      {/* 1. TOP AUTO-INFERRED STRING TOPOLOGY & CONTROLS BAR */}
      <GlassCard className="p-4 md:p-5 min-w-0">
        <div className="flex flex-col gap-4">
          {/* Header Row: Title + Day Stepper + Mode Pill */}
          <div className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-3">
            <div className="min-w-0">
              <div className="kicker inline-flex items-center gap-2">
                <span>DUAL-MPPT STRING DIAGNOSTICS</span>
                {refreshing && (
                  <RefreshCw className="w-3 h-3 animate-spin text-[var(--txt-3)]" />
                )}
              </div>
              <h2 className="font-display text-[19px] md:text-[21px] font-bold tracking-tight text-[var(--txt-1)] mt-0.5 leading-tight">
                Per-Panel Comparison &amp; Shading Loss Analyzer
              </h2>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 shrink-0">
              {/* Day Switcher */}
              <div className="flex items-center gap-1.5">
                <div className="rounded-xl border border-[var(--glass-border)] bg-[var(--surface-0)]/85 p-1 flex-1 sm:flex-initial flex items-center justify-between sm:justify-center gap-1">
                  <motion.button
                    type="button"
                    whileTap={canPrev ? { scale: 0.9 } : undefined}
                    disabled={!canPrev}
                    onClick={() => stepDate(-1)}
                    className={cn(
                      'w-8 h-8 rounded-lg grid place-items-center transition-colors shrink-0',
                      canPrev
                        ? 'text-[var(--txt-2)] hover:bg-[var(--glass-active)] hover:text-[var(--txt-1)] cursor-pointer'
                        : 'text-[var(--txt-3)]/40 cursor-not-allowed'
                    )}
                    aria-label="Previous available date"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </motion.button>
                  <span className="mono text-[12px] font-semibold min-w-[138px] text-center px-2 text-[var(--txt-1)] truncate">
                    {activeDate ? formatDateLabel(activeDate) : '—'}
                  </span>
                  <motion.button
                    type="button"
                    whileTap={canNext ? { scale: 0.9 } : undefined}
                    disabled={!canNext}
                    onClick={() => stepDate(1)}
                    className={cn(
                      'w-8 h-8 rounded-lg grid place-items-center transition-colors shrink-0',
                      canNext
                        ? 'text-[var(--txt-2)] hover:bg-[var(--glass-active)] hover:text-[var(--txt-1)] cursor-pointer'
                        : 'text-[var(--txt-3)]/40 cursor-not-allowed'
                    )}
                    aria-label="Next available date"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </motion.button>
                </div>

                {isViewingHistory && (
                  <motion.button
                    type="button"
                    whileTap={{ scale: 0.94 }}
                    onClick={jumpLatest}
                    className="rounded-xl border border-[var(--glass-border)] bg-[var(--surface-0)]/85 px-3 py-2 h-[42px] mono text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[var(--solar)] hover:bg-[var(--glass-active)] inline-flex items-center gap-1.5 cursor-pointer transition-colors shrink-0"
                    title="Jump to latest available day"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Latest
                  </motion.button>
                )}
              </div>

              {/* Chart Unit Toggle Pill */}
              <div className="rounded-xl border border-[var(--glass-border)] bg-[var(--surface-0)]/85 p-1 grid grid-cols-3 sm:inline-flex gap-0.5">
                {CHART_MODES.map((m) => {
                  const isActive = chartMode === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setChartMode(m.id)}
                      className={cn(
                        'relative px-3 py-1.5 rounded-lg text-[11.5px] font-semibold cursor-pointer transition-colors flex items-center justify-center whitespace-nowrap',
                        isActive ? 'text-[var(--txt-1)]' : 'text-[var(--txt-2)] hover:text-[var(--txt-1)]'
                      )}
                    >
                      {isActive && (
                        <motion.div
                          layoutId={`mppt-mode-pill-${uid}`}
                          transition={{ type: 'spring', stiffness: 460, damping: 34 }}
                          className="absolute inset-0 rounded-lg glass-capsule -z-0"
                        />
                      )}
                      <span className="relative z-10 hidden sm:inline">{m.label}</span>
                      <span className="relative z-10 sm:hidden">{m.shortLabel}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Inline Error Banner if a subsequent date fetch fails */}
          {error && (
            <div className="rounded-xl border border-[var(--danger)]/35 bg-[var(--danger)]/10 px-3.5 py-2 flex items-center justify-between gap-3 text-[12px]">
              <span className="mono text-[var(--danger)] truncate">{error}</span>
              <button
                type="button"
                onClick={() => setReloadNonce((n) => n + 1)}
                className="mono text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--txt-1)] hover:underline cursor-pointer shrink-0"
              >
                Retry
              </button>
            </div>
          )}

          {/* Auto-Inferred Physics String Topology Strip */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 pt-3 border-t border-[var(--sep)]">
            {/* MPPT 1 Topology */}
            <div className="rounded-xl glass-well px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 min-w-0">
              <div className="flex items-center gap-2 shrink-0">
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ backgroundColor: 'var(--solar)' }}
                />
                <span className="kicker !text-[var(--solar)]">MPPT 1</span>
              </div>
              <div className="mono text-[11.5px] md:text-[12px] text-[var(--txt-1)] tabular flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                <span className="font-semibold">{topology.pv1_panels} panels</span>
                <span className="text-[var(--txt-3)]">·</span>
                <span>{topology.pv1_kwp.toFixed(2)} kWp</span>
                <span className="text-[var(--txt-3)]">·</span>
                <span>Vmp {topology.pv1_vmp.toFixed(1)} V</span>
                {topology.pv1_v_per_panel !== null && (
                  <span className="text-[var(--txt-3)]">
                    ({topology.pv1_v_per_panel.toFixed(1)} V/panel)
                  </span>
                )}
              </div>
            </div>

            {/* MPPT 2 Topology */}
            <div className="rounded-xl glass-well px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 min-w-0">
              <div className="flex items-center gap-2 shrink-0">
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ backgroundColor: 'var(--load)' }}
                />
                <span className="kicker !text-[var(--load)]">MPPT 2</span>
              </div>
              <div className="mono text-[11.5px] md:text-[12px] text-[var(--txt-1)] tabular flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                <span className="font-semibold">{topology.pv2_panels} panels</span>
                <span className="text-[var(--txt-3)]">·</span>
                <span>{topology.pv2_kwp.toFixed(2)} kWp</span>
                <span className="text-[var(--txt-3)]">·</span>
                <span>Vmp {topology.pv2_vmp.toFixed(1)} V</span>
                {topology.pv2_v_per_panel !== null && (
                  <span className="text-[var(--txt-3)]">
                    ({topology.pv2_v_per_panel.toFixed(1)} V/panel)
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>
      </GlassCard>

      {/* 2. 4-COLUMN HAIRLINE SPECIFIC YIELD & SHADING LOSS STRIP */}
      <GlassCard className="min-w-0 overflow-hidden">
        <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-[var(--sep)]">
          {/* Col 1: MPPT 1 Yield */}
          <div className="p-4 md:p-5 min-w-0">
            <div className="kicker inline-flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: 'var(--solar)' }} />
              MPPT 1 YIELD
            </div>
            <div className="font-display text-[26px] lg:text-[30px] font-bold tracking-tight text-[var(--solar)] mt-2 leading-none tabular truncate">
              <SpringNumber value={daySum.pv1_kwh} format={fmtKwh} />
            </div>
            <div className="mono text-[11.5px] text-[var(--txt-1)] mt-2 truncate">
              <span className="text-[var(--txt-3)]">Specific </span>
              <span className="font-semibold">{daySum.pv1_specific_yield.toFixed(2)} kWh/kWp</span>
            </div>
            <div className="mono text-[11px] text-[var(--txt-3)] mt-0.5 truncate">
              Peak {fmtW(daySum.peak_pv1_w)} ({Math.round(daySum.peak_pv1_w_panel)} W/p)
            </div>
          </div>

          {/* Col 2: MPPT 2 Yield */}
          <div className="p-4 md:p-5 min-w-0 border-l lg:border-l-0 border-[var(--sep)]">
            <div className="kicker inline-flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: 'var(--load)' }} />
              MPPT 2 YIELD
            </div>
            <div className="font-display text-[26px] lg:text-[30px] font-bold tracking-tight text-[var(--load)] mt-2 leading-none tabular truncate">
              <SpringNumber value={daySum.pv2_kwh} format={fmtKwh} />
            </div>
            <div className="mono text-[11.5px] text-[var(--txt-1)] mt-2 truncate">
              <span className="text-[var(--txt-3)]">Specific </span>
              <span className="font-semibold">{daySum.pv2_specific_yield.toFixed(2)} kWh/kWp</span>
            </div>
            <div className="mono text-[11px] text-[var(--txt-3)] mt-0.5 truncate">
              Peak {fmtW(daySum.peak_pv2_w)} ({Math.round(daySum.peak_pv2_w_panel)} W/p)
            </div>
          </div>

          {/* Col 3: Detected Shading Loss */}
          <div className="p-4 md:p-5 min-w-0">
            <div className="kicker inline-flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: lossAccent }} />
              DETECTED SHADING LOSS
            </div>
            <div
              className="font-display text-[26px] lg:text-[30px] font-bold tracking-tight mt-2 leading-none tabular truncate"
              style={{ color: lossAccent }}
            >
              {isClearDay ? (
                <span>0.00 kWh</span>
              ) : (
                <FlowNumber
                  value={Math.abs(shadingLossKwh)}
                  prefix="−"
                  suffix=" kWh"
                  decimals={2}
                />
              )}
            </div>
            <div className="mono text-[11.5px] mt-2 flex items-center gap-1.5 truncate">
              {isClearDay ? (
                <span className="font-semibold" style={{ color: 'var(--battery)' }}>
                  0.00 kWh · Clear
                </span>
              ) : (
                <span className="font-semibold" style={{ color: lossAccent }}>
                  Lost today · {shadingEvents.length} {shadingEvents.length === 1 ? 'window' : 'windows'}
                </span>
              )}
            </div>
            <div className="mono text-[11px] text-[var(--txt-3)] mt-0.5 truncate">
              {hasBypassEvent
                ? 'Bypass-diode drop detected'
                : isClearDay
                  ? 'Strings tracking nominally'
                  : 'No bypass-diode collapse'}
            </div>
          </div>

          {/* Col 4: 7-Day String Balance */}
          <div className="p-4 md:p-5 min-w-0 border-l lg:border-l-0 border-[var(--sep)]">
            <div className="kicker inline-flex items-center justify-between gap-2 w-full">
              <span>{data.window_days || 7}-DAY STRING BALANCE</span>
              <span
                className="font-semibold tracking-[0.04em]"
                style={{ color: balanceMeta.statusColor }}
              >
                {balanceMeta.statusLabel}
              </span>
            </div>
            <div className="font-display text-[22px] lg:text-[24px] font-bold tracking-tight mt-2 leading-none tabular flex items-baseline gap-1.5 flex-wrap">
              <span className="text-[var(--solar)]">
                <FlowNumber value={winSum.pv1_specific_yield} decimals={2} />
              </span>
              <span className="text-[13px] font-normal text-[var(--txt-3)]">vs</span>
              <span className="text-[var(--load)]">
                <FlowNumber value={winSum.pv2_specific_yield} decimals={2} />
              </span>
              <span className="mono text-[10.5px] font-medium text-[var(--txt-3)]">kWh/kWp</span>
            </div>

            {/* Proportional Balance Hairline Bar */}
            <div className="mt-2.5 h-1.5 w-full rounded-full overflow-hidden bg-[var(--sep)] flex">
              <div
                className="h-full transition-all duration-500"
                style={{
                  width: `${balanceMeta.pv1SharePct}%`,
                  backgroundColor: 'var(--solar)',
                }}
              />
              <div
                className="h-full flex-1 transition-all duration-500"
                style={{
                  backgroundColor: 'var(--load)',
                }}
              />
            </div>

            <div className="mono text-[11px] text-[var(--txt-3)] mt-1.5 truncate">
              {winSum.pv1_kwh.toFixed(1)} vs {winSum.pv2_kwh.toFixed(1)} kWh normalized
            </div>
          </div>
        </div>
      </GlassCard>

      {/* 3. MAIN 15-MINUTE DIURNAL DUAL-STRING OVERLAY CHART */}
      <GlassCard data-no-page-swipe="true" className="p-4 md:p-5 min-w-0">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2.5 mb-4">
          <div className="min-w-0">
            <div className="kicker">15-MINUTE DIURNAL OVERLAY</div>
            <div className="text-[15px] font-semibold text-[var(--txt-1)] mt-0.5">
              {chartMode === 'w_panel' && 'Normalized Per-Panel Output (W / Panel)'}
              {chartMode === 'total_w' && 'Total String Power Output (W)'}
              {chartMode === 'voltage' && 'MPPT String Voltage & Vmp Reference (V)'}
            </div>
          </div>

          {/* Inline Signal Legend */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 mono text-[11px] text-[var(--txt-2)]">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-[2px] rounded-full" style={{ backgroundColor: 'var(--solar)' }} />
              MPPT 1 ({topology.pv1_panels}p)
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-[2px] rounded-full" style={{ backgroundColor: 'var(--load)' }} />
              MPPT 2 ({topology.pv2_panels}p)
            </span>
            {chartMode === 'voltage' && (
              <span className="inline-flex items-center gap-1.5 text-[var(--txt-3)]">
                <span className="w-3 border-t border-dashed border-[var(--txt-2)]" />
                Vmp ref
              </span>
            )}
            {shadedBands.length > 0 && (
              <span className="inline-flex items-center gap-1.5 text-[var(--txt-3)]">
                <span
                  className="w-2.5 h-2.5 rounded-[3px] border"
                  style={{
                    backgroundColor: hasBypassEvent
                      ? 'rgba(255, 69, 58, 0.18)'
                      : 'rgba(255, 179, 64, 0.18)',
                    borderColor: hasBypassEvent ? 'var(--danger)' : 'var(--solar)',
                  }}
                />
                {hasBypassEvent ? 'Shading / Bypass' : 'Shading'}
              </span>
            )}
          </div>
        </div>

        {curve.length === 0 ? (
          <div className="h-[290px] rounded-xl glass-well flex flex-col items-center justify-center text-center px-6">
            <div className="kicker">NO DIURNAL CURVE DATA</div>
            <p className="text-[13px] text-[var(--txt-2)] mt-1.5 max-w-sm">
              No 15-minute daylight string telemetry was recorded for {activeDate || 'this date'}.
            </p>
          </div>
        ) : (
          <div {...tooltipGuard.bind} className="w-full h-[290px] min-w-0">
            <ResponsiveContainer width="100%" height={290}>
              <ComposedChart
                data={curve}
                margin={{ top: 10, right: 12, left: -6, bottom: 2 }}
              >
                <defs>
                  <linearGradient id={pv1GradId} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--solar)" stopOpacity={0.30} />
                    <stop offset="92%" stopColor="var(--solar)" stopOpacity={0.02} />
                  </linearGradient>
                  <linearGradient id={pv2GradId} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--load)" stopOpacity={0.28} />
                    <stop offset="92%" stopColor="var(--load)" stopOpacity={0.02} />
                  </linearGradient>
                </defs>

                <CartesianGrid
                  stroke="var(--sep)"
                  strokeDasharray="3 3"
                  vertical={false}
                />

                {/* Highlight shaded & bypass-diode windows */}
                {shadedBands.map((band, idx) => (
                  <ReferenceArea
                    key={`${band.x1}-${band.x2}-${idx}`}
                    x1={band.x1}
                    x2={band.x2}
                    fill={band.bypass ? 'var(--danger)' : 'var(--solar)'}
                    fillOpacity={band.bypass ? 0.14 : 0.10}
                    stroke={band.bypass ? 'var(--danger)' : 'var(--solar)'}
                    strokeOpacity={0.28}
                    strokeDasharray="3 3"
                  />
                ))}

                <XAxis
                  dataKey="label"
                  tick={{ fill: 'var(--txt-3)', fontSize: 10.5, fontFamily: 'var(--font-mono)' }}
                  tickLine={false}
                  axisLine={{ stroke: 'var(--sep)' }}
                  minTickGap={26}
                />

                <YAxis
                  domain={chartMode === 'voltage' ? voltageDomain : [0, 'auto']}
                  tick={{ fill: 'var(--txt-3)', fontSize: 10.5, fontFamily: 'var(--font-mono)' }}
                  tickLine={false}
                  axisLine={false}
                  width={52}
                  tickFormatter={(v: number) => {
                    if (chartMode === 'voltage') return `${Math.round(v)}V`;
                    if (chartMode === 'total_w' && v >= 1000) return `${(v / 1000).toFixed(1)}k`;
                    return `${Math.round(v)}`;
                  }}
                />

                <Tooltip
                  active={tooltipGuard.tooltipActive}
                  content={<MpptTooltip mode={chartMode} suppressed={tooltipGuard.suppressed} />}
                  cursor={{
                    stroke: 'var(--txt-3)',
                    strokeWidth: 1,
                    strokeDasharray: '3 3',
                  }}
                />

                {chartMode === 'w_panel' && (
                  <>
                    <Area
                      type="monotone"
                      dataKey="pv1_w_panel"
                      name="MPPT 1 (W/p)"
                      stroke="var(--solar)"
                      strokeWidth={2.2}
                      fill={`url(#${pv1GradId})`}
                      dot={false}
                      activeDot={{ r: 4, fill: 'var(--solar)', stroke: 'var(--canvas-1)', strokeWidth: 1.5 }}
                      isAnimationActive={false}
                    />
                    <Area
                      type="monotone"
                      dataKey="pv2_w_panel"
                      name="MPPT 2 (W/p)"
                      stroke="var(--load)"
                      strokeWidth={2.2}
                      fill={`url(#${pv2GradId})`}
                      dot={false}
                      activeDot={{ r: 4, fill: 'var(--load)', stroke: 'var(--canvas-1)', strokeWidth: 1.5 }}
                      isAnimationActive={false}
                    />
                  </>
                )}

                {chartMode === 'total_w' && (
                  <>
                    <Area
                      type="monotone"
                      dataKey="pv1_w"
                      name="MPPT 1 (W)"
                      stroke="var(--solar)"
                      strokeWidth={2.2}
                      fill={`url(#${pv1GradId})`}
                      dot={false}
                      activeDot={{ r: 4, fill: 'var(--solar)', stroke: 'var(--canvas-1)', strokeWidth: 1.5 }}
                      isAnimationActive={false}
                    />
                    <Area
                      type="monotone"
                      dataKey="pv2_w"
                      name="MPPT 2 (W)"
                      stroke="var(--load)"
                      strokeWidth={2.2}
                      fill={`url(#${pv2GradId})`}
                      dot={false}
                      activeDot={{ r: 4, fill: 'var(--load)', stroke: 'var(--canvas-1)', strokeWidth: 1.5 }}
                      isAnimationActive={false}
                    />
                  </>
                )}

                {chartMode === 'voltage' && (
                  <>
                    {topology.pv1_vmp > 0 && (
                      <ReferenceLine
                        y={topology.pv1_vmp}
                        stroke="var(--solar)"
                        strokeDasharray="5 4"
                        strokeOpacity={0.75}
                        label={{
                          value: `PV1 Vmp ${Math.round(topology.pv1_vmp)}V`,
                          position: 'insideTopRight',
                          fill: 'var(--solar)',
                          fontSize: 10,
                          fontFamily: 'var(--font-mono)',
                        }}
                      />
                    )}
                    {topology.pv2_vmp > 0 && (
                      <ReferenceLine
                        y={topology.pv2_vmp}
                        stroke="var(--load)"
                        strokeDasharray="5 4"
                        strokeOpacity={0.75}
                        label={{
                          value: `PV2 Vmp ${Math.round(topology.pv2_vmp)}V`,
                          position: 'insideBottomRight',
                          fill: 'var(--load)',
                          fontSize: 10,
                          fontFamily: 'var(--font-mono)',
                        }}
                      />
                    )}
                    <Line
                      type="monotone"
                      dataKey="pv1_v"
                      name="MPPT 1 (V)"
                      stroke="var(--solar)"
                      strokeWidth={2.2}
                      dot={false}
                      activeDot={{ r: 4, fill: 'var(--solar)', stroke: 'var(--canvas-1)', strokeWidth: 1.5 }}
                      isAnimationActive={false}
                    />
                    <Line
                      type="monotone"
                      dataKey="pv2_v"
                      name="MPPT 2 (V)"
                      stroke="var(--load)"
                      strokeWidth={2.2}
                      dot={false}
                      activeDot={{ r: 4, fill: 'var(--load)', stroke: 'var(--canvas-1)', strokeWidth: 1.5 }}
                      isAnimationActive={false}
                    />
                  </>
                )}
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        )}
      </GlassCard>

      {/* 3.5 PANEL DUST / SOILING & STRING BALANCE DETECTOR */}
      {data.soiling && (() => {
        const soil = data.soiling;
        const badge =
          soil.status === 'wash_recommended'
            ? { label: 'WASH RECOMMENDED', color: 'var(--danger)', bg: 'rgba(255, 69, 58, 0.14)', border: 'rgba(255, 69, 58, 0.34)' }
            : soil.status === 'mild_dust'
              ? { label: 'MILD DUST', color: 'var(--solar)', bg: 'rgba(255, 179, 64, 0.14)', border: 'rgba(255, 179, 64, 0.34)' }
              : soil.status === 'clean'
                ? { label: 'PANELS CLEAN', color: 'var(--battery)', bg: 'rgba(48, 209, 88, 0.12)', border: 'rgba(48, 209, 88, 0.30)' }
                : { label: 'CALIBRATING', color: 'var(--txt-3)', bg: 'rgba(255, 255, 255, 0.05)', border: 'var(--sep)' };

        const weeklyMoney =
          soil.est_weekly_loss_kwh !== null && rate > 0
            ? Math.round(soil.est_weekly_loss_kwh * rate)
            : null;

        return (
          <GlassCard className="p-4 md:p-5 min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 mb-3 border-b border-[var(--sep)]">
              <div className="min-w-0">
                <div className="kicker" style={{ color: 'var(--solar)' }}>
                  CLEAR-SKY BENCHMARK · 45-DAY SOILING MONITOR
                </div>
                <div className="text-[15px] font-semibold text-[var(--txt-1)] mt-0.5">
                  Panel Dust / Soiling &amp; String Balance
                </div>
              </div>
              <span
                className="mono text-[10.5px] font-semibold px-2.5 py-1 rounded-full border shrink-0"
                style={{ color: badge.color, backgroundColor: badge.bg, borderColor: badge.border }}
              >
                {badge.label}
              </span>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5 mb-3">
              <div className="rounded-xl border border-[var(--sep)] bg-[var(--surface-0)]/55 px-3 py-2.5 min-w-0">
                <div className="kicker">EST. SOILING LOSS</div>
                <div className="font-display text-[20px] font-bold mt-1 tabular" style={{ color: badge.color }}>
                  {soil.soiling_loss_pct !== null ? `−${soil.soiling_loss_pct.toFixed(1)}%` : '—'}
                </div>
                <div className="mono text-[10px] text-[var(--txt-3)] mt-0.5 truncate">
                  {soil.sunny_days_analyzed} clear days
                </div>
              </div>

              <div className="rounded-xl border border-[var(--sep)] bg-[var(--surface-0)]/55 px-3 py-2.5 min-w-0">
                <div className="kicker">CLEAN PEAK (P90)</div>
                <div className="font-display text-[20px] font-bold text-[var(--txt-1)] mt-1 tabular">
                  {soil.benchmark_peak_w !== null ? fmtW(soil.benchmark_peak_w) : '—'}
                </div>
                <div className="mono text-[10px] text-[var(--txt-3)] mt-0.5 truncate">
                  {soil.benchmark_date ? `Best ${soil.benchmark_date}` : '45-day window'}
                </div>
              </div>

              <div className="rounded-xl border border-[var(--sep)] bg-[var(--surface-0)]/55 px-3 py-2.5 min-w-0">
                <div className="kicker">RECENT CLEAR PEAK</div>
                <div className="font-display text-[20px] font-bold text-[var(--txt-1)] mt-1 tabular">
                  {soil.recent_peak_w !== null ? fmtW(soil.recent_peak_w) : '—'}
                </div>
                <div className="mono text-[10px] text-[var(--txt-3)] mt-0.5 truncate">
                  Best of last 5 sunny days
                </div>
              </div>

              <div className="rounded-xl border border-[var(--sep)] bg-[var(--surface-0)]/55 px-3 py-2.5 min-w-0">
                <div className="kicker">WEEKLY IMPACT</div>
                <div className="font-display text-[20px] font-bold text-[var(--txt-1)] mt-1 tabular">
                  {soil.est_weekly_loss_kwh !== null ? `${soil.est_weekly_loss_kwh.toFixed(1)} kWh` : '—'}
                </div>
                <div className="mono text-[10px] text-[var(--txt-3)] mt-0.5 truncate">
                  {weeklyMoney !== null ? `~${currency} ${weeklyMoney.toLocaleString()}/wk` : 'Clear-sky estimate'}
                </div>
              </div>
            </div>

            <div className="space-y-1.5 text-[12px] text-[var(--txt-2)] leading-relaxed">
              <p>{soil.advice}</p>
              <p className="text-[11.5px] text-[var(--txt-3)] mono">{soil.mppt_balance_note}</p>
            </div>
          </GlassCard>
        );
      })()}

      {/* 4. DETECTED SHADING WINDOWS & BYPASS-DIODE EVENTS PANEL */}
      <GlassCard className="p-4 md:p-5 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 mb-3 border-b border-[var(--sep)]">
          <div className="min-w-0">
            <div className="kicker">SHADING &amp; BYPASS-DIODE DIAGNOSTICS</div>
            <div className="text-[15px] font-semibold text-[var(--txt-1)] mt-0.5">
              Detected Shading Windows
            </div>
          </div>

          <div className="mono text-[11px] flex items-center gap-2">
            {shadingEvents.length === 0 ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--battery)]/35 bg-[var(--battery)]/12 px-2.5 py-1 font-semibold text-[var(--battery)]">
                <CheckCircle2 className="w-3.5 h-3.5" />
                All Clear
              </span>
            ) : (
              <span
                className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-semibold"
                style={{
                  borderColor: hasBypassEvent
                    ? 'rgba(255, 69, 58, 0.4)'
                    : 'rgba(255, 179, 64, 0.4)',
                  backgroundColor: hasBypassEvent
                    ? 'rgba(255, 69, 58, 0.12)'
                    : 'rgba(255, 179, 64, 0.12)',
                  color: hasBypassEvent ? 'var(--danger)' : 'var(--solar)',
                }}
              >
                <AlertTriangle className="w-3.5 h-3.5" />
                {shadingEvents.length} {shadingEvents.length === 1 ? 'Event' : 'Events'} · −
                {Math.abs(shadingLossKwh).toFixed(2)} kWh
              </span>
            )}
          </div>
        </div>

        {shadingEvents.length === 0 ? (
          <div className="rounded-xl border border-[var(--battery)]/30 bg-[var(--battery)]/8 px-4 py-4 flex items-center gap-3">
            <CheckCircle2
              className="w-5 h-5 shrink-0"
              style={{ color: 'var(--battery)' }}
            />
            <div className="min-w-0">
              <div className="text-[13.5px] font-semibold text-[var(--txt-1)]">
                All Clear — Optimal Dual-String Tracking
              </div>
              <p className="text-[12.5px] text-[var(--txt-2)] mt-0.5">
                No significant string shading or bypass-diode voltage drops detected on{' '}
                <span className="mono font-medium text-[var(--txt-1)]">{activeDate}</span>.
              </p>
            </div>
          </div>
        ) : (
          <div className="divide-y divide-[var(--sep)] rounded-xl glass-well overflow-hidden">
            {shadingEvents.map((ev, index) => {
              const isPv1 = ev.string === 'pv1';
              const stringAccent = isPv1 ? 'var(--solar)' : 'var(--load)';

              return (
                <div
                  key={`${ev.string}-${ev.start}-${ev.end}-${index}`}
                  className="px-3.5 py-3 md:px-4 flex flex-col lg:flex-row lg:items-center justify-between gap-2.5"
                >
                  {/* Left: String Badge + Time Range + Bypass Triggered Tag */}
                  <div className="flex flex-wrap items-center gap-2.5 min-w-0">
                    <span
                      className="mono text-[10.5px] font-semibold uppercase tracking-[0.08em] px-2.5 py-1 rounded-full border shrink-0"
                      style={{
                        color: stringAccent,
                        borderColor: isPv1
                          ? 'rgba(255, 179, 64, 0.38)'
                          : 'rgba(90, 200, 250, 0.38)',
                        backgroundColor: isPv1
                          ? 'rgba(255, 179, 64, 0.12)'
                          : 'rgba(90, 200, 250, 0.12)',
                      }}
                    >
                      {formatStringLabel(ev.string)}
                    </span>

                    <span className="mono text-[12.5px] font-semibold text-[var(--txt-1)] tabular">
                      {ev.start} → {ev.end}
                      <span className="text-[var(--txt-3)] font-normal">
                        {' '}
                        · {formatDurationMin(ev.duration_min)}
                      </span>
                    </span>

                    {ev.bypass_triggered && (
                      <span className="inline-flex items-center gap-1 rounded-full border border-[var(--danger)]/45 bg-[var(--danger)]/15 px-2.5 py-0.5 mono text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--danger)] shrink-0">
                        <span className="w-1.5 h-1.5 rounded-full bg-[var(--danger)] animate-warn-dot" />
                        Bypass Diode Triggered
                      </span>
                    )}
                  </div>

                  {/* Right: Deficit · Est Loss · Min Voltage */}
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mono text-[12px] tabular lg:justify-end">
                    <div className="flex items-baseline gap-1.5">
                      <span className="text-[10.5px] uppercase tracking-[0.06em] text-[var(--txt-3)]">
                        Peak Deficit
                      </span>
                      <span
                        className="font-semibold"
                        style={{ color: ev.bypass_triggered ? 'var(--danger)' : 'var(--solar)' }}
                      >
                        −{Math.round(Math.abs(ev.peak_deficit_pct))}%
                      </span>
                    </div>

                    <div className="flex items-baseline gap-1.5">
                      <span className="text-[10.5px] uppercase tracking-[0.06em] text-[var(--txt-3)]">
                        Loss
                      </span>
                      <span className="font-semibold text-[var(--discharge)]">
                        −{Math.abs(ev.loss_kwh).toFixed(2)} kWh
                      </span>
                    </div>

                    <div className="flex items-baseline gap-1.5">
                      <span className="text-[10.5px] uppercase tracking-[0.06em] text-[var(--txt-3)]">
                        Min V
                      </span>
                      <span
                        className="font-semibold"
                        style={{ color: ev.bypass_triggered ? 'var(--danger)' : 'var(--txt-1)' }}
                      >
                        {ev.min_v.toFixed(1)} V
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Concise Physics Methodology Footer */}
        <p className="mt-3.5 pt-3 border-t border-[var(--sep)] text-[11.5px] leading-relaxed text-[var(--txt-3)]">
          String lengths (
          <span className="mono text-[var(--txt-2)]">
            {topology.pv1_panels} vs {topology.pv2_panels} panels
          </span>
          ) are auto-inferred from 90th-percentile operating voltage (
          <span className="mono text-[var(--txt-2)]">
            Vmp90: {topology.pv1_vmp.toFixed(1)} V / {topology.pv2_vmp.toFixed(1)} V
          </span>
          ) across the {data.window_days || 7}-day window, then compared in normalized{' '}
          <span className="mono text-[var(--txt-2)]">W/panel</span> against the array&apos;s
          unshaded reference ratio (
          <span className="mono text-[var(--txt-2)]">
            {topology.unshaded_norm_ratio.toFixed(3)}
          </span>
          ) to isolate true shading losses and bypass-diode voltage collapses.
        </p>
      </GlassCard>
    </motion.div>
  );
}
