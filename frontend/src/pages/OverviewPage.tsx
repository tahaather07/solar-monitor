import { useEffect, useMemo, useState } from 'react';
import { motion } from 'framer-motion';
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
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Clock,
  Sparkles,
} from 'lucide-react';
import { DEFAULT_BATTERY_KWH } from '../config';
import type {
  ForecastResponse,
  HistoryResponse,
  LiveSnapshot,
  Sample,
  UserPrefs,
} from '../types';
import {
  calcSunMetrics,
  fmtDur,
  fmtEtaClock,
  fmtIsoDate,
  fmtKwh,
  fmtMoney,
  fmtSignedW,
  fmtW,
  getEffectiveRate,
  isPeakHour,
} from '../utils';
import { LiquidBatteryTank } from '../components/LiquidBatteryTank';
import { NodeDetailDrawer, type DrawerTarget } from '../components/NodeDetailDrawer';
import { PowerFlowHub } from '../components/PowerFlowHub';
import { FlowNumber, SpringNumber } from '../components/SpringNumber';
import { SunPathArc } from '../components/SunPathArc';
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
import { WeatherConditionArt } from '../components/SolarIcons';

interface Props {
  snap: LiveSnapshot | null;
  liveSeries: Sample[];
  forecast: ForecastResponse | null;
  prefs: UserPrefs;
  stale: boolean;
  apiFetch: <T>(path: string) => Promise<T>;
}

function computeDeltaPct(todayVal: number | undefined, ydayVal: number | undefined): number | null {
  if (
    todayVal === undefined ||
    ydayVal === undefined ||
    !Number.isFinite(todayVal) ||
    !Number.isFinite(ydayVal) ||
    ydayVal < 0.25
  ) {
    return null;
  }
  const pct = Math.round(((todayVal - ydayVal) / ydayVal) * 100);
  if (!Number.isFinite(pct)) return null;
  return Math.max(-99, Math.min(999, pct));
}

function DeltaReadout({
  delta,
  invertGood = false,
}: {
  delta: number | null;
  invertGood?: boolean;
}) {
  if (delta === null) return null;
  const positive = delta >= 0;
  const isGood = invertGood ? !positive : positive;
  const color = delta === 0 ? 'var(--txt-3)' : isGood ? 'var(--battery)' : 'var(--solar)';
  const label = delta === 0 ? '0% vs yday' : positive ? `+${delta}% vs yday` : `−${Math.abs(delta)}% vs yday`;
  return (
    <span className="mono text-[10.5px] font-medium whitespace-nowrap" style={{ color }}>
      {label}
    </span>
  );
}

