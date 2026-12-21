import { useEffect, useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  AirVent,
  AlertTriangle,
  BatteryCharging,
  CheckCircle2,
  Droplets,
  Filter,
  Flame,
  Minus,
  Plus,
  RotateCcw,
  Shirt,
  Snowflake,
  Sparkles,
  Sunrise,
  Zap,
} from 'lucide-react';
import { DEFAULT_BATTERY_KWH } from '../config';
import type {
  ForecastResponse,
  HistoryResponse,
  LiveSnapshot,
  PlannerHourSlot,
  PlannerProfileResponse,
  UserPrefs,
} from '../types';
import { calcSunMetrics, fmtDur, fmtIsoDate, fmtW } from '../utils';
import { GlassCard } from '../components/GlassCard';
import { SpringNumber } from '../components/SpringNumber';
import { useChartTooltipGuard } from '../hooks/useChartTooltipGuard';

interface Props {
  snap: LiveSnapshot | null;
  forecast: ForecastResponse | null;
  prefs: UserPrefs;
  apiFetch: <T>(path: string) => Promise<T>;
}

interface ApplianceDef {
  id: string;
  name: string;
  watts: number;
  defaultHours: number;
  icon: typeof Snowflake;
}

const APPLIANCES: ApplianceDef[] = [
  { id: 'ac15', name: '1.5T Inverter AC', watts: 1200, defaultHours: 2, icon: Snowflake },
  { id: 'ac10', name: '1.0T Inverter AC', watts: 850, defaultHours: 2, icon: AirVent },
  { id: 'water_heater', name: 'Water Heater', watts: 2000, defaultHours: 1, icon: Flame },
  { id: 'motor', name: 'Water Pump', watts: 800, defaultHours: 0.5, icon: Droplets },
  { id: 'heater', name: 'Space Heater', watts: 1500, defaultHours: 1, icon: Zap },
  { id: 'iron', name: 'Iron / Laundry', watts: 1200, defaultHours: 1, icon: Shirt },
];

const RESERVE_OPTIONS = [15, 20, 25, 30, 35] as const;
const SPIKE_OPTIONS = [5, 10, 15] as const;

function fmtHour12(hr: number): string {
  const h = ((Math.floor(hr) % 24) + 24) % 24;
  const ampm = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 || 12;
  return `${h12} ${ampm}`;
}

function median(vals: number[]): number {
  if (!vals.length) return 0;
  const s = [...vals].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? (s[mid - 1] + s[mid]) / 2 : s[mid];
}

