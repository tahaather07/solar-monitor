import { useMemo } from 'react';
import { Drawer } from 'vaul';
import { motion } from 'framer-motion';
import {
  Bar,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Activity,
  AlertTriangle,
  BatteryCharging,
  CheckCircle2,
  Clock,
  Cloud,
  Cpu,
  Flame,
  Gauge,
  Home,
  Radio,
  ShieldAlert,
  Sparkles,
  Sun,
  Thermometer,
  X,
  Zap,
} from 'lucide-react';
import { DEFAULT_BATTERY_KWH } from '../config';
import type { ForecastDay, ForecastResponse, LiveSnapshot, UserPrefs } from '../types';
import {
  fmtAge,
  fmtKwh,
  fmtMoney,
  fmtSignedW,
  fmtUptime,
  fmtW,
  getEffectiveRate,
  isPeakHour,
} from '../utils';
import { LiquidBatteryTank } from './LiquidBatteryTank';
import { SpringNumber } from './SpringNumber';
import { WeatherConditionArt } from './SolarIcons';
import { useChartTooltipGuard } from '../hooks/useChartTooltipGuard';

export type DrawerTarget =
  | 'solar'
  | 'battery'
  | 'grid'
  | 'home'
  | 'inverter'
  | { kind: 'forecast'; day: ForecastDay; index: number }
  | null;

export interface NodeDetailDrawerProps {
  target: DrawerTarget;
  onClose: () => void;
  snap: LiveSnapshot | null;
  prefs: UserPrefs;
  forecast?: ForecastResponse | null;
}

function fmtHour12(h: number): string {
  const norm = ((h % 24) + 24) % 24;
  const ampm = norm >= 12 ? 'PM' : 'AM';
  const h12 = norm % 12 || 12;
  return `${h12} ${ampm}`;
}

function readConfigVal(
  cfg: Record<string, string | number | undefined>,
  keys: string[]
): string | number | undefined {
  for (const k of keys) {
    const v = cfg[k];
    if (v !== undefined && v !== null && String(v).trim() !== '') return v;
  }
  return undefined;
}

function MetricTile({
  label,
  value,
  sub,
  accent,
}: {
  label: string;
  value: string;
  sub?: string;
  accent?: string;
}) {
  return (
    <div className="glass-well rounded-2xl p-3 flex flex-col gap-0.5 min-w-0">
      <span className="text-[9.5px] font-semibold uppercase tracking-wider text-[var(--txt-3)] truncate">
        {label}
      </span>
      <span
        className="text-[16px] font-semibold tracking-tight tabular truncate"
        style={{ color: accent || 'var(--txt-1)' }}
      >
        {value}
      </span>
      {sub && <span className="text-[10.5px] mono text-[var(--txt-2)] truncate">{sub}</span>}
    </div>
  );
}

function ForecastHourlyTooltip({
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
    <div className="glass-pill rounded-2xl px-3 py-2 text-[11px] mono shadow-xl">
      <div className="font-semibold text-[var(--txt-1)] mb-1">{label}</div>
      {payload.map((entry) => (
        <div key={entry.name} className="flex items-center justify-between gap-4">
          <span className="text-[var(--txt-2)]">{entry.name}</span>
          <span className="font-semibold text-[var(--txt-1)]">
            {entry.name === 'Solar'
              ? `${Number(entry.value).toFixed(2)} kWh`
              : `${Math.round(entry.value)}%`}
          </span>
        </div>
      ))}
    </div>
  );
}

