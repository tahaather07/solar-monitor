import { useId, type ReactNode } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { FlowNumber } from './SpringNumber';
import { cn } from '../utils';

export interface RadialGaugeThreshold {
  /** Upper bound (inclusive) at which this color applies */
  upTo: number;
  color: string;
}

export interface RadialGaugeProps {
  /** Numeric reading used to compute arc fill (pass null/undefined for empty dial) */
  value: number | null | undefined;
  min?: number;
  max?: number;
  /** SVG dial diameter in px (default 156) */
  size?: number;
  /** Progress arc stroke width in px (default 10) */
  strokeWidth?: number;
  /** Optional custom center value node (overrides automatic numeric + unit display) */
  displayValue?: ReactNode;
  /** Unit appended to automatic numeric value */
  unit?: string;
  /** Decimal precision for automatic numeric display */
  decimals?: number;
  /** Primary title/label beneath center value */
  label?: string;
  /** Optional secondary detail line */
  sublabel?: string;
  /** Accent color (CSS color or variable like 'var(--load)') */
  color?: string;
  /** Optional 2-stop gradient [startColor, endColor] applied along the progress arc */
  gradientColors?: [string, string];
  /** Optional ascending threshold rules; first rule where value <= upTo selects the accent color */
  thresholds?: RadialGaugeThreshold[];
  /** Render segmented instrument tick marks along the 240° sweep */
  showTicks?: boolean;
  /** Number of segmented tick marks (default 25) */
  tickCount?: number;
  /** Optional bottom-left / bottom-right scale bound labels */
  minLabel?: string;
  maxLabel?: string;
  className?: string;
}

const SWEEP_DEG = 240;
const START_ANGLE_DEG = 150;

function resolveAccentColor(
  value: number | null | undefined,
  thresholds: RadialGaugeThreshold[] | undefined,
  fallback: string
): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || !thresholds?.length) {
    return fallback;
  }
  for (const t of thresholds) {
    if (value <= t.upTo) return t.color;
  }
  return thresholds[thresholds.length - 1].color;
}

/**
 * Reusable Apple Watch / instrument-cluster 240° SVG radial arc gauge.
 * Features Framer Motion spring strokeDashoffset transitions, glowing drop-shadow,
 * optional radial instrument ticks, and dynamic threshold or gradient coloring.
 */
