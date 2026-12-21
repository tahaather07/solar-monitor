import { useEffect, useId, useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import { Moon, Sun, Sunrise, Sunset, Zap } from 'lucide-react';
import { calcSunMetrics, cn, fmtDur } from '../utils';

export interface SunPathArcProps {
  lat: number;
  lon: number;
  pvW?: number;
  kwp?: number;
  compact?: boolean;
  className?: string;
}

/** Exact quadratic Bezier point & De Casteljau prefix split [0..t] */
function evalQuad(
  p0: [number, number],
  p1: [number, number],
  p2: [number, number],
  t: number
): { pt: [number, number]; subCtrl: [number, number] } {
  const mt = 1 - t;
  const q0x = mt * p0[0] + t * p1[0];
  const q0y = mt * p0[1] + t * p1[1];
  const q1x = mt * p1[0] + t * p2[0];
  const q1y = mt * p1[1] + t * p2[1];
  const x = mt * q0x + t * q1x;
  const y = mt * q0y + t * q1y;
  return { pt: [x, y], subCtrl: [q0x, q0y] };
}

export function SunPathArc({
  lat,
  lon,
  pvW = 0,
  kwp = 0,
  compact = false,
  className,
}: SunPathArcProps) {
  const uid = useId().replace(/:/g, '');
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  const metrics = useMemo(() => calcSunMetrics(lat, lon, now), [lat, lon, now]);

  const effPct =
    kwp > 0 ? Math.min(125, Math.max(0, Math.round((Math.max(0, pvW) / (kwp * 1000)) * 100))) : null;

  // SVG coordinate system
  const vbW = 360;
  const vbH = compact ? 104 : 122;
  const yHorizon = compact ? 76 : 88;
  const xStart = 24;
  const xEnd = vbW - 24;
  const cx = vbW / 2;
  const yPeak = compact ? 16 : 18;
  // Control point so Q(0.5).y === yPeak
  const yCtrl = 2 * yPeak - yHorizon;

  const p0: [number, number] = [xStart, yHorizon];
  const p1: [number, number] = [cx, yCtrl];
  const p2: [number, number] = [xEnd, yHorizon];

  const fullArcPath = `M ${p0[0]} ${p0[1]} Q ${p1[0]} ${p1[1]} ${p2[0]} ${p2[1]}`;

  const tDay = metrics.isDaylight ? metrics.progress : metrics.nowHour > metrics.sunsetHour ? 1 : 0;
  const { pt: sunPt, subCtrl } = evalQuad(p0, p1, p2, tDay);

  const traveledArcPath =
    metrics.isDaylight && tDay > 0.005
      ? `M ${p0[0]} ${p0[1]} Q ${subCtrl[0]} ${subCtrl[1]} ${sunPt[0]} ${sunPt[1]}`
      : '';

  const traveledFillPath =
    metrics.isDaylight && tDay > 0.005
      ? `${traveledArcPath} L ${sunPt[0]} ${yHorizon} L ${p0[0]} ${yHorizon} Z`
      : '';

  // Nighttime moon dipped arc below horizon
  const nightTotal = Math.max(0.5, 24 - metrics.daylightTotalHrs);
  const nightElapsed =
    metrics.nowHour >= metrics.sunsetHour
      ? metrics.nowHour - metrics.sunsetHour
      : 24 - metrics.sunsetHour + metrics.nowHour;
  const nightT = Math.max(0.06, Math.min(0.94, nightElapsed / nightTotal));

  const nPeak = vbH - 8;
  const nCtrl = 2 * nPeak - yHorizon;
  const nightArcPath = `M ${xStart + 26} ${yHorizon} Q ${cx} ${nCtrl} ${xEnd - 26} ${yHorizon}`;
  const { pt: moonPt } = evalQuad([xStart + 26, yHorizon], [cx, nCtrl], [xEnd - 26, yHorizon], nightT);

  const gradArcId = `sunArc-${uid}`;
  const gradFillId = `sunFill-${uid}`;
  const glowFilterId = `sunGlow-${uid}`;

  return (
    <div
      className={cn(
        'glass-well rounded-2xl flex flex-col justify-between overflow-hidden',
        compact ? 'p-3' : 'p-3.5 md:p-4',
        className
      )}
    >
      {/* Top status bar */}
      <div className="flex items-center justify-between gap-2 flex-wrap mb-1.5">
        <div className="flex items-center gap-1.5 min-w-0">
          {metrics.isDaylight ? (
            <Sun className="w-3.5 h-3.5 text-[var(--solar)] shrink-0" />
          ) : (
            <Moon className="w-3.5 h-3.5 text-[var(--grid)] shrink-0" />
          )}
          <span className="text-[11.5px] font-semibold text-[var(--txt-1)] tracking-tight truncate">
            {metrics.isDaylight
              ? `${fmtDur(metrics.daylightLeftHrs)} daylight left`
              : `Sunrise in ${fmtDur(metrics.hrsUntilSunrise)}`}
          </span>
          <span className="hidden sm:inline text-[10px] mono text-[var(--txt-3)]">
            · {metrics.isDaylight ? `${Math.max(0, Math.round(metrics.elevationDeg))}° elev` : 'Night'}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {effPct !== null && (
            <span
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold mono border whitespace-nowrap"
              style={{
                background: pvW > 20 ? 'rgba(255, 179, 64, 0.14)' : 'rgba(255, 255, 255, 0.05)',
                borderColor: pvW > 20 ? 'rgba(255, 179, 64, 0.36)' : 'var(--sep)',
                color: pvW > 20 ? 'var(--solar)' : 'var(--txt-3)',
              }}
            >
              <Zap className="w-2.5 h-2.5 shrink-0" />
              {effPct}% of {kwp}kWp
            </span>
          )}
        </div>
      </div>

      {/* Apple Weather-inspired SVG Horizon Arc */}
      <div className="relative w-full">
        <svg
          viewBox={`0 0 ${vbW} ${vbH}`}
          className="w-full h-auto block overflow-visible"
          role="img"
          aria-label={`Sun path: sunrise ${metrics.sunriseLabel}, solar noon ${metrics.noonLabel}, sunset ${metrics.sunsetLabel}`}
        >
          <defs>
            <linearGradient id={gradArcId} x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="var(--solar)" stopOpacity="0.45" />
              <stop offset="60%" stopColor="var(--solar)" stopOpacity="0.95" />
              <stop offset="100%" stopColor="#fde047" stopOpacity="1" />
            </linearGradient>
            <linearGradient id={gradFillId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--solar)" stopOpacity="0.24" />
              <stop offset="100%" stopColor="var(--solar)" stopOpacity="0.01" />
            </linearGradient>
            <filter id={glowFilterId} x="-80%" y="-80%" width="260%" height="260%">
              <feGaussianBlur stdDeviation="4.5" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>

          {/* Subtle zenith solar noon guide tick */}
          <line
            x1={cx}
            y1={yPeak - 4}
            x2={cx}
            y2={yHorizon}
            stroke="var(--sep)"
            strokeWidth="1"
            strokeDasharray="2 4"
            opacity="0.7"
          />

          {/* Horizon dashed baseline */}
          <line
            x1={8}
            y1={yHorizon}
            x2={vbW - 8}
            y2={yHorizon}
            stroke="var(--txt-3)"
            strokeOpacity="0.35"
            strokeWidth="1.2"
            strokeDasharray="4 4"
          />

          {/* Upcoming / full arc track */}
          <path
            d={fullArcPath}
            fill="none"
            stroke="var(--txt-3)"
            strokeOpacity={metrics.isDaylight ? '0.26' : '0.16'}
            strokeWidth="2"
            strokeDasharray={metrics.isDaylight ? '4 4' : '3 5'}
            strokeLinecap="round"
          />

          {/* Traveled golden warm fill & arc during daylight */}
          {metrics.isDaylight && traveledFillPath && (
            <path d={traveledFillPath} fill={`url(#${gradFillId})`} />
          )}
          {metrics.isDaylight && traveledArcPath && (
            <path
              d={traveledArcPath}
              fill="none"
              stroke={`url(#${gradArcId})`}
              strokeWidth="3"
              strokeLinecap="round"
            />
          )}

          {/* Horizon sunrise & sunset anchor dots */}
          <circle cx={xStart} cy={yHorizon} r="3" fill="var(--solar)" opacity={metrics.isDaylight ? 0.9 : 0.45} />
          <circle cx={xEnd} cy={yHorizon} r="3" fill="var(--solar)" opacity={metrics.isDaylight ? 0.55 : 0.35} />

          {/* Nighttime subtle dip track + glowing moon orb */}
          {!metrics.isDaylight && (
            <g>
              <path
                d={nightArcPath}
                fill="none"
                stroke="var(--grid)"
                strokeOpacity="0.32"
                strokeWidth="1.6"
                strokeDasharray="3 4"
                strokeLinecap="round"
              />
              {/* Subtle ambient stars above horizon */}
              <circle cx={78} cy={28} r="1.1" fill="var(--txt-3)" opacity="0.45" />
              <circle cx={142} cy={18} r="0.9" fill="var(--txt-3)" opacity="0.35" />
              <circle cx={238} cy={22} r="1.2" fill="var(--txt-3)" opacity="0.4" />
              <circle cx={292} cy={36} r="0.9" fill="var(--txt-3)" opacity="0.32" />

              {/* Moon orb below horizon */}
              <circle
                cx={moonPt[0]}
                cy={moonPt[1]}
                r="10"
                fill="var(--grid)"
                opacity="0.18"
              />
              <circle
                cx={moonPt[0]}
                cy={moonPt[1]}
                r="5.5"
                fill="var(--grid)"
                filter={`url(#${glowFilterId})`}
              />
              <circle
                cx={moonPt[0] + 2.2}
                cy={moonPt[1] - 1.2}
                r="4.2"
                fill="var(--canvas-2)"
                opacity="0.72"
              />
            </g>
          )}

          {/* Glowing animated sun orb during daylight */}
          {metrics.isDaylight && (
            <g>
              {/* Vertical drop hairline from sun to horizon */}
              <line
                x1={sunPt[0]}
                y1={sunPt[1] + 8}
                x2={sunPt[0]}
                y2={yHorizon}
                stroke="var(--solar)"
                strokeOpacity="0.28"
                strokeWidth="1"
                strokeDasharray="2 3"
              />
              <motion.circle
                cx={sunPt[0]}
                cy={sunPt[1]}
                r="13"
                fill="var(--solar)"
                animate={{ opacity: [0.16, 0.34, 0.16], scale: [0.92, 1.12, 0.92] }}
                transition={{ repeat: Infinity, duration: 3.2, ease: 'easeInOut' }}
                style={{ transformOrigin: `${sunPt[0]}px ${sunPt[1]}px` }}
              />
              <circle
                cx={sunPt[0]}
                cy={sunPt[1]}
                r="6.2"
                fill="#fff7d6"
                stroke="var(--solar)"
                strokeWidth="2.4"
                filter={`url(#${glowFilterId})`}
              />
            </g>
          )}
        </svg>
      </div>

      {/* Bottom Sunrise / Solar Noon / Sunset timestamps */}
      <div className="grid grid-cols-3 gap-2 pt-2 mt-1 border-t border-[var(--sep)] text-[10.5px] mono">
        <div className="flex items-center gap-1.5 min-w-0">
          <Sunrise className="w-3.5 h-3.5 text-[var(--solar)] shrink-0 opacity-85" />
          <div className="min-w-0">
            <div className="text-[9px] uppercase tracking-wider text-[var(--txt-3)] leading-none">Sunrise</div>
            <div className="text-[var(--txt-1)] font-semibold truncate mt-0.5">{metrics.sunriseLabel}</div>
          </div>
        </div>
        <div className="flex items-center justify-center gap-1.5 min-w-0 text-center">
          <div className="min-w-0">
            <div className="text-[9px] uppercase tracking-wider text-[var(--txt-3)] leading-none">Solar Noon</div>
            <div className="text-[var(--solar)] font-semibold truncate mt-0.5">{metrics.noonLabel}</div>
          </div>
        </div>
        <div className="flex items-center justify-end gap-1.5 min-w-0 text-right">
          <div className="min-w-0">
            <div className="text-[9px] uppercase tracking-wider text-[var(--txt-3)] leading-none">Sunset</div>
            <div className="text-[var(--txt-1)] font-semibold truncate mt-0.5">{metrics.sunsetLabel}</div>
          </div>
          <Sunset className="w-3.5 h-3.5 text-[var(--solar)] shrink-0 opacity-85" />
        </div>
      </div>
    </div>
  );
}