function ForecastDrawerContent({ day, index }: { day: ForecastDay; index: number }) {
  const tooltipGuard = useChartTooltipGuard();
  const { hourlyData, bestWindow, peakHourSet } = useMemo(() => {
    const rawHours = day.hours ?? [];
    const daytime = rawHours.filter((h) => h.hour >= 5 && h.hour <= 20);
    const list = daytime.length >= 4 ? daytime : rawHours;

    // Find best 3-hour contiguous solar generation window
    let bestStart = -1;
    let bestSum = 0;
    for (let i = 0; i <= list.length - 3; i++) {
      const sum = (list[i]?.kwh ?? 0) + (list[i + 1]?.kwh ?? 0) + (list[i + 2]?.kwh ?? 0);
      if (sum > bestSum) {
        bestSum = sum;
        bestStart = i;
      }
    }

    const peakSet = new Set<number>();
    let windowInfo: { startLabel: string; endLabel: string; kwh: number } | null = null;
    if (bestStart >= 0 && bestSum > 0.25) {
      const h0 = list[bestStart].hour;
      const h2 = list[bestStart + 2].hour;
      peakSet.add(h0);
      peakSet.add(list[bestStart + 1].hour);
      peakSet.add(h2);
      windowInfo = {
        startLabel: fmtHour12(h0),
        endLabel: fmtHour12(h2 + 1),
        kwh: bestSum,
      };
    }

    const chart = list.map((h) => ({
      hour: h.hour,
      label: fmtHour12(h.hour),
      Solar: Number((h.kwh ?? 0).toFixed(2)),
      Cloud: Math.round(h.cloud ?? 0),
      temp: h.temp,
    }));

    return { hourlyData: chart, bestWindow: windowInfo, peakHourSet: peakSet };
  }, [day.hours]);

  const dayLabel = index === 0 ? 'Today' : index === 1 ? 'Tomorrow' : day.date;

  return (
    <div className="flex flex-col gap-3.5">
      {/* Top Hero */}
      <div className="glass-well rounded-2xl p-3.5 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <WeatherConditionArt
            condition={day.condition}
            cloudPct={day.cloud_pct}
            size={56}
            className="shrink-0"
          />
          <div className="min-w-0">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--txt-3)] mono">
              {dayLabel} · {day.date}
            </div>
            <div className="text-[22px] font-bold tracking-tight text-[var(--solar)] tabular leading-tight">
              ~{day.est_kwh} kWh
            </div>
            <div className="text-[11.5px] text-[var(--txt-2)] truncate">{day.condition}</div>
          </div>
        </div>
        <div className="text-right mono shrink-0">
          <div className="text-[13px] font-semibold text-[var(--txt-1)]">
            {day.max_temp !== null ? `${day.max_temp}°` : '—'}
            {day.min_temp !== null && day.min_temp !== undefined ? (
              <span className="text-[var(--txt-3)]"> / {day.min_temp}°C</span>
            ) : (
              day.max_temp !== null && <span className="text-[var(--txt-3)]">C</span>
            )}
          </div>
          <div className="text-[11px] text-[var(--txt-2)] mt-0.5">Peak ~{day.peak_kw} kW</div>
          <div className="text-[10.5px] text-[var(--txt-3)] mt-0.5">{day.cloud_pct}% avg clouds</div>
        </div>
      </div>

      {/* Best Appliance Window Callout */}
      {bestWindow && (
        <div
          className="rounded-2xl p-3 flex items-center gap-3 border"
          style={{
            background: 'rgba(255, 179, 64, 0.12)',
            borderColor: 'rgba(255, 179, 64, 0.34)',
          }}
        >
          <div className="w-9 h-9 rounded-xl bg-[rgba(255,179,64,0.2)] flex items-center justify-center shrink-0 text-[var(--solar)]">
            <Sparkles className="w-4 h-4" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--solar)]">
              Best Appliance Window
            </div>
            <div className="text-[13.5px] font-semibold text-[var(--txt-1)] mt-0.5">
              {bestWindow.startLabel} – {bestWindow.endLabel}
              <span className="text-[11.5px] font-normal text-[var(--txt-2)] ml-1.5 mono">
                (~{bestWindow.kwh.toFixed(1)} kWh peak)
              </span>
            </div>
            <div className="text-[11px] text-[var(--txt-2)] mt-0.5">
              Ideal window for water heater, washing machine, iron, or pre-cooling with AC.
            </div>
          </div>
        </div>
      )}

      {/* Hourly Solar & Cloud Chart */}
      <div data-no-page-swipe="true" className="glass-well rounded-2xl p-3.5">
        <div className="flex items-center justify-between gap-2 mb-2.5">
          <span className="text-[11.5px] font-semibold text-[var(--txt-2)]">
            Hourly Solar &amp; Cloud Cover
          </span>
          <div className="flex items-center gap-3 text-[10px] text-[var(--txt-3)] mono">
            <span className="inline-flex items-center gap-1">
              <i className="w-2 h-2 rounded-full bg-[var(--solar)]" />
              Peak Window
            </span>
            <span className="inline-flex items-center gap-1">
              <i className="w-2 h-2 rounded-full bg-[var(--grid)]" />
              Cloud %
            </span>
          </div>
        </div>

        {hourlyData.length > 0 ? (
          <div {...tooltipGuard.bind} className="w-full h-[200px] min-w-0">
            <ResponsiveContainer width="100%" height="100%" minWidth={0}>
              <ComposedChart data={hourlyData} margin={{ top: 8, right: 4, left: -18, bottom: 0 }}>
                <CartesianGrid stroke="var(--sep)" strokeDasharray="3 4" vertical={false} />
                <XAxis
                  dataKey="label"
                  tick={{ fill: 'var(--txt-3)', fontSize: 10 }}
                  tickLine={false}
                  axisLine={false}
                  interval="preserveStartEnd"
                />
                <YAxis
                  yAxisId="kwh"
                  tick={{ fill: 'var(--txt-3)', fontSize: 10 }}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={(v: number) => `${v.toFixed(1)}`}
                />
                <YAxis
                  yAxisId="cloud"
                  orientation="right"
                  domain={[0, 100]}
                  hide
                />
                <Tooltip
                  active={tooltipGuard.tooltipActive}
                  content={<ForecastHourlyTooltip suppressed={tooltipGuard.suppressed} />}
                />
                <Bar yAxisId="kwh" dataKey="Solar" radius={[6, 6, 2, 2]} maxBarSize={22}>
                  {hourlyData.map((entry) => (
                    <Cell
                      key={entry.hour}
                      fill={peakHourSet.has(entry.hour) ? 'var(--solar)' : 'rgba(255, 179, 64, 0.42)'}
                    />
                  ))}
                </Bar>
                <Line
                  yAxisId="cloud"
                  type="monotone"
                  dataKey="Cloud"
                  stroke="var(--grid)"
                  strokeWidth={2}
                  strokeDasharray="4 3"
                  dot={false}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <div className="h-[110px] flex items-center justify-center text-[12px] text-[var(--txt-3)] mono">
            Hourly breakdown not available for this day.
          </div>
        )}
      </div>

      {/* Summary metrics */}
      <div className="grid grid-cols-3 gap-2">
        <MetricTile
          label="Sunshine"
          value={
            day.sunshine_hrs !== null && day.sunshine_hrs !== undefined
              ? `${Number(day.sunshine_hrs).toFixed(1)} hrs`
              : '—'
          }
          sub="Direct sun"
          accent="var(--solar)"
        />
        <MetricTile
          label="Peak Power"
          value={`~${day.peak_kw} kW`}
          sub="Max hourly"
          accent="var(--txt-1)"
        />
        <MetricTile
          label="Cloud Cover"
          value={`${day.cloud_pct}%`}
          sub={day.cloud_pct < 25 ? 'Clear skies' : day.cloud_pct < 60 ? 'Mixed' : 'Overcast'}
          accent="var(--grid)"
        />
      </div>
    </div>
  );
}