function percentile(vals: number[], p: number): number {
  if (!vals.length) return 0;
  const s = [...vals].sort((a, b) => a - b);
  const idx = (s.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.min(s.length - 1, lo + 1);
  return s[lo] + (s[hi] - s[lo]) * (idx - lo);
}

/** Client-side fallback using existing /api/history when backend hasn't pulled /api/planner yet. */
async function buildClientFallbackProfile(
  apiFetch: <T>(path: string) => Promise<T>,
  windowDays: number,
  spikeMaxMin: number
): Promise<PlannerProfileResponse> {
  const fetchCount = Math.min(windowDays, 10);
  const today = new Date();
  const dates: string[] = [];
  for (let i = 1; i <= fetchCount; i++) {
    const d = new Date(today);
    d.setDate(d.getDate() - i);
    dates.push(fmtIsoDate(d));
  }

  const results = await Promise.allSettled(
    dates.map((iso) => apiFetch<HistoryResponse>(`/api/history?range=day&date=${iso}`))
  );

  const byHour: number[][] = Array.from({ length: 24 }, () => []);
  let daysWithData = 0;

  for (const r of results) {
    if (r.status !== 'fulfilled' || !r.value?.buckets?.length) continue;
    let dayHasData = false;
    for (const b of r.value.buckets) {
      const hr = parseInt(b.label, 10);
      if (Number.isFinite(hr) && hr >= 0 && hr < 24 && b.load > 0.01) {
        byHour[hr].push(b.load * 1000);
        dayHasData = true;
      }
    }
    if (dayHasData) daysWithData++;
  }

  const allVals = byHour.flat();
  const globalMed = median(allVals);

  const hourly_profile: PlannerHourSlot[] = byHour.map((vals, hr) => {
    if (!vals.length) {
      return {
        hour: hr,
        baseline_w: Math.round(globalMed),
        raw_avg_w: Math.round(globalMed),
        p25_w: Math.round(globalMed * 0.85),
        p75_w: Math.round(globalMed * 1.15),
        sample_days: 0,
      };
    }
    const med = median(vals);
    const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
    // Robust median trims single-day outlier hours
    const base = Math.round(med * 0.7 + mean * 0.3);
    return {
      hour: hr,
      baseline_w: base,
      raw_avg_w: Math.round(mean),
      p25_w: Math.round(percentile(vals, 0.25)),
      p75_w: Math.round(percentile(vals, 0.75)),
      sample_days: vals.length,
    };
  });

  const avgBias = Math.round(
    hourly_profile.reduce((acc, h) => acc + Math.max(0, h.raw_avg_w - h.baseline_w), 0) / 24
  );

  return {
    ok: true,
    window_days: windowDays,
    spike_max_min: spikeMaxMin,
    days_with_data: daysWithData,
    raw_minutes_analyzed: 0,
    spikes_filtered_count: 0,
    avg_bias_removed_w: avgBias,
    hourly_profile,
    recent_spikes: [],
    client_fallback: true,
  };
}

function ProjectionTooltip({
  active,
  payload,
  label,
  suppressed,
}: {
  active?: boolean;
  payload?: Array<{ name: string; value: number; color: string }>;
  label?: string;
  suppressed?: boolean;
}) {
  if (!active || suppressed || !payload?.length) return null;
  return (
    <div className="glass-pill rounded-2xl px-3.5 py-2.5 text-[11px] mono shadow-xl">
      <div className="text-[var(--txt-1)] font-semibold mb-1.5">{label}</div>
      <div className="flex flex-col gap-1">
        {payload.map((p) => (
          <div key={p.name} className="flex items-center justify-between gap-4">
            <span className="flex items-center gap-1.5 text-[var(--txt-2)]">
              <span className="w-2 h-2 rounded-full" style={{ background: p.color }} />
              {p.name}
            </span>
            <span className="font-semibold text-[var(--txt-1)]">
              {p.name === 'Projected SOC'
                ? `${Math.round(p.value)}%`
                : `${Number(p.value).toFixed(2)} kW`}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

function BaselineTooltip({
  active,
  payload,
  label,
  suppressed,
}: {
  active?: boolean;
  payload?: Array<{ name: string; value: number; color: string }>;
  label?: string;
  suppressed?: boolean;
}) {
  if (!active || suppressed || !payload?.length) return null;
  return (
    <div className="glass-pill rounded-2xl px-3.5 py-2.5 text-[11px] mono shadow-xl">
      <div className="text-[var(--txt-1)] font-semibold mb-1.5">{label}</div>
      <div className="flex flex-col gap-1">
        {payload.map((p) => (
          <div key={p.name} className="flex items-center justify-between gap-4">
            <span className="flex items-center gap-1.5 text-[var(--txt-2)]">
              <span className="w-2 h-2 rounded-full" style={{ background: p.color }} />
              {p.name}
            </span>
            <span className="font-semibold text-[var(--txt-1)]">{fmtW(p.value)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function PlannerPage({ snap, forecast, prefs, apiFetch }: Props) {
  const [windowDays, setWindowDays] = useState<7 | 30>(7);
  const [spikeMaxMin, setSpikeMaxMin] = useState<5 | 10 | 15>(10);
  const [targetMode, setTargetMode] = useState<'sunrise' | 'crossover'>('crossover');
  const [reserveSoc, setReserveSoc] = useState<number>(20);
  const [continuousExtraW, setContinuousExtraW] = useState<number>(0);
  const [plannedHours, setPlannedHours] = useState<Record<string, number>>({});

  const [profile, setProfile] = useState<PlannerProfileResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const projectionTooltipGuard = useChartTooltipGuard();
  const baselineTooltipGuard = useChartTooltipGuard();

  const s = snap?.sample ?? null;
  const rawCut = Number(snap?.inverter?.config?.cutoff_soc);
  const cutoffSoc = Number.isFinite(rawCut) && rawCut >= 10 && rawCut <= 30 ? rawCut : 15;
  const now = new Date();
  const sun = useMemo(() => calcSunMetrics(prefs.lat, prefs.lon, now), [prefs.lat, prefs.lon, now.getMinutes()]);

  // Fetch spike-filtered baseline profile from /api/planner (with seamless client fallback)
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    apiFetch<PlannerProfileResponse>(`/api/planner?days=${windowDays}&spike_min=${spikeMaxMin}`)
      .then((res) => {
        if (!cancelled && res?.ok) {
          setProfile(res);
          setLoading(false);
        }
      })
      .catch(async () => {
        try {
          const fallback = await buildClientFallbackProfile(apiFetch, windowDays, spikeMaxMin);
          if (!cancelled) {
            setProfile(fallback);
            setLoading(false);
          }
        } catch {
          if (!cancelled) setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [apiFetch, windowDays, spikeMaxMin]);

  // Build hourly baseline lookup (fallback to live load or 450W if DB is brand new)
  const baselineByHour = useMemo(() => {
    const arr = new Array<number>(24).fill(Math.max(180, s?.load_w ?? 450));
    if (profile?.hourly_profile?.length === 24) {
      for (const slot of profile.hourly_profile) {
        if (slot.baseline_w > 0) arr[slot.hour] = slot.baseline_w;
      }
    }
    return arr;
  }, [profile, s?.load_w]);

  // Lookup expected solar kW for (dayOffset: 0=today, 1=tomorrow, hour: 0..23)
  const forecastSolarKw = useMemo(() => {
    const map = new Map<string, number>();
    const days = forecast?.days ?? [];
    days.forEach((d, dayIdx) => {
      if (d.hours) {
        for (const h of d.hours) {
          map.set(`${dayIdx}:${h.hour}`, Math.max(0, h.kwh));
        }
      }
    });
    return map;
  }, [forecast]);

  // Planned appliance extra kWh total
  const plannedApplianceKwh = useMemo(() => {
    let total = 0;
    for (const app of APPLIANCES) {
      const hrs = plannedHours[app.id] ?? 0;
      total += (app.watts / 1000) * hrs;
    }
    return total;
  }, [plannedHours]);

  const batteryKwh = snap?.system?.battery_kwh ?? DEFAULT_BATTERY_KWH;

  // Hour-by-hour simulation from RIGHT NOW -> Next Sunrise / Solar Crossover + morning recharge
  const sim = useMemo(() => {
    const curSoc = Math.max(0, Math.min(100, Number(s?.bat_soc ?? 65)));
    const curKwh = (curSoc / 100) * batteryKwh;
    const reserveKwh = (reserveSoc / 100) * batteryKwh;

    const nowDate = new Date();
    const curHour = nowDate.getHours();
    const curMinFrac = nowDate.getMinutes() / 60;
    const firstStepHrs = Math.max(0.15, 1 - curMinFrac);

    // Determine exact target hour:
    // - 'sunrise': hour right after astronomical sunrise
    // - 'crossover': first morning hour after sunrise where forecast PV covers baseline load (typically sunrise + ~1.2h)
    const sunriseHrInt = Math.ceil(sun.sunriseHour);
    let crossoverHrInt = sunriseHrInt + 1;
    const isBeforeTodaySunrise = curHour < sunriseHrInt;
    const targetDayOffset = isBeforeTodaySunrise ? 0 : 1;

    for (let h = Math.floor(sun.sunriseHour); h <= 11; h++) {
      const pvKw = forecastSolarKw.get(`${targetDayOffset}:${h}`) ?? 0;
      const baseKw = baselineByHour[h] / 1000;
      if (pvKw >= Math.max(0.25, baseKw * 0.9)) {
        crossoverHrInt = h;
        break;
      }
    }
    // Keep crossover sensibly bounded to 0.5–2.5h after sunrise even if forecast missing
    if (crossoverHrInt < sunriseHrInt) crossoverHrInt = sunriseHrInt;
    if (crossoverHrInt > sunriseHrInt + 3) crossoverHrInt = sunriseHrInt + 2;

    const targetHourOfDay = targetMode === 'sunrise' ? sunriseHrInt : crossoverHrInt;
    const hoursToTarget = (() => {
      const targetExact =
        targetMode === 'sunrise'
          ? sun.sunriseHour
          : Math.max(sun.sunriseHour + 0.5, targetHourOfDay);
      const nowExact = curHour + curMinFrac;
      const diff = targetExact - nowExact;
      return diff > 0.25 ? diff : diff + 24;
    })();

    const stepsToTarget = Math.max(1, Math.min(24, Math.ceil(hoursToTarget)));
    // Extend chart 4 hours past target so user sees morning recharge kick in!
    const totalChartSteps = Math.min(26, stepsToTarget + 4);

    // Build baseline-only projection first (to compute true available headroom before extra appliances)
    let baseKwhEnergy = curKwh;
    let baseMinSocBeforeTarget = curSoc;
    let baselineLoadToTargetKwh = 0;
    let expectedSolarToTargetKwh = 0;

    // Also build planned projection (including continuousExtraW + plannedApplianceKwh distributed over stepsToTarget)
    const extraApplianceAvgKw =
      stepsToTarget > 0 ? plannedApplianceKwh / hoursToTarget : 0;
    const totalPlannedExtraKw = continuousExtraW / 1000 + extraApplianceAvgKw;

    let planKwhEnergy = curKwh;
    let planMinSocBeforeTarget = curSoc;
    let planTargetSoc = curSoc;
    let baseTargetSoc = curSoc;
    let targetLabel = fmtHour12(targetHourOfDay);

    const timeline: Array<{
      label: string;
      baselineKw: number;
      extraKw: number;
      solarKw: number;
      socBase: number;
      socPlanned: number;
      isTarget: boolean;
    }> = [];

    for (let step = 0; step < totalChartSteps; step++) {
      const dtHrs = step === 0 ? firstStepHrs : 1;
      const absHour = curHour + step;
      const hr = absHour % 24;
      const dayOff = Math.floor(absHour / 24);

      const baseKw = baselineByHour[hr] / 1000;
      const pvKw = forecastSolarKw.get(`${dayOff}:${hr}`) ?? 0;
      const withinTarget = step < stepsToTarget;
      const extraKw = withinTarget ? totalPlannedExtraKw : 0;

      if (withinTarget) {
        baselineLoadToTargetKwh += baseKw * dtHrs;
        expectedSolarToTargetKwh += pvKw * dtHrs;
      }

      // Apply inverter/battery round-trip ~93% efficiency on net discharge
      const netBaseKwh = (pvKw - baseKw) * dtHrs;
      baseKwhEnergy = Math.max(
        0,
        Math.min(batteryKwh, baseKwhEnergy + (netBaseKwh < 0 ? netBaseKwh / 0.94 : netBaseKwh * 0.95))
      );

      const netPlanKwh = (pvKw - baseKw - extraKw) * dtHrs;
      planKwhEnergy = Math.max(
        0,
        Math.min(batteryKwh, planKwhEnergy + (netPlanKwh < 0 ? netPlanKwh / 0.94 : netPlanKwh * 0.95))
      );

      const socBase = Math.round((baseKwhEnergy / batteryKwh) * 100);
      const socPlanned = Math.round((planKwhEnergy / batteryKwh) * 100);

      if (withinTarget) {
        baseMinSocBeforeTarget = Math.min(baseMinSocBeforeTarget, socBase);
        planMinSocBeforeTarget = Math.min(planMinSocBeforeTarget, socPlanned);
      }

      const isTarget = step === stepsToTarget - 1;
      if (isTarget) {
        baseTargetSoc = socBase;
        planTargetSoc = socPlanned;
        targetLabel = fmtHour12((hr + 1) % 24);
      }

      timeline.push({
        label: step === 0 ? 'Now' : fmtHour12(hr),
        baselineKw: Number(baseKw.toFixed(2)),
        extraKw: Number(extraKw.toFixed(2)),
        solarKw: Number(pvKw.toFixed(2)),
        socBase,
        socPlanned,
        isTarget,
      });
    }

    // True available extra energy headroom (kWh) you can safely spend before target without dipping below reserveSoc
    const spareAtBaselineKwh = ((baseMinSocBeforeTarget - reserveSoc) / 100) * batteryKwh * 0.94;
    const remainingSpareKwh = ((planMinSocBeforeTarget - reserveSoc) / 100) * batteryKwh * 0.94;
    const safeContinuousExtraW = (remainingSpareKwh / Math.max(0.5, hoursToTarget)) * 1000;
    const baselineSafeContinuousW = (spareAtBaselineKwh / Math.max(0.5, hoursToTarget)) * 1000;

    return {
      curSoc,
      curKwh,
      reserveKwh,
      hoursToTarget,
      targetLabel,
      baselineLoadToTargetKwh,
      expectedSolarToTargetKwh,
      spareAtBaselineKwh,
      remainingSpareKwh,
      safeContinuousExtraW,
      baselineSafeContinuousW,
      baseTargetSoc,
      planTargetSoc,
      planMinSocBeforeTarget,
      timeline,
    };
  }, [
    s?.bat_soc,
    batteryKwh,
    reserveSoc,
    sun.sunriseHour,
    targetMode,
    forecastSolarKw,
    baselineByHour,
    continuousExtraW,
    plannedApplianceKwh,
  ]);

  const baselineChartData = useMemo(() => {
    return Array.from({ length: 24 }, (_, hr) => {
      const slot = profile?.hourly_profile?.[hr];
      return {
        label: fmtHour12(hr),
        'Clean Baseline': slot?.baseline_w ?? baselineByHour[hr],
        'Raw Avg (w/ Spikes)': slot?.raw_avg_w ?? baselineByHour[hr],
      };
    });
  }, [profile, baselineByHour]);

  const hasPlannedExtra = plannedApplianceKwh > 0 || continuousExtraW > 0;

  const budgetTone =
    sim.remainingSpareKwh >= 1.2
      ? { color: 'var(--battery)', label: 'COMFORTABLE SURPLUS', Icon: CheckCircle2 }
      : sim.remainingSpareKwh >= 0
        ? { color: 'var(--solar)', label: 'TIGHT MARGIN', Icon: AlertTriangle }
        : { color: 'var(--danger)', label: 'OVER BUDGET · CONSERVE', Icon: AlertTriangle };

  const BudgetIcon = budgetTone.Icon;

  function adjustAppliance(id: string, delta: number) {
    setPlannedHours((prev) => {
      const next = Math.max(0, Math.min(12, Number(((prev[id] ?? 0) + delta).toFixed(1))));
      return { ...prev, [id]: next };
    });
  }

  return (
    <div className="min-w-0 space-y-4">
      {/* 1. CONTROL BAR: Window (7d / 30d) + Spike Filter (≤5/10/15m) + Target Horizon + Reserve Floor */}
      <GlassCard className="p-3.5 sm:p-4">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div className="flex items-center gap-2.5 flex-wrap">
            {/* Baseline Window */}
            <div className="glass-well inline-flex items-center p-0.5 rounded-full">
              {([7, 30] as const).map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setWindowDays(d)}
                  className={`relative px-3 py-1 rounded-full text-[11px] font-semibold cursor-pointer transition-colors ${
                    windowDays === d ? 'text-[var(--txt-1)]' : 'text-[var(--txt-3)] hover:text-[var(--txt-2)]'
                  }`}
                >
                  {windowDays === d && (
                    <motion.span
                      layoutId="planner-window-pill"
                      transition={{ type: 'spring', stiffness: 450, damping: 32 }}
                      className="glass-capsule absolute inset-0 rounded-full -z-0"
                    />
                  )}
                  <span className="relative z-10">{d === 7 ? '7-Day Week' : '30-Day Month'}</span>
                </button>
              ))}
            </div>

            {/* Spike Filter Duration */}
            <div className="glass-well inline-flex items-center gap-1 pl-2.5 pr-1 py-0.5 rounded-full">
              <Filter className="w-3 h-3 text-[var(--solar)] shrink-0" />
              <span className="mono text-[10px] text-[var(--txt-3)] mr-0.5">Ignore spikes</span>
              {SPIKE_OPTIONS.map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setSpikeMaxMin(m)}
                  className={`px-2 py-0.5 rounded-full mono text-[10.5px] font-semibold cursor-pointer transition-colors ${
                    spikeMaxMin === m
                      ? 'glass-capsule text-[var(--txt-1)]'
                      : 'text-[var(--txt-3)] hover:text-[var(--txt-2)]'
                  }`}
                >
                  ≤{m}m
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap">
            {/* Target Mode: Sunrise vs Solar Crossover */}
            <div className="glass-well inline-flex items-center p-0.5 rounded-full">
              {(['sunrise', 'crossover'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setTargetMode(mode)}
                  className={`relative px-3 py-1 rounded-full text-[11px] font-semibold cursor-pointer transition-colors ${
                    targetMode === mode ? 'text-[var(--txt-1)]' : 'text-[var(--txt-3)] hover:text-[var(--txt-2)]'
                  }`}
                >
                  {targetMode === mode && (
                    <motion.span
                      layoutId="planner-target-pill"
                      transition={{ type: 'spring', stiffness: 450, damping: 32 }}
                      className="glass-capsule absolute inset-0 rounded-full -z-0"
                    />
                  )}
                  <span className="relative z-10">
                    {mode === 'sunrise' ? `Sunrise (${sun.sunriseLabel})` : 'Solar Takeover'}
                  </span>
                </button>
              ))}
            </div>

            {/* Reserve Floor */}
            <div className="glass-well inline-flex items-center gap-1 pl-2.5 pr-1 py-0.5 rounded-full">
              <span className="mono text-[10px] text-[var(--txt-3)] mr-0.5">Floor</span>
              {RESERVE_OPTIONS.map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setReserveSoc(r)}
                  className={`px-2 py-0.5 rounded-full mono text-[10.5px] font-semibold cursor-pointer transition-colors ${
                    reserveSoc === r
                      ? 'glass-capsule text-[var(--battery)]'
                      : 'text-[var(--txt-3)] hover:text-[var(--txt-2)]'
                  }`}
                >
                  {r}%
                </button>
              ))}
            </div>
          </div>
        </div>
      </GlassCard>

      {/* 2. HERO SUNRISE ENERGY BUDGET VERDICT (3-COLUMN HAIRLINE LIQUID GLASS STRIP) */}
      <GlassCard className="overflow-hidden">
        <div className="flex items-center justify-between gap-2 flex-wrap px-5 py-3 border-b border-[var(--sep)] bg-white/[0.02]">
          <div className="flex items-center gap-2 min-w-0">
            <Sunrise className="w-4 h-4 text-[var(--solar)] shrink-0" />
            <span className="kicker text-[var(--txt-2)]">
              SUNRISE ENERGY BUDGET · NEXT {fmtDur(sim.hoursToTarget).toUpperCase()} (UNTIL {sim.targetLabel})
            </span>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <span
              className="mono text-[10px] font-semibold px-2.5 py-0.5 rounded-full inline-flex items-center gap-1.5"
              style={{
                color: budgetTone.color,
                background: `color-mix(in srgb, ${budgetTone.color} 14%, transparent)`,
                border: `1px solid color-mix(in srgb, ${budgetTone.color} 34%, transparent)`,
              }}
            >
              <BudgetIcon className="w-3 h-3 shrink-0" />
              {budgetTone.label}
            </span>
            {profile && (
              <span className="mono text-[10.5px] text-[var(--txt-3)]">
                {profile.client_fallback
                  ? `${profile.days_with_data}d hourly median`
                  : `${profile.days_with_data}d · ${profile.spikes_filtered_count} spikes ≤${spikeMaxMin}m filtered (−${profile.avg_bias_removed_w}W)`}
              </span>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-[var(--sep)]">
          {/* Metric 1: Extra Energy Budget (kWh) */}
          <div className="p-5 sm:p-6">
            <div className="kicker mb-2">
              {sim.remainingSpareKwh >= 0 ? 'AVAILABLE EXTRA ENERGY' : 'ENERGY DEFICIT TO FLOOR'}
            </div>
            <div
              className="font-display text-[36px] lg:text-[42px] font-semibold leading-none tracking-tight"
              style={{ color: budgetTone.color }}
            >
              <SpringNumber
                value={sim.remainingSpareKwh}
                format={(v) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(2)} kWh`}
              />
            </div>
            <div className="mono text-[11px] text-[var(--txt-3)] mt-2.5 leading-relaxed">
              Normal baseline needs{' '}
              <span className="text-[var(--txt-1)] font-medium">
                {sim.baselineLoadToTargetKwh.toFixed(1)} kWh
              </span>
              {sim.expectedSolarToTargetKwh > 0.15 && (
                <>
                  {' · '}PV adds{' '}
                  <span className="text-[var(--solar)] font-medium">
                    +{sim.expectedSolarToTargetKwh.toFixed(1)} kWh
                  </span>
                </>
              )}
            </div>
          </div>

          {/* Metric 2: Continuous Extra Wattage Headroom */}
          <div className="p-5 sm:p-6">
            <div className="kicker mb-2">
              {sim.safeContinuousExtraW >= 0 ? 'SAFE CONTINUOUS EXTRA LOAD' : 'TRIM LOAD TO HIT FLOOR'}
            </div>
            <div
              className="font-display text-[36px] lg:text-[42px] font-semibold leading-none tracking-tight"
              style={{ color: sim.safeContinuousExtraW >= 0 ? 'var(--load)' : 'var(--danger)' }}
            >
              <SpringNumber
                value={sim.safeContinuousExtraW}
                format={(v) => `${v >= 0 ? '+' : '−'}${fmtW(Math.abs(v))}`}
              />
            </div>
            <div className="mono text-[11px] text-[var(--txt-3)] mt-2.5 leading-relaxed">
              Sustained non-stop for{' '}
              <span className="text-[var(--txt-1)] font-medium">{fmtDur(sim.hoursToTarget)}</span>{' '}
              until {sim.targetLabel}
              {hasPlannedExtra && (
                <>
                  {' '}
                  (was{' '}
                  <span className="text-[var(--txt-2)]">
                    {sim.baselineSafeContinuousW >= 0 ? '+' : '−'}
                    {fmtW(Math.abs(sim.baselineSafeContinuousW))}
                  </span>
                  )
                </>
              )}
            </div>
          </div>

          {/* Metric 3: Projected SOC at Sunrise */}
          <div className="p-5 sm:p-6">
            <div className="kicker mb-2">PROJECTED SOC AT {sim.targetLabel}</div>
            <div className="flex items-baseline gap-3">
              <div
                className="font-display text-[36px] lg:text-[42px] font-semibold leading-none tracking-tight"
                style={{
                  color:
                    sim.planMinSocBeforeTarget <= reserveSoc
                      ? 'var(--danger)'
                      : sim.planTargetSoc >= reserveSoc + 15
                        ? 'var(--battery)'
                        : 'var(--solar)',
                }}
              >
                <SpringNumber value={sim.planTargetSoc} format={(v) => `${Math.round(v)}%`} />
              </div>
              <span className="mono text-[12px] text-[var(--txt-3)]">
                now {sim.curSoc}% → floor {reserveSoc}%
              </span>
            </div>
            <div className="mono text-[11px] text-[var(--txt-3)] mt-2.5 leading-relaxed">
              Lowest overnight point:{' '}
              <span className="text-[var(--txt-1)] font-medium">{sim.planMinSocBeforeTarget}%</span>
              {hasPlannedExtra && (
                <>
                  {' · '}Without extras:{' '}
                  <span className="text-[var(--battery)]">{sim.baseTargetSoc}%</span>
                </>
              )}
            </div>
          </div>
        </div>
      </GlassCard>

      {/* 3. ASYMMETRIC WORKSPACE: Projected SOC Curve (7 cols) + Interactive Appliance Budgeter (5 cols) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* LEFT: Hour-by-Hour Projected Battery SOC & Load Timeline */}
        <GlassCard
          data-no-page-swipe="true"
          className="lg:col-span-7 p-4 sm:p-5 flex flex-col justify-between min-w-0"
        >
          <div className="flex items-center justify-between gap-2 flex-wrap mb-3">
            <div>
              <div className="kicker">OVERNIGHT TRAJECTORY</div>
              <h2 className="font-display text-[17px] font-semibold text-[var(--txt-1)] mt-0.5">
                Projected Battery SOC &amp; Baseline Load
              </h2>
            </div>
            <div className="flex items-center gap-3 text-[10.5px] mono text-[var(--txt-2)] flex-wrap">
              <span className="inline-flex items-center gap-1.5">
                <i className="w-2 h-2 rounded-full bg-[var(--battery)]" />
                Projected SOC
              </span>
              <span className="inline-flex items-center gap-1.5">
                <i className="w-2 h-2 rounded-full bg-[var(--load)]" />
                Baseline kW
              </span>
              {hasPlannedExtra && (
                <span className="inline-flex items-center gap-1.5">
                  <i className="w-2 h-2 rounded-full bg-[var(--discharge)]" />
                  Extra Load
                </span>
              )}
              <span className="inline-flex items-center gap-1.5">
                <i className="w-2 h-2 rounded-full bg-[var(--solar)]" />
                Forecast PV
              </span>
            </div>
          </div>

          <div {...projectionTooltipGuard.bind} className="w-full h-[270px] sm:h-[300px]">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={sim.timeline} margin={{ top: 10, right: 6, left: -16, bottom: 0 }}>
                <defs>
                  <linearGradient id="planBaseFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--load)" stopOpacity={0.28} />
                    <stop offset="100%" stopColor="var(--load)" stopOpacity={0.02} />
                  </linearGradient>
                  <linearGradient id="planExtraFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--discharge)" stopOpacity={0.34} />
                    <stop offset="100%" stopColor="var(--discharge)" stopOpacity={0.04} />
                  </linearGradient>
                  <linearGradient id="planSolarFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--solar)" stopOpacity={0.32} />
                    <stop offset="100%" stopColor="var(--solar)" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke="var(--sep)" strokeDasharray="3 4" vertical={false} />
                <XAxis
                  dataKey="label"
                  tick={{ fill: 'var(--txt-3)', fontSize: 10.5 }}
                  tickLine={false}
                  axisLine={false}
                  minTickGap={18}
                />
                <YAxis
                  yAxisId="kw"
                  tick={{ fill: 'var(--txt-3)', fontSize: 10 }}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={(v: number) => `${v.toFixed(1)}k`}
                />
                <YAxis
                  yAxisId="soc"
                  orientation="right"
                  domain={[0, 100]}
                  tick={{ fill: 'var(--battery)', fontSize: 10 }}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={(v: number) => `${v}%`}
                />
                <ReferenceLine
                  yAxisId="soc"
                  y={reserveSoc}
                  stroke="var(--solar)"
                  strokeDasharray="4 4"
                  strokeOpacity={0.65}
                />
                {cutoffSoc < reserveSoc && (
                  <ReferenceLine
                    yAxisId="soc"
                    y={cutoffSoc}
                    stroke="var(--danger)"
                    strokeDasharray="3 3"
                    strokeOpacity={0.7}
                  />
                )}
                <Tooltip
                  active={projectionTooltipGuard.tooltipActive}
                  content={<ProjectionTooltip suppressed={projectionTooltipGuard.suppressed} />}
                />
                <Area
                  yAxisId="kw"
                  type="monotone"
                  dataKey="solarKw"
                  name="Forecast PV"
                  stroke="var(--solar)"
                  strokeWidth={1.8}
                  fill="url(#planSolarFill)"
                  isAnimationActive={false}
                />
                <Area
                  yAxisId="kw"
                  type="monotone"
                  dataKey="baselineKw"
                  name="Baseline Load"
                  stroke="var(--load)"
                  strokeWidth={1.8}
                  fill="url(#planBaseFill)"
                  isAnimationActive={false}
                />
                {hasPlannedExtra && (
                  <Area
                    yAxisId="kw"
                    type="monotone"
                    dataKey="extraKw"
                    name="Extra Planned"
                    stroke="var(--discharge)"
                    strokeWidth={1.8}
                    fill="url(#planExtraFill)"
                    isAnimationActive={false}
                  />
                )}
                <Line
                  yAxisId="soc"
                  type="monotone"
                  dataKey="socPlanned"
                  name="Projected SOC"
                  stroke="var(--battery)"
                  strokeWidth={2.6}
                  dot={false}
                  isAnimationActive={false}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>

          <div className="mt-3 pt-3 border-t border-[var(--sep)] flex items-center justify-between gap-2 flex-wrap text-[11px] mono text-[var(--txt-3)]">
            <span>
              Amber line = {reserveSoc}% reserve ({((reserveSoc / 100) * batteryKwh).toFixed(1)} kWh) · Red line = {cutoffSoc}% hard shutdown
            </span>
            <span>
              {loading ? 'Updating baseline…' : 'Includes ~94% LiFePO4 discharge efficiency'}
            </span>
          </div>
        </GlassCard>

        {/* RIGHT: Interactive "What Fits in Your Spare Budget?" Appliance Budgeter */}
        <GlassCard className="lg:col-span-5 p-4 sm:p-5 flex flex-col justify-between gap-3.5 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="kicker">WHAT FITS TONIGHT</div>
              <h2 className="font-display text-[17px] font-semibold text-[var(--txt-1)] mt-0.5">
                Interactive Load Budgeter
              </h2>
            </div>
            {hasPlannedExtra && (
              <button
                type="button"
                onClick={() => {
                  setPlannedHours({});
                  setContinuousExtraW(0);
                }}
                className="glass-well px-2.5 py-1 rounded-full mono text-[10.5px] text-[var(--txt-2)] hover:text-[var(--txt-1)] inline-flex items-center gap-1 cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                Reset
              </button>
            )}
          </div>

          <div className="divide-y divide-[var(--sep)] -mx-1 px-1">
            {APPLIANCES.map((app) => {
              const Icon = app.icon;
              const hrsSet = plannedHours[app.id] ?? 0;
              const maxAdditionalHrs = Math.max(
                0,
                sim.remainingSpareKwh / (app.watts / 1000)
              );
              const totalPossibleHrs = hrsSet + maxAdditionalHrs;
              return (
                <div
                  key={app.id}
                  className="py-2.5 flex items-center justify-between gap-3 min-w-0"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Icon
                      className="w-4 h-4 shrink-0"
                      style={{ color: hrsSet > 0 ? 'var(--solar)' : 'var(--txt-3)' }}
                    />
                    <div className="min-w-0">
                      <div className="text-[12.5px] font-medium text-[var(--txt-1)] truncate">
                        {app.name}
                      </div>
                      <div className="mono text-[10.5px] text-[var(--txt-3)] truncate">
                        {(app.watts / 1000).toFixed(2)} kW ·{' '}
                        <span
                          style={{
                            color: totalPossibleHrs >= 0.5 ? 'var(--battery)' : 'var(--danger)',
                          }}
                        >
                          {totalPossibleHrs >= 0.15
                            ? `up to ${fmtDur(totalPossibleHrs)}`
                            : 'no headroom'}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Stepper Controls (- / hrs / +) */}
                  <div className="glass-well rounded-full p-0.5 inline-flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => adjustAppliance(app.id, -0.5)}
                      disabled={hrsSet <= 0}
                      aria-label={`Remove 30 minutes of ${app.name}`}
                      className="w-6 h-6 rounded-full grid place-items-center text-[var(--txt-2)] hover:text-[var(--txt-1)] disabled:opacity-30 cursor-pointer"
                    >
                      <Minus className="w-3 h-3" />
                    </button>
                    <span
                      className={`mono text-[11px] font-semibold min-w-[34px] text-center ${
                        hrsSet > 0 ? 'text-[var(--solar)]' : 'text-[var(--txt-3)]'
                      }`}
                    >
                      {hrsSet > 0 ? `${hrsSet}h` : '0h'}
                    </span>
                    <button
                      type="button"
                      onClick={() => adjustAppliance(app.id, 0.5)}
                      aria-label={`Add 30 minutes of ${app.name}`}
                      className="w-6 h-6 rounded-full grid place-items-center text-[var(--txt-2)] hover:text-[var(--txt-1)] cursor-pointer"
                    >
                      <Plus className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Continuous Extra Wattage Slider */}
          <div className="pt-3 border-t border-[var(--sep)]">
            <div className="flex items-center justify-between text-[11px] mono mb-1.5">
              <span className="text-[var(--txt-2)]">Continuous extra load all night</span>
              <span className="font-semibold text-[var(--solar)]">
                {continuousExtraW > 0 ? `+${fmtW(continuousExtraW)}` : '0 W'}
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={3000}
              step={100}
              value={continuousExtraW}
              onChange={(e) => setContinuousExtraW(Number(e.target.value))}
              className="w-full accent-[var(--solar)] cursor-pointer"
            />
            <div className="flex justify-between mono text-[9.5px] text-[var(--txt-3)] mt-0.5">
              <span>0 W</span>
              <span>+1 kW</span>
              <span>+2 kW</span>
              <span>+3 kW</span>
            </div>
          </div>
        </GlassCard>
      </div>

      {/* 4. BASELINE INSPECTOR: Clean vs Raw 24h Profile + Detected Short Spikes Log */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <GlassCard data-no-page-swipe="true" className="lg:col-span-7 p-4 sm:p-5 min-w-0">
          <div className="flex items-center justify-between gap-2 flex-wrap mb-3">
            <div>
              <div className="kicker">{windowDays}-DAY HOUSE LOAD RHYTHM</div>
              <h2 className="font-display text-[17px] font-semibold text-[var(--txt-1)] mt-0.5">
                Spike-Free Baseline vs. Raw Average
              </h2>
            </div>
            <div className="flex items-center gap-3 text-[10.5px] mono text-[var(--txt-2)]">
              <span className="inline-flex items-center gap-1.5">
                <i className="w-2 h-2 rounded-full bg-[var(--load)]" />
                Clean Baseline
              </span>
              <span className="inline-flex items-center gap-1.5">
                <i className="w-2 h-2 rounded-full bg-[var(--solar)] opacity-70" />
                Raw Avg (w/ spikes)
              </span>
            </div>
          </div>

          <div {...baselineTooltipGuard.bind} className="w-full h-[220px]">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={baselineChartData} margin={{ top: 8, right: 8, left: -14, bottom: 0 }}>
                <defs>
                  <linearGradient id="cleanRhythmFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--load)" stopOpacity={0.28} />
                    <stop offset="100%" stopColor="var(--load)" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke="var(--sep)" strokeDasharray="3 4" vertical={false} />
                <XAxis
                  dataKey="label"
                  tick={{ fill: 'var(--txt-3)', fontSize: 10 }}
                  tickLine={false}
                  axisLine={false}
                  minTickGap={24}
                />
                <YAxis
                  tick={{ fill: 'var(--txt-3)', fontSize: 10 }}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={(v: number) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${v}`)}
                />
                <Tooltip
                  active={baselineTooltipGuard.tooltipActive}
                  content={<BaselineTooltip suppressed={baselineTooltipGuard.suppressed} />}
                />
                <Line
                  type="monotone"
                  dataKey="Raw Avg (w/ Spikes)"
                  stroke="var(--solar)"
                  strokeWidth={1.6}
                  strokeDasharray="4 4"
                  strokeOpacity={0.7}
                  dot={false}
                  isAnimationActive={false}
                />
                <Area
                  type="monotone"
                  dataKey="Clean Baseline"
                  stroke="var(--load)"
                  strokeWidth={2.2}
                  fill="url(#cleanRhythmFill)"
                  dot={false}
                  isAnimationActive={false}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </GlassCard>

        <GlassCard className="lg:col-span-5 p-4 sm:p-5 flex flex-col justify-between min-w-0">
          <div>
            <div className="flex items-center justify-between gap-2 mb-3">
              <div>
                <div className="kicker">SHORT BURST EXCLUSIONS</div>
                <h2 className="font-display text-[17px] font-semibold text-[var(--txt-1)] mt-0.5">
                  Filtered Spikes (≤{spikeMaxMin} min)
                </h2>
              </div>
              <span className="glass-capsule rounded-full px-2.5 py-0.5 mono text-[10.5px] font-semibold text-[var(--solar)]">
                {profile?.spikes_filtered_count ?? 0} removed
              </span>
            </div>

            {!profile?.recent_spikes?.length ? (
              <div className="glass-well rounded-2xl p-4 text-[12px] text-[var(--txt-2)] leading-relaxed">
                <div className="flex items-center gap-2 font-semibold text-[var(--txt-1)] mb-1">
                  <Sparkles className="w-3.5 h-3.5 text-[var(--solar)]" />
                  {profile?.client_fallback
                    ? 'Using 7-day robust hourly median'
                    : 'No short high-watt spikes detected yet'}
                </div>
                {profile?.client_fallback
                  ? 'Pull the latest backend update on your host to enable 2-second sub-minute spike detection (≤5–15 min water motors, microwaves, kettles).'
                  : `Any load jump >500W lasting ≤${spikeMaxMin} minutes is automatically stripped from your hourly baseline so brief surges never skew your overnight budget.`}
              </div>
            ) : (
              <div className="max-h-[210px] overflow-y-auto divide-y divide-[var(--sep)] pr-1">
                {profile.recent_spikes.map((sp) => (
                  <div
                    key={`${sp.ts}-${sp.peak_w}`}
                    className="py-2 flex items-center justify-between gap-2 text-[11.5px]"
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-[var(--txt-1)] truncate">
                        +{fmtW(sp.extra_w)} burst · {sp.duration_min}m
                      </div>
                      <div className="mono text-[10px] text-[var(--txt-3)]">
                        {new Date(sp.ts * 1000).toLocaleString([], {
                          weekday: 'short',
                          hour: 'numeric',
                          minute: '2-digit',
                        })}{' '}
                        · base {fmtW(sp.baseline_w)}
                      </div>
                    </div>
                    <span className="mono text-[11px] font-semibold text-[var(--solar)] shrink-0">
                      Pk {fmtW(sp.peak_w)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="mt-3 pt-3 border-t border-[var(--sep)] flex items-center justify-between mono text-[10.5px] text-[var(--txt-3)]">
            <span className="inline-flex items-center gap-1.5">
              <BatteryCharging className="w-3.5 h-3.5 text-[var(--battery)]" />
              {batteryKwh} kWh nominal pack
            </span>
            <span>Bias removed: −{profile?.avg_bias_removed_w ?? 0} W avg</span>
          </div>
        </GlassCard>
      </div>
    </div>
  );
}
