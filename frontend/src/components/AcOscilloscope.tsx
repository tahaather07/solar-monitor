import { useEffect, useRef, useState } from 'react';
import { cn } from '../utils';

export interface AcOscilloscopeProps {
  gridV?: number;
  gridHz?: number;
  outV?: number;
  outHz?: number;
  outage?: boolean;
  height?: number;
  className?: string;
}

interface Palette {
  isLight: boolean;
  load: string;
  grid: string;
  danger: string;
  graticule: string;
  axis: string;
  label: string;
}

function readPalette(): Palette {
  if (typeof window === 'undefined') {
    return {
      isLight: false,
      load: '#64d2ff',
      grid: '#a5b4fc',
      danger: '#ff453a',
      graticule: 'rgba(255, 255, 255, 0.065)',
      axis: 'rgba(255, 255, 255, 0.18)',
      label: 'rgba(235, 235, 240, 0.36)',
    };
  }
  const root = document.documentElement;
  const isLight = root.getAttribute('data-theme') === 'light';
  const style = getComputedStyle(root);
  const load = style.getPropertyValue('--load').trim() || (isLight ? '#0284c7' : '#64d2ff');
  const grid = style.getPropertyValue('--grid').trim() || (isLight ? '#4f46e5' : '#a5b4fc');
  const danger = style.getPropertyValue('--danger').trim() || (isLight ? '#dc2626' : '#ff453a');

  return {
    isLight,
    load,
    grid,
    danger,
    graticule: isLight ? 'rgba(17, 17, 20, 0.07)' : 'rgba(255, 255, 255, 0.06)',
    axis: isLight ? 'rgba(17, 17, 20, 0.18)' : 'rgba(255, 255, 255, 0.17)',
    label: isLight ? 'rgba(17, 17, 20, 0.42)' : 'rgba(235, 235, 240, 0.36)',
  };
}

/**
 * 60fps HTML5 Canvas Dual-Trace AC Sine-Wave Oscilloscope.
 * Renders Inverter AC Output vs. Utility Grid Input with live amplitude & frequency scaling,
 * HiDPI DPR sharpness, ResizeObserver layout tracking, and reduced-motion support.
 */