export function RadialGauge({
  value,
  min = 0,
  max = 100,
  size = 156,
  strokeWidth = 10,
  displayValue,
  unit,
  decimals = 0,
  label,
  sublabel,
  color = 'var(--load)',
  gradientColors,
  thresholds,
  showTicks = true,
  tickCount = 25,
  minLabel,
  maxLabel,
  className,
}: RadialGaugeProps) {
  const gradId = useId();
  const prefersReducedMotion = useReducedMotion();

  const hasValue = typeof value === 'number' && Number.isFinite(value);
  const span = Math.max(0.0001, max - min);
  const pct = hasValue ? Math.max(0, Math.min(1, (value - min) / span)) : 0;

  const activeColor = resolveAccentColor(value, thresholds, color);
  const useGradient = Boolean(gradientColors && !thresholds?.length);
  const strokePaint = useGradient ? `url(#${gradId})` : activeColor;
  const glowColor = useGradient && gradientColors ? gradientColors[1] : activeColor;

  const cx = size / 2;
  const cy = size / 2;
  const pad = Math.max(8, strokeWidth * 0.9);
  const radius = Math.max(18, size / 2 - pad);
  const circumference = 2 * Math.PI * radius;
  const arcLength = circumference * (SWEEP_DEG / 360);
  const targetOffset = arcLength * (1 - pct);

  // Subtle radial ticks positioned just inside the main arc track
  const tickOuterR = radius - strokeWidth * 0.72 - 2;
  const tickInnerR = tickOuterR - (size < 120 ? 4.5 : 6);
  const ticks = showTicks
    ? Array.from({ length: tickCount }, (_, i) => {
        const frac = tickCount > 1 ? i / (tickCount - 1) : 0;
        const deg = START_ANGLE_DEG + frac * SWEEP_DEG;
        const rad = (deg * Math.PI) / 180;
        const isMajor = i === 0 || i === tickCount - 1 || i % Math.max(1, Math.round((tickCount - 1) / 4)) === 0;
        const innerR = isMajor ? tickInnerR - 1.5 : tickInnerR;
        return {
          key: i,
          x1: cx + Math.cos(rad) * innerR,
          y1: cy + Math.sin(rad) * innerR,
          x2: cx + Math.cos(rad) * tickOuterR,
          y2: cy + Math.sin(rad) * tickOuterR,
          active: hasValue && frac <= pct + 0.015,
          isMajor,
        };
      })
    : [];

  const isCompact = size <= 124;

  return (
    <div
      className={cn('relative inline-flex flex-col items-center justify-center select-none', className)}
      style={{ width: size }}
    >
      <div className="relative" style={{ width: size, height: size }}>
        <svg
          width={size}
          height={size}
          viewBox={`0 0 ${size} ${size}`}
          className="block overflow-visible"
          role="img"
          aria-label={
            label
              ? `${label}: ${hasValue ? `${value.toFixed(decimals)}${unit ?? ''}` : 'no data'}`
              : undefined
          }
        >
          {useGradient && gradientColors && (
            <defs>
              <linearGradient id={gradId} x1="0%" y1="100%" x2="100%" y2="0%">
                <stop offset="0%" stopColor={gradientColors[0]} />
                <stop offset="100%" stopColor={gradientColors[1]} />
              </linearGradient>
            </defs>
          )}

          {/* Segmented Instrument Tick Marks */}
          {ticks.length > 0 && (
            <g>
              {ticks.map((t) => (
                <line
                  key={t.key}
                  x1={t.x1}
                  y1={t.y1}
                  x2={t.x2}
                  y2={t.y2}
                  stroke={t.active ? glowColor : 'var(--txt-3)'}
                  strokeOpacity={t.active ? (t.isMajor ? 0.9 : 0.62) : t.isMajor ? 0.34 : 0.18}
                  strokeWidth={t.isMajor ? 1.5 : 1}
                  strokeLinecap="round"
                />
              ))}
            </g>
          )}

          {/* Background Track Arc */}
          <circle
            cx={cx}
            cy={cy}
            r={radius}
            fill="none"
            stroke="var(--sep)"
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeDasharray={`${arcLength} ${circumference}`}
            transform={`rotate(${START_ANGLE_DEG} ${cx} ${cy})`}
          />

          {/* Animated Progress Arc with Soft Glow */}
          <motion.circle
            cx={cx}
            cy={cy}
            r={radius}
            fill="none"
            stroke={strokePaint}
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeDasharray={`${arcLength} ${circumference}`}
            initial={{ strokeDashoffset: arcLength }}
            animate={{ strokeDashoffset: targetOffset }}
            transition={
              prefersReducedMotion
                ? { duration: 0 }
                : { type: 'spring', stiffness: 76, damping: 18, mass: 0.9 }
            }
            transform={`rotate(${START_ANGLE_DEG} ${cx} ${cy})`}
            style={{
              filter: hasValue && pct > 0.01 ? `drop-shadow(0 0 ${isCompact ? 5 : 8}px ${glowColor})` : 'none',
            }}
          />
        </svg>

        {/* Center Readout Overlay */}
        <div
          className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center px-3"
          style={{ paddingTop: isCompact ? 6 : 8 }}
        >
          {displayValue !== undefined ? (
            <div className="leading-none">{displayValue}</div>
          ) : (
            <div
              className={cn(
                'font-bold tracking-tight tabular leading-none flex items-baseline justify-center',
                isCompact ? 'text-[20px]' : 'text-[28px]'
              )}
              style={{ color: hasValue ? 'var(--txt-1)' : 'var(--txt-3)' }}
            >
              {hasValue ? (
                <FlowNumber value={value} decimals={decimals} suffix={unit} />
              ) : (
                <span>—</span>
              )}
            </div>
          )}

          {label && (
            <div
              className={cn(
                'font-semibold leading-tight truncate max-w-full mt-1.5',
                isCompact ? 'text-[10.5px]' : 'text-[11.5px]'
              )}
              style={{ color: 'var(--txt-2)' }}
            >
              {label}
            </div>
          )}

          {sublabel && (
            <div
              className={cn(
                'mono leading-tight truncate max-w-full mt-0.5',
                isCompact ? 'text-[9.5px]' : 'text-[10.5px]'
              )}
              style={{ color: hasValue ? glowColor : 'var(--txt-3)' }}
            >
              {sublabel}
            </div>
          )}
        </div>

        {/* Optional Arc Endpoint Min/Max Bounds */}
        {(minLabel || maxLabel) && (
          <div className="pointer-events-none absolute inset-x-1 bottom-0.5 flex items-center justify-between px-2 mono text-[9.5px] text-[var(--txt-3)]">
            <span>{minLabel ?? ''}</span>
            <span>{maxLabel ?? ''}</span>
          </div>
        )}
      </div>
    </div>
  );
}
