import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { ArrowUpRight, GitBranch, Home } from 'lucide-react';
import { DEFAULT_ARRAY_KWP, DEFAULT_BATTERY_KWH } from '../config';
import type { Sample } from '../types';
import { fmtSignedW, fmtW } from '../utils';
import { SpringNumber } from './SpringNumber';

export type PowerFlowNode = 'solar' | 'battery' | 'grid' | 'home' | 'inverter';

interface Props {
  sample?: Sample | null;
  stale: boolean;
  lat?: number;
  lon?: number;
  batteryKwh?: number;
  arrayKwp?: number;
  inverterLabel?: string;
  onSelectNode?: (node: PowerFlowNode) => void;
}

type FlowViewMode = 'home' | 'schematic';

const STORAGE_KEY = 'solar_flow_view_v2';

function readInitialView(): FlowViewMode {
  if (typeof window === 'undefined') return 'home';
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    return saved === 'schematic' ? 'schematic' : 'home';
  } catch {
    return 'home';
  }
}

function useThemeIsLight(): boolean {
  const [isLight, setIsLight] = useState(() =>
    typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light'
  );
  useEffect(() => {
    const root = document.documentElement;
    const sync = () => setIsLight(root.dataset.theme === 'light');
    sync();
    const obs = new MutationObserver(sync);
    obs.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    return () => obs.disconnect();
  }, []);
  return isLight;
}

