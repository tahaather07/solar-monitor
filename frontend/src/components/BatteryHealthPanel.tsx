import { useCallback, useEffect, useMemo, useState, type JSX } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { AlertCircle, RefreshCw } from 'lucide-react';
import { GlassCard } from './GlassCard';
import { FlowNumber } from './SpringNumber';
import type { BatteryCalibrationLeg, BatteryHealthResponse } from '../types';
import { cn, fmtKwh } from '../utils';

export interface BatteryHealthPanelProps {
  apiFetch: <T>(path: string) => Promise<T>;
  nominalKwh?: number;
}

function fmtLegTimestamp(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return '—';
  const ms = ts > 1e12 ? ts : ts * 1000;
  const d = new Date(ms);
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function fmtLegDuration(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return '0m';
  const rounded = Math.round(minutes);
  if (rounded < 60) return `${rounded}m`;
  const h = Math.floor(rounded / 60);
  const m = rounded % 60;
  return m === 0 ? `${h}h` : `${h}h ${String(m).padStart(2, '0')}m`;
}

function fmtVolts(v: number | null | undefined): string {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '—';
  return `${v.toFixed(2)} V`;
}

function getConfidenceBadge(confidence: BatteryHealthResponse['capacity_confidence']): {
  label: string;
  color: string;
  bg: string;
  border: string;
} {
  switch (confidence) {
    case 'high':
      return {
        label: 'HIGH CONFIDENCE',
        color: 'var(--battery)',
        bg: 'rgba(48, 209, 88, 0.12)',
        border: 'rgba(48, 209, 88, 0.30)',
      };
    case 'moderate':
      return {
        label: 'MODERATE',
        color: 'var(--load)',
        bg: 'rgba(90, 200, 250, 0.12)',
        border: 'rgba(90, 200, 250, 0.30)',
      };
    default:
      return {
        label: 'CALIBRATING',
        color: 'var(--txt-3)',
        bg: 'rgba(255, 255, 255, 0.05)',
        border: 'var(--sep)',
      };
  }
}

function getDcirMeta(status: BatteryHealthResponse['dcir']['status']): {
  label: string;
  color: string;
  bg: string;
  border: string;
} {
  switch (status) {
    case 'excellent':
      return {
        label: 'EXCELLENT',
        color: 'var(--battery)',
        bg: 'rgba(48, 209, 88, 0.12)',
        border: 'rgba(48, 209, 88, 0.30)',
      };
    case 'good':
      return {
        label: 'GOOD',
        color: 'var(--load)',
        bg: 'rgba(90, 200, 250, 0.12)',
        border: 'rgba(90, 200, 250, 0.30)',
      };
    case 'elevated':
      return {
        label: 'ELEVATED',
        color: 'var(--solar)',
        bg: 'rgba(255, 179, 64, 0.14)',
        border: 'rgba(255, 179, 64, 0.32)',
      };
    default:
      return {
        label: 'CALIBRATING',
        color: 'var(--txt-3)',
        bg: 'rgba(255, 255, 255, 0.05)',
        border: 'var(--sep)',
      };
  }
}

function getHealthColor(pct: number | null): string {
  if (pct === null || !Number.isFinite(pct)) return 'var(--txt-3)';
  if (pct >= 92) return 'var(--battery)';
  if (pct >= 85) return 'var(--load)';
  if (pct >= 80) return 'var(--solar)';
  return 'var(--danger)';
}

function getBandStyle(band: string): {
  color: string;
  zone: string;
  isHealthy: boolean;
} {
  const startVal = parseInt(band, 10);
  if (Number.isFinite(startVal) && startVal < 20) {
    return { color: 'var(--danger)', zone: 'Deep DoD', isHealthy: false };
  }
  if (Number.isFinite(startVal) && startVal >= 80) {
    return { color: 'var(--solar)', zone: 'High Float', isHealthy: false };
  }
  return { color: 'var(--battery)', zone: 'Optimal', isHealthy: true };
}

function getR2Tone(r2: number): { color: string; bg: string; border: string } {
  if (r2 >= 0.99) {
    return {
      color: 'var(--battery)',
      bg: 'rgba(48, 209, 88, 0.11)',
      border: 'rgba(48, 209, 88, 0.28)',
    };
  }
  if (r2 >= 0.96) {
    return {
      color: 'var(--load)',
      bg: 'rgba(90, 200, 250, 0.11)',
      border: 'rgba(90, 200, 250, 0.28)',
    };
  }
  return {
    color: 'var(--solar)',
    bg: 'rgba(255, 179, 64, 0.12)',
    border: 'rgba(255, 179, 64, 0.28)',
  };
}

function LoadingSkeleton(): JSX.Element {
  return (
    <div className="space-y-4 animate-pulse" aria-busy="true" aria-label="Loading battery diagnostics">
      <GlassCard specular={false} className="p-0 overflow-hidden">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-[var(--sep)]">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="h-2.5 w-28 rounded bg-[var(--sep)]" />
                <div className="h-4 w-16 rounded-full bg-[var(--sep)]" />
              </div>
              <div className="h-9 w-32 rounded-lg bg-[var(--sep)]" />
              <div className="space-y-1.5 pt-1">
                <div className="h-3 w-40 rounded bg-[var(--sep)]" />
                <div className="h-3 w-28 rounded bg-[var(--sep)]" />
              </div>
            </div>
          ))}
        </div>
      </GlassCard>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <GlassCard specular={false} className="lg:col-span-6 p-5 space-y-4">
          <div className="h-3 w-36 rounded bg-[var(--sep)]" />
          <div className="space-y-3">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="h-6 w-full rounded-md bg-[var(--sep)]" />
            ))}
          </div>
          <div className="grid grid-cols-4 gap-2 pt-3 border-t border-[var(--sep)]">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="h-12 rounded-lg bg-[var(--sep)]" />
            ))}
          </div>
        </GlassCard>

        <GlassCard specular={false} className="lg:col-span-6 p-5 space-y-4">
          <div className="h-3 w-40 rounded bg-[var(--sep)]" />
          <div className="h-14 w-full rounded-xl bg-[var(--sep)]" />
          <div className="grid grid-cols-2 gap-3">
            <div className="h-16 rounded-xl bg-[var(--sep)]" />
            <div className="h-16 rounded-xl bg-[var(--sep)]" />
          </div>
          <div className="h-20 w-full rounded-xl bg-[var(--sep)]" />
        </GlassCard>
      </div>

      <GlassCard specular={false} className="p-5 space-y-3">
        <div className="h-3 w-44 rounded bg-[var(--sep)]" />
        {[0, 1, 2].map((i) => (
          <div key={i} className="h-10 w-full rounded-lg bg-[var(--sep)]" />
        ))}
      </GlassCard>
    </div>
  );
}

