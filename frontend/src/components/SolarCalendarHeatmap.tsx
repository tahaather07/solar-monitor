import { useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import { ArrowUpRight, CalendarDays, Flame, Sun, Trophy } from 'lucide-react';
import { GlassCard } from './GlassCard';
import type { HistoryBucket } from '../types';
import { cn, fmtKwh, fmtW } from '../utils';

export interface SolarCalendarHeatmapProps {
  mode: 'month' | 'year';
  buckets: HistoryBucket[];
  anchorDate?: Date;
  subtitle?: string;
  onDrillDown: (target: number) => void;
  className?: string;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

function parseTargetNumber(label: string, mode: 'month' | 'year', fallbackIdx: number): number {
  const trimmed = (label || '').trim();
  if (mode === 'year') {
    const moIdx = MONTH_NAMES.findIndex((m) => trimmed.toLowerCase().startsWith(m.toLowerCase()));
    if (moIdx >= 0) return moIdx + 1;
  }
  const parsed = parseInt(trimmed, 10);
  if (Number.isFinite(parsed) && parsed > 0) return parsed;
  return fallbackIdx + 1;
}

function getBucketSelfPct(b: HistoryBucket): number {
  if (!b.load || b.load <= 0.001) return b.pv > 0 ? 100 : 0;
  const gridShare = Math.min(100, (b.grid / b.load) * 100);
  return Math.round(Math.max(0, 100 - gridShare));
}

function tileStyle(intensity: number, isBest: boolean): React.CSSProperties {
  if (intensity <= 0.001) {
    return {
      background: 'var(--glass-strong)',
      borderColor: 'var(--sep)',
    };
  }
  // Smooth perceptual amber ramp (visible on both Dark OLED and Light Glass)
  const eased = Math.pow(Math.min(1, Math.max(0, intensity)), 0.78);
  const bgAlpha = 0.12 + eased * 0.48;
  const borderAlpha = 0.24 + eased * 0.56;
  const glowAlpha = eased * 0.34;
  const glowBlur = Math.round(6 + eased * 14);

  return {
    background: `linear-gradient(145deg, rgba(255, 195, 76, ${bgAlpha.toFixed(3)}) 0%, rgba(245, 145, 22, ${(bgAlpha * 0.82).toFixed(3)}) 100%)`,
    borderColor: isBest
      ? 'var(--solar)'
      : `rgba(255, 179, 64, ${borderAlpha.toFixed(3)})`,
    boxShadow: isBest
      ? `0 0 0 1px rgba(255, 179, 64, 0.72), 0 0 ${glowBlur + 6}px rgba(255, 179, 64, ${(glowAlpha + 0.16).toFixed(3)})`
      : `0 0 ${glowBlur}px rgba(255, 179, 64, ${glowAlpha.toFixed(3)})`,
  };
}

export function SolarCalendarHeatmap({
  mode,
  buckets,
  anchorDate,
  subtitle,
  onDrillDown,
  className,
}: SolarCalendarHeatmapProps) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const { maxPv, bestIdx, activeCount, leadingBlanks, todayTarget } = useMemo(() => {
    let hi = 0;
    let best = -1;
    let active = 0;
    buckets.forEach((b, i) => {
      if (b.pv > 0.001) active += 1;
      if (b.pv > hi) {
        hi = b.pv;
        best = i;
      }
    });

    const refDate = anchorDate ?? new Date();
    const firstDayWeekday =
      mode === 'month' ? new Date(refDate.getFullYear(), refDate.getMonth(), 1).getDay() : 0;

    const now = new Date();
    let todayNum: number | null = null;
    if (mode === 'month' && refDate.getFullYear() === now.getFullYear() && refDate.getMonth() === now.getMonth()) {
      todayNum = now.getDate();
    } else if (mode === 'year' && refDate.getFullYear() === now.getFullYear()) {
      todayNum = now.getMonth() + 1;
    }

    return {
      maxPv: hi,
      bestIdx: hi > 0 ? best : -1,
      activeCount: active,
      leadingBlanks: firstDayWeekday,
      todayTarget: todayNum,
    };
  }, [anchorDate, buckets, mode]);

  const activeIdx = hoveredIdx !== null && buckets[hoveredIdx] ? hoveredIdx : bestIdx >= 0 ? bestIdx : 0;
  const inspected = buckets[activeIdx] ?? null;
  const inspectedTarget = inspected ? parseTargetNumber(inspected.label, mode, activeIdx) : 1;
  const inspectedSelfPct = inspected ? getBucketSelfPct(inspected) : 0;

  const inspectedHeading = useMemo(() => {
    if (!inspected) return '—';
    const refDate = anchorDate ?? new Date();
    if (mode === 'month') {
      const monthShort = MONTH_NAMES[refDate.getMonth()];
      return `${monthShort} ${inspectedTarget}, ${refDate.getFullYear()}`;
    }
    const labelStr = MONTH_NAMES[inspectedTarget - 1] ?? inspected.label;
    return `${labelStr} ${refDate.getFullYear()}`;
  }, [anchorDate, inspected, inspectedTarget, mode]);

  if (!buckets.length) return null;

  return (
    <GlassCard className={cn('p-4 md:p-5 min-w-0', className)}>
      {/* Header + Intensity Legend */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 mb-3.5">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span
              className="w-6 h-6 rounded-lg grid place-items-center shrink-0"
              style={{ background: 'rgba(255, 179, 64, 0.14)', color: 'var(--solar)' }}
            >
              <CalendarDays className="w-3.5 h-3.5" />
            </span>
            <h3 className="text-[13px] font-semibold text-[var(--txt-1)] truncate">
              {mode === 'month' ? 'Solar Yield Calendar' : 'Annual Solar Matrix'}
            </h3>
            {subtitle && (
              <span className="text-[11px] mono text-[var(--txt-3)] hidden sm:inline truncate">
                · {subtitle}
              </span>
            )}
          </div>
          <p className="text-[11px] text-[var(--txt-3)] mt-0.5">
            {activeCount} active {mode === 'month' ? 'days' : 'months'} · Tap any tile to drill into{' '}
            {mode === 'month' ? 'hourly telemetry' : 'daily calendar'}
          </p>
        </div>

        {/* Low -> Peak Intensity Legend */}
        <div className="flex items-center gap-1.5 shrink-0 self-start sm:self-center">
          <span className="text-[10px] mono text-[var(--txt-3)]">Low</span>
          {[0, 0.22, 0.48, 0.76, 1].map((lvl, idx) => (
            <span
              key={idx}
              className="w-3.5 h-3.5 rounded-[5px] border"
              style={tileStyle(lvl, false)}
              aria-hidden="true"
            />
          ))}
          <span className="text-[10px] mono text-[var(--solar)] font-semibold">Peak</span>
        </div>
      </div>

      {/* Heatmap Tile Grid */}
      {mode === 'month' ? (
        <div>
          <div className="grid grid-cols-7 gap-1.5 mb-1.5">
            {WEEKDAYS.map((wd) => (
              <div
                key={wd}
                className="text-center text-[10px] font-semibold uppercase tracking-wider text-[var(--txt-3)] select-none"
              >
                {wd}
              </div>
            ))}
          </div>
          <div className="grid grid-cols-7 gap-1.5 md:gap-2">
            {Array.from({ length: leadingBlanks }).map((_, i) => (
              <div key={`blank-${i}`} className="aspect-square sm:aspect-[1.15/1] rounded-xl opacity-0 pointer-events-none" />
            ))}
            {buckets.map((bucket, idx) => {
              const dayNum = parseTargetNumber(bucket.label, 'month', idx);
              const intensity = maxPv > 0 ? bucket.pv / maxPv : 0;
              const isBest = idx === bestIdx;
              const isSelected = idx === activeIdx;
              const isToday = todayTarget === dayNum;
              const hasSolar = bucket.pv > 0.001;

              return (
                <motion.button
                  key={`${bucket.label}-${idx}`}
                  type="button"
                  whileHover={{ scale: 1.05, y: -1 }}
                  whileTap={{ scale: 0.94 }}
                  transition={{ type: 'spring', stiffness: 440, damping: 28 }}
                  onMouseEnter={() => setHoveredIdx(idx)}
                  onFocus={() => setHoveredIdx(idx)}
                  onClick={() => onDrillDown(dayNum)}
                  style={tileStyle(intensity, isBest)}
                  className={cn(
                    'relative group aspect-square sm:aspect-[1.18/1] rounded-xl md:rounded-2xl border p-1.5 md:p-2 flex flex-col justify-between text-left cursor-pointer transition-all focus:outline-none',
                    isSelected && 'ring-1 ring-[var(--txt-1)]/40',
                    isToday && !isBest && 'ring-1 ring-[var(--load)]/70'
                  )}
                  aria-label={`Day ${dayNum}: ${fmtKwh(bucket.pv)} solar`}
                >
                  <div className="flex items-start justify-between gap-0.5 w-full">
                    <span
                      className={cn(
                        'text-[10.5px] md:text-[11.5px] mono font-semibold leading-none',
                        hasSolar ? 'text-[var(--txt-1)]' : 'text-[var(--txt-3)]'
                      )}
                    >
                      {dayNum}
                    </span>
                    {isBest ? (
                      <Trophy className="w-3 h-3 text-[var(--solar)] drop-shadow-sm shrink-0" />
                    ) : isToday ? (
                      <span className="w-1.5 h-1.5 rounded-full bg-[var(--load)] shrink-0 mt-0.5" />
                    ) : null}
                  </div>
                  <div className="mt-auto">
                    <div
                      className={cn(
                        'text-[9.5px] md:text-[11px] mono font-semibold leading-tight truncate',
                        hasSolar ? 'text-[var(--txt-1)]' : 'text-[var(--txt-3)] opacity-50'
                      )}
                    >
                      {hasSolar ? (bucket.pv >= 100 ? Math.round(bucket.pv) : bucket.pv.toFixed(1)) : '—'}
                    </div>
                    <div className="hidden md:block text-[8.5px] text-[var(--txt-2)] leading-none opacity-80">
                      {hasSolar ? 'kWh' : ''}
                    </div>
                  </div>
                </motion.button>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-6 gap-2 md:gap-2.5">
          {buckets.map((bucket, idx) => {
            const monthNum = parseTargetNumber(bucket.label, 'year', idx);
            const monthLabel = MONTH_NAMES[monthNum - 1] ?? bucket.label;
            const intensity = maxPv > 0 ? bucket.pv / maxPv : 0;
            const isBest = idx === bestIdx;
            const isSelected = idx === activeIdx;
            const isCurrentMonth = todayTarget === monthNum;
            const hasSolar = bucket.pv > 0.001;
            const selfPct = getBucketSelfPct(bucket);

            return (
              <motion.button
                key={`${bucket.label}-${idx}`}
                type="button"
                whileHover={{ scale: 1.03, y: -2 }}
                whileTap={{ scale: 0.96 }}
                transition={{ type: 'spring', stiffness: 420, damping: 28 }}
                onMouseEnter={() => setHoveredIdx(idx)}
                onFocus={() => setHoveredIdx(idx)}
                onClick={() => onDrillDown(monthNum)}
                style={tileStyle(intensity, isBest)}
                className={cn(
                  'relative group rounded-2xl border p-3 flex flex-col justify-between text-left cursor-pointer min-h-[86px] transition-all focus:outline-none',
                  isSelected && 'ring-1 ring-[var(--txt-1)]/40',
                  isCurrentMonth && !isBest && 'ring-1 ring-[var(--load)]/70'
                )}
                aria-label={`${monthLabel}: ${fmtKwh(bucket.pv)} solar`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[12px] font-semibold text-[var(--txt-1)]">
                    {monthLabel}
                  </span>
                  {isBest ? (
                    <span className="inline-flex items-center gap-0.5 text-[9.5px] font-semibold text-[var(--solar)]">
                      <Trophy className="w-3 h-3" />
                    </span>
                  ) : isCurrentMonth ? (
                    <span className="w-1.5 h-1.5 rounded-full bg-[var(--load)]" />
                  ) : null}
                </div>

                <div className="mt-2">
                  <div
                    className={cn(
                      'text-[14px] md:text-[15px] mono font-semibold leading-tight truncate',
                      hasSolar ? 'text-[var(--txt-1)]' : 'text-[var(--txt-3)] opacity-60'
                    )}
                  >
                    {hasSolar ? fmtKwh(bucket.pv) : '—'}
                  </div>
                  <div className="flex items-center justify-between gap-1 mt-1 text-[10px] mono text-[var(--txt-2)]">
                    <span>{hasSolar ? `${selfPct}% self` : 'No data'}</span>
                    {hasSolar && (
                      <ArrowUpRight className="w-3 h-3 opacity-60 group-hover:opacity-100 transition-opacity" />
                    )}
                  </div>
                </div>
              </motion.button>
            );
          })}
        </div>
      )}

      {/* Rich Inline Detail Bar */}
      {inspected && (
        <div className="mt-3.5 pt-3 border-t border-[var(--sep)] flex flex-col md:flex-row md:items-center md:justify-between gap-2.5">
          <div className="flex items-center gap-2 min-w-0">
            <span
              className="w-7 h-7 rounded-xl grid place-items-center shrink-0 border border-[var(--glass-border)]"
              style={{
                background: activeIdx === bestIdx ? 'rgba(255, 179, 64, 0.18)' : 'var(--glass-strong)',
                color: 'var(--solar)',
              }}
            >
              {activeIdx === bestIdx ? <Flame className="w-3.5 h-3.5" /> : <Sun className="w-3.5 h-3.5" />}
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="text-[12.5px] font-semibold text-[var(--txt-1)] truncate">
                  {inspectedHeading}
                </span>
                {activeIdx === bestIdx && (
                  <span className="px-1.5 py-0.5 rounded-full text-[9.5px] font-semibold bg-[rgba(255,179,64,0.16)] text-[var(--solar)] shrink-0">
                    Best {mode === 'month' ? 'Day' : 'Month'}
                  </span>
                )}
              </div>
              <div className="text-[10.5px] mono text-[var(--txt-3)]">
                Peak PV {fmtW(inspected.peak_pv)}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11.5px] mono">
            <div className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-[var(--solar)]" />
              <span className="text-[var(--txt-3)]">Solar</span>
              <span className="font-semibold text-[var(--txt-1)]">{fmtKwh(inspected.pv)}</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-[var(--load)]" />
              <span className="text-[var(--txt-3)]">Load</span>
              <span className="font-semibold text-[var(--txt-1)]">{fmtKwh(inspected.load)}</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-[var(--grid)]" />
              <span className="text-[var(--txt-3)]">Grid</span>
              <span className="font-semibold text-[var(--txt-1)]">{fmtKwh(inspected.grid)}</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-[var(--battery)]" />
              <span className="text-[var(--txt-3)]">Self</span>
              <span className="font-semibold text-[var(--battery)]">{inspectedSelfPct}%</span>
            </div>
            <button
              type="button"
              onClick={() => onDrillDown(inspectedTarget)}
              className="ml-auto md:ml-1 px-2.5 py-1 rounded-full glass-capsule text-[10.5px] font-semibold text-[var(--txt-1)] inline-flex items-center gap-1 cursor-pointer hover:opacity-90 transition-opacity"
            >
              Inspect
              <ArrowUpRight className="w-3 h-3" />
            </button>
          </div>
        </div>
      )}
    </GlassCard>
  );
}