export function NodeDetailDrawer({ target, onClose, snap, prefs }: NodeDetailDrawerProps) {
  const s = snap?.sample ?? null;
  const td = snap?.today?.summary ?? null;
  const cfg = snap?.inverter?.config ?? {};
  const batteryKwh = snap?.system?.battery_kwh ?? DEFAULT_BATTERY_KWH;
  const isForecast = target !== null && typeof target === 'object' && target.kind === 'forecast';

  const header = useMemo(() => {
    if (!target) {
      return { title: 'Details', desc: 'Live telemetry details', icon: Zap, color: 'var(--solar)' };
    }
    if (typeof target === 'object') {
      const label = target.index === 0 ? 'Today' : target.index === 1 ? 'Tomorrow' : target.day.date;
      return {
        title: `Solar Forecast · ${label}`,
        desc: `${target.day.condition} · Estimated ~${target.day.est_kwh} kWh`,
        icon: Cloud,
        color: 'var(--solar)',
      };
    }
    switch (target) {
      case 'solar':
        return {
          title: 'Solar PV Array',
          desc: `Dual MPPT strings · ${prefs.kwp} kWp installed capacity`,
          icon: Sun,
          color: 'var(--solar)',
        };
      case 'battery':
        return {
          title: 'LiFePO4 Battery Pack',
          desc: `${batteryKwh} kWh storage telemetry & protection thresholds`,
          icon: BatteryCharging,
          color: 'var(--battery)',
        };
      case 'grid':
        return {
          title: 'Utility Grid',
          desc: 'Line quality, voltage/frequency telemetry & import cost',
          icon: Radio,
          color: 'var(--grid)',
        };
      case 'home':
        return {
          title: 'Home AC Load',
          desc: 'Active vs apparent power, power factor & daily usage',
          icon: Home,
          color: 'var(--load)',
        };
      case 'inverter':
        return {
          title: snap?.inverter?.model_label || 'Hybrid Inverter Core',
          desc: snap?.inverter?.serial ? `S/N ${snap.inverter.serial}` : 'Operating mode, priorities & thermals',
          icon: Cpu,
          color: 'var(--load)',
        };
    }
  }, [target, prefs.kwp, batteryKwh, snap?.inverter?.model_label, snap?.inverter?.serial]);

  const HeaderIcon = header.icon;

  // Derived values for node drawers
  const soc = Math.max(0, Math.min(100, Number(s?.bat_soc ?? 0)));
  const rawCut = Number(cfg.cutoff_soc);
  const cutoffSoc = Number.isFinite(rawCut) && rawCut >= 5 && rawCut <= 30 ? rawCut : 5;
  const reserveSoc = Math.max(20, cutoffSoc + 10);

  const pvTotal = Math.max(1, (s?.pv1_w ?? 0) + (s?.pv2_w ?? 0));
  const pv1Pct = s ? Math.round(((s.pv1_w || 0) / pvTotal) * 100) : 0;
  const pv2Pct = s ? Math.round(((s.pv2_w || 0) / pvTotal) * 100) : 0;
  const arrayEff =
    s && prefs.kwp > 0 ? Math.min(130, Math.round((s.pv_w / (prefs.kwp * 1000)) * 100)) : 0;

  const gridV = s?.grid_v ?? 0;
  const gridHz = s?.grid_hz ?? 0;
  const gridOutage = Boolean(s && gridV < 80);
  const gridStatus = !s
    ? { label: 'No Signal', color: 'var(--txt-3)', bg: 'rgba(255,255,255,0.08)' }
    : gridOutage
      ? { label: 'OUTAGE', color: 'var(--danger)', bg: 'rgba(255,69,58,0.18)' }
      : gridV < 195
        ? { label: 'Low Voltage', color: 'var(--solar)', bg: 'rgba(255,179,64,0.18)' }
        : gridV > 252
          ? { label: 'High Voltage', color: 'var(--danger)', bg: 'rgba(255,69,58,0.18)' }
          : gridHz > 0 && (gridHz < 48.5 || gridHz > 51.5)
            ? { label: 'Freq Drift', color: 'var(--solar)', bg: 'rgba(255,179,64,0.18)' }
            : { label: 'Normal Quality', color: 'var(--battery)', bg: 'rgba(48,209,88,0.16)' };

  const pf =
    s && s.load_va > 10 ? Math.min(1, Math.max(0, s.load_w / s.load_va)) : null;

  const nowHr = new Date().getHours();
  const inPeak = isPeakHour(nowHr, prefs);

  return (
    <Drawer.Root
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Drawer.Portal>
        <Drawer.Overlay className="fixed inset-0 z-[60] bg-black/55 backdrop-blur-[3px]" />
        <Drawer.Content className="glass-drawer fixed inset-x-0 bottom-0 z-[60] mx-auto max-w-[660px] rounded-t-[28px] outline-none max-h-[88dvh] flex flex-col">
          {/* iOS Grab Handle */}
          <div className="w-11 h-1.5 rounded-full bg-[var(--txt-3)] opacity-45 mx-auto mt-3 mb-1.5 shrink-0" />

          {/* Header */}
          <div className="px-4 md:px-6 py-2.5 flex items-center justify-between gap-3 border-b border-[var(--sep)] shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <span
                className="w-9 h-9 rounded-2xl flex items-center justify-center shrink-0 border border-white/10"
                style={{ background: 'var(--glass-well)', color: header.color }}
              >
                <HeaderIcon className="w-4.5 h-4.5" />
              </span>
              <div className="min-w-0">
                <Drawer.Title className="text-[15.5px] font-semibold tracking-tight text-[var(--txt-1)] truncate">
                  {header.title}
                </Drawer.Title>
                <Drawer.Description className="text-[11.5px] text-[var(--txt-2)] truncate">
                  {header.desc}
                </Drawer.Description>
              </div>
            </div>

            <Drawer.Close
              aria-label="Close details"
              className="w-8 h-8 rounded-full glass-well flex items-center justify-center text-[var(--txt-2)] hover:text-[var(--txt-1)] cursor-pointer shrink-0 transition-colors"
            >
              <X className="w-4 h-4" />
            </Drawer.Close>
          </div>

          {/* Scrollable Body */}
          <div className="overflow-y-auto px-4 md:px-6 pt-4 pb-[max(2rem,env(safe-area-inset-bottom))] flex-1">
            {/* FORECAST DRAWER */}
            {isForecast && (
              <ForecastDrawerContent day={target.day} index={target.index} />
            )}

            {/* SOLAR DRAWER */}
            {target === 'solar' && (
              <div className="flex flex-col gap-3.5">
                <div className="glass-well rounded-2xl p-4 flex items-center justify-between gap-3">
                  <div>
                    <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--txt-3)]">
                      Live Combined PV Output
                    </div>
                    <div className="text-[28px] font-bold tracking-tight text-[var(--solar)] tabular leading-tight mt-0.5">
                      <SpringNumber value={s?.pv_w} format={fmtW} />
                    </div>
                    <div className="text-[11.5px] mono text-[var(--txt-2)] mt-0.5">
                      Today: {fmtKwh(td?.pv_kwh)} · Peak {fmtW(td?.peak_pv_w ?? 0)}
                    </div>
                  </div>
                  <div className="text-right">
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold mono bg-[rgba(255,179,64,0.16)] text-[var(--solar)] border border-[rgba(255,179,64,0.34)]">
                      <Gauge className="w-3.5 h-3.5" />
                      {arrayEff}% Eff
                    </span>
                    <div className="text-[10.5px] mono text-[var(--txt-3)] mt-1">
                      of {prefs.kwp} kWp array
                    </div>
                  </div>
                </div>

                {/* MPPT1 vs MPPT2 Comparison Bars */}
                <div className="glass-well rounded-2xl p-3.5 flex flex-col gap-3">
                  <div className="flex items-center justify-between">
                    <span className="text-[11.5px] font-semibold text-[var(--txt-2)]">
                      MPPT1 vs MPPT2 String Breakdown
                    </span>
                    <span className="text-[10.5px] mono text-[var(--txt-3)]">
                      {s && s.pv_w > 10 ? `${pv1Pct}% / ${pv2Pct}% split` : 'Standby'}
                    </span>
                  </div>

                  {[
                    {
                      name: 'MPPT String 1',
                      w: s?.pv1_w ?? 0,
                      v: s?.pv1_v ?? 0,
                      a: s?.pv1_a ?? 0,
                      share: pv1Pct,
                      maxW: Math.max(3000, prefs.kwp * 550),
                    },
                    {
                      name: 'MPPT String 2',
                      w: s?.pv2_w ?? 0,
                      v: s?.pv2_v ?? 0,
                      a: s?.pv2_a ?? 0,
                      share: pv2Pct,
                      maxW: Math.max(3000, prefs.kwp * 550),
                    },
                  ].map((mppt) => (
                    <div key={mppt.name} className="flex flex-col gap-1.5">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-[12px] font-semibold text-[var(--txt-1)]">{mppt.name}</span>
                        <div className="flex items-center gap-2 mono text-[11.5px]">
                          <span className="text-[var(--txt-3)]">
                            {mppt.v.toFixed(1)}V · {mppt.a.toFixed(1)}A
                          </span>
                          <span className="font-bold text-[var(--solar)]">{fmtW(mppt.w)}</span>
                        </div>
                      </div>
                      <div className="h-2.5 rounded-full bg-[var(--sep)] overflow-hidden">
                        <motion.div
                          className="h-full rounded-full bg-gradient-to-r from-[var(--solar)] to-[#fde047]"
                          initial={{ width: 0 }}
                          animate={{ width: `${Math.min(100, Math.max(mppt.w > 0 ? 4 : 0, (mppt.w / mppt.maxW) * 100))}%` }}
                          transition={{ duration: 0.5 }}
                        />
                      </div>
                    </div>
                  ))}
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                  <MetricTile
                    label="PV Charging Power"
                    value={fmtW(s?.pv_chg_w)}
                    sub="Direct DC to battery"
                    accent="var(--battery)"
                  />
                  <MetricTile
                    label="PV Charge Current"
                    value={s ? `${s.pv_chg_a.toFixed(1)} A` : '—'}
                    sub="MPPT DC output"
                    accent="var(--solar)"
                  />
                  <MetricTile
                    label="MPPT Heatsink"
                    value={s ? `${s.t_pv}°C` : '—'}
                    sub={s && s.t_pv >= 55 ? 'Warm' : 'Nominal'}
                    accent={s && s.t_pv >= 60 ? 'var(--danger)' : s && s.t_pv >= 48 ? 'var(--solar)' : 'var(--battery)'}
                  />
                </div>
              </div>
            )}

            {/* BATTERY DRAWER */}
            {target === 'battery' && (
              <div className="flex flex-col gap-3.5">
                <div className="glass-well rounded-2xl p-4 flex items-center gap-4">
                  <LiquidBatteryTank
                    soc={soc}
                    watts={s?.bat_w ?? 0}
                    reserveSoc={reserveSoc}
                    cutoffSoc={cutoffSoc}
                    width={106}
                    height={162}
                  />
                  <div className="min-w-0 flex-1 flex flex-col gap-1.5">
                    <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--txt-3)]">
                      Live Pack Flow
                    </div>
                    <div className="text-[26px] font-bold tracking-tight tabular leading-none">
                      <SpringNumber value={s?.bat_w} format={fmtSignedW} />
                    </div>
                    <div className="text-[12.5px] mono text-[var(--txt-2)]">
                      {s ? `${s.bat_v.toFixed(2)} V · ${s.bat_a > 0 ? '+' : ''}${s.bat_a.toFixed(1)} A` : '—'}
                    </div>

                    <div className="grid grid-cols-2 gap-2 mt-1.5 pt-2 border-t border-[var(--sep)] text-[11px] mono">
                      <div>
                        <span className="text-[var(--txt-3)] block text-[9.5px] uppercase">Stored</span>
                        <span className="font-semibold text-[var(--battery)]">
                          {((soc / 100) * batteryKwh).toFixed(2)} kWh
                        </span>
                      </div>
                      <div>
                        <span className="text-[var(--txt-3)] block text-[9.5px] uppercase">Usable</span>
                        <span className="font-semibold text-[var(--txt-1)]">
                          {Math.max(0, ((soc - cutoffSoc) / 100) * batteryKwh).toFixed(2)} kWh
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Capacity breakdown */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <MetricTile
                    label="Pack Capacity"
                    value={`${batteryKwh.toFixed(1)} kWh`}
                    sub="LiFePO4 48V"
                  />
                  <MetricTile
                    label="Above Reserve"
                    value={`${Math.max(0, ((soc - reserveSoc) / 100) * batteryKwh).toFixed(2)} kWh`}
                    sub={`> ${reserveSoc}% SOC`}
                    accent="var(--battery)"
                  />
                  <MetricTile
                    label="Today Cycled"
                    value={`+${(td?.bat_charge_kwh ?? 0).toFixed(1)} / −${(td?.bat_discharge_kwh ?? 0).toFixed(1)}`}
                    sub={td?.min_soc !== null && td?.min_soc !== undefined ? `${td.min_soc}–${td.max_soc}% range` : 'kWh'}
                  />
                  <MetricTile
                    label="DC-DC Temp"
                    value={s ? `${s.t_dc}°C` : '—'}
                    sub="Converter stage"
                    accent={s && s.t_dc >= 58 ? 'var(--danger)' : s && s.t_dc >= 48 ? 'var(--solar)' : 'var(--battery)'}
                  />
                </div>

                {/* Thresholds from inverter config */}
                <div className="glass-well rounded-2xl p-3.5">
                  <div className="text-[11px] font-semibold text-[var(--txt-2)] mb-2.5">
                    Battery Protection &amp; Charge Thresholds
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11.5px] mono">
                    {[
                      {
                        label: 'Cutoff SOC',
                        val: `${readConfigVal(cfg, ['cutoff_soc', 'bat_cutoff_soc']) ?? cutoffSoc}%`,
                      },
                      {
                        label: 'Cutoff Volt',
                        val: readConfigVal(cfg, ['cutoff_v', 'bat_cutoff_v', 'low_dc_cut_v'])
                          ? `${readConfigVal(cfg, ['cutoff_v', 'bat_cutoff_v', 'low_dc_cut_v'])} V`
                          : '44.0 V',
                      },
                      {
                        label: 'Float Volt',
                        val: readConfigVal(cfg, ['float_v', 'bat_float_v'])
                          ? `${readConfigVal(cfg, ['float_v', 'bat_float_v'])} V`
                          : '54.0 V',
                      },
                      {
                        label: 'Bulk / Absorb',
                        val: readConfigVal(cfg, ['bulk_v', 'bat_bulk_v', 'absorb_v'])
                          ? `${readConfigVal(cfg, ['bulk_v', 'bat_bulk_v', 'absorb_v'])} V`
                          : '56.0 V',
                      },
                    ].map((item) => (
                      <div key={item.label} className="rounded-xl bg-white/[0.03] border border-[var(--sep)] px-2.5 py-2">
                        <div className="text-[9.5px] uppercase text-[var(--txt-3)]">{item.label}</div>
                        <div className="font-semibold text-[var(--txt-1)] mt-0.5">{item.val}</div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* GRID DRAWER */}
            {target === 'grid' && (
              <div className="flex flex-col gap-3.5">
                <div className="glass-well rounded-2xl p-4 flex items-center justify-between gap-3">
                  <div>
                    <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--txt-3)]">
                      Live Grid Draw
                    </div>
                    <div
                      className={`text-[28px] font-bold tracking-tight tabular leading-tight mt-0.5 ${
                        gridOutage ? 'text-[var(--danger)]' : 'text-[var(--grid)]'
                      }`}
                    >
                      <SpringNumber value={gridOutage ? 0 : s?.grid_w} format={fmtW} />
                    </div>
                    <div className="text-[11.5px] mono text-[var(--txt-2)] mt-0.5">
                      {s ? `${s.grid_v.toFixed(1)} V · ${s.grid_hz.toFixed(2)} Hz · ${s.grid_a.toFixed(1)} A` : '—'}
                    </div>
                  </div>
                  <div className="flex flex-col items-end gap-1.5">
                    <span
                      className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold uppercase tracking-wider"
                      style={{ background: gridStatus.bg, color: gridStatus.color }}
                    >
                      {gridOutage ? (
                        <ShieldAlert className="w-3.5 h-3.5" />
                      ) : (
                        <CheckCircle2 className="w-3.5 h-3.5" />
                      )}
                      {gridStatus.label}
                    </span>
                    {prefs.touEnabled && (
                      <span
                        className="text-[10px] mono px-2 py-0.5 rounded-full border"
                        style={{
                          color: inPeak ? 'var(--solar)' : 'var(--txt-3)',
                          borderColor: inPeak ? 'rgba(255,179,64,0.4)' : 'var(--sep)',
                          background: inPeak ? 'rgba(255,179,64,0.12)' : 'transparent',
                        }}
                      >
                        {inPeak ? 'PEAK' : 'Off-Peak'} · {prefs.currency} {getEffectiveRate(nowHr, prefs)}/kWh
                      </span>
                    )}
                  </div>
                </div>

                {snap?.grid_outage?.active && snap.grid_outage.since && (
                  <div className="rounded-2xl p-3 border border-[rgba(255,69,58,0.45)] bg-[rgba(255,69,58,0.12)] flex items-center gap-2.5 text-[12px] text-[var(--danger)]">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    <span>
                      Utility outage active — grid offline {fmtAge(Math.max(0, Math.round(Date.now() / 1000 - snap.grid_outage.since)))}.
                    </span>
                  </div>
                )}

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <MetricTile
                    label="Line Voltage"
                    value={s ? `${s.grid_v.toFixed(1)} V` : '—'}
                    sub="Nominal 230V"
                    accent={gridOutage ? 'var(--danger)' : 'var(--txt-1)'}
                  />
                  <MetricTile
                    label="Frequency"
                    value={s ? `${s.grid_hz.toFixed(2)} Hz` : '—'}
                    sub="Nominal 50.0Hz"
                  />
                  <MetricTile
                    label="Today Imported"
                    value={fmtKwh(td?.grid_kwh)}
                    sub={`${td?.grid_pct ?? 0}% of load`}
                    accent="var(--grid)"
                  />
                  <MetricTile
                    label="Estimated Bill"
                    value={fmtMoney(td?.grid_kwh ?? 0, prefs)}
                    sub={`@ ${prefs.currency} ${prefs.rate}/kWh`}
                    accent="var(--solar)"
                  />
                </div>
              </div>
            )}

            {/* HOME LOAD DRAWER */}
            {target === 'home' && (
              <div className="flex flex-col gap-3.5">
                <div className="glass-well rounded-2xl p-4 flex items-center justify-between gap-3">
                  <div>
                    <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--txt-3)]">
                      Live Active Power
                    </div>
                    <div className="text-[28px] font-bold tracking-tight text-[var(--load)] tabular leading-tight mt-0.5">
                      <SpringNumber value={s?.load_w} format={fmtW} />
                    </div>
                    <div className="text-[11.5px] mono text-[var(--txt-2)] mt-0.5">
                      Apparent: {s ? `${Math.round(s.load_va)} VA` : '—'} · Output {s ? `${s.out_v.toFixed(1)}V / ${s.out_hz.toFixed(2)}Hz` : '—'}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-[10px] uppercase tracking-wider text-[var(--txt-3)] mono">Power Factor</div>
                    <div className="text-[20px] font-bold mono text-[var(--txt-1)]">
                      {pf !== null ? pf.toFixed(2) : '—'}
                    </div>
                    <div className="text-[10.5px] mono text-[var(--txt-3)]">
                      {pf !== null ? (pf >= 0.88 ? 'Resistive / Clean' : 'Inductive load') : 'Idle'}
                    </div>
                  </div>
                </div>

                {/* Inverter Load % Bar */}
                <div className="glass-well rounded-2xl p-3.5">
                  <div className="flex items-center justify-between text-[11.5px] mb-2">
                    <span className="font-semibold text-[var(--txt-2)] flex items-center gap-1.5">
                      <Activity className="w-3.5 h-3.5 text-[var(--load)]" />
                      Inverter Load Capacity
                    </span>
                    <span className="mono font-bold text-[var(--load)]">{s?.load_pct ?? 0}%</span>
                  </div>
                  <div className="h-2.5 rounded-full bg-[var(--sep)] overflow-hidden">
                    <motion.div
                      className="h-full rounded-full"
                      style={{
                        background:
                          (s?.load_pct ?? 0) >= 85
                            ? 'var(--danger)'
                            : (s?.load_pct ?? 0) >= 65
                              ? 'var(--solar)'
                              : 'var(--load)',
                      }}
                      initial={{ width: 0 }}
                      animate={{ width: `${Math.min(100, s?.load_pct ?? 0)}%` }}
                      transition={{ duration: 0.5 }}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <MetricTile
                    label="Today Consumed"
                    value={fmtKwh(td?.load_kwh)}
                    sub={`Avg ${fmtKwh(td?.avg_load_kwh ?? 0)}/hr`}
                    accent="var(--load)"
                  />
                  <MetricTile
                    label="Today Peak"
                    value={fmtW(td?.peak_load_w ?? 0)}
                    sub="Highest surge"
                  />
                  <MetricTile
                    label="Output Current"
                    value={s ? `${s.out_a.toFixed(1)} A` : '—'}
                    sub={s ? `${s.out_v.toFixed(1)} V AC` : '—'}
                  />
                  <MetricTile
                    label="Self-Powered"
                    value={`${td?.self_powered_pct ?? 0}%`}
                    sub={`${td?.direct_solar_pct ?? 0}% PV · ${td?.battery_pct ?? 0}% Bat`}
                    accent="var(--battery)"
                  />
                </div>
              </div>
            )}

            {/* INVERTER CORE DRAWER */}
            {target === 'inverter' && (
              <div className="flex flex-col gap-3.5">
                <div className="glass-well rounded-2xl p-4 flex items-center justify-between gap-3 flex-wrap">
                  <div>
                    <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--txt-3)]">
                      Operating Mode
                    </div>
                    <div className="text-[20px] font-bold tracking-tight text-[var(--txt-1)] mt-0.5">
                      {s?.mode_label || 'Waiting for telemetry…'}
                    </div>
                    <div className="text-[11px] mono text-[var(--txt-2)] mt-0.5">
                      {snap?.inverter?.model_label || 'Hybrid Inverter'} · Uptime {fmtUptime(snap?.uptime_s)}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {s && s.fault > 0 ? (
                      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold bg-[rgba(255,69,58,0.2)] text-[var(--danger)] border border-[rgba(255,69,58,0.4)]">
                        <ShieldAlert className="w-3.5 h-3.5" />
                        Fault #{s.fault}
                      </span>
                    ) : s && s.warning > 0 ? (
                      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold bg-[rgba(255,179,64,0.2)] text-[var(--solar)] border border-[rgba(255,179,64,0.4)]">
                        <AlertTriangle className="w-3.5 h-3.5" />
                        Warn #{s.warning}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold bg-[rgba(48,209,88,0.16)] text-[var(--battery)] border border-[rgba(48,209,88,0.34)]">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Healthy · 0 Faults
                      </span>
                    )}
                  </div>
                </div>

                {/* 3 Thermal Sensors */}
                <div className="glass-well rounded-2xl p-3.5">
                  <div className="flex items-center justify-between mb-2.5">
                    <span className="text-[11.5px] font-semibold text-[var(--txt-2)] inline-flex items-center gap-1.5">
                      <Thermometer className="w-3.5 h-3.5 text-[var(--solar)]" />
                      Internal Thermal Telemetry
                    </span>
                    <span className="text-[10.5px] mono text-[var(--txt-3)]">
                      {s ? `RTT ${s.rtt_ms} ms` : '—'}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-2.5">
                    {[
                      { label: 'Inverter IGBT', temp: s?.t_inv },
                      { label: 'DC-DC Stage', temp: s?.t_dc },
                      { label: 'PV MPPT', temp: s?.t_pv },
                    ].map((th) => {
                      const t = th.temp ?? 0;
                      const color =
                        t >= 62 ? 'var(--danger)' : t >= 48 ? 'var(--solar)' : 'var(--battery)';
                      return (
                        <div key={th.label} className="rounded-xl bg-white/[0.03] border border-[var(--sep)] p-2.5">
                          <div className="text-[9.5px] uppercase text-[var(--txt-3)] truncate">{th.label}</div>
                          <div className="text-[18px] font-bold mono mt-0.5" style={{ color }}>
                            {th.temp !== undefined ? `${th.temp}°C` : '—'}
                          </div>
                          <div className="h-1.5 rounded-full bg-[var(--sep)] mt-2 overflow-hidden">
                            <div
                              className="h-full rounded-full transition-all duration-500"
                              style={{ width: `${Math.min(100, Math.max(8, (t / 80) * 100))}%`, background: color }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Priorities & Identity */}
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  <MetricTile
                    label="Output Priority"
                    value={String(readConfigVal(cfg, ['output_priority', 'out_priority', 'output_source_priority']) ?? 'SBU')}
                    sub="Load source order"
                  />
                  <MetricTile
                    label="Charger Priority"
                    value={String(readConfigVal(cfg, ['charger_priority', 'chg_priority', 'charger_source_priority']) ?? 'OSO / Solar')}
                    sub="Battery charge order"
                  />
                  <MetricTile
                    label="Inverter Load"
                    value={s ? `${s.load_pct}%` : '—'}
                    sub={s ? `${fmtW(s.inv_w)} inv stage` : '—'}
                    accent="var(--load)"
                  />
                </div>

                <div className="flex items-center justify-between text-[11px] mono text-[var(--txt-3)] pt-1 px-1">
                  <span className="inline-flex items-center gap-1">
                    <Flame className="w-3 h-3 opacity-70" />
                    Serial: {snap?.inverter?.serial || '—'}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Clock className="w-3 h-3 opacity-70" />
                    Poll: {snap?.poll_interval ?? 2}s
                  </span>
                </div>
              </div>
            )}
          </div>
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
  );
}
