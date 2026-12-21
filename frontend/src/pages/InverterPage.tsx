import { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Activity,
  AlertTriangle,
  BatteryCharging,
  ChevronDown,
  Lock,
  ShieldAlert,
  ShieldCheck,
  Sun,
} from 'lucide-react';
import { AcOscilloscope } from '../components/AcOscilloscope';
import { BatteryHealthPanel } from '../components/BatteryHealthPanel';
import { GlassCard } from '../components/GlassCard';
import { MpptDiagnosticsPanel } from '../components/MpptDiagnosticsPanel';
import { RadialGauge, type RadialGaugeThreshold } from '../components/RadialGauge';
import { FlowNumber, SpringNumber } from '../components/SpringNumber';
import { DEFAULT_BATTERY_KWH } from '../config';
import type { LiveSnapshot, UserPrefs } from '../types';
import { cn, fmtSignedW, fmtW } from '../utils';

interface Props {
  snap: LiveSnapshot | null;
  apiFetch: <T>(path: string) => Promise<T>;
  prefs: UserPrefs;
}

type InverterSubTab = 'live' | 'battery' | 'mppt';

const LOAD_THRESHOLDS: RadialGaugeThreshold[] = [
  { upTo: 60, color: 'var(--load)' },
  { upTo: 82, color: 'var(--solar)' },
  { upTo: 100, color: 'var(--danger)' },
];

const THERMAL_THRESHOLDS: RadialGaugeThreshold[] = [
  { upTo: 41.99, color: 'var(--load)' },
  { upTo: 58, color: 'var(--solar)' },
  { upTo: 120, color: 'var(--danger)' },
];

function toNum(v: string | number | undefined): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const parsed = Number(v);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function getThermalMeta(temp: number | null | undefined): { label: string; color: string } {
  if (temp === null || temp === undefined || !Number.isFinite(temp)) {
    return { label: '—', color: 'var(--txt-3)' };
  }
  if (temp < 42) return { label: 'Cool', color: 'var(--load)' };
  if (temp <= 58) return { label: 'Warm', color: 'var(--solar)' };
  return { label: 'Hot', color: 'var(--danger)' };
}

function getGridQuality(
  gridV: number | undefined,
  outageFlag: boolean
): { label: string; detail: string; color: string; isAlert: boolean } {
  if (gridV === undefined) {
    return { label: 'Awaiting Sample', detail: 'No telemetry', color: 'var(--txt-3)', isAlert: false };
  }
  if (outageFlag || gridV < 80) {
    return { label: 'Grid Outage', detail: '< 80 V · Islanded', color: 'var(--danger)', isAlert: true };
  }
  if (gridV < 195) {
    return { label: 'Under-Voltage', detail: '< 195 V', color: 'var(--solar)', isAlert: true };
  }
  if (gridV > 250) {
    return { label: 'Over-Voltage', detail: '> 250 V', color: 'var(--danger)', isAlert: true };
  }
  return { label: 'Nominal Sync', detail: '195–250 V Window', color: 'var(--battery)', isAlert: false };
}

function getPowerFactorMeta(
  loadW: number | undefined,
  loadVa: number | undefined
): { pf: number | null; label: string; color: string } {
  if (loadW === undefined || loadVa === undefined || loadVa <= 15) {
    return { pf: null, label: 'Idle', color: 'var(--txt-3)' };
  }
  const pf = Math.max(0, Math.min(1, loadW / loadVa));
  if (pf >= 0.9) return { pf, label: 'Optimal', color: 'var(--battery)' };
  if (pf >= 0.75) return { pf, label: 'Moderate', color: 'var(--solar)' };
  return { pf, label: 'Reactive', color: 'var(--discharge)' };
}

function getModeAccent(modeLabel: string | undefined, connected: boolean): string {
  if (!connected || !modeLabel) return 'var(--txt-3)';
  const m = modeLabel.toLowerCase();
  if (m.includes('fault') || m.includes('error')) return 'var(--danger)';
  if (m.includes('battery') || m.includes('invert')) return 'var(--battery)';
  if (m.includes('line') || m.includes('grid') || m.includes('bypass')) return 'var(--grid)';
  if (m.includes('solar') || m.includes('pv') || m.includes('hybrid')) return 'var(--solar)';
  return 'var(--load)';
}