function useReducedMotionPref(): boolean {
  const [reduced, setReduced] = useState(() =>
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (e: MediaQueryListEvent) => setReduced(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return reduced;
}

interface DerivedFlow {
  pvW: number;
  batW: number;
  gridW: number;
  loadW: number;
  soc: number;
  gridV: number;
  loadPct: number;
  tInv: number;
  fault: number;
  gridOutage: boolean;
  pvOn: boolean;
  batChg: boolean;
  batDis: boolean;
  gridOn: boolean;
  loadOn: boolean;
  socColor: string;
  modeLabel: string;
  modeColor: string;
  dotPulse: 'live' | 'warn' | 'none';
}

function deriveFlow(sample: Sample | null | undefined, stale: boolean): DerivedFlow {
  const pvW = sample?.pv_w ?? 0;
  const batW = sample?.bat_w ?? 0;
  const gridV = sample?.grid_v ?? 230;
  const gridOutage = Boolean(sample && gridV < 80);
  const gridW = gridOutage ? 0 : sample?.grid_w ?? 0;
  const loadW = sample?.load_w ?? 0;
  const soc = Math.max(0, Math.min(100, sample?.bat_soc ?? 0));
  const loadPct = sample?.load_pct ?? 0;
  const tInv = sample?.t_inv ?? 0;
  const fault = sample?.fault ?? 0;

  const pvOn = pvW > 20;
  const batChg = batW > 25;
  const batDis = batW < -25;
  const gridOn = !gridOutage && gridW > 20;
  const loadOn = loadW > 20;

  const socColor =
    soc <= 18 ? 'var(--danger)' : soc <= 35 ? 'var(--solar)' : 'var(--battery)';

  let modeLabel = 'STANDBY';
  let modeColor = 'var(--txt-3)';
  let dotPulse: 'live' | 'warn' | 'none' = 'none';

  if (stale) {
    modeLabel = 'STALE';
    modeColor = 'var(--solar)';
    dotPulse = 'warn';
  } else if (!sample) {
    modeLabel = 'STANDBY';
    modeColor = 'var(--txt-3)';
    dotPulse = 'none';
  } else if (fault > 0) {
    modeLabel = 'FAULT';
    modeColor = 'var(--danger)';
    dotPulse = 'warn';
  } else if (gridOutage) {
    modeLabel = 'GRID OUTAGE';
    modeColor = 'var(--danger)';
    dotPulse = 'warn';
  } else {
    const ml = (sample.mode_label || '').toLowerCase();
    dotPulse = 'live';
    if (ml.includes('bypass') || ml.includes('line') || (gridOn && !pvOn && !batDis)) {
      modeLabel = 'BYPASS';
      modeColor = 'var(--grid)';
    } else if (pvOn && (gridOn || batDis)) {
      modeLabel = 'HYBRID';
      modeColor = 'var(--load)';
    } else if (pvOn) {
      modeLabel = 'SOLAR';
      modeColor = 'var(--solar)';
    } else if (batDis || ml.includes('battery')) {
      modeLabel = 'BATTERY';
      modeColor = 'var(--battery)';
    } else {
      modeLabel = 'STANDBY';
      modeColor = 'var(--txt-2)';
      dotPulse = 'none';
    }
  }

  return {
    pvW,
    batW,
    gridW,
    loadW,
    soc,
    gridV,
    loadPct,
    tInv,
    fault,
    gridOutage,
    pvOn,
    batChg,
    batDis,
    gridOn,
    loadOn,
    socColor,
    modeLabel,
    modeColor,
    dotPulse,
  };
}

function railSpec(watts: number, maxWatts = 4500) {
  const norm = Math.max(0, Math.min(1, Math.abs(watts) / maxWatts));
  return {
    width: Number((2.2 + norm * 2.2).toFixed(2)),
    durSec: Number((2.4 - norm * 1.65).toFixed(2)),
  };
}

function fmtMiniW(w: number | null | undefined, signed = false): string {
  if (w === null || w === undefined || Number.isNaN(w)) return '—';
  const abs = Math.abs(w);
  const sign = w < -15 ? '−' : signed && w > 15 ? '+' : '';
  return abs >= 1000 ? `${sign}${(abs / 1000).toFixed(1)}kW` : `${sign}${Math.round(abs)}W`;
}

/* -------------------------------------------------------------------------- */
/*  Floating Liquid Glass Telemetry Card (Overlays Directly on the House)     */
/* -------------------------------------------------------------------------- */

function FloatingGlassCard({
  kicker,
  statusText,
  statusColor,
  value,
  formatValue,
  valueColor,
  subline,
  accentColor,
  active,
  danger,
  progressPct,
  badgeText,
  compact = false,
  onClick,
  className = '',
}: {
  kicker: string;
  statusText: string;
  statusColor: string;
  value: number | null | undefined;
  formatValue: (v: number) => string;
  valueColor?: string;
  subline: string;
  accentColor: string;
  active: boolean;
  danger?: boolean;
  progressPct?: number;
  badgeText?: string;
  compact?: boolean;
  onClick?: () => void;
  className?: string;
}) {
  return (
    <motion.button
      type="button"
      whileHover={{ y: -2, scale: 1.01 }}
      whileTap={{ scale: 0.98 }}
      transition={{ type: 'spring', stiffness: 420, damping: 28 }}
      onClick={onClick}
      className={`glass-pill group text-left flex flex-col justify-between min-w-0 cursor-pointer transition-all duration-200 hover:border-[var(--glass-highlight)] ${
        compact ? 'rounded-[18px] p-3' : 'rounded-[20px] p-3.5 lg:p-4'
      } ${className}`}
      style={{
        borderColor: danger
          ? 'rgba(255, 69, 58, 0.58)'
          : active
            ? `color-mix(in srgb, ${accentColor} 44%, rgba(255,255,255,0.22))`
            : undefined,
        boxShadow: danger
          ? '0 18px 36px -14px rgba(255, 69, 58, 0.42), inset 0 1px 0 rgba(255, 69, 58, 0.36)'
          : active
            ? `0 18px 38px -14px rgba(0,0,0,0.68), inset 0 1px 0 color-mix(in srgb, ${accentColor} 32%, rgba(255,255,255,0.3))`
            : undefined,
      }}
    >
      <div className="flex items-center justify-between gap-2 mb-1.5">
        <span className="inline-flex items-center gap-1.5 min-w-0">
          <span
            className="w-1.5 h-1.5 rounded-full shrink-0"
            style={{
              background: danger ? 'var(--danger)' : active ? accentColor : 'var(--txt-3)',
              boxShadow:
                danger || active
                  ? `0 0 8px ${danger ? 'var(--danger)' : accentColor}`
                  : undefined,
            }}
          />
          <span className="kicker truncate">{kicker}</span>
        </span>

        {badgeText ? (
          <span
            className="mono text-[10px] font-bold px-2 py-0.5 rounded-full leading-none shrink-0"
            style={{
              color: statusColor,
              background: `color-mix(in srgb, ${statusColor} 18%, transparent)`,
              border: `1px solid color-mix(in srgb, ${statusColor} 38%, transparent)`,
            }}
          >
            {badgeText}
          </span>
        ) : (
          <span
            className="mono text-[9.5px] font-semibold uppercase tracking-[0.08em] shrink-0"
            style={{ color: statusColor }}
          >
            {statusText}
          </span>
        )}
      </div>

      <div className="flex items-baseline justify-between gap-1.5">
        <div
          className={`font-display font-semibold leading-none tracking-tight whitespace-nowrap ${
            compact ? 'text-[20px]' : 'text-[23px] lg:text-[26px]'
          }`}
          style={{ color: valueColor || 'var(--txt-1)' }}
        >
          <SpringNumber value={value} format={formatValue} />
        </div>
        <ArrowUpRight className="w-3.5 h-3.5 text-[var(--txt-3)] opacity-0 group-hover:opacity-90 transition-opacity shrink-0" />
      </div>

      <div className="mt-1.5">
        <div className="mono text-[10px] lg:text-[10.5px] text-[var(--txt-2)] opacity-80 truncate">
          {subline}
        </div>
        {progressPct !== undefined && (
          <div className="mt-2 h-[3px] w-full rounded-full bg-[var(--sep)] overflow-hidden">
            <motion.div
              className="h-full rounded-full"
              style={{ background: accentColor }}
              animate={{ width: `${Math.max(2, Math.min(100, progressPct))}%` }}
              transition={{ duration: 0.55, ease: [0.22, 1, 0.36, 1] }}
            />
          </div>
        )}
      </div>
    </motion.button>
  );
}

/* -------------------------------------------------------------------------- */
/*  Animated Energy Conduit SVG Layer Mapped Directly onto the 16:9 House     */
/* -------------------------------------------------------------------------- */

function HouseConduitOverlay({
  flow,
  frozen,
  isLight,
}: {
  flow: DerivedFlow;
  frozen: boolean;
  isLight: boolean;
}) {
  const pvSpec = railSpec(flow.pvW, 5500);
  const batSpec = railSpec(flow.batW, 4500);
  const gridSpec = railSpec(flow.gridW, 4500);
  const loadSpec = railSpec(flow.loadW, 5500);
  const batActive = flow.batChg || flow.batDis;

  // Coordinates locked 1:1 to the 16:9 solar-home-dark/light.jpg architecture (viewBox 0 0 1600 900)
  // Solar roof array center: (780, 238)
  // Left roof eave drop: (542, 336) -> Exterior wall drop -> Inverter: (564, 578)
  // Wall Powerwall Battery: (500, 578) with LED vertical strip at x=530, y=545..632
  // Illuminated house living glass center: (945, 510)
  // Utility Grid entry on right side: (1275, 225) -> (1175, 360) -> (1055, 430)

  // Architectural conduits directly ON the house:
  const pathSolarToInv = 'M 776 244 L 542 336 L 542 548 L 564 576';
  const pathInvToBat = 'M 564 576 L 502 582'; // Charging: Inverter -> Powerwall
  const pathBatToInv = 'M 502 582 L 564 576'; // Discharging: Powerwall -> Inverter
  const pathInvToHome = 'M 584 584 L 748 666 L 948 532'; // Inverter -> Living room interior
  const pathGridToHome = 'M 1270 218 L 1168 352 L 1046 436'; // Grid -> House right utility feed

  // Subtle leader hairlines connecting floating corner glass cards (desktop) to hardware points
  const leaderSolar = 'M 332 146 L 570 146 L 690 218';
  const leaderBat = 'M 332 718 L 435 718 L 494 612';
  const leaderGrid = 'M 1268 146 L 1268 218';
  const leaderLoad = 'M 1268 718 L 1110 718 L 964 548';

  const pvIntensity = Math.min(1, flow.pvW / 4500);
  const loadIntensity = Math.min(1, flow.loadW / 4000);
  const ledHeight = Math.max(8, (flow.soc / 100) * 86);
  const ledY = 634 - ledHeight;

  return (
    <svg
      viewBox="0 0 1600 900"
      preserveAspectRatio="xMidYMid meet"
      className="pointer-events-none absolute inset-0 w-full h-full z-10 overflow-visible"
      aria-hidden="true"
    >
      <defs>
        <filter id="solaraLineGlow" x="-40%" y="-40%" width="180%" height="180%">
          <feGaussianBlur stdDeviation="5.5" result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
        <radialGradient id="roofSunGlow" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="var(--solar)" stopOpacity={0.14 * pvIntensity + 0.03} />
          <stop offset="100%" stopColor="var(--solar)" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="houseWarmGlow" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="var(--load)" stopOpacity={0.11 * loadIntensity + 0.03} />
          <stop offset="100%" stopColor="var(--load)" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="batPackGlow" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={flow.socColor} stopOpacity="0.14" />
          <stop offset="100%" stopColor={flow.socColor} stopOpacity="0" />
        </radialGradient>
        <radialGradient id="gridOutageGlow" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="var(--danger)" stopOpacity="0.20" />
          <stop offset="100%" stopColor="var(--danger)" stopOpacity="0" />
        </radialGradient>
      </defs>

      {/* Live dynamic hardware ambient lighting directly on the house */}
      {flow.pvOn && (
        <ellipse
          cx="790"
          cy="255"
          rx="270"
          ry="118"
          fill="url(#roofSunGlow)"
          style={{ mixBlendMode: isLight ? 'multiply' : 'screen' }}
        />
      )}
      {batActive && (
        <ellipse
          cx="515"
          cy="585"
          rx="115"
          ry="95"
          fill="url(#batPackGlow)"
          style={{ mixBlendMode: isLight ? 'multiply' : 'screen' }}
        />
      )}
      {flow.loadOn && (
        <ellipse
          cx="945"
          cy="525"
          rx="185"
          ry="130"
          fill="url(#houseWarmGlow)"
          style={{ mixBlendMode: isLight ? 'multiply' : 'screen' }}
        />
      )}
      {flow.gridOutage && (
        <ellipse
          cx="1160"
          cy="340"
          rx="165"
          ry="120"
          fill="url(#gridOutageGlow)"
          style={{ mixBlendMode: isLight ? 'multiply' : 'screen' }}
        />
      )}

      {/* Subtle architectural leader hairlines connecting corner cards to the house (desktop) */}
      <g className="hidden md:block" opacity={isLight ? 0.5 : 0.42}>
        <path d={leaderSolar} fill="none" stroke={flow.pvOn ? 'var(--solar)' : 'var(--txt-3)'} strokeWidth="1.25" strokeDasharray="3 4" />
        <path d={leaderBat} fill="none" stroke={batActive ? flow.socColor : 'var(--txt-3)'} strokeWidth="1.25" strokeDasharray="3 4" />
        <path d={leaderGrid} fill="none" stroke={flow.gridOutage ? 'var(--danger)' : flow.gridOn ? 'var(--grid)' : 'var(--txt-3)'} strokeWidth="1.25" strokeDasharray="3 4" />
        <path d={leaderLoad} fill="none" stroke={flow.loadOn ? 'var(--load)' : 'var(--txt-3)'} strokeWidth="1.25" strokeDasharray="3 4" />
      </g>

      {/* Base inactive conduit tracks hugging the house */}
      <g opacity={isLight ? 0.35 : 0.28}>
        <path d={pathSolarToInv} fill="none" stroke="var(--txt-3)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        <path d={pathInvToBat} fill="none" stroke="var(--txt-3)" strokeWidth="2.2" strokeLinecap="round" />
        <path d={pathInvToHome} fill="none" stroke="var(--txt-3)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        <path d={pathGridToHome} fill="none" stroke="var(--txt-3)" strokeWidth="2.2" strokeDasharray="6 6" strokeLinecap="round" strokeLinejoin="round" />
      </g>

      {/* LIVE ANIMATED ENERGY STREAMS ON THE HOUSE */}

      {/* 1. Solar Panels -> Exterior Wall Conduit -> Hybrid Inverter */}
      {flow.pvOn && (
        <g>
          <path
            d={pathSolarToInv}
            fill="none"
            stroke="var(--solar)"
            strokeOpacity="0.28"
            strokeWidth={pvSpec.width + 5}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d={pathSolarToInv}
            fill="none"
            stroke="var(--solar)"
            strokeWidth={pvSpec.width}
            strokeDasharray="18 38"
            strokeLinecap="round"
            strokeLinejoin="round"
            filter="url(#solaraLineGlow)"
            style={{
              animation: frozen ? 'none' : `houseEnergyStream ${pvSpec.durSec}s linear infinite`,
            }}
          />
        </g>
      )}

      {/* 2. Hybrid Inverter <-> Wall-Mounted Battery Pack (reverses on charge vs discharge) */}
      {batActive && (
        <g>
          <path
            d={flow.batChg ? pathInvToBat : pathBatToInv}
            fill="none"
            stroke={flow.socColor}
            strokeOpacity="0.34"
            strokeWidth={batSpec.width + 5}
            strokeLinecap="round"
          />
          <path
            d={flow.batChg ? pathInvToBat : pathBatToInv}
            fill="none"
            stroke={flow.socColor}
            strokeWidth={batSpec.width}
            strokeDasharray="12 20"
            strokeLinecap="round"
            filter="url(#solaraLineGlow)"
            style={{
              animation: frozen ? 'none' : `houseEnergyStream ${Math.max(0.55, batSpec.durSec * 0.7)}s linear infinite`,
            }}
          />
        </g>
      )}

      {/* 3. Hybrid Inverter -> Architectural Floor Slab -> Living Room Load */}
      {flow.loadOn && (
        <g>
          <path
            d={pathInvToHome}
            fill="none"
            stroke="var(--load)"
            strokeOpacity="0.24"
            strokeWidth={loadSpec.width + 5}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d={pathInvToHome}
            fill="none"
            stroke="var(--load)"
            strokeWidth={loadSpec.width}
            strokeDasharray="18 38"
            strokeLinecap="round"
            strokeLinejoin="round"
            filter="url(#solaraLineGlow)"
            style={{
              animation: frozen ? 'none' : `houseEnergyStream ${loadSpec.durSec}s linear infinite`,
            }}
          />
        </g>
      )}

      {/* 4. Utility Grid Feed -> Right House Entry (or crimson broken pulse on outage) */}
      {flow.gridOutage ? (
        <path
          d={pathGridToHome}
          fill="none"
          stroke="var(--danger)"
          strokeOpacity="0.82"
          strokeWidth="3.2"
          strokeDasharray="10 12"
          strokeLinecap="round"
          strokeLinejoin="round"
          filter="url(#solaraLineGlow)"
        />
      ) : (
        flow.gridOn && (
          <g>
            <path
              d={pathGridToHome}
              fill="none"
              stroke="var(--grid)"
              strokeOpacity="0.28"
              strokeWidth={gridSpec.width + 5}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d={pathGridToHome}
              fill="none"
              stroke="var(--grid)"
              strokeWidth={gridSpec.width}
              strokeDasharray="18 38"
              strokeLinecap="round"
              strokeLinejoin="round"
              filter="url(#solaraLineGlow)"
              style={{
                animation: frozen ? 'none' : `houseEnergyStream ${gridSpec.durSec}s linear infinite`,
              }}
            />
          </g>
        )
      )}

      {/* Live SOC LED Light Strip directly overlaid on the physical Powerwall unit */}
      <g>
        <rect x="526" y="548" width="5" height="86" rx="2.5" fill="rgba(0,0,0,0.45)" />
        <rect
          x="526"
          y={ledY}
          width="5"
          height={ledHeight}
          rx="2.5"
          fill={flow.socColor}
          filter="url(#solaraLineGlow)"
          style={{
            transition: 'y 0.6s ease, height 0.6s ease',
            opacity: flow.batChg && !frozen ? 0.95 : 0.85,
          }}
        />
      </g>

      {/* Crisp Glowing Anchor Nodes pinned directly to hardware */}
      <circle cx="776" cy="244" r="6" fill={flow.pvOn ? 'var(--solar)' : 'var(--txt-3)'} filter={flow.pvOn ? 'url(#solaraLineGlow)' : undefined} />
      <circle cx="564" cy="576" r="5.5" fill={flow.fault > 0 ? 'var(--danger)' : 'var(--load)'} filter="url(#solaraLineGlow)" />
      <circle cx="502" cy="582" r="5.5" fill={batActive ? flow.socColor : 'var(--txt-3)'} filter={batActive ? 'url(#solaraLineGlow)' : undefined} />
      <circle cx="948" cy="532" r="6" fill={flow.loadOn ? 'var(--load)' : 'var(--txt-3)'} filter={flow.loadOn ? 'url(#solaraLineGlow)' : undefined} />
      <circle
        cx="1046"
        cy="436"
        r="5.5"
        fill={flow.gridOutage ? 'var(--danger)' : flow.gridOn ? 'var(--grid)' : 'var(--txt-3)'}
        filter={flow.gridOutage || flow.gridOn ? 'url(#solaraLineGlow)' : undefined}
      />
    </svg>
  );
}

/* -------------------------------------------------------------------------- */
/*  Live 60fps Canvas Photon-Comet Stream & Solar Shimmer ON the 2.5D House   */
/* -------------------------------------------------------------------------- */

type Pt = [number, number];

const SOLAR_POLY: Pt[] = [
  [776, 244],
  [542, 336],
  [542, 548],
  [564, 576],
];
const INV_TO_BAT_POLY: Pt[] = [
  [564, 576],
  [502, 582],
];
const BAT_TO_INV_POLY: Pt[] = [
  [502, 582],
  [564, 576],
];
const INV_TO_HOME_POLY: Pt[] = [
  [584, 584],
  [748, 666],
  [948, 532],
];
const GRID_TO_HOME_POLY: Pt[] = [
  [1270, 218],
  [1168, 352],
  [1046, 436],
];

function samplePolyline(pts: Pt[], t: number): Pt {
  const clamped = Math.max(0, Math.min(1, t));
  const segLens: number[] = [];
  let total = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const dx = pts[i + 1][0] - pts[i][0];
    const dy = pts[i + 1][1] - pts[i][1];
    const len = Math.hypot(dx, dy);
    segLens.push(len);
    total += len;
  }
  let target = clamped * total;
  for (let i = 0; i < segLens.length; i++) {
    if (target <= segLens[i] || i === segLens.length - 1) {
      const f = segLens[i] > 0 ? target / segLens[i] : 0;
      return [
        pts[i][0] + (pts[i + 1][0] - pts[i][0]) * f,
        pts[i][1] + (pts[i + 1][1] - pts[i][1]) * f,
      ];
    }
    target -= segLens[i];
  }
  return pts[pts.length - 1];
}

function HouseParticleCanvas({
  flow,
  frozen,
  isLight,
}: {
  flow: DerivedFlow;
  frozen: boolean;
  isLight: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const flowRef = useRef({ flow, frozen, isLight });

  useEffect(() => {
    flowRef.current = { flow, frozen, isLight };
  }, [flow, frozen, isLight]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let width = 0;
    let height = 0;
    let paused = document.hidden;

    function resize() {
      if (!canvas || !ctx) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = canvas.clientWidth || 800;
      height = canvas.clientHeight || 450;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    function onVis() {
      paused = document.hidden;
      if (!paused) {
        prevMs = performance.now();
        rafId = window.requestAnimationFrame(draw);
      }
    }
    document.addEventListener('visibilitychange', onVis);

    let prevMs = performance.now();
    let t = 0;

    // Map 1600x900 viewBox identically to SVG preserveAspectRatio="xMidYMid meet"
    function toCanvas(x: number, y: number): Pt {
      const scale = Math.min(width / 1600, height / 900);
      const ox = (width - 1600 * scale) * 0.5;
      const oy = (height - 900 * scale) * 0.5;
      return [ox + x * scale, oy + y * scale];
    }

    function drawCometStream(
      poly: Pt[],
      watts: number,
      maxWatts: number,
      rgb: [number, number, number],
      count: number,
      baseSpeed: number,
      phaseOffset: number,
      lightMode: boolean
    ) {
      if (!ctx) return;
      const intensity = Math.min(1, Math.abs(watts) / maxWatts);
      const speed = baseSpeed * (0.35 + intensity * 0.65);
      const activeCount = Math.max(1, Math.round(count * (0.4 + intensity * 0.6)));
      const headRadius = 1.6 + intensity * 1.1;

      for (let i = 0; i < activeCount; i++) {
        const progress = ((t * speed + i / activeCount + phaseOffset) % 1 + 1) % 1;
        const [hx, hy] = toCanvas(...samplePolyline(poly, progress));

        // Subtle, restrained conduit trail
        const steps = 4;
        for (let s = steps; s >= 1; s--) {
          const tp = Math.max(0, progress - s * 0.018);
          const [tx, ty] = toCanvas(...samplePolyline(poly, tp));
          const fade = (1 - s / (steps + 1)) * (lightMode ? 0.28 : 0.34);
          ctx.beginPath();
          ctx.arc(tx, ty, headRadius * (1 - s * 0.14), 0, Math.PI * 2);
          ctx.fillStyle = `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${fade})`;
          ctx.fill();
        }

        // Restrained hardware pulse bead
        const halo = ctx.createRadialGradient(hx, hy, 0, hx, hy, headRadius * 2.5);
        halo.addColorStop(0, `rgba(255, 255, 255, ${lightMode ? 0.45 : 0.62})`);
        halo.addColorStop(0.38, `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${lightMode ? 0.42 : 0.52})`);
        halo.addColorStop(1, `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0)`);
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(hx, hy, headRadius * 2.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    function draw(nowMs: number) {
      if (paused || !ctx) return;
      const dt = Math.min(0.05, (nowMs - prevMs) / 1000);
      prevMs = nowMs;

      const { flow: f, frozen: frz, isLight: light } = flowRef.current;
      ctx.clearRect(0, 0, width, height);

      if (frz) {
        return;
      }

      t += dt;
      ctx.save();
      ctx.globalCompositeOperation = 'source-over';

      // 1. Solar array -> inverter restrained conduit pulse
      if (f.pvOn) {
        drawCometStream(SOLAR_POLY, f.pvW, 5500, [255, 179, 64], 3, 0.36, 0, light);
      }

      // 2. Battery <-> Inverter bidirectional energy pulses
      if (f.batChg || f.batDis) {
        const batRgb: [number, number, number] =
          f.soc <= 18 ? [255, 69, 58] : f.soc <= 35 ? [255, 179, 64] : [48, 209, 88];
        drawCometStream(
          f.batChg ? INV_TO_BAT_POLY : BAT_TO_INV_POLY,
          f.batW,
          4500,
          batRgb,
          2,
          0.62,
          0.25,
          light
        );
      }

      // 3. Inverter -> Living Room cyan load pulse
      if (f.loadOn) {
        drawCometStream(INV_TO_HOME_POLY, f.loadW, 5500, [90, 200, 250], 3, 0.4, 0.5, light);
      }

      // 4. Utility Grid -> House import pulse (or subtle outage ring)
      if (f.gridOn) {
        drawCometStream(GRID_TO_HOME_POLY, f.gridW, 4500, [155, 168, 255], 2, 0.42, 0.75, light);
      } else if (f.gridOutage) {
        const pulse = (t * 0.55) % 1;
        const [gx, gy] = toCanvas(1168, 352);
        ctx.beginPath();
        ctx.arc(gx, gy, 8 + pulse * 24, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(255, 69, 58, ${(1 - pulse) * 0.45})`;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }

      ctx.restore();
      rafId = window.requestAnimationFrame(draw);
    }

    rafId = window.requestAnimationFrame(draw);

    return () => {
      window.cancelAnimationFrame(rafId);
      ro.disconnect();
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [frozen]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 w-full h-full z-[15]"
    />
  );
}

/* -------------------------------------------------------------------------- */
/*  Full-Bleed 2.5D Isometric Solar Home with Cards & Animations ON the House */
/* -------------------------------------------------------------------------- */

function IsometricSolarHomeStage({
  sample,
  flow,
  frozen,
  isLight,
  batteryKwh,
  arrayKwp,
  inverterLabel,
  onSelectNode,
}: {
  sample?: Sample | null;
  flow: DerivedFlow;
  frozen: boolean;
  isLight: boolean;
  batteryKwh: number;
  arrayKwp: number;
  inverterLabel: string;
  onSelectNode?: (node: PowerFlowNode) => void;
}) {
  const batActive = flow.batChg || flow.batDis;
  const imgSrc = isLight ? '/solar-home-light.jpg' : '/solar-home-dark.jpg';
  const packKicker = `${batteryKwh} KWH PACK`;
  const maxPvW = Math.max(1000, arrayKwp * 1000);

  return (
    <div className="relative">
      <style>{`
        @keyframes houseEnergyStream {
          from { stroke-dashoffset: 56; }
          to { stroke-dashoffset: 0; }
        }
      `}</style>

      {/* FULL-BLEED 16:9 HERO CANVAS WITH HOUSE + ANIMATIONS + OVERLAID CARDS */}
      <div className="relative w-full aspect-[16/10] sm:aspect-[16/9] max-h-[540px] mx-auto overflow-hidden select-none">
        {/* Soft Studio Ambient Aura Behind the Villa */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              'radial-gradient(62% 58% at 50% 50%, var(--mood-primary), transparent 72%)',
          }}
        />

        {/* Studio 2.5D Isometric Solar Home Render (fills stage edge-to-edge cleanly) */}
        <img
          src={imgSrc}
          alt="Solara 2.5D isometric solar home with rooftop solar array and wall battery"
          className={`absolute inset-0 w-full h-full object-contain pointer-events-none transition-all duration-500 ${
            isLight ? 'mix-blend-multiply' : 'mix-blend-lighten'
          }`}
          style={{
            WebkitMaskImage:
              'radial-gradient(ellipse 68% 66% at 50% 50%, #000 68%, transparent 100%)',
            maskImage:
              'radial-gradient(ellipse 68% 66% at 50% 50%, #000 68%, transparent 100%)',
            filter: isLight ? 'contrast(1.03)' : 'contrast(1.05) brightness(1.04)',
          }}
        />

        {/* Animated Isometric Conduits + Live SOC LED Bar + Hardware Glows ON THE HOUSE */}
        <HouseConduitOverlay flow={flow} frozen={frozen} isLight={isLight} />

        {/* 60fps Live Photon Comet Streams & Rooftop Solar Sparkles ON THE HOUSE */}
        <HouseParticleCanvas flow={flow} frozen={frozen} isLight={isLight} />

        {/* Direct Clickable Hardware Hit Zones ON the 2.5D House */}
        <button
          type="button"
          onClick={() => onSelectNode?.('solar')}
          aria-label="Inspect rooftop solar array"
          className="absolute top-[13%] left-[31%] w-[38%] h-[24%] rounded-full z-20 cursor-pointer hover:bg-[var(--solar)]/5 transition-colors"
        />
        <button
          type="button"
          onClick={() => onSelectNode?.('battery')}
          aria-label={`Inspect ${batteryKwh} kWh battery pack`}
          className="absolute top-[52%] left-[27%] w-[8%] h-[22%] rounded-xl z-20 cursor-pointer hover:bg-[var(--battery)]/10 transition-colors"
        />
        <button
          type="button"
          onClick={() => onSelectNode?.('inverter')}
          aria-label="Inspect hybrid inverter"
          className="absolute top-[54%] left-[34%] w-[7%] h-[18%] rounded-lg z-20 cursor-pointer hover:bg-[var(--load)]/10 transition-colors"
        />
        <button
          type="button"
          onClick={() => onSelectNode?.('home')}
          aria-label="Inspect home load"
          className="absolute top-[40%] left-[47%] w-[24%] h-[32%] rounded-xl z-20 cursor-pointer hover:bg-[var(--load)]/5 transition-colors"
        />

        {/* MOBILE COMPACT SPATIAL PILLS PINNED RIGHT ON THE HOUSE (< md) */}
        <div className="md:hidden absolute inset-0 z-30 pointer-events-none">
          {/* Solar roof pill */}
          <button
            type="button"
            onClick={() => onSelectNode?.('solar')}
            className="glass-pill pointer-events-auto absolute top-[6%] left-[4%] px-2.5 py-1 rounded-full inline-flex items-center gap-1.5 mono text-[10.5px] font-semibold cursor-pointer"
          >
            <span className="w-1.5 h-1.5 rounded-full" style={{ background: flow.pvOn ? 'var(--solar)' : 'var(--txt-3)' }} />
            <span className="text-[var(--solar)]">{fmtMiniW(sample?.pv_w)}</span>
          </button>

          {/* Grid top-right pill */}
          <button
            type="button"
            onClick={() => onSelectNode?.('grid')}
            className="glass-pill pointer-events-auto absolute top-[6%] right-[4%] px-2.5 py-1 rounded-full inline-flex items-center gap-1.5 mono text-[10.5px] font-semibold cursor-pointer"
          >
            <span className="w-1.5 h-1.5 rounded-full" style={{ background: flow.gridOutage ? 'var(--danger)' : flow.gridOn ? 'var(--grid)' : 'var(--txt-3)' }} />
            <span style={{ color: flow.gridOutage ? 'var(--danger)' : 'var(--grid)' }}>
              {flow.gridOutage ? 'OUTAGE' : fmtMiniW(sample?.grid_w)}
            </span>
          </button>

          {/* Battery bottom-left pill */}
          <button
            type="button"
            onClick={() => onSelectNode?.('battery')}
            className="glass-pill pointer-events-auto absolute bottom-[6%] left-[4%] px-2.5 py-1 rounded-full inline-flex items-center gap-1.5 mono text-[10.5px] font-semibold cursor-pointer"
          >
            <span className="w-1.5 h-1.5 rounded-full" style={{ background: flow.socColor }} />
            <span style={{ color: flow.socColor }}>{sample ? `${flow.soc}%` : '—'}</span>
            <span className="text-[var(--txt-2)]">{fmtMiniW(sample?.bat_w, true)}</span>
          </button>

          {/* Home bottom-right pill */}
          <button
            type="button"
            onClick={() => onSelectNode?.('home')}
            className="glass-pill pointer-events-auto absolute bottom-[6%] right-[4%] px-2.5 py-1 rounded-full inline-flex items-center gap-1.5 mono text-[10.5px] font-semibold cursor-pointer"
          >
            <span className="w-1.5 h-1.5 rounded-full" style={{ background: flow.loadOn ? 'var(--load)' : 'var(--txt-3)' }} />
            <span className="text-[var(--load)]">{fmtMiniW(sample?.load_w)}</span>
          </button>
        </div>

        {/* DESKTOP FLOATING LIQUID GLASS TELEMETRY CARDS OVERLAID DIRECTLY ON THE HOUSE STAGE */}
        <div className="hidden md:block absolute inset-0 z-30 pointer-events-none">
          {/* Top-Left: Solar PV */}
          <div className="pointer-events-auto absolute top-[5%] left-[2.5%] w-[215px] lg:w-[238px]">
            <FloatingGlassCard
              kicker="SOLAR PV"
              statusText={flow.pvOn ? 'GENERATING' : 'STANDBY'}
              statusColor={flow.pvOn ? 'var(--solar)' : 'var(--txt-3)'}
              value={sample?.pv_w}
              formatValue={fmtW}
              valueColor={flow.pvOn ? 'var(--solar)' : 'var(--txt-1)'}
              subline={
                sample
                  ? `MPPT1 ${sample.pv1_v.toFixed(0)}V · MPPT2 ${sample.pv2_v.toFixed(0)}V`
                  : '—'
              }
              accentColor="var(--solar)"
              active={flow.pvOn}
              progressPct={sample ? Math.min(100, (flow.pvW / maxPvW) * 100) : 0}
              onClick={() => onSelectNode?.('solar')}
            />
          </div>

          {/* Top-Right: Utility Grid */}
          <div className="pointer-events-auto absolute top-[5%] right-[2.5%] w-[215px] lg:w-[238px]">
            <FloatingGlassCard
              kicker="UTILITY GRID"
              statusText={flow.gridOutage ? 'OUTAGE' : flow.gridOn ? 'IMPORTING' : 'IDLE'}
              statusColor={
                flow.gridOutage
                  ? 'var(--danger)'
                  : flow.gridOn
                    ? 'var(--grid)'
                    : 'var(--txt-3)'
              }
              badgeText={flow.gridOutage ? 'OUTAGE' : undefined}
              value={flow.gridOutage ? 0 : sample?.grid_w}
              formatValue={fmtW}
              valueColor={
                flow.gridOutage
                  ? 'var(--danger)'
                  : flow.gridOn
                    ? 'var(--grid)'
                    : 'var(--txt-1)'
              }
              subline={
                sample
                  ? flow.gridOutage
                    ? `${sample.grid_v.toFixed(0)} V · Grid Down`
                    : `${sample.grid_v.toFixed(0)} V · ${sample.grid_hz.toFixed(1)} Hz`
                  : '—'
              }
              accentColor="var(--grid)"
              active={flow.gridOn}
              danger={flow.gridOutage}
              onClick={() => onSelectNode?.('grid')}
            />
          </div>

          {/* Bottom-Left: Battery Pack */}
          <div className="pointer-events-auto absolute bottom-[5%] left-[2.5%] w-[215px] lg:w-[238px]">
            <FloatingGlassCard
              kicker={packKicker}
              statusText={flow.batChg ? 'CHARGING' : flow.batDis ? 'SUPPLYING' : 'IDLE'}
              statusColor={flow.socColor}
              badgeText={sample ? `${flow.soc}%` : '—'}
              value={sample?.bat_w}
              formatValue={fmtSignedW}
              valueColor={flow.batChg ? 'var(--battery)' : 'var(--txt-1)'}
              subline={
                sample
                  ? `${sample.bat_v.toFixed(1)} V · ${sample.bat_a > 0 ? '+' : ''}${sample.bat_a.toFixed(1)} A`
                  : '—'
              }
              accentColor={flow.socColor}
              active={batActive}
              progressPct={flow.soc}
              onClick={() => onSelectNode?.('battery')}
            />
          </div>

          {/* Bottom-Right: Home Load */}
          <div className="pointer-events-auto absolute bottom-[5%] right-[2.5%] w-[215px] lg:w-[238px]">
            <FloatingGlassCard
              kicker="HOME LOAD"
              statusText={sample ? `${flow.loadPct}% CAP` : '—'}
              statusColor={flow.loadOn ? 'var(--load)' : 'var(--txt-3)'}
              value={sample?.load_w}
              formatValue={fmtW}
              subline={
                sample
                  ? `${Math.round(sample.load_va)} VA · ${sample.out_v.toFixed(0)} V`
                  : '—'
              }
              accentColor="var(--load)"
              active={flow.loadOn}
              progressPct={flow.loadPct}
              onClick={() => onSelectNode?.('home')}
            />
          </div>

          {/* Bottom-Center: Floating Inverter Telemetry Pill directly under the plinth */}
          <div className="pointer-events-auto absolute bottom-[4%] left-1/2 -translate-x-1/2">
            <motion.button
              type="button"
              whileHover={{ scale: 1.03 }}
              whileTap={{ scale: 0.97 }}
              onClick={() => onSelectNode?.('inverter')}
              className="glass-pill px-3.5 py-1.5 rounded-full inline-flex items-center gap-2.5 text-[11px] mono cursor-pointer hover:border-[var(--glass-highlight)] transition-colors whitespace-nowrap"
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  flow.dotPulse === 'live'
                    ? 'animate-live-dot'
                    : flow.dotPulse === 'warn'
                      ? 'animate-warn-dot'
                      : ''
                }`}
                style={{
                  background:
                    flow.fault > 0 || flow.gridOutage ? 'var(--danger)' : 'var(--load)',
                }}
              />
              <span className="text-[var(--txt-2)] font-medium uppercase">{inverterLabel}</span>
              <span className="text-[var(--txt-3)]">·</span>
              <span className="text-[var(--txt-1)] font-semibold">
                {sample ? `${flow.tInv}°C` : '—'}
              </span>
              <span className="text-[var(--txt-3)]">·</span>
              <span className="text-[var(--load)]">
                {sample ? `${sample.out_hz.toFixed(1)} Hz` : '—'}
              </span>
              <span className="text-[var(--txt-3)]">·</span>
              <span className="text-[var(--txt-2)]">{sample ? `${flow.loadPct}%` : '—'}</span>
            </motion.button>
          </div>
        </div>
      </div>

      {/* MOBILE FULL DETAIL CARDS IMMEDIATELY BELOW THE ANIMATED HOUSE STAGE (< md) */}
      <div className="md:hidden grid grid-cols-2 gap-2.5 px-3.5 pb-3.5 pt-2 border-t border-[var(--sep)]">
        <FloatingGlassCard
          compact
          kicker="SOLAR PV"
          statusText={flow.pvOn ? 'LIVE' : 'IDLE'}
          statusColor={flow.pvOn ? 'var(--solar)' : 'var(--txt-3)'}
          value={sample?.pv_w}
          formatValue={fmtW}
          valueColor={flow.pvOn ? 'var(--solar)' : 'var(--txt-1)'}
          subline={sample ? `${sample.pv1_v.toFixed(0)}V · ${sample.pv2_v.toFixed(0)}V` : '—'}
          accentColor="var(--solar)"
          active={flow.pvOn}
          onClick={() => onSelectNode?.('solar')}
        />
        <FloatingGlassCard
          compact
          kicker="UTILITY GRID"
          statusText={flow.gridOutage ? 'DOWN' : flow.gridOn ? 'IMPORT' : 'IDLE'}
          statusColor={
            flow.gridOutage ? 'var(--danger)' : flow.gridOn ? 'var(--grid)' : 'var(--txt-3)'
          }
          badgeText={flow.gridOutage ? 'OUTAGE' : undefined}
          value={flow.gridOutage ? 0 : sample?.grid_w}
          formatValue={fmtW}
          valueColor={flow.gridOutage ? 'var(--danger)' : 'var(--txt-1)'}
          subline={
            sample
              ? flow.gridOutage
                ? 'Grid Down'
                : `${sample.grid_v.toFixed(0)}V · ${sample.grid_hz.toFixed(1)}Hz`
              : '—'
          }
          accentColor="var(--grid)"
          active={flow.gridOn}
          danger={flow.gridOutage}
          onClick={() => onSelectNode?.('grid')}
        />
        <FloatingGlassCard
          compact
          kicker={packKicker}
          statusText={flow.batChg ? 'CHG' : flow.batDis ? 'USE' : 'IDLE'}
          statusColor={flow.socColor}
          badgeText={sample ? `${flow.soc}%` : '—'}
          value={sample?.bat_w}
          formatValue={fmtSignedW}
          valueColor={flow.batChg ? 'var(--battery)' : 'var(--txt-1)'}
          subline={
            sample
              ? `${sample.bat_v.toFixed(1)}V · ${sample.bat_a > 0 ? '+' : ''}${sample.bat_a.toFixed(1)}A`
              : '—'
          }
          accentColor={flow.socColor}
          active={batActive}
          progressPct={flow.soc}
          onClick={() => onSelectNode?.('battery')}
        />
        <FloatingGlassCard
          compact
          kicker="HOME LOAD"
          statusText={sample ? `${flow.loadPct}%` : '—'}
          statusColor={flow.loadOn ? 'var(--load)' : 'var(--txt-3)'}
          value={sample?.load_w}
          formatValue={fmtW}
          subline={sample ? `${Math.round(sample.load_va)}VA · ${sample.out_v.toFixed(0)}V` : '—'}
          accentColor="var(--load)"
          active={flow.loadOn}
          progressPct={flow.loadPct}
          onClick={() => onSelectNode?.('home')}
        />
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*  Clean Zero-Crossing Orthogonal Single-Line Bus Schematic                  */
/* -------------------------------------------------------------------------- */

function BusSchematicView({
  sample,
  flow,
  frozen,
  batteryKwh,
  onSelectNode,
}: {
  sample?: Sample | null;
  flow: DerivedFlow;
  frozen: boolean;
  batteryKwh: number;
  onSelectNode?: (node: PowerFlowNode) => void;
}) {
  const pvSpec = railSpec(flow.pvW, 5500);
  const batSpec = railSpec(flow.batW, 4500);
  const gridSpec = railSpec(flow.gridW, 4500);
  const loadSpec = railSpec(flow.loadW, 5500);
  const batActive = flow.batChg || flow.batDis;

  const pSolar = 'M 0 60 L 82 60 L 82 104 L 160 104';
  const pBatDis = 'M 0 212 L 82 212 L 82 168 L 160 168';
  const pBatChg = 'M 160 168 L 82 168 L 82 212 L 0 212';
  const pGrid = 'M 160 60 L 78 60 L 78 104 L 0 104';
  const pLoad = 'M 0 168 L 78 168 L 78 212 L 160 212';

  return (
    <div className="p-4 sm:p-5">
      <style>{`
        @keyframes busDash {
          from { stroke-dashoffset: 32; }
          to { stroke-dashoffset: 0; }
        }
      `}</style>
      <div className="grid grid-cols-1 md:grid-cols-[235px_1fr_170px_1fr_235px] items-center gap-3 md:gap-0 min-h-[268px]">
        <div className="grid grid-cols-2 md:grid-cols-1 gap-3">
          <FloatingGlassCard
            kicker="SOLAR PV"
            statusText={flow.pvOn ? 'ACTIVE' : 'IDLE'}
            statusColor={flow.pvOn ? 'var(--solar)' : 'var(--txt-3)'}
            value={sample?.pv_w}
            formatValue={fmtW}
            valueColor={flow.pvOn ? 'var(--solar)' : 'var(--txt-1)'}
            subline={sample ? `${sample.pv1_v.toFixed(0)}V · ${sample.pv2_v.toFixed(0)}V` : '—'}
            accentColor="var(--solar)"
            active={flow.pvOn}
            onClick={() => onSelectNode?.('solar')}
          />
          <FloatingGlassCard
            kicker={`${batteryKwh} KWH PACK`}
            statusText={flow.batChg ? 'CHARGE' : flow.batDis ? 'DISCHARGE' : 'IDLE'}
            statusColor={flow.socColor}
            badgeText={sample ? `${flow.soc}%` : '—'}
            value={sample?.bat_w}
            formatValue={fmtSignedW}
            subline={sample ? `${sample.bat_v.toFixed(1)}V · ${sample.bat_a.toFixed(1)}A` : '—'}
            accentColor={flow.socColor}
            active={batActive}
            progressPct={flow.soc}
            onClick={() => onSelectNode?.('battery')}
          />
        </div>

        <svg viewBox="0 0 160 272" className="hidden md:block w-full h-[272px]" preserveAspectRatio="none">
          <path d={pSolar} fill="none" stroke="var(--sep)" strokeWidth="1.5" strokeDasharray="4 4" />
          <path d={pBatDis} fill="none" stroke="var(--sep)" strokeWidth="1.5" strokeDasharray="4 4" />
          {flow.pvOn && (
            <path
              d={pSolar}
              fill="none"
              stroke="var(--solar)"
              strokeWidth={pvSpec.width * 0.8}
              strokeDasharray="10 22"
              strokeLinecap="round"
              style={{ animation: frozen ? 'none' : `busDash ${pvSpec.durSec}s linear infinite` }}
            />
          )}
          {batActive && (
            <path
              d={flow.batChg ? pBatChg : pBatDis}
              fill="none"
              stroke={flow.socColor}
              strokeWidth={batSpec.width * 0.8}
              strokeDasharray="10 22"
              strokeLinecap="round"
              style={{ animation: frozen ? 'none' : `busDash ${batSpec.durSec}s linear infinite` }}
            />
          )}
        </svg>

        <button
          type="button"
          onClick={() => onSelectNode?.('inverter')}
          className="glass-pill rounded-[20px] p-4 flex flex-col items-center justify-center text-center gap-1.5 cursor-pointer hover:border-[var(--glass-highlight)] transition-colors"
        >
          <span className="kicker">HYBRID BUS</span>
          <span className="font-display text-[22px] font-semibold text-[var(--txt-1)] leading-none">
            {sample ? `${flow.tInv}°C` : '—'}
          </span>
          <span className="mono text-[11px] text-[var(--load)]">
            {sample ? `${sample.out_v.toFixed(0)}V · ${sample.out_hz.toFixed(1)}Hz` : '—'}
          </span>
          <div className="w-full h-[3px] rounded-full bg-[var(--sep)] overflow-hidden mt-1">
            <div
              className="h-full rounded-full transition-all duration-500"
              style={{
                width: `${Math.max(4, Math.min(100, flow.loadPct))}%`,
                background: flow.loadPct > 85 ? 'var(--danger)' : 'var(--load)',
              }}
            />
          </div>
          <span className="mono text-[10px] text-[var(--txt-3)]">
            {sample ? `${flow.loadPct}% CAPACITY` : '—'}
          </span>
        </button>

        <svg viewBox="0 0 160 272" className="hidden md:block w-full h-[272px]" preserveAspectRatio="none">
          <path d={pGrid} fill="none" stroke="var(--sep)" strokeWidth="1.5" strokeDasharray="4 4" />
          <path d={pLoad} fill="none" stroke="var(--sep)" strokeWidth="1.5" strokeDasharray="4 4" />
          {flow.gridOutage ? (
            <path d={pGrid} fill="none" stroke="var(--danger)" strokeWidth="2" strokeDasharray="5 7" />
          ) : (
            flow.gridOn && (
              <path
                d={pGrid}
                fill="none"
                stroke="var(--grid)"
                strokeWidth={gridSpec.width * 0.8}
                strokeDasharray="10 22"
                strokeLinecap="round"
                style={{ animation: frozen ? 'none' : `busDash ${gridSpec.durSec}s linear infinite` }}
              />
            )
          )}
          {flow.loadOn && (
            <path
              d={pLoad}
              fill="none"
              stroke="var(--load)"
              strokeWidth={loadSpec.width * 0.8}
              strokeDasharray="10 22"
              strokeLinecap="round"
              style={{ animation: frozen ? 'none' : `busDash ${loadSpec.durSec}s linear infinite` }}
            />
          )}
        </svg>

        <div className="grid grid-cols-2 md:grid-cols-1 gap-3">
          <FloatingGlassCard
            kicker="UTILITY GRID"
            statusText={flow.gridOutage ? 'OUTAGE' : flow.gridOn ? 'IMPORT' : 'IDLE'}
            statusColor={flow.gridOutage ? 'var(--danger)' : flow.gridOn ? 'var(--grid)' : 'var(--txt-3)'}
            badgeText={flow.gridOutage ? 'OUTAGE' : undefined}
            value={flow.gridOutage ? 0 : sample?.grid_w}
            formatValue={fmtW}
            valueColor={flow.gridOutage ? 'var(--danger)' : 'var(--txt-1)'}
            subline={
              sample
                ? flow.gridOutage
                  ? 'Grid Down'
                  : `${sample.grid_v.toFixed(0)}V · ${sample.grid_hz.toFixed(1)}Hz`
                : '—'
            }
            accentColor="var(--grid)"
            active={flow.gridOn}
            danger={flow.gridOutage}
            onClick={() => onSelectNode?.('grid')}
          />
          <FloatingGlassCard
            kicker="HOME LOAD"
            statusText={sample ? `${flow.loadPct}% CAP` : '—'}
            statusColor={flow.loadOn ? 'var(--load)' : 'var(--txt-3)'}
            value={sample?.load_w}
            formatValue={fmtW}
            subline={sample ? `${Math.round(sample.load_va)}VA · ${sample.out_v.toFixed(0)}V` : '—'}
            accentColor="var(--load)"
            active={flow.loadOn}
            progressPct={flow.loadPct}
            onClick={() => onSelectNode?.('home')}
          />
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*  Main PowerFlowHub Export                                                  */
/* -------------------------------------------------------------------------- */

export function PowerFlowHub({
  sample,
  stale,
  batteryKwh = DEFAULT_BATTERY_KWH,
  arrayKwp = DEFAULT_ARRAY_KWP,
  inverterLabel = 'HYBRID INVERTER',
  onSelectNode,
}: Props) {
  const [view, setView] = useState<FlowViewMode>(readInitialView);
  const isLight = useThemeIsLight();
  const reducedMotion = useReducedMotionPref();

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, view);
    } catch {
      // ignore storage errors
    }
  }, [view]);

  const flow = deriveFlow(sample, stale);
  const frozen = stale || reducedMotion;

  return (
    <section
      aria-label="Live Power Flow"
      data-no-page-swipe="true"
      className={`mb-4 transition-opacity duration-300 ${stale ? 'opacity-75 saturate-50' : ''}`}
    >
      <div className="glass glass-specular overflow-hidden relative">
        {/* Top Liquid Glass Header Bar */}
        <div className="flex items-center justify-between gap-2 px-4 py-2.5 sm:px-5 border-b border-[var(--sep)] bg-white/[0.02] relative z-30">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="kicker text-[var(--txt-2)] shrink-0">SOLARA · LIVE FLOW</span>
            <span aria-hidden="true" className="h-3 w-px bg-[var(--sep)] shrink-0" />
            <span className="inline-flex items-center gap-1.5 min-w-0">
              <span
                className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                  flow.dotPulse === 'live'
                    ? 'animate-live-dot'
                    : flow.dotPulse === 'warn'
                      ? 'animate-warn-dot'
                      : ''
                }`}
                style={{ background: flow.modeColor }}
              />
              <span
                className="mono text-[10.5px] font-semibold tracking-[0.1em] uppercase truncate"
                style={{ color: flow.modeColor }}
              >
                {flow.modeLabel}
              </span>
            </span>
          </div>

          {/* Segmented View Toggle: Home | Schematic */}
          <div
            role="tablist"
            aria-label="Power flow view"
            className="glass-well inline-flex items-center p-0.5 rounded-full shrink-0"
          >
            <button
              type="button"
              role="tab"
              aria-selected={view === 'home'}
              onClick={() => setView('home')}
              className={`relative inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-semibold transition-colors cursor-pointer ${
                view === 'home' ? 'text-[var(--txt-1)]' : 'text-[var(--txt-3)] hover:text-[var(--txt-2)]'
              }`}
            >
              {view === 'home' && (
                <motion.span
                  layoutId="flow-view-pill"
                  transition={{ type: 'spring', stiffness: 450, damping: 32 }}
                  className="glass-capsule absolute inset-0 rounded-full -z-0"
                />
              )}
              <Home className="w-3 h-3 relative z-10" />
              <span className="relative z-10">Home</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={view === 'schematic'}
              onClick={() => setView('schematic')}
              className={`relative inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-semibold transition-colors cursor-pointer ${
                view === 'schematic' ? 'text-[var(--txt-1)]' : 'text-[var(--txt-3)] hover:text-[var(--txt-2)]'
              }`}
            >
              {view === 'schematic' && (
                <motion.span
                  layoutId="flow-view-pill"
                  transition={{ type: 'spring', stiffness: 450, damping: 32 }}
                  className="glass-capsule absolute inset-0 rounded-full -z-0"
                />
              )}
              <GitBranch className="w-3 h-3 relative z-10" />
              <span className="relative z-10">Schematic</span>
            </button>
          </div>
        </div>

        {/* Active Visualization with Smooth Spatial Crossfade */}
        <AnimatePresence mode="wait" initial={false}>
          {view === 'home' ? (
            <motion.div
              key="flow-home"
              initial={{ opacity: 0, scale: 0.985, filter: 'blur(4px)' }}
              animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
              exit={{ opacity: 0, scale: 0.985, filter: 'blur(4px)' }}
              transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
            >
              <IsometricSolarHomeStage
                sample={sample}
                flow={flow}
                frozen={frozen}
                isLight={isLight}
                batteryKwh={batteryKwh}
                arrayKwp={arrayKwp}
                inverterLabel={inverterLabel}
                onSelectNode={onSelectNode}
              />
            </motion.div>
          ) : (
            <motion.div
              key="flow-schematic"
              initial={{ opacity: 0, scale: 0.985, filter: 'blur(4px)' }}
              animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
              exit={{ opacity: 0, scale: 0.985, filter: 'blur(4px)' }}
              transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
            >
              <BusSchematicView
                sample={sample}
                flow={flow}
                frozen={frozen}
                batteryKwh={batteryKwh}
                onSelectNode={onSelectNode}
              />
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </section>
  );
}