function ArchitecturalTooltip({
  active,
  payload,
  label,
  mode,
  subUnit,
  suppressed,
}: {
  active?: boolean;
  payload?: Array<{ name: string; value: number; color: string }>;
  label?: string;
  mode: 'today24' | 'live2s';
  subUnit?: string;
  suppressed?: boolean;
}) {
  if (!active || suppressed || !payload?.length) return null;
  const unit = mode === 'today24' ? ` ${subUnit || 'kWh'}` : ' W';
  return (
    <div className="rounded-xl border border-[var(--glass-border)] bg-[var(--surface-1)]/95 backdrop-blur-md px-3 py-2.5 text-[11px] mono shadow-xl">
      <div className="text-[var(--txt-1)] font-semibold mb-1.5 pb-1 border-b border-[var(--sep)]">
        {label}
      </div>
      <div className="flex flex-col gap-1">
        {payload.map((entry) => (
          <div key={entry.name} className="flex items-center justify-between gap-4">
            <span className="flex items-center gap-1.5 text-[var(--txt-2)]">
              <span className="w-1.5 h-1.5 rounded-full" style={{ background: entry.color }} />
              {entry.name}
            </span>
            <span className="font-semibold text-[var(--txt-1)]">
              {entry.name === 'SOC %'
                ? `${Math.round(entry.value)}%`
                : mode === 'today24'
                  ? `${entry.name === 'Charge' && entry.value > 0 ? '+' : ''}${Number(entry.value).toFixed(2)}${unit}`
                  : entry.name === 'Charge' || entry.name === 'Bat Use'
                    ? fmtSignedW(entry.value)
                    : fmtW(entry.value)}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function OverviewPage({ snap, liveSeries, forecast, prefs, stale, apiFetch }: Props) {
  const [chartMode, setChartMode] = useState<'today24' | 'live2s'>('today24');
  const [showForecastOverlay, setShowForecastOverlay] = useState(true);
  const [drawerTarget, setDrawerTarget] = useState<DrawerTarget>(null);
  const [ydayHistory, setYdayHistory] = useState<HistoryResponse | null>(null);
  const [clockTick, setClockTick] = useState(() => Date.now());

  const s = snap?.sample ?? null;
  const td = snap?.today?.summary ?? null;
  const todayHours = snap?.today?.hours ?? [];
  const cfg = snap?.inverter?.config ?? {};
  const roll = snap?.rolling_15m;
  const todayIso = snap?.today?.date || fmtIsoDate(new Date());

  // Refresh sun & peak-hour awareness once a minute
  useEffect(() => {
    const id = window.setInterval(() => setClockTick(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  // Compute yesterday ISO date string
  const yesterdayIso = useMemo(() => {
    const parts = todayIso.split('-').map(Number);
    const d =
      parts.length === 3 && parts.every((n) => Number.isFinite(n))
        ? new Date(parts[0], parts[1] - 1, parts[2])
        : new Date();
    d.setDate(d.getDate() - 1);
    return fmtIsoDate(d);
  }, [todayIso]);

  // Fetch yesterday's history once per day for real vs. yesterday deltas
  useEffect(() => {
    let cancelled = false;
    apiFetch<HistoryResponse>(`/api/history?range=day&date=${encodeURIComponent(yesterdayIso)}`)
      .then((res) => {
        if (!cancelled) setYdayHistory(res);
      })
      .catch(() => {
        // Silently omit deltas if yesterday has no records
      });
    return () => {
      cancelled = true;
    };
  }, [apiFetch, yesterdayIso]);

  const pvDelta = useMemo(
    () => computeDeltaPct(td?.pv_kwh, ydayHistory?.summary?.pv_kwh),
    [td?.pv_kwh, ydayHistory?.summary?.pv_kwh]
  );
  const loadDelta = useMemo(
    () => computeDeltaPct(td?.load_kwh, ydayHistory?.summary?.load_kwh),
    [td?.load_kwh, ydayHistory?.summary?.load_kwh]
  );

  // Astronomical sun metrics for survival verdict & peak awareness
  const sunMetrics = useMemo(
    () => calcSunMetrics(prefs.lat, prefs.lon, new Date(clockTick)),
    [prefs.lat, prefs.lon, clockTick]
  );

  const batteryKwh = snap?.system?.battery_kwh ?? DEFAULT_BATTERY_KWH;

  // Battery Intelligence math + Overnight / Sunrise Survival Verdict
  const batMath = useMemo(() => {
    const soc = Math.max(0, Math.min(100, Number(s?.bat_soc ?? 0)));
    const rawCut = Number(cfg.cutoff_soc);
    const cutoffSoc = Number.isFinite(rawCut) && rawCut >= 10 && rawCut <= 30 ? rawCut : 15;
    const rawGrid = Number(cfg.back_to_grid_soc);
    const rawRet = Number(cfg.return_soc);
    const reserveSoc =
      Number.isFinite(rawGrid) && rawGrid > cutoffSoc && rawGrid <= 50
        ? rawGrid
        : Number.isFinite(rawRet) && rawRet > cutoffSoc && rawRet <= 50
          ? rawRet
          : Math.max(20, cutoffSoc + 5);

    const storedKwh = (soc / 100) * batteryKwh;
    const usableCutoffKwh = Math.max(0, ((soc - cutoffSoc) / 100) * batteryKwh);
    const usableResKwh = Math.max(0, ((soc - reserveSoc) / 100) * batteryKwh);
    const neededFullKwh = Math.max(0, ((100 - soc) / 100) * batteryKwh);
    const needed80Kwh = Math.max(0, ((80 - soc) / 100) * batteryKwh);

    const liveW = Number(s?.bat_w ?? 0);
    const useAvg =
      roll?.bat_w !== null &&
      roll?.bat_w !== undefined &&
      (roll.count ?? 0) >= 5 &&
      Math.sign(roll.bat_w) === Math.sign(liveW);
    const baseW = useAvg ? (roll!.bat_w as number) : liveW;
    const netW = baseW;

    const charging = netW > 25;
    const discharging = netW < -25;

    let verdict: {
      tone: 'good' | 'warn' | 'danger' | 'neutral';
      title: string;
      detail: string;
    };

    if (charging) {
      const rateKw = Math.max(0.05, netW / 1000);
      const hrs100 = neededFullKwh / rateKw;
      const hrs80 = needed80Kwh / rateKw;
      const pctHr = (rateKw / batteryKwh) * 100;
      const etaFull = fmtEtaClock(hrs100, 'Full by');

      verdict =
        soc >= 99
          ? {
              tone: 'good',
              title: '100% Full · Float / Trickle',
              detail: `${batteryKwh.toFixed(1)} kWh ready for evening & overnight backup`,
            }
          : {
              tone: 'good',
              title: etaFull ? `${etaFull} (${fmtDur(hrs100)})` : `Full in ${fmtDur(hrs100)}`,
              detail: `Charging at +${rateKw.toFixed(2)} kW net (+${pctHr.toFixed(1)}%/hr)`,
            };

      return {
        soc,
        reserveSoc,
        cutoffSoc,
        netW,
        storedKwh,
        usableCutoffKwh,
        verdict,
        cells: [
          {
            k: 'Full ETA (100%)',
            v: soc >= 99 ? 'Full' : fmtDur(hrs100),
            s: soc >= 99 ? 'Float / Trickle' : fmtEtaClock(hrs100, 'full by'),
          },
          {
            k: '80% Target',
            v: soc >= 80 ? 'Reached' : fmtDur(hrs80),
            s: soc >= 80 ? `${neededFullKwh.toFixed(2)} kWh left` : fmtEtaClock(hrs80, 'by'),
          },
          {
            k: 'Charge Rate',
            v: `+${pctHr.toFixed(1)}%/h`,
            s: `+${rateKw.toFixed(2)} kW net`,
            accent: 'var(--battery)',
          },
          {
            k: useAvg ? '15m Avg Flow' : 'Live Flow',
            v: fmtSignedW(netW),
            s: `${neededFullKwh.toFixed(2)} kWh to full`,
          },
        ],
      };
    }

    if (discharging) {
      const drainKw = Math.max(0.04, Math.abs(netW) / 1000);
      const hrsRes = usableResKwh / drainKw;
      const hrsCut = usableCutoffKwh / drainKw;
      const pctHr = (drainKw / batteryKwh) * 100;
      const solarRefKw = Math.max(0.5, Number((prefs.kwp * 0.6).toFixed(1)));

      if (!sunMetrics.isDaylight) {
        if (soc <= reserveSoc) {
          verdict = {
            tone: 'danger',
            title: `At ${reserveSoc}% reserve · ${fmtDur(sunMetrics.hrsUntilSunrise)} to sunrise`,
            detail:
              soc <= cutoffSoc
                ? 'Cutoff threshold reached — shed heavy loads'
                : `Hits ${cutoffSoc}% cutoff ${fmtEtaClock(hrsCut, 'at') || `in ${fmtDur(hrsCut)}`}`,
          };
        } else if (hrsRes >= sunMetrics.hrsUntilSunrise) {
          const estSocAtSunrise = Math.max(
            reserveSoc,
            Math.round(soc - ((drainKw * sunMetrics.hrsUntilSunrise) / batteryKwh) * 100)
          );
          verdict = {
            tone: 'good',
            title: `Survives till ${sunMetrics.sunriseLabel} sunrise (~${estSocAtSunrise}% left)`,
            detail: `${fmtDur(sunMetrics.hrsUntilSunrise)} overnight · ${usableResKwh.toFixed(1)} kWh above ${reserveSoc}% reserve`,
          };
        } else {
          const shortfall = Math.max(0.05, sunMetrics.hrsUntilSunrise - hrsRes);
          const etaClock = fmtEtaClock(hrsRes, 'at');
          verdict = {
            tone: hrsCut < sunMetrics.hrsUntilSunrise ? 'danger' : 'warn',
            title: `Hits ${reserveSoc}% reserve ${etaClock || `in ${fmtDur(hrsRes)}`} — ${fmtDur(shortfall)} short`,
            detail: `Sunrise ${sunMetrics.sunriseLabel} · cut ~${Math.max(
              0.1,
              drainKw - usableResKwh / Math.max(0.25, sunMetrics.hrsUntilSunrise)
            ).toFixed(1)} kW to survive`,
          };
        }
      } else {
        verdict =
          soc <= reserveSoc
            ? {
                tone: 'danger',
                title: `At ${reserveSoc}% reserve · Draining −${drainKw.toFixed(2)} kW`,
                detail: `${fmtDur(hrsCut)} left until ${cutoffSoc}% cutoff`,
              }
            : {
                tone: hrsRes < 2 ? 'warn' : 'neutral',
                title: `Lasts ${fmtDur(hrsRes)} to ${reserveSoc}% reserve`,
                detail: `${fmtEtaClock(hrsRes, 'Reserve at') || `${usableResKwh.toFixed(1)} kWh above reserve`} · ${fmtDur(sunMetrics.daylightLeftHrs)} sun left`,
              };
      }

      return {
        soc,
        reserveSoc,
        cutoffSoc,
        netW,
        storedKwh,
        usableCutoffKwh,
        verdict,
        cells: [
          {
            k: `Reserve ETA (${reserveSoc}%)`,
            v: soc <= reserveSoc ? 'At Reserve' : fmtDur(hrsRes),
            s:
              soc <= reserveSoc
                ? `${usableCutoffKwh.toFixed(2)} kWh to cut`
                : fmtEtaClock(hrsRes),
          },
          {
            k: `Cutoff ETA (${cutoffSoc}%)`,
            v: soc <= cutoffSoc ? 'Empty' : fmtDur(hrsCut),
            s: soc <= cutoffSoc ? 'Cutoff reached' : fmtEtaClock(hrsCut),
          },
          {
            k: 'Recharge Need',
            v: `${neededFullKwh.toFixed(2)} kWh`,
            s: `~${fmtDur(neededFullKwh / solarRefKw)} @ ${solarRefKw}kW`,
            accent: 'var(--solar)',
          },
          {
            k: useAvg ? '15m Avg Flow' : 'Live Flow',
            v: fmtSignedW(-drainKw * 1000),
            s: `−${pctHr.toFixed(1)}%/h`,
            accent: 'var(--discharge)',
          },
        ],
      };
    }

    verdict = {
      tone: 'neutral',
      title: `Standby · ${usableResKwh.toFixed(1)} kWh above ${reserveSoc}% reserve`,
      detail: sunMetrics.isDaylight
        ? `${fmtDur(sunMetrics.daylightLeftHrs)} daylight left · Sunset ${sunMetrics.sunsetLabel}`
        : `Sunrise ${sunMetrics.sunriseLabel} (${fmtDur(sunMetrics.hrsUntilSunrise)})`,
    };

    return {
      soc,
      reserveSoc,
      cutoffSoc,
      netW,
      storedKwh,
      usableCutoffKwh,
      verdict,
      cells: [
        {
          k: `Reserve ETA (${reserveSoc}%)`,
          v: 'Standby',
          s: `${usableResKwh.toFixed(2)} kWh free`,
        },
        {
          k: `Cutoff ETA (${cutoffSoc}%)`,
          v: 'Standby',
          s: `${usableCutoffKwh.toFixed(2)} kWh usable`,
        },
        {
          k: 'Recharge Need',
          v: `${neededFullKwh.toFixed(2)} kWh`,
          s: `${soc}% charged`,
          accent: 'var(--solar)',
        },
        {
          k: '15m Avg Flow',
          v: '0 W',
          s: 'Idle / Balanced',
        },
      ],
    };
  }, [s, cfg.cutoff_soc, cfg.back_to_grid_soc, cfg.return_soc, roll, prefs.kwp, sunMetrics, batteryKwh]);

  // Dual-mode chart zoom + sub-hour resolution
  const basePointCount = chartMode === 'today24' ? 240 : Math.max(30, liveSeries.length);
  const zoom = useScrollableChartZoom(basePointCount, chartMode, 250, 16);
  const tooltipGuard = useChartTooltipGuard({
    scale: zoom.scale,
    scrollerRef: zoom.scrollerRef,
  });
  const { series: zoomSeries, badge: zoomBadge } = useZoomSeries(
    apiFetch,
    'day',
    todayIso,
    zoom.scale,
    chartMode === 'today24'
  );

  // Build lookup of today's hourly predicted solar from forecast.days[0].hours
  const forecastHourMap = useMemo(() => {
    const map = new Map<number, number>();
    const hours = forecast?.days?.[0]?.hours;
    if (!hours) return map;
    for (const h of hours) {
      map.set(h.hour, Number((h.kwh ?? 0).toFixed(3)));
    }
    return map;
  }, [forecast]);

  const hasForecastCurve = forecastHourMap.size > 0;

  const chartData = useMemo(() => {
    const lookupPredicted = (label: string): number | null => {
      if (forecastHourMap.size === 0) return null;
      const match = label.match(/^(\d{1,2})(?::(\d{2}))?/);
      if (!match) return null;
      const hr = Number(match[1]);
      const min = match[2] ? Number(match[2]) : 0;
      const cur = forecastHourMap.get(hr);
      if (cur === undefined) return null;
      if (min > 0) {
        const next = forecastHourMap.get(hr + 1);
        if (next !== undefined) {
          const frac = min / 60;
          return Number((cur + (next - cur) * frac).toFixed(3));
        }
      }
      return cur;
    };

    if (chartMode === 'today24') {
      if (zoomSeries && zoomSeries.buckets.length > 0) {
        return zoomSeries.buckets.map((b) => ({
          name: b.label,
          Solar: b.pv,
          Load: b.load,
          Charge: b.bat_chg,
          'Bat Use': b.bat_dis !== null ? -Math.abs(b.bat_dis) : null,
          'SOC %': b.soc,
          Predicted: showForecastOverlay ? lookupPredicted(b.label) : null,
        }));
      }
      return todayHours.map((h) => {
        const name = `${h.label}:00`;
        // Hours with no recorded samples yet (future hours) stay empty so lines end at "now" instead of dropping to 0
        const hasData = h.min_soc !== null || h.max_soc !== null;
        return {
          name,
          Solar: hasData ? Number((h.pv || 0).toFixed(3)) : null,
          Load: hasData ? Number((h.load || 0).toFixed(3)) : null,
          Charge: hasData ? Number((h.bat_chg || 0).toFixed(3)) : null,
          'Bat Use': hasData ? -Number((h.bat_dis || 0).toFixed(3)) : null,
          'SOC %':
            h.min_soc !== null && h.max_soc !== null
              ? Math.round((h.min_soc + h.max_soc) / 2)
              : null,
          Predicted: showForecastOverlay ? lookupPredicted(name) : null,
        };
      });
    }
    return liveSeries.map((pt) => ({
      name: new Date(pt.ts * 1000).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      }),
      Solar: pt.pv_w || 0,
      Load: pt.load_w || 0,
      Charge: Math.max(0, pt.bat_w || 0),
      'Bat Use': Math.min(0, pt.bat_w || 0),
      'SOC %': pt.bat_soc ?? null,
      Predicted: null as number | null,
    }));
  }, [chartMode, todayHours, liveSeries, zoomSeries, showForecastOverlay, forecastHourMap]);

  const { leftDomain, leftTicks, socDomain } = useMemo(() => {
    const visible = getVisibleSlice(chartData, zoom.visStartFrac, zoom.visEndFrac);
    let hi = 0;
    let lo = 0;
    const socs: Array<number | null> = [];
    for (const d of visible) {
      hi = Math.max(
        hi,
        d.Solar || 0,
        d.Load || 0,
        d.Charge || 0,
        showForecastOverlay && chartMode === 'today24' ? d.Predicted || 0 : 0
      );
      lo = Math.min(lo, d['Bat Use'] || 0);
      socs.push(d['SOC %']);
    }
    const lb = computeLeftBounds(lo, hi, chartMode === 'today24' ? 0.2 : 100);
    return {
      leftDomain: lb.domain,
      leftTicks: lb.ticks,
      socDomain: computeSocDomain(socs, zoom.isZoomed),
    };
  }, [chartData, chartMode, showForecastOverlay, zoom.isZoomed, zoom.visStartFrac, zoom.visEndFrac]);

  const selfKwhToday = td ? Math.max(0, (td.load_kwh || 0) - (td.grid_kwh || 0)) : 0;
  const nowHour = new Date(clockTick).getHours();
  const peakActive = isPeakHour(nowHour, prefs);
  const currentRate = getEffectiveRate(nowHour, prefs);

  const batLiveW = s?.bat_w ?? 0;
  const batFlowColor =
    batLiveW > 25 ? 'var(--battery)' : batLiveW < -25 ? 'var(--discharge)' : 'var(--txt-2)';

  const verdictStyles = {
    good: {
      bg: 'rgba(16, 185, 129, 0.08)',
      accent: 'var(--battery)',
      icon: CheckCircle2,
    },
    warn: {
      bg: 'rgba(245, 158, 11, 0.09)',
      accent: 'var(--solar)',
      icon: AlertTriangle,
    },
    danger: {
      bg: 'rgba(239, 68, 68, 0.10)',
      accent: 'var(--danger)',
      icon: AlertTriangle,
    },
    neutral: {
      bg: 'rgba(56, 189, 248, 0.06)',
      accent: 'var(--load)',
      icon: Clock,
    },
  }[batMath.verdict.tone];
  const VerdictIcon = verdictStyles.icon;

  const busItems = [
    {
      kicker: 'MPPT 1',
      tag: s ? `${s.pv1_v.toFixed(0)}V` : '—',
      node: 'solar' as const,
      color: 'var(--solar)',
      rawVal: s?.pv1_w,
      formatVal: fmtW,
      sub: s ? `${s.pv1_v.toFixed(1)} V · ${s.pv1_a.toFixed(1)} A` : '—',
      pct: Math.max(2, Math.min(100, (s?.pv1_w ?? 0) / 55)),
    },
    {
      kicker: 'MPPT 2',
      tag: s ? `${s.pv2_v.toFixed(0)}V` : '—',
      node: 'solar' as const,
      color: 'var(--solar)',
      rawVal: s?.pv2_w,
      formatVal: fmtW,
      sub: s ? `${s.pv2_v.toFixed(1)} V · ${s.pv2_a.toFixed(1)} A` : '—',
      pct: Math.max(2, Math.min(100, (s?.pv2_w ?? 0) / 55)),
    },
    {
      kicker: 'AC OUTPUT',
      tag: `${s?.load_pct ?? 0}%`,
      node: 'home' as const,
      color: 'var(--load)',
      rawVal: s?.load_va,
      formatVal: (v: number) => `${Math.round(v)} VA`,
      sub: s ? `${s.out_v.toFixed(1)} V · ${s.out_hz.toFixed(2)} Hz` : '—',
      pct: Math.max(3, Math.min(100, s?.load_pct ?? 0)),
    },
    {
      kicker: 'UTILITY GRID',
      tag: s ? `${s.grid_hz.toFixed(1)} Hz` : '—',
      node: 'grid' as const,
      color: 'var(--grid)',
      rawVal: s?.grid_v,
      formatVal: (v: number) => `${v.toFixed(1)} V`,
      sub: s ? `${fmtW(s.grid_w)} · ${s.grid_a.toFixed(1)} A` : '—',
      pct: Math.max(2, Math.min(100, (s?.grid_w ?? 0) / 55)),
    },
  ];

  return (
    <div className="min-w-0">
      {/* 1. HERO INTERACTIVE 3D ARCHITECTURAL SOLAR HOME */}
      <PowerFlowHub
        sample={s}
        stale={stale}
        lat={prefs.lat}
        lon={prefs.lon}
        batteryKwh={batteryKwh}
        arrayKwp={prefs.kwp}
        inverterLabel={snap?.system?.inverter_label || snap?.inverter?.model_label || 'Hybrid Inverter'}
        onSelectNode={(node) => setDrawerTarget(node)}
      />

      {/* 2. BORDERLESS HAIRLINE-DIVIDED LIQUID GLASS TELEMETRY STRIP */}
      <section
        aria-label="Today's Energy Telemetry"
        className="glass glass-specular mb-5 overflow-hidden"
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4">
          {/* Cell 1: SOLAR GENERATED */}
          <button
            type="button"
            onClick={() => setDrawerTarget('solar')}
            className="group text-left px-5 py-4 sm:py-5 border-b border-[var(--sep)] sm:border-r lg:border-b-0 hover:bg-[var(--surface-1)] transition-colors cursor-pointer min-w-0"
          >
            <div className="flex items-center justify-between gap-2 mb-2.5">
              <span className="kicker">SOLAR GENERATED</span>
              <DeltaReadout delta={pvDelta} />
            </div>
            <div className="font-display text-[30px] lg:text-[34px] font-semibold tracking-tight leading-none text-[var(--solar)] whitespace-nowrap">
              <SpringNumber value={td?.pv_kwh} format={fmtKwh} />
            </div>
            <div className="mono text-[11px] text-[var(--txt-3)] mt-2.5 flex items-center justify-between gap-2">
              <span className="truncate">
                Peak {fmtW(td?.peak_pv_w ?? 0)} · {td?.direct_solar_pct ?? 0}% direct
              </span>
              <ChevronRight className="w-3.5 h-3.5 shrink-0 opacity-0 group-hover:opacity-70 transition-opacity" />
            </div>
          </button>

          {/* Cell 2: HOUSE CONSUMED */}
          <button
            type="button"
            onClick={() => setDrawerTarget('home')}
            className="group text-left px-5 py-4 sm:py-5 border-b border-[var(--sep)] lg:border-b-0 lg:border-r hover:bg-[var(--surface-1)] transition-colors cursor-pointer min-w-0"
          >
            <div className="flex items-center justify-between gap-2 mb-2.5">
              <span className="kicker">HOUSE CONSUMED</span>
              <DeltaReadout delta={loadDelta} invertGood />
            </div>
            <div className="font-display text-[30px] lg:text-[34px] font-semibold tracking-tight leading-none text-[var(--txt-1)] whitespace-nowrap">
              <SpringNumber value={td?.load_kwh} format={fmtKwh} />
            </div>
            <div className="mono text-[11px] text-[var(--txt-3)] mt-2.5 flex items-center justify-between gap-2">
              <span className="truncate">
                Avg {fmtKwh(td?.avg_load_kwh ?? 0)}/hr · Pk {fmtW(td?.peak_load_w ?? 0)}
              </span>
              <ChevronRight className="w-3.5 h-3.5 shrink-0 opacity-0 group-hover:opacity-70 transition-opacity" />
            </div>
          </button>

          {/* Cell 3: SELF-POWERED */}
          <button
            type="button"
            onClick={() => setDrawerTarget('battery')}
            className="group text-left px-5 py-4 sm:py-5 border-b sm:border-b-0 sm:border-r border-[var(--sep)] hover:bg-[var(--surface-1)] transition-colors cursor-pointer min-w-0"
          >
            <div className="flex items-center justify-between gap-2 mb-2.5">
              <span className="kicker">SELF-POWERED</span>
              {prefs.touEnabled ? (
                <span
                  className="mono text-[10px] font-semibold uppercase tracking-[0.06em] inline-flex items-center gap-1 whitespace-nowrap"
                  style={{ color: peakActive ? 'var(--danger)' : 'var(--battery)' }}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      peakActive ? 'bg-[var(--danger)] animate-warn-dot' : 'bg-[var(--battery)]'
                    }`}
                  />
                  {peakActive ? 'Peak' : 'Off-Peak'} · {currentRate}
                </span>
              ) : (
                <span className="mono text-[10.5px] text-[var(--txt-3)]">
                  {td?.min_soc !== null && td?.min_soc !== undefined
                    ? `${td.min_soc}–${td.max_soc}% SOC`
                    : `${td?.battery_pct ?? 0}% bat`}
                </span>
              )}
            </div>
            <div className="font-display text-[30px] lg:text-[34px] font-semibold tracking-tight leading-none text-[var(--battery)] whitespace-nowrap">
              <SpringNumber
                value={td?.self_powered_pct ?? 0}
                format={(v) => `${Math.round(v)}%`}
              />
            </div>
            <div className="mono text-[11px] text-[var(--txt-2)] mt-2.5 flex items-center justify-between gap-2">
              <span className="truncate">
                Saved <span className="text-[var(--solar)]">{fmtMoney(selfKwhToday, prefs)}</span>
              </span>
              <ChevronRight className="w-3.5 h-3.5 shrink-0 opacity-0 group-hover:opacity-70 transition-opacity" />
            </div>
          </button>

          {/* Cell 4: GRID IMPORTED */}
          <button
            type="button"
            onClick={() => setDrawerTarget('grid')}
            className="group text-left px-5 py-4 sm:py-5 hover:bg-[var(--surface-1)] transition-colors cursor-pointer min-w-0"
          >
            <div className="flex items-center justify-between gap-2 mb-2.5">
              <span className="kicker">GRID IMPORTED</span>
              <span className="mono text-[10.5px] text-[var(--grid)]">
                {td?.grid_pct ?? 0}% share
              </span>
            </div>
            <div className="font-display text-[30px] lg:text-[34px] font-semibold tracking-tight leading-none text-[var(--grid)] whitespace-nowrap">
              <SpringNumber value={td?.grid_kwh} format={fmtKwh} />
            </div>
            <div className="mono text-[11px] text-[var(--txt-3)] mt-2.5 flex items-center justify-between gap-2">
              <span className="truncate">Est. {fmtMoney(td?.grid_kwh ?? 0, prefs)} bill</span>
              <ChevronRight className="w-3.5 h-3.5 shrink-0 opacity-0 group-hover:opacity-70 transition-opacity" />
            </div>
          </button>
        </div>

        {/* Razor-thin 3px animated 3-segment source mix bar */}
        <div className="h-[3px] w-full bg-[var(--sep)] flex overflow-hidden">
          <motion.div
            className="h-full bg-[var(--solar)]"
            animate={{ width: `${td?.direct_solar_pct ?? 0}%` }}
            transition={{ duration: 0.65, ease: [0.22, 1, 0.36, 1] }}
          />
          <motion.div
            className="h-full bg-[var(--battery)]"
            animate={{ width: `${td?.battery_pct ?? 0}%` }}
            transition={{ duration: 0.65, ease: [0.22, 1, 0.36, 1] }}
          />
          <motion.div
            className="h-full bg-[var(--grid)]"
            animate={{ width: `${td?.grid_pct ?? 0}%` }}
            transition={{ duration: 0.65, ease: [0.22, 1, 0.36, 1] }}
          />
        </div>

        {/* Crisp inline source mix legend */}
        <div className="px-5 py-2.5 bg-[var(--surface-1)]/60 flex items-center justify-between gap-3 flex-wrap mono text-[10.5px] text-[var(--txt-2)]">
          <div className="flex items-center gap-4 flex-wrap">
            <span className="inline-flex items-center gap-1.5">
              <i className="w-1.5 h-1.5 rounded-full bg-[var(--solar)]" />
              Solar {td?.direct_solar_pct ?? 0}%
            </span>
            <span className="inline-flex items-center gap-1.5">
              <i className="w-1.5 h-1.5 rounded-full bg-[var(--battery)]" />
              Battery {td?.battery_pct ?? 0}%
            </span>
            <span className="inline-flex items-center gap-1.5">
              <i className="w-1.5 h-1.5 rounded-full bg-[var(--grid)]" />
              Grid {td?.grid_pct ?? 0}%
            </span>
          </div>
          <span className="text-[var(--txt-3)]">
            {snap?.today?.date ? `${snap.today.date} · ` : ''}
            Bat +{(td?.bat_charge_kwh ?? 0).toFixed(1)} / −{(td?.bat_discharge_kwh ?? 0).toFixed(1)} kWh
          </span>
        </div>
      </section>

      {/* 3. ASYMMETRIC 12-COLUMN PRIMARY WORKSPACE */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 mb-4">
        {/* LEFT 8 COLUMNS: ENERGY & BATTERY CURVE */}
        <section
          data-no-page-swipe="true"
          className="lg:col-span-8 rounded-[18px] border border-[var(--glass-border)] bg-[var(--surface-0)] p-4 sm:p-5 flex flex-col min-w-0 overflow-hidden"
        >
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-3.5 mb-3 border-b border-[var(--sep)]">
            <div className="flex items-center gap-2.5 flex-wrap">
              <span className="kicker mr-1">ENERGY &amp; BATTERY CURVE</span>

              {/* Architectural hairline segmented switcher */}
              <div className="inline-flex rounded-lg border border-[var(--sep)] bg-[var(--surface-1)] p-0.5">
                {(['today24', 'live2s'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setChartMode(m)}
                    className={`relative px-2.5 py-1 rounded-[6px] mono text-[10.5px] font-medium cursor-pointer transition-colors whitespace-nowrap ${
                      chartMode === m
                        ? 'text-[var(--txt-1)]'
                        : 'text-[var(--txt-3)] hover:text-[var(--txt-1)]'
                    }`}
                  >
                    {chartMode === m && (
                      <motion.span
                        layoutId="ov-chart-seg"
                        transition={{ type: 'spring', stiffness: 460, damping: 34 }}
                        className="absolute inset-0 rounded-[6px] bg-[var(--surface-2)] border border-[var(--glass-border)]"
                      />
                    )}
                    <span className="relative z-10">
                      {m === 'today24' ? 'Today 24h' : `Live ${Number.isFinite(snap?.poll_interval) && (snap?.poll_interval ?? 0) > 0 ? +(snap!.poll_interval).toFixed(1) : 1}s`}
                    </span>
                  </button>
                ))}
              </div>

              {/* Predicted Solar Dashed Overlay Toggle */}
              {chartMode === 'today24' && hasForecastCurve && (
                <button
                  type="button"
                  onClick={() => setShowForecastOverlay((v) => !v)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg mono text-[10.5px] font-medium border cursor-pointer transition-colors whitespace-nowrap ${
                    showForecastOverlay
                      ? 'border-[var(--solar)]/50 bg-[var(--solar)]/10 text-[var(--solar)]'
                      : 'border-[var(--sep)] bg-[var(--surface-1)] text-[var(--txt-3)] hover:text-[var(--txt-1)]'
                  }`}
                >
                  <Sparkles className="w-3 h-3 shrink-0" />
                  Predicted
                </button>
              )}
            </div>

            {/* Clean Inline Legend */}
            <div
              data-no-page-swipe="true"
              className="flex items-center gap-3 mono text-[10px] text-[var(--txt-2)] overflow-x-auto no-scrollbar flex-nowrap max-w-full py-0.5"
            >
              <span className="inline-flex items-center gap-1 shrink-0 whitespace-nowrap">
                <i className="w-2 h-[2px] bg-[var(--solar)]" />
                Solar
              </span>
              {chartMode === 'today24' && showForecastOverlay && hasForecastCurve && (
                <span className="inline-flex items-center gap-1 shrink-0 whitespace-nowrap text-[var(--solar)]">
                  <span className="w-2.5 border-t border-dashed border-[#fde047]" />
                  Pred
                </span>
              )}
              <span className="inline-flex items-center gap-1 shrink-0 whitespace-nowrap">
                <i className="w-2 h-[2px] bg-[var(--load)]" />
                Load
              </span>
              <span className="inline-flex items-center gap-1 shrink-0 whitespace-nowrap">
                <i className="w-2 h-[2px] bg-[var(--charge)]" />
                Chg+
              </span>
              <span className="inline-flex items-center gap-1 shrink-0 whitespace-nowrap">
                <i className="w-2 h-[2px] bg-[var(--discharge)]" />
                Bat−
              </span>
              <span className="inline-flex items-center gap-1 shrink-0 whitespace-nowrap">
                <i className="w-2 h-[2px] bg-[var(--battery)]" />
                SOC%
              </span>
              {zoomBadge && (
                <span className="px-1.5 py-0.5 rounded border border-[var(--solar)]/40 text-[9.5px] text-[var(--solar)] shrink-0">
                  {zoomBadge}
                </span>
              )}
            </div>
          </div>

          <div
            {...tooltipGuard.bind}
            className="flex items-stretch w-full h-[265px] sm:h-[310px] lg:flex-1 lg:min-h-[360px] min-w-0"
          >
            <PinnedLeftAxis
              ticks={leftTicks}
              format={(v) => {
                if (v === 0) return '0';
                const sign = v < 0 ? '−' : '';
                const av = Math.abs(v);
                if (chartMode === 'today24') {
                  return `${sign}${av < 1 ? av.toFixed(2) : av < 10 ? av.toFixed(1) : Math.round(av)}`;
                }
                return `${sign}${av >= 1000 ? `${(av / 1000).toFixed(1)}k` : Math.round(av)}`;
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
                  margin={{ top: 8, right: 6, left: 6, bottom: 0 }}
                >
                  <defs>
                    <linearGradient id="ovPvFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="var(--solar)" stopOpacity={0.28} />
                      <stop offset="100%" stopColor="var(--solar)" stopOpacity={0} />
                    </linearGradient>
                    <linearGradient id="ovLdFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="var(--load)" stopOpacity={0.20} />
                      <stop offset="100%" stopColor="var(--load)" stopOpacity={0} />
                    </linearGradient>
                    <linearGradient id="ovChgFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="var(--charge)" stopOpacity={0.20} />
                      <stop offset="100%" stopColor="var(--charge)" stopOpacity={0} />
                    </linearGradient>
                    <linearGradient id="ovDisFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="var(--discharge)" stopOpacity={0.03} />
                      <stop offset="100%" stopColor="var(--discharge)" stopOpacity={0.24} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid stroke="var(--sep)" strokeDasharray="2 4" vertical={false} />
                  <XAxis
                    dataKey="name"
                    tick={{ fill: 'var(--txt-3)', fontSize: 10 }}
                    tickLine={false}
                    axisLine={false}
                    minTickGap={28}
                  />
                  <YAxis yAxisId="left" hide domain={leftDomain} allowDataOverflow />
                  <YAxis yAxisId="soc" orientation="right" hide domain={socDomain} allowDataOverflow />
                  {leftDomain[0] < 0 && (
                    <ReferenceLine
                      yAxisId="left"
                      y={0}
                      stroke="var(--glass-highlight)"
                      strokeWidth={1}
                    />
                  )}
                  {socDomain[0] <= 20 && socDomain[1] >= 20 && (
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
                      <ArchitecturalTooltip
                        mode={chartMode}
                        subUnit={zoomSeries?.unit}
                        suppressed={tooltipGuard.suppressed}
                      />
                    }
                  />
                  <Area
                    yAxisId="left"
                    type="monotone"
                    dataKey="Solar"
                    stroke="var(--solar)"
                    strokeWidth={2}
                    fill="url(#ovPvFill)"
                    baseValue={0}
                    dot={false}
                    isAnimationActive={false}
                  />
                  {chartMode === 'today24' && showForecastOverlay && hasForecastCurve && (
                    <Line
                      yAxisId="left"
                      type="monotone"
                      dataKey="Predicted"
                      stroke="#fde047"
                      strokeOpacity={0.8}
                      strokeWidth={1.75}
                      strokeDasharray="5 4"
                      dot={false}
                      connectNulls
                      isAnimationActive={false}
                    />
                  )}
                  <Area
                    yAxisId="left"
                    type="monotone"
                    dataKey="Load"
                    stroke="var(--load)"
                    strokeWidth={1.9}
                    fill="url(#ovLdFill)"
                    baseValue={0}
                    dot={false}
                    isAnimationActive={false}
                  />
                  <Area
                    yAxisId="left"
                    type="monotone"
                    dataKey="Charge"
                    stroke="var(--charge)"
                    strokeWidth={1.6}
                    fill="url(#ovChgFill)"
                    baseValue={0}
                    dot={false}
                    isAnimationActive={false}
                  />
                  <Area
                    yAxisId="left"
                    type="monotone"
                    dataKey="Bat Use"
                    stroke="var(--discharge)"
                    strokeWidth={1.6}
                    fill="url(#ovDisFill)"
                    baseValue={0}
                    dot={false}
                    isAnimationActive={false}
                  />
                  <Line
                    yAxisId="soc"
                    type="monotone"
                    dataKey="SOC %"
                    stroke="var(--battery)"
                    strokeWidth={1.85}
                    strokeDasharray="4 3"
                    dot={false}
                    connectNulls
                    isAnimationActive={false}
                  />
                </ComposedChart>
              </div>
            </div>
            <PinnedRightSocAxis domain={socDomain} />
          </div>
        </section>

        {/* RIGHT 4 COLUMNS: BATTERY RESERVE & LOAD PLANNER */}
        <section className="lg:col-span-4 rounded-[18px] border border-[var(--glass-border)] bg-[var(--surface-0)] flex flex-col justify-between min-w-0 overflow-hidden">
          {/* Header: LIFEPO4 PACK + pack V/A */}
          <div className="px-5 py-3.5 border-b border-[var(--sep)] flex items-center justify-between gap-2">
            <span className="kicker">{batteryKwh} KWH LIFEPO4 PACK</span>
            <button
              type="button"
              onClick={() => setDrawerTarget('battery')}
              className="mono text-[11px] text-[var(--txt-2)] hover:text-[var(--txt-1)] inline-flex items-center gap-1 cursor-pointer transition-colors"
            >
              <span>
                {s
                  ? `${s.bat_v.toFixed(1)}V · ${s.bat_a > 0 ? '+' : ''}${s.bat_a.toFixed(1)}A`
                  : 'Inspect'}
              </span>
              <ChevronRight className="w-3.5 h-3.5 text-[var(--txt-3)]" />
            </button>
          </div>

          {/* Side-by-side LiquidBatteryTank + Huge SOC% Readout */}
          <div className="px-5 py-4 border-b border-[var(--sep)] flex items-center gap-4">
            <button
              type="button"
              onClick={() => setDrawerTarget('battery')}
              aria-label="Inspect battery pack"
              className="cursor-pointer shrink-0 focus:outline-none"
            >
              <LiquidBatteryTank
                soc={batMath.soc}
                watts={batMath.netW}
                reserveSoc={batMath.reserveSoc}
                cutoffSoc={batMath.cutoffSoc}
                width={76}
                height={116}
              />
            </button>

            <div className="min-w-0 flex-1">
              <div className="font-display text-[40px] font-semibold tracking-tight leading-none text-[var(--txt-1)]">
                <FlowNumber value={s ? Math.round(batMath.soc) : null} suffix="%" />
              </div>
              <div className="mono text-[11px] text-[var(--txt-2)] mt-1.5 truncate">
                {batMath.storedKwh.toFixed(2)} kWh stored ·{' '}
                <span className="text-[var(--battery)]">
                  {batMath.usableCutoffKwh.toFixed(2)} usable
                </span>
              </div>
              <div
                className="font-display text-[17px] font-semibold leading-tight mt-2"
                style={{ color: batFlowColor }}
              >
                <SpringNumber value={s?.bat_w} format={fmtSignedW} />
              </div>
              <div className="mono text-[10px] text-[var(--txt-3)] mt-1 flex items-center gap-2.5">
                <span>Res {batMath.reserveSoc}%</span>
                <span>·</span>
                <span>Cut {batMath.cutoffSoc}%</span>
              </div>
            </div>
          </div>

          {/* Crisp 2×2 Hairline-Divided ETA Grid */}
          <div className="grid grid-cols-2 border-b border-[var(--sep)]">
            {batMath.cells.map((cell, idx) => (
              <div
                key={cell.k}
                className={`px-4 py-3 min-w-0 ${idx % 2 === 0 ? 'border-r border-[var(--sep)]' : ''} ${
                  idx < 2 ? 'border-b border-[var(--sep)]' : ''
                }`}
              >
                <div className="kicker truncate">{cell.k}</div>
                <div
                  className="font-display text-[16px] font-semibold tracking-tight truncate mt-1"
                  style={{ color: cell.accent || 'var(--txt-1)' }}
                >
                  {cell.v}
                </div>
                <div className="mono text-[10px] text-[var(--txt-3)] truncate mt-0.5">
                  {cell.s || '—'}
                </div>
              </div>
            ))}
          </div>

          {/* Overnight / Sunrise Survival Verdict Strip */}
          <div
            className="px-4 py-3 flex items-start gap-2.5 flex-1"
            style={{
              background: verdictStyles.bg,
              boxShadow: `inset 3px 0 0 ${verdictStyles.accent}`,
            }}
          >
            <VerdictIcon
              className="w-4 h-4 shrink-0 mt-0.5"
              style={{ color: verdictStyles.accent }}
            />
            <div className="min-w-0 flex-1">
              <div
                className="text-[11.5px] font-semibold leading-snug"
                style={{ color: verdictStyles.accent }}
              >
                {batMath.verdict.title}
              </div>
              <div className="mono text-[10px] text-[var(--txt-2)] leading-snug mt-0.5">
                {batMath.verdict.detail}
              </div>
            </div>
          </div>

          {/* Hairline Thermal Footer */}
          <div className="border-t border-[var(--sep)] grid grid-cols-3 divide-x divide-[var(--sep)] mono text-[10.5px]">
            <div className="px-3 py-2 flex items-center justify-between gap-1">
              <span className="text-[var(--txt-3)]">INV</span>
              <span className="font-semibold text-[var(--txt-1)]">{s ? `${s.t_inv}°C` : '—'}</span>
            </div>
            <div className="px-3 py-2 flex items-center justify-between gap-1">
              <span className="text-[var(--txt-3)]">DC</span>
              <span className="font-semibold text-[var(--txt-1)]">{s ? `${s.t_dc}°C` : '—'}</span>
            </div>
            <div className="px-3 py-2 flex items-center justify-between gap-1">
              <span className="text-[var(--txt-3)]">MPPT</span>
              <span className="font-semibold text-[var(--txt-1)]">{s ? `${s.t_pv}°C` : '—'}</span>
            </div>
          </div>
        </section>
      </div>

      {/* 4. BOTTOM ASYMMETRIC ROW */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* LEFT 5 COLUMNS: SOLAR TRAJECTORY + CRISP HAIRLINE LIVE BUS STRIP */}
        <section className="lg:col-span-5 rounded-[18px] border border-[var(--glass-border)] bg-[var(--surface-0)] overflow-hidden flex flex-col justify-between min-w-0">
          <div data-no-page-swipe="true" className="p-4 sm:p-5 border-b border-[var(--sep)]">
            <div className="flex items-center justify-between gap-2 mb-2.5">
              <span className="kicker">SOLAR TRAJECTORY</span>
              <span className="mono text-[10.5px] text-[var(--txt-3)] truncate">
                {prefs.city || 'Local'} · {prefs.kwp} kWp
              </span>
            </div>
            <SunPathArc
              lat={prefs.lat}
              lon={prefs.lon}
              pvW={s?.pv_w ?? 0}
              kwp={prefs.kwp}
            />
          </div>

          {/* Hairline-Divided 2×2 Live Bus Strip */}
          <div className="grid grid-cols-2 flex-1">
            {busItems.map((item, idx) => (
              <button
                key={item.kicker}
                type="button"
                onClick={() => setDrawerTarget(item.node)}
                className={`group text-left px-4 py-3.5 hover:bg-[var(--surface-1)] transition-colors cursor-pointer min-w-0 flex flex-col justify-between ${
                  idx % 2 === 0 ? 'border-r border-[var(--sep)]' : ''
                } ${idx < 2 ? 'border-b border-[var(--sep)]' : ''}`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="kicker">{item.kicker}</span>
                  <span
                    className="mono text-[10px] font-medium inline-flex items-center gap-0.5 shrink-0"
                    style={{ color: item.color }}
                  >
                    {item.tag}
                    <ChevronRight className="w-3 h-3 opacity-0 group-hover:opacity-100 transition-opacity" />
                  </span>
                </div>

                <div className="font-display text-[20px] font-semibold tracking-tight text-[var(--txt-1)] mt-1.5 leading-none whitespace-nowrap">
                  <SpringNumber value={item.rawVal} format={item.formatVal} />
                </div>

                <div className="mono text-[10px] text-[var(--txt-3)] mt-1.5 truncate">
                  {item.sub}
                </div>

                <div className="h-[2px] w-full bg-[var(--sep)] mt-2.5 overflow-hidden">
                  <motion.div
                    className="h-full"
                    style={{ background: item.color }}
                    animate={{ width: `${item.pct}%` }}
                    transition={{ duration: 0.55 }}
                  />
                </div>
              </button>
            ))}
          </div>
        </section>

        {/* RIGHT 7 COLUMNS: 3-DAY IRRADIANCE FORECAST */}
        <section className="lg:col-span-7 rounded-[18px] border border-[var(--glass-border)] bg-[var(--surface-0)] overflow-hidden flex flex-col justify-between min-w-0">
          {/* Header */}
          <div className="px-5 py-3.5 border-b border-[var(--sep)] flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 min-w-0 flex-wrap">
              <span className="kicker">3-DAY IRRADIANCE FORECAST</span>
              {forecast?.ok && (
                <>
                  <span className="mono text-[10px] text-[var(--txt-3)]">/</span>
                  <span className="mono text-[11px] text-[var(--txt-2)] truncate">
                    {forecast.city}
                  </span>
                </>
              )}
              {forecast?.calibration_source === 'auto' && forecast.calibrated_pr !== undefined && (
                <span
                  className="mono text-[10px] px-2 py-0.5 rounded-full border border-[var(--battery)]/30 bg-[var(--battery)]/10 text-[var(--battery)] whitespace-nowrap"
                  title={`Auto-calibrated from ${forecast.calibration_days ?? 0} recent clear/partly-cloudy days (default PR ${forecast.default_pr ?? 0.72})`}
                >
                  Auto-PR {forecast.calibrated_pr.toFixed(2)}
                  {forecast.accuracy_pct != null ? ` · ${Math.round(forecast.accuracy_pct)}% acc` : ''}
                </span>
              )}
            </div>
            <span className="mono text-[11px] text-[var(--solar)] whitespace-nowrap">
              Today left: ~{forecast?.remaining_today_kwh ?? '—'} kWh
            </span>
          </div>

          {/* Architectural 3-Column Hairline-Divided Day Grid */}
          {forecast?.days && forecast.days.length > 0 ? (
            <div className="grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-[var(--sep)] flex-1">
              {forecast.days.map((d, i) => (
                <button
                  key={d.date}
                  type="button"
                  onClick={() => setDrawerTarget({ kind: 'forecast', day: d, index: i })}
                  className="group text-left p-5 hover:bg-[var(--surface-1)] transition-colors cursor-pointer flex flex-col justify-between gap-4 min-w-0"
                >
                  {/* Top: Day Kicker + Temp + Drill-down chevron */}
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className="kicker"
                      style={{ color: i === 0 ? 'var(--solar)' : undefined }}
                    >
                      {i === 0 ? 'TODAY' : i === 1 ? 'TOMORROW' : 'IN 2 DAYS'}
                    </span>
                    <span className="mono text-[10.5px] text-[var(--txt-3)] inline-flex items-center gap-0.5">
                      {d.max_temp !== null ? `${d.max_temp}°C` : d.date}
                      <ChevronRight className="w-3 h-3 opacity-40 group-hover:opacity-100 group-hover:text-[var(--solar)] group-hover:translate-x-0.5 transition-all" />
                    </span>
                  </div>

                  {/* Middle: Animated Meteocon Artwork + Big Editorial kWh */}
                  <div className="flex sm:flex-col items-center sm:items-start justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <WeatherConditionArt
                        condition={d.condition}
                        cloudPct={d.cloud_pct}
                        size={52}
                        className="w-[50px] h-[50px] shrink-0"
                      />
                      <div className="min-w-0 sm:hidden">
                        <div className="text-[13px] font-medium text-[var(--txt-1)] truncate">
                          {d.condition}
                        </div>
                        <div className="mono text-[10.5px] text-[var(--txt-3)]">
                          {d.cloud_pct}% clouds
                        </div>
                      </div>
                    </div>

                    <div className="text-right sm:text-left">
                      <div className="font-display text-[28px] xl:text-[32px] font-semibold tracking-tight leading-none text-[var(--solar)] whitespace-nowrap">
                        ~{d.est_kwh} <span className="text-[16px] font-medium opacity-80">kWh</span>
                      </div>
                      <div className="hidden sm:block text-[12px] text-[var(--txt-2)] truncate mt-2">
                        {d.condition}
                      </div>
                    </div>
                  </div>

                  {/* Bottom Specs */}
                  <div className="pt-3 border-t border-[var(--sep)] flex items-center justify-between gap-2 mono text-[10.5px] text-[var(--txt-3)]">
                    <span>Peak ~{d.peak_kw} kW</span>
                    <span>{d.cloud_pct}% clouds</span>
                  </div>
                </button>
              ))}
            </div>
          ) : (
            <div className="flex-1 min-h-[200px] flex items-center justify-center px-5 py-10 mono text-[11.5px] text-[var(--txt-3)]">
              Fetching Open-Meteo solar irradiance forecast…
            </div>
          )}

          {/* Bottom Solar Advice Footer */}
          <div className="px-5 py-3 border-t border-[var(--sep)] bg-[var(--surface-1)]/50 flex items-center justify-between gap-3 flex-wrap">
            <span className="text-[12px] text-[var(--txt-2)] inline-flex items-center gap-2 min-w-0">
              <Sparkles className="w-3.5 h-3.5 text-[var(--solar)] shrink-0" />
              <span className="truncate">
                {forecast?.advice || 'Waiting for irradiance projection…'}
              </span>
            </span>
            <span className="mono text-[10px] text-[var(--txt-3)] uppercase tracking-[0.06em] shrink-0">
              {forecast?.ok ? `${forecast.array_kwp} kWp · Tap day for hourly` : 'Open-Meteo'}
            </span>
          </div>
        </section>
      </div>

      {/* ARCHITECTURAL NODE & FORECAST DETAIL DRAWER */}
      <NodeDetailDrawer
        target={drawerTarget}
        onClose={() => setDrawerTarget(null)}
        snap={snap}
        prefs={prefs}
        forecast={forecast}
      />
    </div>
  );
}