function RegisterBlock({
  kicker,
  title,
  accent,
  rows,
}: {
  kicker: string;
  title: string;
  accent: string;
  rows: [string, string, string?][];
}) {
  return (
    <div className="rounded-xl border border-[var(--sep)] bg-[var(--surface-0)]/60 p-4 min-w-0">
      <div className="flex items-baseline justify-between gap-2 pb-2.5 mb-1 border-b border-[var(--sep)]">
        <div className="min-w-0">
          <div className="kicker" style={{ color: accent }}>
            {kicker}
          </div>
          <div className="text-[13.5px] font-semibold text-[var(--txt-1)] mt-0.5 truncate">
            {title}
          </div>
        </div>
      </div>
      <div className="divide-y divide-[var(--sep)]">
        {rows.map(([k, v, col]) => (
          <div
            key={k}
            className="py-2 flex items-baseline justify-between gap-3 text-[11.5px] md:text-[12px] min-w-0"
          >
            <span className="text-[var(--txt-2)] leading-snug min-w-0">{k}</span>
            <span
              className="font-medium mono text-right leading-snug min-w-0 break-words [overflow-wrap:anywhere] max-w-[62%]"
              style={{ color: col || 'var(--txt-1)' }}
            >
              {v}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function InverterPage({ snap, apiFetch, prefs }: Props) {
  const [subTab, setSubTab] = useState<InverterSubTab>('live');
  const [registersOpen, setRegistersOpen] = useState(false);

  const s = snap?.sample ?? null;
  const inv = snap?.inverter;
  const cfg = inv?.config ?? {};

  const connected = Boolean(snap?.connected);
  const okFault = !s?.fault && !s?.warning;
  const isOutage = Boolean(snap?.grid_outage?.active || (s && s.grid_v < 80));

  // Hardware Identity
  const modeAccent = getModeAccent(s?.mode_label, connected);
  const modelHeading =
    inv?.model_label ||
    (inv?.model_code !== undefined
      ? `Hybrid Inverter · 0x${inv.model_code.toString(16).toUpperCase()}`
      : 'Hybrid Solar Inverter');
  const faultHex = s ? `0x${(s.fault || 0).toString(16).toUpperCase().padStart(4, '0')}` : '0x0000';
  const warnHex = s ? `0x${(s.warning || 0).toString(16).toUpperCase().padStart(4, '0')}` : '0x0000';

  // Grid quality & sync deltas
  const gridQuality = getGridQuality(s?.grid_v, Boolean(snap?.grid_outage?.active));
  const vDelta = s && !isOutage ? s.out_v - s.grid_v : null;
  const hzDelta = s && !isOutage ? s.out_hz - s.grid_hz : null;

  // Load & Power Factor
  const loadPct = s ? Math.max(0, Math.min(100, s.load_pct)) : null;
  const pfMeta = getPowerFactorMeta(s?.load_w, s?.load_va);

  // 3-Stage Thermal Telemetry
  const peakTemp = s ? Math.max(s.t_inv, s.t_dc, s.t_pv) : null;
  const peakThermal = getThermalMeta(peakTemp);
  const thermalStages = [
    { id: 'inv', title: 'Inverter Core', short: 'CORE IGBT', value: s?.t_inv ?? null, reg: 't_inv' },
    { id: 'dc', title: 'DC-DC Stage', short: 'DC-DC BUS', value: s?.t_dc ?? null, reg: 't_dc' },
    { id: 'pv', title: 'MPPT Heatsink', short: 'MPPT SINK', value: s?.t_pv ?? null, reg: 't_pv' },
  ];

  // Dual MPPT Comparator & Shading Detector
  const pv1W = s?.pv1_w ?? 0;
  const pv2W = s?.pv2_w ?? 0;
  const stringsSumW = pv1W + pv2W;
  const totalPvW = s ? Math.max(s.pv_w, stringsSumW) : 0;
  const pv1Share = stringsSumW > 0 ? (pv1W / stringsSumW) * 100 : 50;
  const pv2Share = stringsSumW > 0 ? (pv2W / stringsSumW) * 100 : 50;

  let shadingStatus: { kind: 'idle' | 'balanced' | 'shading'; label: string; detail: string; color: string } = {
    kind: 'idle',
    label: s ? 'Low Irradiance' : 'Standby',
    detail: 'String balance diagnostics activate above 300 W',
    color: 'var(--txt-3)',
  };

  if (s && totalPvW > 300 && stringsSumW > 0) {
    const stronger = Math.max(pv1W, pv2W);
    const weaker = Math.min(pv1W, pv2W);
    const lagFrac = stronger > 0 ? (stronger - weaker) / stronger : 0;
    const lagPct = Math.round(lagFrac * 100);
    if (lagFrac > 0.3) {
      const laggingName = pv1W < pv2W ? 'MPPT 1' : 'MPPT 2';
      shadingStatus = {
        kind: 'shading',
        label: `${laggingName} Lagging −${lagPct}%`,
        detail: `Possible shading or string mismatch (${Math.round(pv1Share)}% / ${Math.round(pv2Share)}%)`,
        color: 'var(--solar)',
      };
    } else {
      shadingStatus = {
        kind: 'balanced',
        label: `Balanced · ${Math.round(pv1Share)}/${Math.round(pv2Share)}%`,
        detail: 'Both PV strings tracking symmetrically',
        color: 'var(--battery)',
      };
    }
  }

  // Battery Protection Envelope math
  const underV = toNum(cfg.under_voltage_v);
  const cutoffV = toNum(cfg.cutoff_voltage_v);
  const floatV = toNum(cfg.float_voltage_v);
  const bulkV = toNum(cfg.bulk_voltage_v);
  const cutoffSoc = toNum(cfg.cutoff_soc);
  const backToGridSoc = toNum(cfg.back_to_grid_soc);
  const returnSoc = toNum(cfg.return_soc);
  const maxChargeSoc = toNum(cfg.max_charge_soc);
  const maxChargeA = toNum(cfg.max_charge_a);
  const maxAcChargeA = toNum(cfg.max_ac_charge_a);

  const scaleUnder = underV ?? 44.0;
  const scaleFloat = floatV ?? 54.0;
  const scaleBulk = bulkV ?? 56.4;
  const domainMin = Math.min(scaleUnder, scaleFloat) - 1.8;
  const domainMax = Math.max(scaleBulk, scaleFloat) + 1.8;
  const domainSpan = Math.max(1, domainMax - domainMin);
  const toTrackPct = (v: number) => Math.max(0, Math.min(100, ((v - domainMin) / domainSpan) * 100));

  const underPos = toTrackPct(scaleUnder);
  const floatPos = toTrackPct(scaleFloat);
  const bulkPos = toTrackPct(scaleBulk);
  const cutoffEstV =
    cutoffSoc !== null
      ? scaleUnder + ((scaleFloat - scaleUnder) * Math.max(6, Math.min(45, cutoffSoc))) / 100
      : scaleUnder + (scaleFloat - scaleUnder) * 0.2;
  const cutoffPos = toTrackPct(cutoffEstV);
  const liveBatPos = s ? toTrackPct(s.bat_v) : null;

  const batStatusColor = !s
    ? 'var(--txt-3)'
    : s.bat_v <= scaleUnder + 0.6 || s.bat_soc <= (cutoffSoc ?? 15) + 3
      ? 'var(--danger)'
      : s.bat_v >= scaleFloat - 0.3
        ? 'var(--load)'
        : 'var(--battery)';

  return (
    <div className="flex flex-col gap-4 min-w-0">
      {/* SUB-TAB SWITCHER: Live Telemetry | Battery Health | MPPT Strings */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div
          role="tablist"
          aria-label="Inverter diagnostics views"
          data-no-page-swipe="true"
          className="glass-pill rounded-full p-1 inline-flex items-center gap-0.5 max-w-full overflow-x-auto no-scrollbar"
        >
          {(
            [
              { id: 'live', label: 'Live Telemetry', icon: Activity, accent: 'var(--load)' },
              { id: 'battery', label: 'Battery Health', icon: BatteryCharging, accent: 'var(--battery)' },
              { id: 'mppt', label: 'MPPT Strings', icon: Sun, accent: 'var(--solar)' },
            ] as const
          ).map((t) => {
            const active = subTab === t.id;
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setSubTab(t.id)}
                className={`relative z-10 px-3.5 py-1.5 rounded-full text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap ${
                  active ? 'text-[var(--txt-1)]' : 'text-[var(--txt-2)] hover:text-[var(--txt-1)]'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="inv-subtab-pill"
                    transition={{ type: 'spring', stiffness: 450, damping: 32 }}
                    className="glass-capsule absolute inset-0 rounded-full -z-10"
                  />
                )}
                <Icon
                  className="w-3.5 h-3.5 shrink-0"
                  style={{ color: active ? t.accent : undefined }}
                />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>

        <span className="hidden sm:inline-flex items-center gap-1.5 mono text-[10.5px] text-[var(--txt-3)]">
          <Lock className="w-3 h-3 text-[var(--battery)]" />
          Read-only diagnostics · {inv?.serial || 'Protocol 3'}
        </span>
      </div>

      {subTab === 'battery' && (
        <BatteryHealthPanel
          apiFetch={apiFetch}
          nominalKwh={snap?.system?.battery_kwh ?? DEFAULT_BATTERY_KWH}
        />
      )}

      {subTab === 'mppt' && (
        <MpptDiagnosticsPanel
          apiFetch={apiFetch}
          kwp={prefs.kwp}
          rate={prefs.rate}
          currency={prefs.currency}
        />
      )}

      {subTab === 'live' && (
        <>
      {/* 1. TOP HAIRLINE-DIVIDED HARDWARE IDENTITY STRIP */}
      <GlassCard className="min-w-0 overflow-hidden">
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-12 divide-y sm:divide-y-0 sm:divide-x divide-[var(--sep)]">
          {/* Operating Mode & Model Identity */}
          <div className="xl:col-span-4 p-4 md:p-5 min-w-0 flex flex-col justify-between gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="kicker">OPERATING MODE</span>
              <span className="mono text-[10.5px] text-[var(--txt-3)]">
                {s ? `MODE ${s.mode}` : 'OFFLINE'}
              </span>
            </div>
            <div className="flex items-center gap-2.5 min-w-0">
              <span
                className={cn(
                  'w-2 h-2 rounded-full shrink-0',
                  connected && 'animate-live-dot'
                )}
                style={{ backgroundColor: modeAccent }}
              />
              <h1 className="font-display text-[22px] md:text-[24px] font-bold text-[var(--txt-1)] leading-none truncate">
                {s ? s.mode_label : connected ? 'Polling' : 'Disconnected'}
              </h1>
            </div>
            <div className="mono text-[11px] text-[var(--txt-2)] truncate">
              {modelHeading}
              {inv?.serial ? ` · SN ${inv.serial}` : ''}
            </div>
          </div>

          {/* Fault & Warning Status */}
          <div className="xl:col-span-3 p-4 md:p-5 min-w-0 flex flex-col justify-between gap-2 border-t sm:border-t-0 border-[var(--sep)]">
            <div className="flex items-center justify-between gap-2">
              <span className="kicker">FAULT DIAGNOSTICS</span>
              {okFault ? (
                <ShieldCheck className="w-3.5 h-3.5 text-[var(--battery)] shrink-0" />
              ) : (
                <ShieldAlert className="w-3.5 h-3.5 text-[var(--danger)] animate-warn-dot shrink-0" />
              )}
            </div>
            <div className="flex items-center gap-2 min-w-0">
              <span
                className={cn('w-2 h-2 rounded-full shrink-0', !okFault && 'animate-warn-dot')}
                style={{ backgroundColor: okFault ? 'var(--battery)' : 'var(--danger)' }}
              />
              <span
                className="font-display text-[20px] md:text-[22px] font-bold leading-none truncate"
                style={{ color: okFault ? 'var(--txt-1)' : 'var(--danger)' }}
              >
                {s ? (okFault ? 'Nominal' : `Fault ${faultHex}`) : '—'}
              </span>
            </div>
            <div className="mono text-[11px] text-[var(--txt-3)] truncate">
              {s ? `CODE ${faultHex} · WARN ${warnHex}` : 'Awaiting register frame'}
            </div>
          </div>

          {/* Output & Charger Priorities */}
          <div className="xl:col-span-3 p-4 md:p-5 min-w-0 flex flex-col justify-between gap-1.5 border-t xl:border-t-0 border-[var(--sep)]">
            <span className="kicker">DISPATCH PRIORITIES</span>
            <div className="space-y-1 mt-0.5">
              <div className="flex items-baseline justify-between gap-2 text-[12px]">
                <span className="text-[var(--txt-3)] shrink-0">Output</span>
                <span className="mono font-semibold text-[var(--txt-1)] truncate">
                  {String(cfg.output_priority ?? '—')}
                </span>
              </div>
              <div className="flex items-baseline justify-between gap-2 text-[12px]">
                <span className="text-[var(--txt-3)] shrink-0">Charger</span>
                <span className="mono font-semibold text-[var(--txt-1)] truncate">
                  {String(cfg.charge_priority ?? '—')}
                </span>
              </div>
            </div>
          </div>

          {/* Access Mode & Hardware Metadata */}
          <div className="xl:col-span-2 p-4 md:p-5 min-w-0 flex flex-col justify-between gap-2 border-t xl:border-t-0 border-[var(--sep)]">
            <span className="kicker">BUS SECURITY</span>
            <div className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--txt-1)]">
              <Lock className="w-3.5 h-3.5 text-[var(--battery)] shrink-0" />
              <span className="truncate">Strictly Read-Only</span>
            </div>
            <div className="mono text-[10.5px] text-[var(--txt-3)] truncate">
              {inv?.layout_code !== undefined ? `P3 · L${inv.layout_code}` : 'Protocol 3'}
              {s ? ` · ${Math.round(s.rtt_ms)} ms` : ''}
            </div>
          </div>
        </div>
      </GlassCard>

      {/* 2. FULL-WIDTH AC BUS OSCILLOSCOPE INSTRUMENT */}
      <GlassCard data-no-page-swipe="true" className="min-w-0 overflow-hidden">
        <div className="px-4 md:px-5 pt-4 md:pt-5 pb-3.5 flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <div className="kicker">AC BUS OSCILLOSCOPE</div>
            <h2 className="font-display text-[17px] md:text-[19px] font-bold text-[var(--txt-1)] mt-1 leading-tight truncate">
              Inverter Output vs. Utility Grid Waveform
            </h2>
          </div>

          <div className="flex items-center gap-2 mono text-[11px] shrink-0">
            <span
              className={cn('w-2 h-2 rounded-full shrink-0', gridQuality.isAlert && 'animate-warn-dot')}
              style={{ backgroundColor: gridQuality.color }}
            />
            <span className="font-semibold" style={{ color: gridQuality.color }}>
              {gridQuality.label}
            </span>
            <span className="hidden sm:inline text-[var(--txt-3)]">· {gridQuality.detail}</span>
          </div>
        </div>

        <div className="px-4 md:px-5 pb-4">
          <div
            data-no-page-swipe="true"
            className="rounded-xl border border-[var(--sep)] bg-[var(--surface-0)]/70 p-2 md:p-3 overflow-hidden"
          >
            <AcOscilloscope
              gridV={s?.grid_v}
              gridHz={s?.grid_hz}
              outV={s?.out_v}
              outHz={s?.out_hz}
              outage={isOutage}
              height={208}
            />
          </div>
        </div>

        {/* Hairline-Divided OUT vs GRID Quality Readout Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-[var(--sep)] border-t border-[var(--sep)]">
          {/* OUT Bus */}
          <div className="px-4 md:px-5 py-3.5 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <span className="kicker inline-flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: 'var(--load)' }} />
                AC OUT BUS
              </span>
              <span className="mono text-[11px] font-semibold" style={{ color: 'var(--load)' }}>
                {s ? `${s.out_hz.toFixed(2)} Hz` : '—'}
              </span>
            </div>
            <div className="mt-1.5 flex items-baseline justify-between gap-2">
              <div className="font-display text-[24px] font-bold text-[var(--txt-1)] leading-none tabular">
                {s ? <FlowNumber value={s.out_v} decimals={1} suffix=" V" /> : '—'}
              </div>
              <div className="mono text-[11.5px] text-[var(--txt-2)]">
                {s ? `${s.out_a.toFixed(1)} A` : '—'}
              </div>
            </div>
          </div>

          {/* GRID Bus */}
          <div className="px-4 md:px-5 py-3.5 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <span className="kicker inline-flex items-center gap-1.5">
                <span
                  className="w-1.5 h-1.5 rounded-full"
                  style={{ backgroundColor: isOutage ? 'var(--danger)' : 'var(--grid)' }}
                />
                UTILITY GRID
              </span>
              <span
                className="mono text-[11px] font-semibold"
                style={{ color: isOutage ? 'var(--danger)' : 'var(--grid)' }}
              >
                {s ? (isOutage ? '0.00 Hz' : `${s.grid_hz.toFixed(2)} Hz`) : '—'}
              </span>
            </div>
            <div className="mt-1.5 flex items-baseline justify-between gap-2">
              <div
                className="font-display text-[24px] font-bold leading-none tabular"
                style={{ color: isOutage ? 'var(--danger)' : 'var(--txt-1)' }}
              >
                {s ? <FlowNumber value={s.grid_v} decimals={1} suffix=" V" /> : '—'}
              </div>
              <div className="mono text-[11.5px] text-[var(--txt-2)] truncate">
                {s ? `${fmtW(s.grid_w)} · ${s.grid_a.toFixed(1)} A` : '—'}
              </div>
            </div>
          </div>

          {/* SYNC Delta */}
          <div className="px-4 md:px-5 py-3.5 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <span className="kicker">PHASE / BUS SYNC</span>
              <span className="mono text-[11px] font-semibold" style={{ color: gridQuality.color }}>
                {isOutage ? 'ISLANDED' : s ? 'LOCKED' : '—'}
              </span>
            </div>
            <div className="mt-1.5 flex items-baseline justify-between gap-2">
              <div className="font-display text-[24px] font-bold text-[var(--txt-1)] leading-none tabular">
                {isOutage
                  ? 'Off-Grid'
                  : vDelta !== null
                    ? `${vDelta >= 0 ? '+' : ''}${vDelta.toFixed(1)} V`
                    : '—'}
              </div>
              <div className="mono text-[11.5px] text-[var(--txt-2)]">
                {isOutage
                  ? s
                    ? `Inv ${fmtW(s.inv_w)}`
                    : '—'
                  : hzDelta !== null
                    ? `Δ ${hzDelta >= 0 ? '+' : ''}${hzDelta.toFixed(2)} Hz`
                    : '—'}
              </div>
            </div>
          </div>
        </div>
      </GlassCard>

      {/* 3. ASYMMETRIC 12-COL ROW: LOAD & PF (5) + 3-STAGE THERMAL TELEMETRY (7) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 min-w-0">
        {/* Load Capacity & Power Factor */}
        <GlassCard
          data-no-page-swipe="true"
          className="lg:col-span-5 flex flex-col justify-between min-w-0 overflow-hidden"
        >
          <div className="px-4 md:px-5 pt-4 md:pt-5 flex items-end justify-between gap-2">
            <div className="min-w-0">
              <div className="kicker">OUTPUT CAPACITY · INVERTER LOAD</div>
              <h2 className="font-display text-[17px] font-bold text-[var(--txt-1)] mt-1 leading-tight truncate">
                Load &amp; Power Factor
              </h2>
            </div>
            <span className="mono text-[11.5px] font-semibold shrink-0" style={{ color: pfMeta.color }}>
              PF {pfMeta.pf !== null ? pfMeta.pf.toFixed(2) : '—'}
            </span>
          </div>

          <div className="flex justify-center py-4 px-4">
            <RadialGauge
              value={loadPct}
              min={0}
              max={100}
              size={188}
              strokeWidth={11}
              thresholds={LOAD_THRESHOLDS}
              showTicks
              tickCount={25}
              minLabel="0%"
              maxLabel="100%"
              displayValue={
                <div className="flex flex-col items-center">
                  <div className="font-display text-[30px] font-bold tracking-tight text-[var(--txt-1)] leading-none tabular">
                    {s ? <FlowNumber value={s.load_pct} suffix="%" /> : '—'}
                  </div>
                  <div className="text-[12.5px] font-semibold mono text-[var(--load)] mt-1">
                    {s ? <SpringNumber value={s.load_w} format={fmtW} /> : '—'}
                  </div>
                </div>
              }
              label="Active Output"
              sublabel={s ? `${Math.round(s.load_va)} VA Apparent` : undefined}
            />
          </div>

          {/* Hairline-Divided Active / Apparent / PF Footer */}
          <div className="grid grid-cols-3 divide-x divide-[var(--sep)] border-t border-[var(--sep)]">
            <div className="px-3 py-3 text-center min-w-0">
              <div className="kicker">ACTIVE</div>
              <div className="mt-1 font-display text-[15px] font-bold text-[var(--txt-1)] truncate tabular">
                {s ? <SpringNumber value={s.load_w} format={fmtW} /> : '—'}
              </div>
            </div>
            <div className="px-3 py-3 text-center min-w-0">
              <div className="kicker">APPARENT</div>
              <div className="mt-1 font-display text-[15px] font-bold text-[var(--txt-1)] truncate tabular">
                {s ? `${Math.round(s.load_va)} VA` : '—'}
              </div>
            </div>
            <div className="px-3 py-3 text-center min-w-0">
              <div className="kicker">FACTOR</div>
              <div
                className="mt-1 font-display text-[15px] font-bold truncate tabular"
                style={{ color: pfMeta.color }}
              >
                {pfMeta.pf !== null ? pfMeta.pf.toFixed(2) : pfMeta.label}
              </div>
            </div>
          </div>
        </GlassCard>

        {/* 3-Stage Thermal Telemetry */}
        <GlassCard
          data-no-page-swipe="true"
          className="lg:col-span-7 flex flex-col justify-between min-w-0 overflow-hidden"
        >
          <div className="px-4 md:px-5 pt-4 md:pt-5 pb-3.5 flex flex-wrap items-end justify-between gap-2">
            <div className="min-w-0">
              <div className="kicker">THERMAL TELEMETRY · 3 PROBES</div>
              <h2 className="font-display text-[17px] font-bold text-[var(--txt-1)] mt-1 leading-tight truncate">
                Stage Heatsink Array
              </h2>
            </div>
            <div className="inline-flex items-center gap-2 mono text-[11.5px] shrink-0">
              <span
                className="w-2 h-2 rounded-full"
                style={{ backgroundColor: peakThermal.color }}
              />
              <span className="font-semibold" style={{ color: peakThermal.color }}>
                Peak {peakTemp !== null ? `${peakTemp}°C` : '—'}
              </span>
              <span className="text-[var(--txt-3)]">· {peakThermal.label}</span>
            </div>
          </div>

          {/* Matte Instrument Bay for 3 Radial Gauges */}
          <div className="px-4 md:px-5 pb-4 flex-1 flex items-center">
            <div className="w-full rounded-xl border border-[var(--sep)] bg-[var(--surface-0)]/60 grid grid-cols-3 divide-x divide-[var(--sep)]">
              {thermalStages.map((stage) => {
                const meta = getThermalMeta(stage.value);
                return (
                  <div
                    key={stage.id}
                    className="flex flex-col items-center justify-center py-4 px-1.5 sm:px-3 min-w-0"
                  >
                    <span className="kicker mb-2 text-center truncate max-w-full">
                      {stage.short}
                    </span>
                    <RadialGauge
                      value={stage.value}
                      min={0}
                      max={85}
                      size={104}
                      strokeWidth={8}
                      unit="°C"
                      decimals={0}
                      thresholds={THERMAL_THRESHOLDS}
                      showTicks
                      tickCount={17}
                      label={stage.reg}
                      sublabel={meta.label}
                    />
                    <div className="mt-2 text-[11.5px] text-[var(--txt-2)] text-center truncate max-w-full hidden sm:block">
                      {stage.title}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Hairline Thermal Envelope Legend */}
          <div className="px-4 md:px-5 py-3 border-t border-[var(--sep)] flex flex-wrap items-center justify-between gap-2 text-[11px] mono text-[var(--txt-2)]">
            <div className="flex flex-wrap items-center gap-3.5">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: 'var(--load)' }} />
                &lt;42°C Cool
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: 'var(--solar)' }} />
                42–58°C Warm
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: 'var(--danger)' }} />
                &gt;58°C Hot
              </span>
            </div>
            <span className="kicker">MAX ENVELOPE 85°C</span>
          </div>
        </GlassCard>
      </div>

      {/* 4. ASYMMETRIC 12-COL ROW: DUAL MPPT COMPARATOR (6) + BATTERY PROTECTION ENVELOPE (6) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 min-w-0">
        {/* Dual MPPT String Comparator */}
        <GlassCard className="lg:col-span-6 flex flex-col justify-between min-w-0 overflow-hidden">
          <div className="px-4 md:px-5 pt-4 md:pt-5 pb-3.5 flex flex-wrap items-end justify-between gap-2">
            <div className="min-w-0">
              <div className="kicker">DUAL MPPT ARRAYS</div>
              <h2 className="font-display text-[17px] font-bold text-[var(--txt-1)] mt-1 leading-tight truncate">
                String Comparator
              </h2>
            </div>
            <div className="inline-flex items-center gap-1.5 mono text-[11px] shrink-0">
              {shadingStatus.kind === 'shading' ? (
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" style={{ color: shadingStatus.color }} />
              ) : (
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ backgroundColor: shadingStatus.color }}
                />
              )}
              <span className="font-semibold" style={{ color: shadingStatus.color }}>
                {shadingStatus.label}
              </span>
            </div>
          </div>

          {/* Hairline-Divided MPPT 1 & MPPT 2 Numeric Blocks */}
          <div className="grid grid-cols-2 divide-x divide-[var(--sep)] border-y border-[var(--sep)]">
            {[
              {
                kicker: 'MPPT 01',
                accent: 'var(--solar)',
                w: s?.pv1_w,
                v: s?.pv1_v,
                a: s?.pv1_a,
                share: stringsSumW > 0 ? pv1Share : 0,
              },
              {
                kicker: 'MPPT 02',
                accent: 'var(--battery)',
                w: s?.pv2_w,
                v: s?.pv2_v,
                a: s?.pv2_a,
                share: stringsSumW > 0 ? pv2Share : 0,
              },
            ].map((str) => (
              <div key={str.kicker} className="px-4 md:px-5 py-4 min-w-0">
                <div className="flex items-center justify-between gap-2">
                  <span className="kicker inline-flex items-center gap-1.5">
                    <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: str.accent }} />
                    {str.kicker}
                  </span>
                  <span className="mono text-[11px] font-semibold" style={{ color: str.accent }}>
                    {Math.round(str.share)}%
                  </span>
                </div>
                <div className="font-display text-[26px] md:text-[30px] font-bold text-[var(--txt-1)] mt-2 leading-none tabular truncate">
                  {str.w !== undefined ? <SpringNumber value={str.w} format={fmtW} /> : '—'}
                </div>
                <div className="mono text-[11.5px] text-[var(--txt-2)] mt-1.5 truncate">
                  {str.v !== undefined && str.a !== undefined
                    ? `${str.v.toFixed(1)} V · ${str.a.toFixed(1)} A`
                    : '—'}
                </div>
              </div>
            ))}
          </div>

          {/* Razor-Thin 4px Split Proportion Bar */}
          <div className="px-4 md:px-5 py-4">
            <div className="flex items-baseline justify-between gap-2 mb-2 mono text-[11px]">
              <span className="text-[var(--txt-2)] truncate">{shadingStatus.detail}</span>
              <span className="font-semibold text-[var(--txt-1)] shrink-0">
                Total {s ? <SpringNumber value={totalPvW} format={fmtW} /> : '—'}
              </span>
            </div>
            <div className="h-1 w-full rounded-full bg-[var(--sep)] overflow-hidden flex gap-[2px]">
              <motion.div
                className="h-full rounded-l-full"
                initial={false}
                animate={{ width: `${stringsSumW > 0 ? pv1Share : 50}%` }}
                transition={{ type: 'spring', stiffness: 110, damping: 22 }}
                style={{ backgroundColor: stringsSumW > 0 ? 'var(--solar)' : 'var(--sep)' }}
              />
              <motion.div
                className="h-full rounded-r-full"
                initial={false}
                animate={{ width: `${stringsSumW > 0 ? pv2Share : 50}%` }}
                transition={{ type: 'spring', stiffness: 110, damping: 22 }}
                style={{ backgroundColor: stringsSumW > 0 ? 'var(--battery)' : 'var(--sep)' }}
              />
            </div>
          </div>

          {/* Hairline PV Charging & Today Register Footer */}
          <div className="grid grid-cols-2 divide-x divide-[var(--sep)] border-t border-[var(--sep)]">
            <div className="px-4 md:px-5 py-3 min-w-0">
              <div className="kicker">PV CHARGING</div>
              <div className="mono text-[12.5px] font-semibold text-[var(--solar)] mt-0.5 truncate">
                {s ? `${fmtW(s.pv_chg_w)} · ${s.pv_chg_a.toFixed(1)} A` : '—'}
              </div>
            </div>
            <div className="px-4 md:px-5 py-3 min-w-0">
              <div className="kicker">TODAY PV REG</div>
              <div className="mono text-[12.5px] font-semibold text-[var(--txt-1)] mt-0.5 truncate">
                {s ? <FlowNumber value={s.day_kwh} decimals={2} suffix=" kWh" /> : '—'}
              </div>
            </div>
          </div>
        </GlassCard>

        {/* Battery Protection Envelope */}
        <GlassCard className="lg:col-span-6 flex flex-col justify-between min-w-0 overflow-hidden">
          <div className="px-4 md:px-5 pt-4 md:pt-5 pb-3.5 flex flex-wrap items-end justify-between gap-2">
            <div className="min-w-0">
              <div className="kicker">
                DC BUS PROTECTION{cfg.battery_type ? ` · ${String(cfg.battery_type)}` : ''}
              </div>
              <h2 className="font-display text-[17px] font-bold text-[var(--txt-1)] mt-1 leading-tight truncate">
                Battery Envelope
              </h2>
            </div>
            <div className="inline-flex items-center gap-2 mono text-[11.5px] shrink-0">
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{ backgroundColor: batStatusColor }}
              />
              <span className="font-semibold" style={{ color: batStatusColor }}>
                {s ? `${s.bat_v.toFixed(1)} V · ${s.bat_soc}% SOC` : 'No Sample'}
              </span>
            </div>
          </div>

          {/* Precision Linear Voltage Range Bar */}
          <div className="px-4 md:px-5 py-3 border-t border-[var(--sep)] flex-1 flex flex-col justify-center">
            <div className="relative h-7 mb-1">
              {s && liveBatPos !== null && (
                <motion.div
                  className="absolute top-0 -translate-x-1/2 flex flex-col items-center z-10"
                  initial={false}
                  animate={{ left: `${Math.max(10, Math.min(90, liveBatPos))}%` }}
                  transition={{ type: 'spring', stiffness: 100, damping: 22 }}
                >
                  <span
                    className="px-2 py-0.5 rounded-md text-[10.5px] font-semibold mono whitespace-nowrap border"
                    style={{
                      color: batStatusColor,
                      backgroundColor: 'var(--surface-0)',
                      borderColor: `color-mix(in srgb, ${batStatusColor} 45%, transparent)`,
                    }}
                  >
                    {s.bat_v.toFixed(1)} V · {s.bat_soc}%
                  </span>
                </motion.div>
              )}
            </div>

            <div className="relative h-2.5 rounded-full overflow-visible my-1">
              <div className="absolute inset-0 rounded-full overflow-hidden flex border border-[var(--sep)]">
                <div
                  style={{
                    width: `${underPos}%`,
                    background: 'color-mix(in srgb, var(--danger) 48%, transparent)',
                  }}
                />
                <div
                  style={{
                    width: `${Math.max(0, cutoffPos - underPos)}%`,
                    background: 'color-mix(in srgb, var(--solar) 42%, transparent)',
                  }}
                />
                <div
                  style={{
                    width: `${Math.max(0, floatPos - cutoffPos)}%`,
                    background: 'color-mix(in srgb, var(--battery) 42%, transparent)',
                  }}
                />
                <div
                  style={{
                    width: `${Math.max(0, bulkPos - floatPos)}%`,
                    background: 'color-mix(in srgb, var(--load) 46%, transparent)',
                  }}
                />
                <div
                  className="flex-1"
                  style={{
                    background: 'color-mix(in srgb, var(--discharge) 34%, transparent)',
                  }}
                />
              </div>

              {[
                { key: 'under', pos: underPos, color: 'var(--danger)' },
                { key: 'cutoff', pos: cutoffPos, color: 'var(--solar)' },
                { key: 'float', pos: floatPos, color: 'var(--battery)' },
                { key: 'bulk', pos: bulkPos, color: 'var(--load)' },
              ].map((pin) => (
                <span
                  key={pin.key}
                  className="pointer-events-none absolute top-[-4px] bottom-[-4px] w-[1.5px] -translate-x-1/2"
                  style={{ left: `${pin.pos}%`, backgroundColor: pin.color }}
                />
              ))}

              {liveBatPos !== null && (
                <motion.div
                  className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3.5 h-3.5 rounded-full border-2 z-20"
                  initial={false}
                  animate={{ left: `${liveBatPos}%` }}
                  transition={{ type: 'spring', stiffness: 100, damping: 22 }}
                  style={{
                    backgroundColor: batStatusColor,
                    borderColor: 'var(--canvas-1)',
                  }}
                />
              )}
            </div>

            {/* 4-Column Threshold Strip */}
            <div className="mt-5 grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-[var(--sep)] border border-[var(--sep)] rounded-xl overflow-hidden bg-[var(--surface-0)]/55">
              <div className="px-3 py-2.5 min-w-0">
                <div className="kicker inline-flex items-center gap-1.5">
                  <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: 'var(--danger)' }} />
                  CUTOFF V
                </div>
                <div className="mt-1 mono text-[13px] font-semibold text-[var(--txt-1)]">
                  {cutoffV !== null ? `${cutoffV} V` : underV !== null ? `${underV} V` : '—'}
                </div>
                {underV !== null && cutoffV !== null && (
                  <div className="mono text-[10px] text-[var(--txt-3)]">Warn {underV} V</div>
                )}
              </div>

              <div className="px-3 py-2.5 min-w-0">
                <div className="kicker inline-flex items-center gap-1.5">
                  <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: 'var(--solar)' }} />
                  GRID / CUT
                </div>
                <div className="mt-1 mono text-[13px] font-semibold text-[var(--txt-1)]">
                  {backToGridSoc !== null || cutoffSoc !== null
                    ? `${backToGridSoc ?? '—'}% / ${cutoffSoc ?? '—'}%`
                    : '—'}
                </div>
                {returnSoc !== null && (
                  <div className="mono text-[10px] text-[var(--txt-3)]">Return {returnSoc}%</div>
                )}
              </div>

              <div className="px-3 py-2.5 min-w-0">
                <div className="kicker inline-flex items-center gap-1.5">
                  <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: 'var(--battery)' }} />
                  FLOAT V
                </div>
                <div className="mt-1 mono text-[13px] font-semibold text-[var(--txt-1)]">
                  {floatV !== null ? `${floatV} V` : '—'}
                </div>
                {maxChargeSoc !== null && (
                  <div className="mono text-[10px] text-[var(--txt-3)]">Max {maxChargeSoc}%</div>
                )}
              </div>

              <div className="px-3 py-2.5 min-w-0">
                <div className="kicker inline-flex items-center gap-1.5">
                  <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: 'var(--load)' }} />
                  BULK V
                </div>
                <div className="mt-1 mono text-[13px] font-semibold text-[var(--txt-1)]">
                  {bulkV !== null ? `${bulkV} V` : '—'}
                </div>
              </div>
            </div>
          </div>

          {/* Hairline Pack Flow & Charge Limits Footer */}
          <div className="grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-[var(--sep)] border-t border-[var(--sep)]">
            <div className="px-4 py-3 min-w-0">
              <div className="kicker">PACK FLOW</div>
              <div
                className="mono text-[12.5px] font-semibold mt-0.5 truncate"
                style={{
                  color: !s
                    ? 'var(--txt-3)'
                    : s.bat_w > 20
                      ? 'var(--charge)'
                      : s.bat_w < -20
                        ? 'var(--discharge)'
                        : 'var(--txt-1)',
                }}
              >
                {s ? `${fmtSignedW(s.bat_w)} · ${s.bat_a > 0 ? '+' : ''}${s.bat_a.toFixed(1)} A` : '—'}
              </div>
            </div>
            <div className="px-4 py-3 min-w-0">
              <div className="kicker">MAX / AC CHG</div>
              <div className="mono text-[12.5px] font-semibold text-[var(--txt-1)] mt-0.5 truncate">
                {maxChargeA !== null || maxAcChargeA !== null
                  ? `${maxChargeA ?? '—'} A / ${maxAcChargeA ?? '—'} A`
                  : '—'}
              </div>
            </div>
            <div className="px-4 py-3 min-w-0">
              <div className="kicker">CHEMISTRY</div>
              <div className="mono text-[12.5px] font-semibold text-[var(--battery)] mt-0.5 truncate">
                {String(cfg.battery_type ?? '—')}
              </div>
            </div>
          </div>
        </GlassCard>
      </div>

      {/* 5. COLLAPSIBLE RAW MODBUS REGISTER INSPECTOR */}
      <GlassCard className="p-4 md:p-5 min-w-0" specular={false}>
        <button
          type="button"
          onClick={() => setRegistersOpen((v) => !v)}
          aria-expanded={registersOpen}
          className="w-full flex items-center justify-between gap-3 text-left cursor-pointer group"
        >
          <div className="min-w-0">
            <div className="kicker">MODBUS PROTOCOL 3 · REGS 201–650</div>
            <div className="font-display text-[16px] font-bold text-[var(--txt-1)] mt-0.5 truncate">
              Raw Register Inspector
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <span className="hidden sm:inline mono text-[11px] text-[var(--txt-2)] group-hover:text-[var(--txt-1)] transition-colors">
              {registersOpen ? 'Collapse Table' : 'Inspect Registers'}
            </span>
            <motion.span
              animate={{ rotate: registersOpen ? 180 : 0 }}
              transition={{ duration: 0.22 }}
              className="w-8 h-8 rounded-lg border border-[var(--sep)] bg-[var(--surface-0)]/70 grid place-items-center text-[var(--txt-2)] group-hover:text-[var(--txt-1)]"
            >
              <ChevronDown className="w-4 h-4" />
            </motion.span>
          </div>
        </button>

        <AnimatePresence initial={false}>
          {registersOpen && (
            <motion.div
              key="raw-registers"
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.26, ease: [0.22, 1, 0.36, 1] }}
              className="overflow-hidden"
            >
              <div className="mt-4 pt-4 border-t border-[var(--sep)] grid grid-cols-1 md:grid-cols-2 gap-3.5">
                <RegisterBlock
                  kicker="REGS 302–391"
                  title="PV Arrays (Dual MPPT)"
                  accent="var(--solar)"
                  rows={[
                    ['PV1 Voltage / Current', s ? `${s.pv1_v.toFixed(1)} V · ${s.pv1_a.toFixed(1)} A` : '—'],
                    ['PV1 Power', fmtW(s?.pv1_w)],
                    ['PV2 Voltage / Current', s ? `${s.pv2_v.toFixed(1)} V · ${s.pv2_a.toFixed(1)} A` : '—'],
                    ['PV2 Power', fmtW(s?.pv2_w)],
                    ['Total PV Power', fmtW(s?.pv_w)],
                    ['PV Charging Power / Current', s ? `${fmtW(s.pv_chg_w)} · ${s.pv_chg_a.toFixed(1)} A` : '—'],
                    ['MPPT Heatsink Temp', s ? `${s.t_pv} °C` : '—'],
                  ]}
                />

                <RegisterBlock
                  kicker="REGS 201–350"
                  title="AC Output & Utility Grid"
                  accent="var(--load)"
                  rows={[
                    ['Operating Mode', s ? `${s.mode_label} (${s.mode})` : '—'],
                    ['AC Output Voltage / Freq', s ? `${s.out_v.toFixed(1)} V · ${s.out_hz.toFixed(2)} Hz` : '—'],
                    ['AC Output Current / Inv W', s ? `${s.out_a.toFixed(1)} A · ${fmtW(s.inv_w)}` : '—'],
                    ['Active / Apparent Load', s ? `${fmtW(s.load_w)} · ${Math.round(s.load_va)} VA (${s.load_pct}%)` : '—'],
                    ['Grid Input Voltage / Freq', s ? `${s.grid_v.toFixed(1)} V · ${s.grid_hz.toFixed(2)} Hz` : '—'],
                    ['Grid Power / Current', s ? `${fmtW(s.grid_w)} · ${s.grid_a.toFixed(1)} A` : '—'],
                    [
                      'Fault / Warning',
                      s
                        ? okFault
                          ? '0x0000 · Normal'
                          : `Fault ${s.fault} (${faultHex}) / Warn ${s.warning} (${warnHex})`
                        : '—',
                      okFault ? 'var(--battery)' : 'var(--danger)',
                    ],
                  ]}
                />

                <RegisterBlock
                  kicker="REGS 277–650"
                  title="Battery & Thresholds (Read-Only)"
                  accent="var(--battery)"
                  rows={[
                    ['Pack Voltage / Current', s ? `${s.bat_v.toFixed(1)} V · ${s.bat_a > 0 ? '+' : ''}${s.bat_a.toFixed(1)} A` : '—'],
                    ['Pack Power / SOC', s ? `${fmtSignedW(s.bat_w)} · ${s.bat_soc} %` : '—'],
                    ['Battery Type', String(cfg.battery_type ?? '—')],
                    ['Bulk / Float Voltage', cfg.bulk_voltage_v !== undefined ? `${cfg.bulk_voltage_v} V / ${cfg.float_voltage_v} V` : '—'],
                    ['Max Charge / AC Charge', cfg.max_charge_a !== undefined ? `${cfg.max_charge_a} A / ${cfg.max_ac_charge_a} A` : '—'],
                    [
                      'Back-to-Grid / Return SOC',
                      backToGridSoc !== null || returnSoc !== null
                        ? `${backToGridSoc ?? '—'}% (R647) / ${returnSoc ?? '—'}% (R648)`
                        : '—',
                    ],
                    [
                      'Low-DC Cutoff SOC / Volt',
                      cutoffSoc !== null || cutoffV !== null
                        ? `${cutoffSoc ?? '—'}% (R650) / ${cutoffV ?? '—'} V (R646)`
                        : '—',
                    ],
                    [
                      'Under-Voltage / Max SOC',
                      underV !== null || maxChargeSoc !== null
                        ? `${underV ?? '—'} V (R644) / ${maxChargeSoc ?? '—'}% (R642)`
                        : '—',
                    ],
                    ['DC-DC Stage Temp', s ? `${s.t_dc} °C` : '—'],
                  ]}
                />

                <RegisterBlock
                  kicker="PROTOCOL 3"
                  title="Inverter Identity & Priorities"
                  accent="var(--txt-3)"
                  rows={[
                    [
                      'Model / Layout Code',
                      inv?.model_code !== undefined
                        ? `0x${inv.model_code.toString(16).toUpperCase()} · Layout ${inv.layout_code}`
                        : '—',
                    ],
                    ['Inverter Serial', inv?.serial || '—'],
                    ['Output Priority', String(cfg.output_priority ?? '—')],
                    ['Charger Priority', String(cfg.charge_priority ?? '—')],
                    ['Inverter Core Temp', s ? `${s.t_inv} °C` : '—'],
                    ['Today PV Register', s ? `${s.day_kwh.toFixed(2)} kWh` : '—'],
                    ['Poll RTT Latency', s ? `${Math.round(s.rtt_ms)} ms` : '—'],
                  ]}
                />
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </GlassCard>
        </>
      )}
    </div>
  );
}