export function BatteryHealthPanel({
  apiFetch,
  nominalKwh = 16,
}: BatteryHealthPanelProps): JSX.Element {
  const prefersReducedMotion = useReducedMotion();
  const [data, setData] = useState<BatteryHealthResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [onlyUsedLegs, setOnlyUsedLegs] = useState<boolean>(false);

  const loadHealth = useCallback(
    async (isManualRefresh = false) => {
      if (isManualRefresh) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setError(null);
      try {
        const freshSuffix = isManualRefresh ? `&_r=${Date.now()}` : '';
        const res = await apiFetch<BatteryHealthResponse>(
          `/api/battery-health?nominal_kwh=${encodeURIComponent(String(nominalKwh))}${freshSuffix}`
        );
        if (!res || res.ok === false) {
          throw new Error('Battery health model returned an invalid payload.');
        }
        setData(res);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to load battery health diagnostics.';
        setError(msg);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [apiFetch, nominalKwh]
  );

  useEffect(() => {
    void loadHealth(false);
  }, [loadHealth]);

  const legStats = useMemo(() => {
    const legs = data?.calibration_legs ?? [];
    const used = legs.filter((l) => l.high_snr).length;
    const excluded = legs.length - used;
    const filtered: BatteryCalibrationLeg[] = onlyUsedLegs
      ? legs.filter((l) => l.high_snr)
      : legs;
    return { total: legs.length, used, excluded, filtered };
  }, [data, onlyUsedLegs]);

  const healthyResidencyPct = useMemo(() => {
    if (!data?.soc_residency?.length) return null;
    return data.soc_residency.reduce((acc, row) => {
      return getBandStyle(row.band).isHealthy ? acc + row.pct : acc;
    }, 0);
  }, [data]);

  const maxBandPct = useMemo(() => {
    if (!data?.soc_residency?.length) return 100;
    return Math.max(25, ...data.soc_residency.map((b) => b.pct));
  }, [data]);

  const barTransition = prefersReducedMotion
    ? { duration: 0 }
    : { duration: 0.72, ease: [0.22, 1, 0.36, 1] as const };

  return (
    <section className="space-y-4" aria-label="LiFePO4 Battery Health Diagnostics">
      {/* Section Header */}
      <div className="flex flex-wrap items-end justify-between gap-3 px-0.5">
        <div className="min-w-0">
          <div className="kicker" style={{ color: 'var(--battery)' }}>
            LIFEPO4 ELECTROCHEMICAL DIAGNOSTICS
          </div>
          <h2 className="font-display text-[19px] sm:text-[21px] font-semibold text-[var(--txt-1)] tracking-tight mt-0.5">
            Battery Health, Usable Capacity &amp; DCIR
          </h2>
        </div>

        <div className="flex items-center gap-2.5">
          {data && (
            <div className="hidden sm:flex items-center gap-2 rounded-full border border-[var(--sep)] bg-[var(--surface-0)]/60 px-3 py-1 mono text-[10.5px] text-[var(--txt-2)]">
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{ backgroundColor: 'var(--battery)' }}
              />
              <span>{data.raw_samples_analyzed.toLocaleString()} samples</span>
              <span className="text-[var(--txt-3)]">·</span>
              <span>
                {data.nominal_kwh.toFixed(1)} kWh / {Math.round(data.nominal_ah)} Ah nom.
              </span>
            </div>
          )}

          <button
            type="button"
            onClick={() => void loadHealth(true)}
            disabled={loading || refreshing}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full border border-[var(--sep)] bg-[var(--surface-1)]/70 px-3 py-1.5',
              'mono text-[10.5px] font-medium text-[var(--txt-2)] hover:text-[var(--txt-1)] hover:border-[var(--glass-border)]',
              'transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed'
            )}
            title="Recompute battery health diagnostics"
          >
            <RefreshCw className={cn('h-3 w-3', refreshing && 'animate-spin')} />
            <span>{refreshing ? 'Refreshing' : 'Refresh'}</span>
          </button>
        </div>
      </div>

      {/* Loading State */}
      {loading && !data && <LoadingSkeleton />}

      {/* Error State (no cached data) */}
      {!loading && error && !data && (
        <GlassCard className="p-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <AlertCircle
                className="h-4 w-4 mt-0.5 shrink-0"
                style={{ color: 'var(--danger)' }}
              />
              <div>
                <div className="text-[13.5px] font-semibold text-[var(--txt-1)]">
                  Battery diagnostics unavailable
                </div>
                <p className="text-[12px] text-[var(--txt-2)] mt-0.5 mono">{error}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void loadHealth(true)}
              className="self-start sm:self-center inline-flex items-center gap-1.5 rounded-full border border-[var(--glass-border)] bg-[var(--surface-2)]/70 px-3.5 py-1.5 mono text-[11px] font-medium text-[var(--txt-1)] hover:bg-[var(--glass-active)] transition-colors cursor-pointer"
            >
              <RefreshCw className="h-3 w-3" />
              <span>Retry</span>
            </button>
          </div>
        </GlassCard>
      )}

      {/* Non-blocking inline error banner if refresh failed while showing stale data */}
      {error && data && (
        <div
          className="flex items-center justify-between gap-3 rounded-2xl border px-4 py-2.5 mono text-[11px]"
          style={{
            borderColor: 'rgba(255, 69, 58, 0.30)',
            backgroundColor: 'rgba(255, 69, 58, 0.08)',
            color: 'var(--txt-1)',
          }}
        >
          <span className="truncate">Refresh failed: {error}</span>
          <button
            type="button"
            onClick={() => void loadHealth(true)}
            className="shrink-0 underline underline-offset-2 text-[var(--txt-2)] hover:text-[var(--txt-1)] cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {/* Main Content */}
      {data && (
        <>
          {/* 1. Hero 4-Column Hairline Liquid Glass Strip */}
          <GlassCard className="p-0 overflow-hidden">
            <div
              className={cn(
                'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4',
                'divide-y sm:divide-y-0 sm:divide-x divide-[var(--sep)]',
                'sm:[&>*:nth-child(n+3)]:border-t sm:[&>*:nth-child(n+3)]:border-[var(--sep)] lg:[&>*:nth-child(n+3)]:border-t-0'
              )}
            >
              {/* Col 1: Measured Usable Capacity (OLS) */}
              {(() => {
                const conf = getConfidenceBadge(data.capacity_confidence);
                const healthColor = getHealthColor(data.health_pct);
                const hasMeasured =
                  typeof data.measured_kwh === 'number' && Number.isFinite(data.measured_kwh);
                return (
                  <div className="p-5 flex flex-col justify-between min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="kicker">USABLE CAPACITY · OLS</span>
                      <span
                        className="mono text-[9.5px] font-semibold tracking-wider px-2 py-0.5 rounded-full border shrink-0"
                        style={{
                          color: conf.color,
                          backgroundColor: conf.bg,
                          borderColor: conf.border,
                        }}
                      >
                        {conf.label}
                      </span>
                    </div>

                    <div className="mt-3 flex items-baseline gap-2 flex-wrap">
                      {hasMeasured ? (
                        <div className="font-display text-[30px] sm:text-[32px] font-bold leading-none text-[var(--txt-1)] tabular">
                          <FlowNumber value={data.measured_kwh} decimals={2} />
                          <span className="text-[14px] font-medium text-[var(--txt-3)] ml-1">
                            kWh
                          </span>
                        </div>
                      ) : (
                        <div className="font-display text-[24px] font-semibold leading-none text-[var(--txt-3)]">
                          Calibrating…
                        </div>
                      )}

                      {typeof data.health_pct === 'number' && Number.isFinite(data.health_pct) && (
                        <span
                          className="mono text-[11px] font-semibold px-2 py-0.5 rounded-md border"
                          style={{
                            color: healthColor,
                            backgroundColor: 'rgba(255, 255, 255, 0.04)',
                            borderColor: 'var(--sep)',
                          }}
                        >
                          {data.health_pct.toFixed(1)}%
                        </span>
                      )}
                    </div>

                    <div className="mt-3 pt-2.5 border-t border-[var(--sep)] space-y-1 mono text-[11px] text-[var(--txt-2)]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[var(--txt-3)]">Measured / Nom.</span>
                        <span className="text-[var(--txt-1)]">
                          {typeof data.measured_ah === 'number'
                            ? `${data.measured_ah.toFixed(1)} / ${Math.round(data.nominal_ah)} Ah`
                            : `— / ${Math.round(data.nominal_ah)} Ah`}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[var(--txt-3)]">Nominal Pack</span>
                        <span>{data.nominal_kwh.toFixed(1)} kWh rated</span>
                      </div>
                    </div>
                  </div>
                );
              })()}

              {/* Col 2: DC Internal Resistance (DCIR) */}
              {(() => {
                const dcirMeta = getDcirMeta(data.dcir.status);
                const hasDcir =
                  typeof data.dcir.median_mohm === 'number' &&
                  Number.isFinite(data.dcir.median_mohm);
                const hasIqr =
                  typeof data.dcir.p25_mohm === 'number' &&
                  typeof data.dcir.p75_mohm === 'number';
                return (
                  <div className="p-5 flex flex-col justify-between min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="kicker">DCIR IMPEDANCE</span>
                      <span
                        className="inline-flex items-center gap-1.5 mono text-[9.5px] font-semibold tracking-wider px-2 py-0.5 rounded-full border shrink-0"
                        style={{
                          color: dcirMeta.color,
                          backgroundColor: dcirMeta.bg,
                          borderColor: dcirMeta.border,
                        }}
                      >
                        <span
                          className="h-1.5 w-1.5 rounded-full"
                          style={{ backgroundColor: dcirMeta.color }}
                        />
                        {dcirMeta.label}
                      </span>
                    </div>

                    <div className="mt-3">
                      {hasDcir ? (
                        <div
                          className="font-display text-[30px] sm:text-[32px] font-bold leading-none tabular"
                          style={{ color: dcirMeta.color }}
                        >
                          <FlowNumber value={data.dcir.median_mohm} decimals={1} />
                          <span className="text-[14px] font-medium text-[var(--txt-3)] ml-1">
                            mΩ
                          </span>
                        </div>
                      ) : (
                        <div className="font-display text-[24px] font-semibold leading-none text-[var(--txt-3)]">
                          Calibrating…
                        </div>
                      )}
                    </div>

                    <div className="mt-3 pt-2.5 border-t border-[var(--sep)] space-y-1 mono text-[11px] text-[var(--txt-2)]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[var(--txt-3)]">IQR (p25–p75)</span>
                        <span className="text-[var(--txt-1)]">
                          {hasIqr
                            ? `${data.dcir.p25_mohm!.toFixed(1)}–${data.dcir.p75_mohm!.toFixed(1)} mΩ`
                            : '—'}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[var(--txt-3)]">|ΔI| ≥ 12A Steps</span>
                        <span>{data.dcir.transitions.toLocaleString()} transitions</span>
                      </div>
                    </div>
                  </div>
                );
              })()}

              {/* Col 3: Closed-Loop System RTE + Cell Voltage Efficiency */}
              {(() => {
                const rte = data.efficiency.system_rte;
                const vEff = data.efficiency.voltage_eff_pct;
                const avgDisV = data.efficiency.avg_discharge_v;
                const avgChgV = data.efficiency.avg_charge_v;
                return (
                  <div className="p-5 flex flex-col justify-between min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="kicker">CLOSED-LOOP RTE</span>
                      {typeof vEff === 'number' && Number.isFinite(vEff) && (
                        <span
                          className="mono text-[9.5px] font-semibold tracking-wider px-2 py-0.5 rounded-full border shrink-0"
                          style={{
                            color: 'var(--load)',
                            backgroundColor: 'rgba(90, 200, 250, 0.11)',
                            borderColor: 'rgba(90, 200, 250, 0.28)',
                          }}
                        >
                          CELL {vEff.toFixed(1)}%
                        </span>
                      )}
                    </div>

                    <div className="mt-3">
                      {rte ? (
                        <div className="font-display text-[30px] sm:text-[32px] font-bold leading-none text-[var(--txt-1)] tabular">
                          <FlowNumber value={rte.rte_pct} decimals={1} />
                          <span className="text-[15px] font-medium text-[var(--txt-3)] ml-0.5">
                            %
                          </span>
                        </div>
                      ) : (
                        <div className="font-display text-[24px] font-semibold leading-none text-[var(--txt-3)]">
                          Collecting…
                        </div>
                      )}
                    </div>

                    <div className="mt-3 pt-2.5 border-t border-[var(--sep)] space-y-1 mono text-[11px] text-[var(--txt-2)]">
                      <div className="truncate" title={rte ? `Matched window (${rte.method})` : undefined}>
                        {rte ? (
                          <span>
                            SOC {Math.round(rte.soc_start)}%→{Math.round(rte.soc_end)}% ·{' '}
                            {Math.round(rte.hours).toLocaleString()}h ·{' '}
                            {Math.round(rte.discharge_kwh).toLocaleString()}/
                            {Math.round(rte.charge_kwh).toLocaleString()} kWh
                          </span>
                        ) : (
                          <span className="text-[var(--txt-3)]">Awaiting matched SOC window</span>
                        )}
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[var(--txt-3)]">Cell V-Eff</span>
                        <span className="text-[var(--txt-1)]">
                          {typeof vEff === 'number' ? `${vEff.toFixed(1)}%` : '—'}
                          {typeof avgDisV === 'number' && typeof avgChgV === 'number'
                            ? ` · ${avgDisV.toFixed(2)}/${avgChgV.toFixed(2)}V`
                            : ''}
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })()}

              {/* Col 4: Lifecycle & Equivalent Cycles */}
              {(() => {
                const lc = data.lifecycle;
                return (
                  <div className="p-5 flex flex-col justify-between min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="kicker">LIFECYCLE · FEC</span>
                      <span
                        className="mono text-[9.5px] font-semibold tracking-wider px-2 py-0.5 rounded-full border shrink-0"
                        style={{
                          color: 'var(--battery)',
                          backgroundColor: 'rgba(48, 209, 88, 0.12)',
                          borderColor: 'rgba(48, 209, 88, 0.28)',
                        }}
                      >
                        {lc.remaining_pct.toFixed(1)}% LEFT
                      </span>
                    </div>

                    <div className="mt-3 flex items-baseline gap-1.5">
                      <div className="font-display text-[30px] sm:text-[32px] font-bold leading-none text-[var(--txt-1)] tabular">
                        <FlowNumber value={lc.full_equivalent_cycles} decimals={1} />
                        <span className="text-[13px] font-medium text-[var(--txt-3)] ml-1.5">
                          FEC
                        </span>
                      </div>
                      <span className="mono text-[11px] text-[var(--txt-3)]">
                        / {lc.rated_cycles.toLocaleString()}
                      </span>
                    </div>

                    <div className="mt-3 pt-2.5 border-t border-[var(--sep)] space-y-1 mono text-[11px] text-[var(--txt-2)]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[var(--txt-3)]">Cycle Pace</span>
                        <span className="text-[var(--txt-1)]">
                          {lc.cycles_per_day.toFixed(2)} / day
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[var(--txt-3)]">Est. to 80% EoL</span>
                        <span className="text-[var(--txt-1)]">
                          {typeof lc.est_years_to_eol === 'number' &&
                          Number.isFinite(lc.est_years_to_eol)
                            ? `${lc.est_years_to_eol.toFixed(1)} yrs`
                            : '—'}
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })()}
            </div>
          </GlassCard>

          {/* 2. Middle 12-Column Asymmetric Row */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Left 6 Cols: SOC Residency & Voltage Envelope */}
            <GlassCard
              data-no-page-swipe="true"
              className="lg:col-span-6 p-5 flex flex-col justify-between"
            >
              <div>
                <div className="flex items-start justify-between gap-3 pb-3.5 border-b border-[var(--sep)]">
                  <div>
                    <div className="kicker">SOC DISTRIBUTION</div>
                    <h3 className="text-[15px] font-semibold text-[var(--txt-1)] mt-0.5">
                      SOC Residency &amp; Voltage Envelope
                    </h3>
                  </div>
                  {healthyResidencyPct !== null && (
                    <div className="text-right shrink-0">
                      <div className="mono text-[12px] font-semibold" style={{ color: 'var(--battery)' }}>
                        {healthyResidencyPct.toFixed(1)}%
                      </div>
                      <div className="kicker text-[9px]">IN 20–80% ZONE</div>
                    </div>
                  )}
                </div>

                {/* 5-Band SOC Residency Horizontal Bars */}
                <div className="mt-4 space-y-3">
                  {data.soc_residency.length > 0 ? (
                    data.soc_residency.map((item) => {
                      const style = getBandStyle(item.band);
                      const widthPct = Math.max(0, Math.min(100, (item.pct / maxBandPct) * 100));
                      return (
                        <div key={item.band} className="space-y-1.5">
                          <div className="flex items-center justify-between gap-2 text-[11.5px]">
                            <div className="flex items-center gap-2 min-w-0">
                              <span
                                className="h-2 w-2 rounded-full shrink-0"
                                style={{ backgroundColor: style.color }}
                              />
                              <span className="mono font-medium text-[var(--txt-1)]">
                                {item.band}
                              </span>
                              <span className="mono text-[10px] text-[var(--txt-3)]">
                                {style.zone}
                              </span>
                            </div>
                            <span className="mono font-semibold text-[var(--txt-1)] tabular">
                              {item.pct.toFixed(1)}%
                            </span>
                          </div>

                          <div className="h-2 w-full rounded-full bg-[var(--sep)] overflow-hidden">
                            <motion.div
                              className="h-full rounded-full"
                              initial={{ width: 0 }}
                              animate={{ width: item.pct > 0 ? `${Math.max(1.5, widthPct)}%` : '0%' }}
                              transition={barTransition}
                              style={{
                                backgroundColor: style.color,
                                boxShadow: item.pct > 2 ? `0 0 10px ${style.color}` : 'none',
                              }}
                            />
                          </div>
                        </div>
                      );
                    })
                  ) : (
                    <div className="py-6 text-center mono text-[11.5px] text-[var(--txt-3)]">
                      Collecting state-of-charge residency telemetry…
                    </div>
                  )}
                </div>
              </div>

              {/* Hairline 4-Cell Pack Voltage Envelope */}
              <div className="mt-5 pt-4 border-t border-[var(--sep)]">
                <div className="kicker mb-2.5">PACK VOLTAGE ENVELOPE</div>
                <div
                  className={cn(
                    'grid grid-cols-2 sm:grid-cols-4 rounded-xl border border-[var(--sep)] bg-[var(--surface-0)]/50 overflow-hidden',
                    'divide-y sm:divide-y-0 sm:divide-x divide-[var(--sep)]',
                    'max-sm:[&>*:nth-child(even)]:border-l max-sm:[&>*:nth-child(even)]:border-[var(--sep)]'
                  )}
                >
                  {[
                    {
                      label: 'Min Observed',
                      value: fmtVolts(data.voltage_envelope.min_v),
                      accent: 'var(--discharge)',
                    },
                    {
                      label: 'Avg Discharge',
                      value: fmtVolts(data.voltage_envelope.avg_discharge_v),
                      accent: 'var(--txt-1)',
                    },
                    {
                      label: 'Avg Charge',
                      value: fmtVolts(data.voltage_envelope.avg_charge_v),
                      accent: 'var(--txt-1)',
                    },
                    {
                      label: 'Max Observed',
                      value: fmtVolts(data.voltage_envelope.max_v),
                      accent: 'var(--charge)',
                    },
                  ].map((cell) => (
                    <div key={cell.label} className="px-3 py-2.5 min-w-0">
                      <div className="kicker text-[9px] truncate">{cell.label}</div>
                      <div
                        className="mono text-[13px] font-semibold mt-1 tabular truncate"
                        style={{ color: cell.value === '—' ? 'var(--txt-3)' : cell.accent }}
                      >
                        {cell.value}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </GlassCard>

            {/* Right 6 Cols: 6,000-Cycle LiFePO4 Longevity & Energy Throughput */}
            <GlassCard className="lg:col-span-6 p-5 flex flex-col justify-between">
              {(() => {
                const lc = data.lifecycle;
                const usedPct = Math.max(
                  0,
                  Math.min(100, (lc.full_equivalent_cycles / Math.max(1, lc.rated_cycles)) * 100)
                );
                const rtePct = data.efficiency.system_rte?.rte_pct ?? null;
                const vEffPct = data.efficiency.voltage_eff_pct;
                const standbyDelta =
                  typeof rtePct === 'number' && typeof vEffPct === 'number'
                    ? Math.max(0, vEffPct - rtePct)
                    : null;

                return (
                  <>
                    <div>
                      <div className="flex items-start justify-between gap-3 pb-3.5 border-b border-[var(--sep)]">
                        <div>
                          <div className="kicker">LONGEVITY &amp; THROUGHPUT</div>
                          <h3 className="text-[15px] font-semibold text-[var(--txt-1)] mt-0.5">
                            {lc.rated_cycles.toLocaleString()}-Cycle LiFePO4 Horizon
                          </h3>
                        </div>
                        <div className="mono text-[11px] text-[var(--txt-2)] rounded-full border border-[var(--sep)] bg-[var(--surface-0)]/60 px-2.5 py-0.5 shrink-0">
                          {lc.days_tracked.toLocaleString()}d tracked
                        </div>
                      </div>

                      {/* Longevity Progress Bar */}
                      <div className="mt-4">
                        <div className="flex items-baseline justify-between gap-2 mb-2">
                          <span className="mono text-[11.5px] text-[var(--txt-2)]">
                            <span className="text-[var(--txt-1)] font-semibold">
                              {lc.full_equivalent_cycles.toFixed(1)}
                            </span>{' '}
                            / {lc.rated_cycles.toLocaleString()} FEC consumed ({usedPct.toFixed(2)}%)
                          </span>
                          <span
                            className="mono text-[11.5px] font-semibold"
                            style={{ color: 'var(--battery)' }}
                          >
                            {lc.remaining_pct.toFixed(2)}% remaining
                          </span>
                        </div>

                        <div className="relative h-3 w-full rounded-full bg-[var(--sep)] overflow-hidden">
                          {/* Milestone ticks */}
                          {[25, 50, 75].map((tick) => (
                            <span
                              key={tick}
                              className="pointer-events-none absolute top-0 bottom-0 w-px bg-white/15 z-10"
                              style={{ left: `${tick}%` }}
                            />
                          ))}
                          <motion.div
                            className="h-full rounded-full"
                            initial={{ width: 0 }}
                            animate={{
                              width:
                                lc.full_equivalent_cycles > 0
                                  ? `${Math.max(1.2, usedPct)}%`
                                  : '0%',
                            }}
                            transition={barTransition}
                            style={{
                              background:
                                'linear-gradient(90deg, var(--battery) 0%, var(--load) 100%)',
                              boxShadow: '0 0 12px rgba(48, 209, 88, 0.45)',
                            }}
                          />
                        </div>

                        <div className="mt-1.5 flex items-center justify-between mono text-[9.5px] text-[var(--txt-3)]">
                          <span>0 FEC · BOL</span>
                          <span>{Math.round(lc.rated_cycles * 0.25).toLocaleString()}</span>
                          <span>{Math.round(lc.rated_cycles * 0.5).toLocaleString()}</span>
                          <span>{Math.round(lc.rated_cycles * 0.75).toLocaleString()}</span>
                          <span>{lc.rated_cycles.toLocaleString()} · 80% EoL</span>
                        </div>
                      </div>

                      {/* Cumulative Energy Throughput Strip */}
                      <div className="mt-4 grid grid-cols-2 divide-x divide-[var(--sep)] rounded-xl border border-[var(--sep)] bg-[var(--surface-0)]/50 overflow-hidden">
                        <div className="px-3.5 py-3 min-w-0">
                          <div className="kicker text-[9px]">CUMULATIVE CHARGED</div>
                          <div
                            className="font-display text-[19px] font-bold mt-1 tabular truncate"
                            style={{ color: 'var(--charge)' }}
                          >
                            {fmtKwh(lc.total_charge_kwh)}
                          </div>
                          <div className="mono text-[10px] text-[var(--txt-3)] mt-0.5">
                            DC energy into pack
                          </div>
                        </div>
                        <div className="px-3.5 py-3 min-w-0">
                          <div className="kicker text-[9px]">CUMULATIVE DISCHARGED</div>
                          <div
                            className="font-display text-[19px] font-bold mt-1 tabular truncate"
                            style={{ color: 'var(--discharge)' }}
                          >
                            {fmtKwh(lc.total_discharge_kwh)}
                          </div>
                          <div className="mono text-[10px] text-[var(--txt-3)] mt-0.5">
                            DC energy delivered
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Electrochemical Breakdown: Cell Voltage Eff vs System RTE */}
                    <div className="mt-5 pt-4 border-t border-[var(--sep)] space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="kicker">ELECTROCHEMICAL EFFICIENCY BREAKDOWN</span>
                        {standbyDelta !== null && (
                          <span className="mono text-[10px] text-[var(--txt-3)]">
                            −{standbyDelta.toFixed(1)}% inverter &amp; standby overhead
                          </span>
                        )}
                      </div>

                      <div className="space-y-2.5">
                        {/* Pure Cell Voltage Efficiency */}
                        <div className="space-y-1">
                          <div className="flex items-center justify-between gap-2 mono text-[11px]">
                            <span className="text-[var(--txt-2)]">
                              Pure Cell Voltage Eff (V<sub>dis</sub> / V<sub>chg</sub>)
                            </span>
                            <span className="font-semibold" style={{ color: 'var(--load)' }}>
                              {typeof vEffPct === 'number' ? `${vEffPct.toFixed(1)}%` : '—'}
                            </span>
                          </div>
                          <div className="h-1.5 w-full rounded-full bg-[var(--sep)] overflow-hidden">
                            <motion.div
                              className="h-full rounded-full"
                              initial={{ width: 0 }}
                              animate={{
                                width:
                                  typeof vEffPct === 'number'
                                    ? `${Math.max(0, Math.min(100, vEffPct))}%`
                                    : '0%',
                              }}
                              transition={barTransition}
                              style={{ backgroundColor: 'var(--load)' }}
                            />
                          </div>
                        </div>

                        {/* Closed-Loop System RTE */}
                        <div className="space-y-1">
                          <div className="flex items-center justify-between gap-2 mono text-[11px]">
                            <span className="text-[var(--txt-2)]">
                              Closed-Loop System RTE (DC-to-DC Net)
                            </span>
                            <span className="font-semibold" style={{ color: 'var(--battery)' }}>
                              {typeof rtePct === 'number' ? `${rtePct.toFixed(1)}%` : '—'}
                            </span>
                          </div>
                          <div className="h-1.5 w-full rounded-full bg-[var(--sep)] overflow-hidden">
                            <motion.div
                              className="h-full rounded-full"
                              initial={{ width: 0 }}
                              animate={{
                                width:
                                  typeof rtePct === 'number'
                                    ? `${Math.max(0, Math.min(100, rtePct))}%`
                                    : '0%',
                              }}
                              transition={barTransition}
                              style={{ backgroundColor: 'var(--battery)' }}
                            />
                          </div>
                        </div>
                      </div>

                      <p className="text-[11px] leading-relaxed text-[var(--txt-3)]">
                        {standbyDelta !== null
                          ? `LFP cells retain ${vEffPct!.toFixed(1)}% pure electrochemical voltage efficiency; the remaining ${standbyDelta.toFixed(1)}% gap reflects continuous inverter standby quiescent draw and conversion losses across the matched SOC window.`
                          : 'Pure cell voltage efficiency isolates internal ohmic and polarisation loss from inverter quiescent standby draw.'}
                      </p>
                    </div>
                  </>
                );
              })()}
            </GlassCard>
          </div>

          {/* 2.5 LiFePO4 Battery Guardian: Top-Balance & Low-SOC Voltage Sag Watch */}
          {data.guardian && (() => {
            const g = data.guardian;
            const lw = g.low_soc_watch;
            const tbBadge =
              g.top_balance_status === 'balanced'
                ? { label: 'BALANCED', color: 'var(--battery)', bg: 'rgba(48, 209, 88, 0.12)', border: 'rgba(48, 209, 88, 0.30)' }
                : g.top_balance_status === 'due_soon'
                  ? { label: 'BALANCE SOON', color: 'var(--solar)', bg: 'rgba(255, 179, 64, 0.14)', border: 'rgba(255, 179, 64, 0.32)' }
                  : g.top_balance_status === 'overdue'
                    ? { label: 'TOP-BALANCE DUE', color: 'var(--danger)', bg: 'rgba(255, 69, 58, 0.14)', border: 'rgba(255, 69, 58, 0.34)' }
                    : { label: 'TRACKING', color: 'var(--txt-3)', bg: 'rgba(255, 255, 255, 0.05)', border: 'var(--sep)' };

            const sagBadge =
              lw.status === 'alert'
                ? { label: 'HIGH SAG', color: 'var(--danger)', bg: 'rgba(255, 69, 58, 0.14)', border: 'rgba(255, 69, 58, 0.34)' }
                : lw.status === 'watch'
                  ? { label: 'KNEE WATCH', color: 'var(--solar)', bg: 'rgba(255, 179, 64, 0.14)', border: 'rgba(255, 179, 64, 0.32)' }
                  : lw.status === 'healthy'
                    ? { label: 'STIFF VOLTAGE', color: 'var(--battery)', bg: 'rgba(48, 209, 88, 0.12)', border: 'rgba(48, 209, 88, 0.30)' }
                    : { label: 'NO DEEP DRAIN', color: 'var(--load)', bg: 'rgba(90, 200, 250, 0.12)', border: 'rgba(90, 200, 250, 0.30)' };

            return (
              <GlassCard className="p-0 overflow-hidden">
                <div className="px-5 py-3.5 border-b border-[var(--sep)] flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="kicker" style={{ color: 'var(--battery)' }}>
                      BATTERY GUARDIAN · 16S LIFEPO4 CELL CARE
                    </div>
                    <h3 className="text-[15px] font-semibold text-[var(--txt-1)] mt-0.5">
                      Top-Balance Tracker &amp; Low-SOC Cutoff Watch
                    </h3>
                  </div>
                  {data.lifecycle.throughput_mwh !== undefined && (
                    <span className="mono text-[11px] text-[var(--txt-2)]">
                      Lifetime throughput:{' '}
                      <strong className="text-[var(--txt-1)]">
                        {data.lifecycle.throughput_mwh.toFixed(2)} MWh
                      </strong>{' '}
                      ({data.lifecycle.full_equivalent_cycles.toFixed(1)} EFC)
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-[var(--sep)]">
                  {/* Top-Balance Card */}
                  <div className="p-5 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="kicker">100% TOP-BALANCE CADENCE</span>
                      <span
                        className="mono text-[10px] font-semibold px-2.5 py-0.5 rounded-full border"
                        style={{ color: tbBadge.color, backgroundColor: tbBadge.bg, borderColor: tbBadge.border }}
                      >
                        {tbBadge.label}
                      </span>
                    </div>

                    <div className="grid grid-cols-3 gap-2.5 pt-0.5">
                      <div className="rounded-xl border border-[var(--sep)] bg-[var(--surface-0)]/55 px-3 py-2.5">
                        <div className="kicker">SINCE 100%</div>
                        <div className="font-display text-[20px] font-bold mt-1 tabular" style={{ color: tbBadge.color }}>
                          {g.days_since_top_balance !== null ? `${g.days_since_top_balance.toFixed(0)}d` : 'Never'}
                        </div>
                      </div>
                      <div className="rounded-xl border border-[var(--sep)] bg-[var(--surface-0)]/55 px-3 py-2.5">
                        <div className="kicker">14D PEAK SOC</div>
                        <div className="font-display text-[20px] font-bold text-[var(--txt-1)] mt-1 tabular">
                          {g.peak_soc_14d !== null ? `${g.peak_soc_14d}%` : '—'}
                        </div>
                      </div>
                      <div className="rounded-xl border border-[var(--sep)] bg-[var(--surface-0)]/55 px-3 py-2.5">
                        <div className="kicker">TARGET</div>
                        <div className="font-display text-[20px] font-bold text-[var(--txt-2)] mt-1 tabular">
                          14–21d
                        </div>
                      </div>
                    </div>

                    <p className="text-[12px] leading-relaxed text-[var(--txt-2)]">
                      {g.top_balance_advice}
                    </p>
                  </div>

                  {/* Low-SOC Voltage Sag Watch */}
                  <div className="p-5 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="kicker">LOW-SOC SAG &amp; 15% CUTOFF WATCH</span>
                      <span
                        className="mono text-[10px] font-semibold px-2.5 py-0.5 rounded-full border"
                        style={{ color: sagBadge.color, backgroundColor: sagBadge.bg, borderColor: sagBadge.border }}
                      >
                        {sagBadge.label}
                      </span>
                    </div>

                    <div className="grid grid-cols-3 gap-2.5 pt-0.5">
                      <div className="rounded-xl border border-[var(--sep)] bg-[var(--surface-0)]/55 px-3 py-2.5">
                        <div className="kicker">MIN V (&le;25%)</div>
                        <div className="font-display text-[20px] font-bold mt-1 tabular" style={{ color: sagBadge.color }}>
                          {lw.min_v_under_25 !== null ? `${lw.min_v_under_25.toFixed(1)}V` : '—'}
                        </div>
                      </div>
                      <div className="rounded-xl border border-[var(--sep)] bg-[var(--surface-0)]/55 px-3 py-2.5">
                        <div className="kicker">MEDIAN @20%</div>
                        <div className="font-display text-[20px] font-bold text-[var(--txt-1)] mt-1 tabular">
                          {lw.median_v_at_20 !== null ? `${lw.median_v_at_20.toFixed(1)}V` : '—'}
                        </div>
                      </div>
                      <div className="rounded-xl border border-[var(--sep)] bg-[var(--surface-0)]/55 px-3 py-2.5">
                        <div className="kicker">7D MIN SOC</div>
                        <div className="font-display text-[20px] font-bold text-[var(--txt-1)] mt-1 tabular">
                          {lw.min_soc_7d !== null ? `${lw.min_soc_7d}%` : '—'}
                        </div>
                      </div>
                    </div>

                    <p className="text-[12px] leading-relaxed text-[var(--txt-2)]">
                      {lw.note}
                    </p>
                  </div>
                </div>
              </GlassCard>
            );
          })()}

          {/* 3. Bottom Section: OLS Capacity Calibration Legs Log */}
          <GlassCard data-no-page-swipe="true" className="p-0 overflow-hidden">
            <div className="px-5 py-4 flex flex-wrap items-center justify-between gap-3 border-b border-[var(--sep)]">
              <div>
                <div className="kicker">ALGORITHMIC TRANSPARENCY · OLS AUDIT</div>
                <h3 className="text-[15px] font-semibold text-[var(--txt-1)] mt-0.5">
                  OLS Capacity Calibration Legs
                </h3>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <div className="mono text-[10.5px] text-[var(--txt-2)] rounded-full border border-[var(--sep)] bg-[var(--surface-0)]/60 px-2.5 py-1">
                  <span style={{ color: 'var(--battery)' }}>{legStats.used}</span> used
                  <span className="mx-1.5 text-[var(--txt-3)]">·</span>
                  <span>{legStats.excluded}</span> excluded
                </div>

                {legStats.excluded > 0 && (
                  <button
                    type="button"
                    onClick={() => setOnlyUsedLegs((prev) => !prev)}
                    className={cn(
                      'mono text-[10.5px] rounded-full border px-2.5 py-1 transition-colors cursor-pointer',
                      onlyUsedLegs
                        ? 'border-[var(--glass-border)] bg-[var(--glass-active)] text-[var(--txt-1)]'
                        : 'border-[var(--sep)] bg-transparent text-[var(--txt-3)] hover:text-[var(--txt-1)]'
                    )}
                  >
                    {onlyUsedLegs ? 'Showing Used Only' : 'Show Used Only'}
                  </button>
                )}
              </div>
            </div>

            {legStats.filtered.length === 0 ? (
              <div className="px-5 py-8 text-center space-y-1.5">
                <div className="text-[13px] font-medium text-[var(--txt-2)]">
                  No qualifying monotonic SOC calibration legs detected yet
                </div>
                <p className="mono text-[11px] text-[var(--txt-3)] max-w-xl mx-auto">
                  The Zig-Zag 3% hysteresis detector records continuous charge and discharge swings
                  to regress usable pack capacity without synthetic assumptions.
                </p>
              </div>
            ) : (
              <div data-no-page-swipe="true" className="overflow-x-auto">
                <table className="w-full border-collapse text-left">
                  <thead>
                    <tr className="border-b border-[var(--sep)] bg-[var(--surface-0)]/45">
                      <th className="py-2.5 pl-5 pr-3 kicker font-semibold">Leg / Window</th>
                      <th className="py-2.5 px-3 kicker font-semibold">SOC Swing</th>
                      <th className="py-2.5 px-3 kicker font-semibold text-right">Net kWh</th>
                      <th className="py-2.5 px-3 kicker font-semibold text-right">OLS Implied</th>
                      <th className="py-2.5 px-3 kicker font-semibold text-right">Fit (R²)</th>
                      <th className="py-2.5 px-3 kicker font-semibold text-right">Avg I / V</th>
                      <th className="py-2.5 pl-3 pr-5 kicker font-semibold text-right">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--sep)] mono text-[11.5px]">
                    {legStats.filtered.map((leg) => {
                      const isCharge = leg.kind === 'charge';
                      const r2Tone = getR2Tone(leg.r2);
                      const deltaPrefix = isCharge ? '+' : '−';
                      return (
                        <tr
                          key={`${leg.kind}-${leg.start_ts}-${leg.end_ts}`}
                          className={cn(
                            'transition-colors hover:bg-white/[0.025]',
                            !leg.high_snr && 'opacity-70'
                          )}
                        >
                          <td className="py-3 pl-5 pr-3 whitespace-nowrap">
                            <div className="flex items-center gap-2">
                              <span
                                className="h-2 w-2 rounded-full shrink-0"
                                style={{
                                  backgroundColor: isCharge ? 'var(--charge)' : 'var(--discharge)',
                                }}
                              />
                              <span
                                className="font-semibold uppercase text-[10.5px] tracking-wider"
                                style={{
                                  color: isCharge ? 'var(--charge)' : 'var(--discharge)',
                                }}
                              >
                                {isCharge ? 'Charge' : 'Discharge'}
                              </span>
                            </div>
                            <div className="text-[10.5px] text-[var(--txt-3)] mt-0.5 pl-4">
                              {fmtLegTimestamp(leg.start_ts)} · {fmtLegDuration(leg.duration_min)}
                            </div>
                          </td>

                          <td className="py-3 px-3 whitespace-nowrap">
                            <span className="text-[var(--txt-1)] font-medium">
                              {Math.round(leg.soc_start)}% → {Math.round(leg.soc_end)}%
                            </span>
                            <span className="ml-1.5 text-[10.5px] text-[var(--txt-3)]">
                              ({deltaPrefix}
                              {Math.abs(leg.delta_soc).toFixed(0)}%)
                            </span>
                          </td>

                          <td className="py-3 px-3 whitespace-nowrap text-right text-[var(--txt-1)]">
                            {leg.net_kwh.toFixed(2)} kWh
                          </td>

                          <td className="py-3 px-3 whitespace-nowrap text-right">
                            <div className="text-[var(--txt-1)] font-semibold">
                              {leg.implied_kwh.toFixed(2)} kWh
                            </div>
                            <div className="text-[10px] text-[var(--txt-3)]">
                              {leg.implied_ah.toFixed(0)} Ah
                            </div>
                          </td>

                          <td className="py-3 px-3 whitespace-nowrap text-right">
                            <span
                              className="inline-block px-2 py-0.5 rounded-md border text-[10.5px] font-semibold"
                              style={{
                                color: r2Tone.color,
                                backgroundColor: r2Tone.bg,
                                borderColor: r2Tone.border,
                              }}
                            >
                              R² {leg.r2.toFixed(4)}
                            </span>
                          </td>

                          <td className="py-3 px-3 whitespace-nowrap text-right">
                            <div className="text-[var(--txt-1)]">{leg.avg_a.toFixed(1)} A</div>
                            <div className="text-[10px] text-[var(--txt-3)]">
                              {leg.avg_v.toFixed(2)} V
                            </div>
                          </td>

                          <td className="py-3 pl-3 pr-5 whitespace-nowrap text-right">
                            {leg.high_snr ? (
                              <span
                                className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border text-[10px] font-semibold"
                                style={{
                                  color: 'var(--battery)',
                                  backgroundColor: 'rgba(48, 209, 88, 0.11)',
                                  borderColor: 'rgba(48, 209, 88, 0.28)',
                                }}
                              >
                                <span
                                  className="h-1.5 w-1.5 rounded-full"
                                  style={{ backgroundColor: 'var(--battery)' }}
                                />
                                Used in Model
                              </span>
                            ) : (
                              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full border border-[var(--sep)] bg-[var(--surface-0)]/60 text-[10px] font-medium text-[var(--txt-3)]">
                                Low-SNR Excluded
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </GlassCard>

          {/* 4. Concise Methodology Footer */}
          <div className="px-1 pt-0.5 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--sep)]/70 mono text-[10.5px] text-[var(--txt-3)]">
            <span className="pt-2">
              Physics Pipeline: Zig-Zag 3% Hysteresis OLS Capacity Regression · |ΔI| ≥ 12A Step-Load
              DCIR (Median &amp; IQR) · Matched-SOC Closed-Loop Energy Balance
            </span>
          </div>
        </>
      )}
    </section>
  );
}
