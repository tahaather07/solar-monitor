import { useEffect, useRef, useState } from 'react';
import { cn } from '../utils';

export interface LiquidBatteryTankProps {
  soc: number;
  watts?: number;
  reserveSoc?: number;
  cutoffSoc?: number;
  width?: number;
  height?: number;
  className?: string;
}

interface Bubble {
  x: number; // normalized 0..1 inside inner chamber
  y: number; // normalized 0..1 (0 = bottom, 1 = liquid top)
  r: number;
  speed: number;
  wobblePhase: number;
  wobbleAmp: number;
  alpha: number;
}

interface Palette {
  top: string;
  mid: string;
  deep: string;
  crest: string;
  backWave: string;
  glow: string;
  textAccent: string;
}

function getSocPalette(soc: number): Palette {
  if (soc <= 18) {
    return {
      top: 'rgba(255, 105, 97, 0.94)',
      mid: 'rgba(255, 69, 58, 0.88)',
      deep: 'rgba(153, 27, 27, 0.92)',
      crest: 'rgba(255, 200, 196, 0.85)',
      backWave: 'rgba(220, 38, 38, 0.44)',
      glow: 'rgba(255, 69, 58, 0.34)',
      textAccent: '#ff6961',
    };
  }
  if (soc <= 35) {
    return {
      top: 'rgba(255, 205, 96, 0.94)',
      mid: 'rgba(255, 179, 64, 0.88)',
      deep: 'rgba(180, 83, 9, 0.90)',
      crest: 'rgba(255, 243, 196, 0.88)',
      backWave: 'rgba(217, 119, 6, 0.42)',
      glow: 'rgba(255, 179, 64, 0.32)',
      textAccent: '#ffb340',
    };
  }
  return {
    top: 'rgba(74, 232, 128, 0.92)',
    mid: 'rgba(48, 209, 88, 0.86)',
    deep: 'rgba(5, 122, 85, 0.92)',
    crest: 'rgba(209, 250, 229, 0.90)',
    backWave: 'rgba(16, 185, 129, 0.40)',
    glow: 'rgba(48, 209, 88, 0.34)',
    textAccent: '#30d158',
  };
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function createBubbles(count: number): Bubble[] {
  const out: Bubble[] = [];
  for (let i = 0; i < count; i++) {
    out.push({
      x: 0.14 + Math.random() * 0.72,
      y: Math.random(),
      r: 1.2 + Math.random() * 2.1,
      speed: 0.22 + Math.random() * 0.34,
      wobblePhase: Math.random() * Math.PI * 2,
      wobbleAmp: 1.4 + Math.random() * 2.6,
      alpha: 0.35 + Math.random() * 0.45,
    });
  }
  return out;
}

export function LiquidBatteryTank({
  soc,
  watts = 0,
  reserveSoc = 20,
  cutoffSoc = 15,
  width = 96,
  height = 148,
  className,
}: LiquidBatteryTankProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const clampedSoc = Math.max(0, Math.min(100, Number.isFinite(soc) ? soc : 0));

  // Keep live targets in refs so the 60fps loop doesn't tear down on every telemetry tick
  const targetRef = useRef({ soc: clampedSoc, watts, reserveSoc, cutoffSoc });
  targetRef.current = { soc: clampedSoc, watts, reserveSoc, cutoffSoc };

  const displaySocRef = useRef(clampedSoc);
  const bubblesRef = useRef<Bubble[]>(createBubbles(14));
  const staticRedrawRef = useRef<(() => void) | null>(null);
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReducedMotion(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let lastTime = performance.now();
    let phase = 0;
    let shimmerOffset = 0;

    const renderFrame = (now: number, animate: boolean) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;

      const dpr = Math.min(3, window.devicePixelRatio || 1);
      const targetPixelW = Math.round(width * dpr);
      const targetPixelH = Math.round(height * dpr);
      if (canvas.width !== targetPixelW || canvas.height !== targetPixelH) {
        canvas.width = targetPixelW;
        canvas.height = targetPixelH;
      }

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, width, height);

      const isLight =
        typeof document !== 'undefined' &&
        document.documentElement.getAttribute('data-theme') === 'light';

      const { soc: targetSoc, watts: liveW, reserveSoc: resSoc, cutoffSoc: cutSoc } = targetRef.current;

      if (animate) {
        displaySocRef.current += (targetSoc - displaySocRef.current) * Math.min(1, dt * 6);
        if (Math.abs(targetSoc - displaySocRef.current) < 0.05) {
          displaySocRef.current = targetSoc;
        }
      } else {
        displaySocRef.current = targetSoc;
      }

      const curSoc = displaySocRef.current;
      const charging = liveW > 25;
      const discharging = liveW < -25;
      const powerFactor = Math.min(2.2, Math.max(0.4, Math.abs(liveW) / 1600));
      const palette = getSocPalette(curSoc);

      if (animate) {
        const waveSpeed = charging ? 2.6 + powerFactor * 1.1 : discharging ? 2.1 + powerFactor * 0.7 : 1.35;
        phase += dt * waveSpeed;
        shimmerOffset = (shimmerOffset + dt * (0.45 + powerFactor * 0.25)) % 1;
      }

      // Vessel geometry
      const capH = Math.max(7, Math.round(height * 0.062));
      const capW = Math.round(width * 0.38);
      const capX = (width - capW) / 2;
      const capY = 2;

      const bodyX = 3;
      const bodyY = capY + capH + 1.5;
      const bodyW = width - 6;
      const bodyH = height - bodyY - 3;
      const bodyR = Math.min(18, bodyW * 0.21);

      const pad = 3.5;
      const innerX = bodyX + pad;
      const innerY = bodyY + pad;
      const innerW = bodyW - pad * 2;
      const innerH = bodyH - pad * 2;
      const innerR = Math.max(6, bodyR - pad);

      // 1. Top battery terminal cap
      const capGrad = ctx.createLinearGradient(capX, capY, capX + capW, capY + capH);
      if (isLight) {
        capGrad.addColorStop(0, 'rgba(180, 184, 194, 0.78)');
        capGrad.addColorStop(0.5, 'rgba(255, 255, 255, 0.94)');
        capGrad.addColorStop(1, 'rgba(160, 166, 178, 0.75)');
      } else {
        capGrad.addColorStop(0, 'rgba(255, 255, 255, 0.16)');
        capGrad.addColorStop(0.45, 'rgba(255, 255, 255, 0.34)');
        capGrad.addColorStop(1, 'rgba(255, 255, 255, 0.12)');
      }
      drawRoundedRect(ctx, capX, capY, capW, capH + 2, 4);
      ctx.fillStyle = capGrad;
      ctx.fill();
      ctx.strokeStyle = isLight ? 'rgba(0,0,0,0.12)' : 'rgba(255,255,255,0.28)';
      ctx.lineWidth = 1;
      ctx.stroke();

      // 2. Outer frosted vessel shell background
      drawRoundedRect(ctx, bodyX, bodyY, bodyW, bodyH, bodyR);
      const shellGrad = ctx.createLinearGradient(bodyX, bodyY, bodyX + bodyW, bodyY + bodyH);
      if (isLight) {
        shellGrad.addColorStop(0, 'rgba(255, 255, 255, 0.72)');
        shellGrad.addColorStop(1, 'rgba(226, 230, 238, 0.56)');
      } else {
        shellGrad.addColorStop(0, 'rgba(28, 28, 34, 0.76)');
        shellGrad.addColorStop(1, 'rgba(10, 10, 14, 0.88)');
      }
      ctx.fillStyle = shellGrad;
      ctx.fill();

      // 3. Inner liquid chamber clipped
      ctx.save();
      drawRoundedRect(ctx, innerX, innerY, innerW, innerH, innerR);
      ctx.clip();

      // Subtle inner backdrop glow
      if (curSoc > 1) {
        const bgGlow = ctx.createRadialGradient(
          innerX + innerW * 0.5,
          innerY + innerH * (1 - curSoc / 100),
          4,
          innerX + innerW * 0.5,
          innerY + innerH * 0.65,
          innerH * 0.78
        );
        bgGlow.addColorStop(0, palette.glow);
        bgGlow.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = bgGlow;
        ctx.fillRect(innerX, innerY, innerW, innerH);
      }

      // Compute liquid surface Y
      const fillFrac = curSoc / 100;
      const surfaceY = innerY + innerH * (1 - fillFrac);
      const edgeTaper = Math.min(1, curSoc / 5, (100 - curSoc) / 4);
      const baseAmp = !animate ? 0 : (charging || discharging ? 3.4 : 2.0) * edgeTaper;

      if (curSoc > 0.3) {
        // Back harmonic wave
        ctx.beginPath();
        ctx.moveTo(innerX, innerY + innerH + 2);
        const steps = Math.max(24, Math.round(innerW / 3));
        for (let i = 0; i <= steps; i++) {
          const t = i / steps;
          const x = innerX + t * innerW;
          const y =
            surfaceY +
            Math.sin(t * Math.PI * 2.1 - phase * 0.85 + 1.1) * (baseAmp * 0.85) +
            Math.cos(t * Math.PI * 3.4 + phase * 0.55) * (baseAmp * 0.35);
          ctx.lineTo(x, y);
        }
        ctx.lineTo(innerX + innerW, innerY + innerH + 2);
        ctx.closePath();
        ctx.fillStyle = palette.backWave;
        ctx.fill();

        // Front primary dual-sine liquid fill
        ctx.beginPath();
        ctx.moveTo(innerX, innerY + innerH + 2);
        const frontPoints: Array<[number, number]> = [];
        for (let i = 0; i <= steps; i++) {
          const t = i / steps;
          const x = innerX + t * innerW;
          const y =
            surfaceY +
            Math.sin(t * Math.PI * 2.2 + phase) * baseAmp +
            Math.sin(t * Math.PI * 4.1 - phase * 1.35) * (baseAmp * 0.35);
          frontPoints.push([x, y]);
          ctx.lineTo(x, y);
        }
        ctx.lineTo(innerX + innerW, innerY + innerH + 2);
        ctx.closePath();

        const liqGrad = ctx.createLinearGradient(0, surfaceY - 4, 0, innerY + innerH);
        liqGrad.addColorStop(0, palette.top);
        liqGrad.addColorStop(0.35, palette.mid);
        liqGrad.addColorStop(1, palette.deep);
        ctx.fillStyle = liqGrad;
        ctx.fill();

        // Clip inside liquid body for bubbles & downward discharge shimmer
        ctx.save();
        ctx.clip();

        // Rising luminous energy bubbles when charging
        if (charging && animate) {
          const bubbles = bubblesRef.current;
          const liqH = Math.max(8, innerY + innerH - surfaceY);
          for (const b of bubbles) {
            b.y += dt * b.speed * (0.85 + powerFactor * 0.55);
            if (b.y > 1.04) {
              b.y = -0.04;
              b.x = 0.14 + Math.random() * 0.72;
              b.r = 1.2 + Math.random() * 2.0;
            }
            const bx =
              innerX +
              b.x * innerW +
              Math.sin(phase * 1.4 + b.wobblePhase + b.y * 5) * b.wobbleAmp;
            const by = innerY + innerH - b.y * liqH;
            const fadeTop = b.y > 0.82 ? Math.max(0, (1 - b.y) / 0.18) : 1;
            const fadeBot = b.y < 0.1 ? Math.max(0, b.y / 0.1) : 1;
            const alpha = b.alpha * fadeTop * fadeBot;
            if (alpha > 0.02) {
              const radGrad = ctx.createRadialGradient(bx, by, 0, bx, by, b.r * 2.1);
              radGrad.addColorStop(0, `rgba(255, 255, 255, ${alpha})`);
              radGrad.addColorStop(0.55, `rgba(220, 255, 238, ${alpha * 0.55})`);
              radGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
              ctx.fillStyle = radGrad;
              ctx.beginPath();
              ctx.arc(bx, by, b.r * 2.1, 0, Math.PI * 2);
              ctx.fill();
            }
          }
        }

        // Subtle downward shimmer pulse when discharging
        if (discharging && animate) {
          const liqH = Math.max(12, innerY + innerH - surfaceY);
          const bandH = Math.max(16, liqH * 0.34);
          const bandY = surfaceY - bandH + shimmerOffset * (liqH + bandH * 1.6);
          const shimGrad = ctx.createLinearGradient(0, bandY, 0, bandY + bandH);
          shimGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
          shimGrad.addColorStop(0.5, 'rgba(255, 255, 255, 0.16)');
          shimGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
          ctx.fillStyle = shimGrad;
          ctx.fillRect(innerX, bandY, innerW, bandH);
        }

        ctx.restore();

        // Luminous wave crest rim line
        if (curSoc < 99.2 && frontPoints.length > 1) {
          ctx.beginPath();
          ctx.moveTo(frontPoints[0][0], frontPoints[0][1]);
          for (let i = 1; i < frontPoints.length; i++) {
            ctx.lineTo(frontPoints[i][0], frontPoints[i][1]);
          }
          ctx.strokeStyle = palette.crest;
          ctx.lineWidth = 1.6;
          ctx.stroke();
        }
      }

      // 4. Horizontal dashed threshold markers (reserveSoc & cutoffSoc)
      const drawThreshold = (pct: number, color: string) => {
        if (pct <= 0 || pct >= 100) return;
        const y = Math.round(innerY + innerH * (1 - pct / 100)) + 0.5;
        ctx.save();
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(innerX + 4, y);
        ctx.lineTo(innerX + innerW - 4, y);
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.restore();
      };

      drawThreshold(
        resSoc,
        isLight ? 'rgba(217, 119, 6, 0.65)' : 'rgba(255, 179, 64, 0.55)'
      );
      drawThreshold(
        cutSoc,
        isLight ? 'rgba(220, 38, 38, 0.68)' : 'rgba(255, 69, 58, 0.62)'
      );

      // 5. Inner specular glass reflections
      const leftSpec = ctx.createLinearGradient(innerX, 0, innerX + innerW * 0.34, 0);
      leftSpec.addColorStop(0, isLight ? 'rgba(255,255,255,0.52)' : 'rgba(255,255,255,0.20)');
      leftSpec.addColorStop(0.55, isLight ? 'rgba(255,255,255,0.12)' : 'rgba(255,255,255,0.04)');
      leftSpec.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = leftSpec;
      ctx.fillRect(innerX + 2, innerY + 4, innerW * 0.32, innerH - 8);

      const rightRim = ctx.createLinearGradient(innerX + innerW * 0.82, 0, innerX + innerW, 0);
      rightRim.addColorStop(0, 'rgba(255,255,255,0)');
      rightRim.addColorStop(1, isLight ? 'rgba(255,255,255,0.34)' : 'rgba(255,255,255,0.10)');
      ctx.fillStyle = rightRim;
      ctx.fillRect(innerX + innerW * 0.82, innerY + 4, innerW * 0.18, innerH - 8);

      ctx.restore(); // end inner clip

      // 6. Outer crisp glass rim & top specular highlight
      drawRoundedRect(ctx, bodyX + 0.5, bodyY + 0.5, bodyW - 1, bodyH - 1, bodyR);
      ctx.strokeStyle = isLight ? 'rgba(255, 255, 255, 0.92)' : 'rgba(255, 255, 255, 0.24)';
      ctx.lineWidth = 1.25;
      ctx.stroke();

      // Subtle outer dark hairline on light theme for definition
      if (isLight) {
        drawRoundedRect(ctx, bodyX, bodyY, bodyW, bodyH, bodyR);
        ctx.strokeStyle = 'rgba(17, 17, 20, 0.12)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }

      ctx.restore();

      if (animate) {
        rafId = window.requestAnimationFrame((t) => renderFrame(t, true));
      }
    };

    if (reducedMotion) {
      const redraw = () => renderFrame(performance.now(), false);
      staticRedrawRef.current = redraw;
      redraw();
      const mo = new MutationObserver(redraw);
      mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
      return () => {
        staticRedrawRef.current = null;
        mo.disconnect();
      };
    }

    staticRedrawRef.current = null;
    rafId = window.requestAnimationFrame((t) => renderFrame(t, true));
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [width, height, reducedMotion]);

  // Redraw static snapshot on prop updates when reduced motion is active
  useEffect(() => {
    if (reducedMotion) {
      staticRedrawRef.current?.();
    }
  }, [reducedMotion, clampedSoc, watts, reserveSoc, cutoffSoc]);

  const charging = watts > 25;
  const discharging = watts < -25;
  const fontSize = Math.max(16, Math.round(width * 0.23));

  return (
    <div
      className={cn('relative inline-flex items-center justify-center select-none shrink-0', className)}
      style={{ width, height }}
      role="img"
      aria-label={`Battery charge level ${Math.round(clampedSoc)} percent${
        charging ? ', charging' : discharging ? ', discharging' : ''
      }`}
    >
      <canvas
        ref={canvasRef}
        style={{ width, height }}
        className="block"
      />

      {/* Crisp center SOC readout overlay */}
      <div
        className="pointer-events-none absolute inset-x-0 bottom-0 flex flex-col items-center justify-center"
        style={{ top: Math.max(8, Math.round(height * 0.08)) }}
      >
        <span
          className="font-bold tracking-tight tabular leading-none text-white"
          style={{
            fontSize,
            textShadow: '0 1px 10px rgba(0,0,0,0.68), 0 0 2px rgba(0,0,0,0.85)',
          }}
        >
          {Math.round(clampedSoc)}
          <span className="text-[0.62em] font-semibold opacity-90 ml-0.5">%</span>
        </span>
        {(charging || discharging) && (
          <span
            className="mt-1 px-1.5 py-[1px] rounded-full text-[8.5px] font-bold uppercase tracking-wider mono"
            style={{
              background: 'rgba(0, 0, 0, 0.42)',
              color: charging ? '#6ee7b7' : '#fda4af',
              backdropFilter: 'blur(4px)',
            }}
          >
            {charging ? '⚡ CHG' : '▼ USE'}
          </span>
        )}
      </div>
    </div>
  );
}
