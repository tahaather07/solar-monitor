import { motion } from 'framer-motion';
import { ArrowRightLeft, BatteryCharging, Home, RefreshCw, Sun } from 'lucide-react';
import { GlassCard } from './GlassCard';
import { DEFAULT_BATTERY_KWH } from '../config';
import type { HistorySummary } from '../types';
import { cn, fmtKwh } from '../utils';

export interface EnergySankeyBarProps {
  summary: HistorySummary;
  batteryCapacityKwh?: number;
  className?: string;
}

const SPRING_BAR = {
  type: 'spring' as const,
  stiffness: 140,
  damping: 22,
  mass: 0.7,
};

export function EnergySankeyBar({
  summary,
  batteryCapacityKwh = DEFAULT_BATTERY_KWH,
  className,
}: EnergySankeyBarProps) {
  const pvKwh = Math.max(0, summary.pv_kwh || 0);
  const loadKwh = Math.max(0, summary.load_kwh || 0);
  const gridKwh = Math.max(0, summary.grid_kwh || 0);
  const batChgKwh = Math.max(0, summary.bat_charge_kwh || 0);
  const batDisKwh = Math.max(0, summary.bat_discharge_kwh || 0);

  // Ribbon 1: Generation Allocation -> Direct to House vs Stored in Battery
  const storedFromSolarKwh = pvKwh > 0 ? Math.min(pvKwh, batChgKwh) : 0;
  const directSolarKwh = Math.max(0, pvKwh - storedFromSolarKwh);
  const genDirectPct = pvKwh > 0.001 ? Math.round((directSolarKwh / pvKwh) * 1000) / 10 : 0;
  const genStoredPct = pvKwh > 0.001 ? Math.round((100 - genDirectPct) * 10) / 10 : 0;

  // Ribbon 2: House Load Sourcing -> Direct Solar + Battery Discharge + Utility Grid
  const directLoadPct = Math.max(0, summary.direct_solar_pct || 0);
  const batteryLoadPct = Math.max(0, summary.battery_pct || 0);
  const gridLoadPct = Math.max(0, summary.grid_pct || 0);
  const loadPctSum = directLoadPct + batteryLoadPct + gridLoadPct;
  const normDirectPct = loadKwh > 0.001 && loadPctSum > 0 ? (directLoadPct / loadPctSum) * 100 : 0;
  const normBatteryPct = loadKwh > 0.001 && loadPctSum > 0 ? (batteryLoadPct / loadPctSum) * 100 : 0;
  const normGridPct = loadKwh > 0.001 && loadPctSum > 0 ? (gridLoadPct / loadPctSum) * 100 : 0;

  const directLoadKwh = loadKwh > 0.001 ? Math.max(0, loadKwh * (directLoadPct / 100)) : 0;
  const batLoadKwh = loadKwh > 0.001 ? Math.min(batDisKwh, loadKwh * (batteryLoadPct / 100)) : 0;

  // Battery Pack Analytics (nominal pack capacity)
  const cycleEq = batteryCapacityKwh > 0 ? batDisKwh / batteryCapacityKwh : 0;
  const netBatKwh = batChgKwh - batDisKwh;

  return (
    <GlassCard className={cn('p-4 md:p-5 min-w-0', className)}>
      <div className="flex items-center justify-between gap-2 mb-4">
        <div className="flex items-center gap-2 min-w-0">
          <span
            className="w-6 h-6 rounded-lg grid place-items-center shrink-0"
            style={{ background: 'rgba(100, 210, 255, 0.14)', color: 'var(--load)' }}
          >
            <ArrowRightLeft className="w-3.5 h-3.5" />
          </span>
          <h3 className="text-[13px] font-semibold text-[var(--txt-1)] truncate">
            Energy Flow Breakdown
          </h3>
        </div>
        <span className="text-[11px] mono text-[var(--txt-3)] shrink-0">
          {summary.self_powered_pct}% self-sufficient
        </span>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 md:gap-5">
        {/* Ribbon 1: Generation Allocation */}
        <div className="glass-well rounded-2xl p-3.5 flex flex-col justify-between gap-2.5">
          <div className="flex items-baseline justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <Sun className="w-3.5 h-3.5 text-[var(--solar)] shrink-0" />
              <span className="text-[11.5px] font-semibold text-[var(--txt-2)] truncate">
                Generation Allocation
              </span>
            </div>
            <span className="text-[12.5px] mono font-semibold text-[var(--solar)] shrink-0">
              {fmtKwh(pvKwh)}
            </span>
          </div>

          <div className="relative h-3.5 w-full rounded-full overflow-hidden bg-[var(--sep)] border border-[var(--sep)] flex gap-[2px] p-[2px]">
            {pvKwh > 0.001 ? (
              <>
                {genDirectPct > 0 && (
                  <motion.div
                    initial={{ width: 0 }}
                    animate={{ width: `${genDirectPct}%` }}
                    transition={SPRING_BAR}
                    className="h-full rounded-full relative overflow-hidden"
                    style={{
                      background: 'linear-gradient(90deg, var(--solar) 0%, #ffd070 100%)',
                      boxShadow: '0 0 12px rgba(255, 179, 64, 0.35)',
                    }}
                    title={`Direct to House: ${fmtKwh(directSolarKwh)} (${genDirectPct}%)`}
                  />
                )}
                {genStoredPct > 0 && (
                  <motion.div
                    initial={{ width: 0 }}
                    animate={{ width: `${genStoredPct}%` }}
                    transition={SPRING_BAR}
                    className="h-full rounded-full relative overflow-hidden"
                    style={{
                      background: 'linear-gradient(90deg, var(--charge) 0%, var(--battery) 100%)',
                      boxShadow: '0 0 12px rgba(52, 211, 153, 0.32)',
                    }}
                    title={`Stored in Battery: ${fmtKwh(batChgKwh)} (${genStoredPct}%)`}
                  />
                )}
              </>
            ) : (
              <div className="h-full w-full rounded-full bg-white/[0.04]" />
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] mono">
            <div className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-[var(--solar)] shrink-0" />
              <span className="text-[var(--txt-2)]">Direct to House</span>
              <span className="font-semibold text-[var(--txt-1)]">{fmtKwh(directSolarKwh)}</span>
              <span className="text-[var(--txt-3)]">({genDirectPct}%)</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-[var(--charge)] shrink-0" />
              <span className="text-[var(--txt-2)]">Stored</span>
              <span className="font-semibold text-[var(--txt-1)]">{fmtKwh(batChgKwh)}</span>
              <span className="text-[var(--txt-3)]">({genStoredPct}%)</span>
            </div>
          </div>
        </div>

        {/* Ribbon 2: House Load Sourcing */}
        <div className="glass-well rounded-2xl p-3.5 flex flex-col justify-between gap-2.5">
          <div className="flex items-baseline justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <Home className="w-3.5 h-3.5 text-[var(--load)] shrink-0" />
              <span className="text-[11.5px] font-semibold text-[var(--txt-2)] truncate">
                House Load Sourcing
              </span>
            </div>
            <span className="text-[12.5px] mono font-semibold text-[var(--load)] shrink-0">
              {fmtKwh(loadKwh)}
            </span>
          </div>

          <div className="relative h-3.5 w-full rounded-full overflow-hidden bg-[var(--sep)] border border-[var(--sep)] flex gap-[2px] p-[2px]">
            {loadKwh > 0.001 ? (
              <>
                {normDirectPct > 0 && (
                  <motion.div
                    initial={{ width: 0 }}
                    animate={{ width: `${normDirectPct}%` }}
                    transition={SPRING_BAR}
                    className="h-full rounded-full"
                    style={{
                      background: 'linear-gradient(90deg, var(--solar) 0%, #ffc766 100%)',
                      boxShadow: '0 0 12px rgba(255, 179, 64, 0.32)',
                    }}
                    title={`Direct Solar: ${directLoadPct}%`}
                  />
                )}
                {normBatteryPct > 0 && (
                  <motion.div
                    initial={{ width: 0 }}
                    animate={{ width: `${normBatteryPct}%` }}
                    transition={SPRING_BAR}
                    className="h-full rounded-full"
                    style={{
                      background: 'linear-gradient(90deg, var(--battery) 0%, var(--charge) 100%)',
                      boxShadow: '0 0 12px rgba(48, 209, 88, 0.32)',
                    }}
                    title={`Battery Discharge: ${batteryLoadPct}%`}
                  />
                )}
                {normGridPct > 0 && (
                  <motion.div
                    initial={{ width: 0 }}
                    animate={{ width: `${normGridPct}%` }}
                    transition={SPRING_BAR}
                    className="h-full rounded-full"
                    style={{
                      background: 'linear-gradient(90deg, var(--grid) 0%, #818cf8 100%)',
                      boxShadow: '0 0 12px rgba(165, 180, 252, 0.32)',
                    }}
                    title={`Utility Grid: ${gridLoadPct}%`}
                  />
                )}
              </>
            ) : (
              <div className="h-full w-full rounded-full bg-white/[0.04]" />
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] mono">
            <div className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-[var(--solar)] shrink-0" />
              <span className="text-[var(--txt-2)]">Solar</span>
              <span className="font-semibold text-[var(--txt-1)]">{directLoadPct}%</span>
              <span className="text-[var(--txt-3)] hidden sm:inline">({fmtKwh(directLoadKwh)})</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-[var(--battery)] shrink-0" />
              <span className="text-[var(--txt-2)]">Battery</span>
              <span className="font-semibold text-[var(--txt-1)]">{batteryLoadPct}%</span>
              <span className="text-[var(--txt-3)] hidden sm:inline">({fmtKwh(batLoadKwh)})</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-[var(--grid)] shrink-0" />
              <span className="text-[var(--txt-2)]">Grid</span>
              <span className="font-semibold text-[var(--txt-1)]">{gridLoadPct}%</span>
              <span className="text-[var(--txt-3)] hidden sm:inline">({fmtKwh(gridKwh)})</span>
            </div>
          </div>
        </div>
      </div>

      {/* Battery Pack Cycle Equivalent & Net Balance Strip */}
      <div className="mt-3.5 pt-3 border-t border-[var(--sep)] grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl glass-well">
          <div className="flex items-center gap-2 min-w-0">
            <RefreshCw className="w-3.5 h-3.5 text-[var(--battery)] shrink-0" />
            <div className="min-w-0">
              <div className="text-[11px] font-semibold text-[var(--txt-2)] truncate">
                Battery Cycle Equivalent
              </div>
              <div className="text-[10px] mono text-[var(--txt-3)]">
                Based on {batteryCapacityKwh} kWh pack
              </div>
            </div>
          </div>
          <div className="text-right shrink-0">
            <div className="text-[13.5px] mono font-semibold text-[var(--txt-1)]">
              {cycleEq.toFixed(2)} <span className="text-[11px] font-medium text-[var(--txt-3)]">cyc</span>
            </div>
            {summary.min_soc !== null && summary.max_soc !== null && (
              <div className="text-[10px] mono text-[var(--txt-3)]">
                SOC {Math.round(summary.min_soc)}%–{Math.round(summary.max_soc)}%
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl glass-well">
          <div className="flex items-center gap-2 min-w-0">
            <BatteryCharging className="w-3.5 h-3.5 text-[var(--charge)] shrink-0" />
            <div className="min-w-0">
              <div className="text-[11px] font-semibold text-[var(--txt-2)] truncate">
                Battery Net Balance
              </div>
              <div className="text-[10px] mono text-[var(--txt-3)]">
                <span className="text-[var(--charge)]">+{fmtKwh(batChgKwh)}</span>
                {' / '}
                <span className="text-[var(--discharge)]">−{fmtKwh(batDisKwh)}</span>
              </div>
            </div>
          </div>
          <div className="text-right shrink-0">
            <span
              className={cn(
                'text-[13.5px] mono font-semibold',
                netBatKwh >= 0 ? 'text-[var(--battery)]' : 'text-[var(--discharge)]'
              )}
            >
              {netBatKwh >= 0 ? '+' : '−'}
              {fmtKwh(Math.abs(netBatKwh))}
            </span>
          </div>
        </div>
      </div>
    </GlassCard>
  );
}