export function AcOscilloscope({
  gridV,
  gridHz,
  outV,
  outHz,
  outage,
  height = 196,
  className,
}: AcOscilloscopeProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const staticRedrawRef = useRef<(() => void) | null>(null);

  const isOutage = Boolean(outage || (gridV !== undefined && gridV < 80));

  // Keep live telemetry in a ref so the 60fps RAF loop stays continuous across polls
  const liveRef = useRef({
    gridV: gridV ?? 0,
    gridHz: gridHz ?? 0,
    outV: outV ?? 0,
    outHz: outHz ?? 0,
    outage: isOutage,
    hasData: outV !== undefined || gridV !== undefined,
  });

  liveRef.current = {
    gridV: gridV ?? 0,
    gridHz: gridHz ?? 0,
    outV: outV ?? 0,
    outHz: outHz ?? 0,
    outage: isOutage,
    hasData: outV !== undefined || gridV !== undefined,
  };

  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReducedMotion(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let palette = readPalette();
    let width = Math.max(1, container.clientWidth);
    let drawHeight = Math.max(120, height);
    let rafId = 0;

    // Smoothly interpolated visual parameters
    let smoothOutAmp = liveRef.current.outV > 10 ? Math.min(1.22, liveRef.current.outV / 230) : 0;
    let smoothGridAmp =
      !liveRef.current.outage && liveRef.current.gridV >= 80
        ? Math.min(1.22, liveRef.current.gridV / 230)
        : 0;
    let phaseOut = 0;
    let phaseGrid = 0.28; // Subtle initial phase offset so overlapping waves stay legible
    let lastTs = performance.now();

    function resize() {
      if (!container || !canvas || !ctx) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      width = Math.max(1, container.clientWidth);
      drawHeight = Math.max(120, height);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(drawHeight * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${drawHeight}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    resize();

    const ro = new ResizeObserver(() => {
      resize();
      if (reducedMotion) {
        drawFrame(performance.now(), 0);
      }
    });
    ro.observe(container);

    const mo = new MutationObserver(() => {
      palette = readPalette();
      if (reducedMotion) {
        drawFrame(performance.now(), 0);
      }
    });
    mo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });

    function drawFrame(now: number, dtSec: number) {
      if (!ctx) return;
      const live = liveRef.current;

      const targetOutAmp = live.outV > 10 ? Math.min(1.22, live.outV / 230) : 0;
      const targetGridAmp = !live.outage && live.gridV >= 80 ? Math.min(1.22, live.gridV / 230) : 0;

      if (dtSec > 0) {
        const lerp = 1 - Math.exp(-dtSec * 6);
        smoothOutAmp += (targetOutAmp - smoothOutAmp) * lerp;
        smoothGridAmp += (targetGridAmp - smoothGridAmp) * lerp;

        const outFreqRatio = live.outHz > 10 ? live.outHz / 50 : 1;
        const gridFreqRatio = live.gridHz > 10 ? live.gridHz / 50 : outFreqRatio;

        // Base visual sweep speed ~1.35 cycles/sec scaled by actual Hz/50
        const baseRadPerSec = Math.PI * 2.55;
        phaseOut += dtSec * baseRadPerSec * outFreqRatio;

        // If grid frequency differs from output, show realistic slow phase slip;
        // otherwise keep gentle subtle phase offset so both sine waves remain visible.
        const freqDiff = gridFreqRatio - outFreqRatio;
        if (Math.abs(freqDiff) > 0.0005) {
          phaseGrid += dtSec * baseRadPerSec * (outFreqRatio + freqDiff * 6);
        } else {
          phaseGrid = phaseOut + 0.28;
        }
      } else {
        smoothOutAmp = targetOutAmp;
        smoothGridAmp = targetGridAmp;
      }

      const w = width;
      const h = drawHeight;
      const midY = h * 0.54;
      const maxAmpPx = h * 0.29; // Leaves generous room for top badges & bottom ticks

      ctx.clearRect(0, 0, w, h);

      // 1. Graticule grid (8 vertical divisions, 4 horizontal voltage divisions)
      const vCols = w < 420 ? 6 : 10;
      ctx.save();
      ctx.lineWidth = 1;
      ctx.strokeStyle = palette.graticule;

      for (let i = 1; i < vCols; i++) {
        const x = Math.round((w / vCols) * i) + 0.5;
        ctx.beginPath();
        ctx.moveTo(x, 8);
        ctx.lineTo(x, h - 8);
        ctx.stroke();
      }

      const hOffsets = [-1, -0.5, 0.5, 1];
      for (const mult of hOffsets) {
        const y = Math.round(midY + mult * maxAmpPx) + 0.5;
        ctx.beginPath();
        ctx.moveTo(8, y);
        ctx.lineTo(w - 8, y);
        ctx.stroke();
      }

      // Horizontal zero-crossing axis
      ctx.strokeStyle = palette.axis;
      ctx.beginPath();
      ctx.moveTo(8, Math.round(midY) + 0.5);
      ctx.lineTo(w - 8, Math.round(midY) + 0.5);
      ctx.stroke();

      // Subtle center-axis tick marks
      const tickStep = Math.max(18, w / 32);
      for (let x = 16; x < w - 16; x += tickStep) {
        ctx.beginPath();
        ctx.moveTo(Math.round(x) + 0.5, midY - 2.5);
        ctx.lineTo(Math.round(x) + 0.5, midY + 2.5);
        ctx.stroke();
      }

      // Left-edge voltage guide captions (+230V / 0V / -230V)
      ctx.font = '600 9.5px "SF Mono", ui-monospace, Menlo, monospace';
      ctx.fillStyle = palette.label;
      ctx.textBaseline = 'middle';
      ctx.fillText('+230V', 10, midY - maxAmpPx);
      ctx.fillText('0V', 10, midY - 8);
      ctx.fillText('−230V', 10, midY + maxAmpPx);
      ctx.restore();

      const cycles = w < 420 ? 2.25 : 3.2;
      const stepPx = Math.max(2, Math.floor(w / 180));

      // 2. Trace 2 — Utility Grid Input (or Outage Red Dashed Flatline)
      if (live.outage || smoothGridAmp < 0.04) {
        ctx.save();
        const pulse = dtSec > 0 ? 0.65 + 0.35 * Math.sin(now * 0.0055) : 0.85;
        ctx.strokeStyle = palette.danger;
        ctx.globalAlpha = live.hasData ? pulse : 0.35;
        ctx.lineWidth = 2;
        ctx.setLineDash([7, 6]);
        ctx.shadowColor = palette.danger;
        ctx.shadowBlur = palette.isLight ? 4 : 10;
        ctx.beginPath();
        ctx.moveTo(10, midY);
        ctx.lineTo(w - 10, midY);
        ctx.stroke();
        ctx.restore();
      } else {
        const gridAmpPx = smoothGridAmp * maxAmpPx;
        const gridCycles = cycles * (live.gridHz > 10 ? live.gridHz / 50 : 1);

        ctx.save();
        // Soft outer glow
        ctx.strokeStyle = palette.grid;
        ctx.globalAlpha = palette.isLight ? 0.72 : 0.78;
        ctx.lineWidth = 2;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.shadowColor = palette.grid;
        ctx.shadowBlur = palette.isLight ? 4 : 12;
        ctx.beginPath();
        for (let x = 0; x <= w; x += stepPx) {
          const theta = (x / w) * Math.PI * 2 * gridCycles - phaseGrid;
          const y = midY - Math.sin(theta) * gridAmpPx;
          if (x === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
        ctx.restore();
      }

      // 3. Trace 1 — Inverter AC Output (Pure glowing cyan sine wave)
      if (smoothOutAmp >= 0.02) {
        const outAmpPx = smoothOutAmp * maxAmpPx;
        const outCycles = cycles * (live.outHz > 10 ? live.outHz / 50 : 1);

        // Subtle translucent area ribbon for depth
        ctx.save();
        const grad = ctx.createLinearGradient(0, midY - outAmpPx, 0, midY + outAmpPx);
        grad.addColorStop(0, palette.isLight ? 'rgba(2, 132, 199, 0.14)' : 'rgba(100, 210, 255, 0.14)');
        grad.addColorStop(0.5, 'rgba(100, 210, 255, 0)');
        grad.addColorStop(1, palette.isLight ? 'rgba(2, 132, 199, 0.14)' : 'rgba(100, 210, 255, 0.14)');

        ctx.beginPath();
        ctx.moveTo(0, midY);
        for (let x = 0; x <= w; x += stepPx) {
          const theta = (x / w) * Math.PI * 2 * outCycles - phaseOut;
          const y = midY - Math.sin(theta) * outAmpPx;
          ctx.lineTo(x, y);
        }
        ctx.lineTo(w, midY);
        ctx.closePath();
        ctx.fillStyle = grad;
        ctx.fill();
        ctx.restore();

        // Main glowing waveform trace
        ctx.save();
        ctx.strokeStyle = palette.load;
        ctx.lineWidth = 2.4;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.shadowColor = palette.load;
        ctx.shadowBlur = palette.isLight ? 6 : 16;
        ctx.beginPath();
        for (let x = 0; x <= w; x += stepPx) {
          const theta = (x / w) * Math.PI * 2 * outCycles - phaseOut;
          const y = midY - Math.sin(theta) * outAmpPx;
          if (x === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();

        // Crisp inner core highlight
        ctx.shadowBlur = 0;
        ctx.strokeStyle = palette.isLight ? palette.load : 'rgba(224, 247, 255, 0.82)';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.restore();
      }
    }

    staticRedrawRef.current = () => drawFrame(performance.now(), 0);

    if (reducedMotion) {
      drawFrame(performance.now(), 0);
    } else {
      const tick = (now: number) => {
        const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
        lastTs = now;
        drawFrame(now, dt);
        rafId = requestAnimationFrame(tick);
      };
      rafId = requestAnimationFrame(tick);
    }

    return () => {
      staticRedrawRef.current = null;
      cancelAnimationFrame(rafId);
      ro.disconnect();
      mo.disconnect();
    };
  }, [height, reducedMotion]);

  // Re-render static waveform immediately when telemetry updates in reduced-motion mode
  useEffect(() => {
    if (reducedMotion) {
      staticRedrawRef.current?.();
    }
  }, [reducedMotion, gridV, gridHz, outV, outHz, isOutage]);

  const outLabel =
    outV !== undefined && outHz !== undefined
      ? `OUT ${outV.toFixed(1)}V · ${outHz.toFixed(2)}Hz`
      : 'OUT — V · — Hz';

  const gridLabel = isOutage
    ? `GRID OUTAGE · ${Math.round(gridV ?? 0)}V`
    : gridV !== undefined && gridHz !== undefined
      ? `GRID ${gridV.toFixed(1)}V · ${gridHz.toFixed(2)}Hz`
      : 'GRID — V · — Hz';

  return (
    <div
      ref={containerRef}
      data-no-page-swipe="true"
      style={{ height }}
      className={cn(
        'relative w-full rounded-2xl glass-well overflow-hidden select-none',
        className
      )}
    >
      <canvas
        ref={canvasRef}
        aria-label={`AC Oscilloscope. ${outLabel}. ${gridLabel}.`}
        className="block w-full h-full"
      />

      {/* Floating Glass Legend Badges */}
      <div className="pointer-events-none absolute top-2.5 inset-x-2.5 flex flex-wrap items-center justify-between gap-1.5">
        <div
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10.5px] sm:text-[11px] font-semibold mono glass-pill"
          style={{ color: 'var(--txt-1)' }}
        >
          <span
            className="w-2 h-2 rounded-full shrink-0"
            style={{
              backgroundColor: 'var(--load)',
              boxShadow: '0 0 8px var(--load)',
            }}
          />
          <span className="truncate">{outLabel}</span>
        </div>

        <div
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10.5px] sm:text-[11px] font-semibold mono glass-pill"
          style={{ color: isOutage ? 'var(--danger)' : 'var(--txt-1)' }}
        >
          <span
            className={cn('w-2 h-2 rounded-full shrink-0', isOutage && 'animate-warn-dot')}
            style={{
              backgroundColor: isOutage ? 'var(--danger)' : 'var(--grid)',
              boxShadow: `0 0 8px ${isOutage ? 'var(--danger)' : 'var(--grid)'}`,
            }}
          />
          <span className="truncate">{gridLabel}</span>
        </div>
      </div>

      {/* Subtle Oscilloscope Timebase Indicator */}
      <div
        className="pointer-events-none absolute bottom-2 right-3 mono text-[9.5px] tracking-wide uppercase"
        style={{ color: 'var(--txt-3)' }}
      >
        {reducedMotion ? 'Static Waveform' : 'Pure Sine · 50Hz Ref'}
      </div>
    </div>
  );
}
