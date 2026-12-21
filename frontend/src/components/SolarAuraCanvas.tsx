import { useEffect, useRef } from 'react';

interface SolarAuraCanvasProps {
  /** 'lock' = calm endless seamless loop; 'intro' = high-energy corona ignition */
  variant?: 'lock' | 'intro';
  /** Trigger an outward radial photon shockwave (e.g., on successful unlock) */
  burst?: boolean;
  className?: string;
}

interface PhotonParticle {
  angle: number;
  radius: number;
  baseRadius: number;
  speed: number;
  size: number;
  alpha: number;
  hue: 'solar' | 'emerald' | 'cyan';
  phase: number;
  orbitTilt: number;
}

/**
 * 60fps GPU-friendly HTML5 Canvas seamless solar motion-loop backdrop.
 * Renders harmonic helio-corona rings, precision azimuthal reticles, and
 * luminous orbital photon streams with subtle desktop pointer parallax.
 */
export function SolarAuraCanvas({
  variant = 'lock',
  burst = false,
  className = '',
}: SolarAuraCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const burstRef = useRef(0);
  const pointerRef = useRef({ x: 0, y: 0, tx: 0, ty: 0 });

  useEffect(() => {
    if (burst) {
      burstRef.current = 1;
    }
  }, [burst]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let rafId = 0;
    let width = 0;
    let height = 0;
    let dpr = 1;

    const particleCount = variant === 'intro' ? 84 : 64;
    const particles: PhotonParticle[] = Array.from({ length: particleCount }, (_, i) => {
      const band = i / particleCount;
      const baseRadius = 0.14 + band * 0.44 + (Math.sin(i * 12.9898) * 0.04);
      const hues: PhotonParticle['hue'][] = ['solar', 'solar', 'solar', 'emerald', 'cyan'];
      return {
        angle: (i * 2.39996) % (Math.PI * 2),
        radius: baseRadius,
        baseRadius,
        speed: (0.14 + (1 - band) * 0.24) * (i % 5 === 0 ? -0.65 : 1),
        size: 1.1 + (i % 4) * 0.55,
        alpha: 0.22 + (i % 5) * 0.13,
        hue: hues[i % hues.length],
        phase: i * 0.73,
        orbitTilt: 0.62 + (i % 7) * 0.06,
      };
    });

    function resize() {
      if (!canvas || !ctx) return;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = canvas.clientWidth || window.innerWidth;
      height = canvas.clientHeight || window.innerHeight;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    resize();
    window.addEventListener('resize', resize);

    function onPointerMove(e: PointerEvent) {
      if (width <= 0 || height <= 0) return;
      pointerRef.current.tx = (e.clientX / width - 0.5) * 2;
      pointerRef.current.ty = (e.clientY / height - 0.5) * 2;
    }

    if (variant === 'lock') {
      window.addEventListener('pointermove', onPointerMove, { passive: true });
    }

    const startMs = performance.now();
    let prevMs = startMs;

    function colorRgba(hue: PhotonParticle['hue'], a: number): string {
      if (hue === 'emerald') return `rgba(48, 209, 88, ${a})`;
      if (hue === 'cyan') return `rgba(90, 200, 250, ${a})`;
      return `rgba(255, 179, 64, ${a})`;
    }

    function drawFrame(nowMs: number) {
      if (!ctx) return;
      const dt = Math.min(0.05, (nowMs - prevMs) / 1000);
      prevMs = nowMs;
      const t = (nowMs - startMs) / 1000;

      // Smooth pointer parallax easing
      pointerRef.current.x += (pointerRef.current.tx - pointerRef.current.x) * Math.min(1, dt * 4);
      pointerRef.current.y += (pointerRef.current.ty - pointerRef.current.y) * Math.min(1, dt * 4);

      // Decay unlock shockwave burst
      if (burstRef.current > 0) {
        burstRef.current = Math.max(0, burstRef.current - dt * 1.6);
      }
      const burstBoost = burstRef.current;

      ctx.clearRect(0, 0, width, height);

      const minDim = Math.min(width, height);
      const cx = width * 0.5 + pointerRef.current.x * 22;
      const cy = height * (variant === 'intro' ? 0.48 : 0.46) + pointerRef.current.y * 16;

      // 1. Deep layered helio-corona bloom
      const pulse = 1 + Math.sin(t * 1.15) * 0.05 + burstBoost * 0.32;
      const coronaR = minDim * (variant === 'intro' ? 0.54 : 0.48) * pulse;
      const gradCore = ctx.createRadialGradient(cx, cy, 0, cx, cy, coronaR);
      gradCore.addColorStop(0, `rgba(255, 179, 64, ${variant === 'intro' ? 0.24 : 0.16 + burstBoost * 0.16})`);
      gradCore.addColorStop(0.38, `rgba(255, 138, 43, ${variant === 'intro' ? 0.10 : 0.065})`);
      gradCore.addColorStop(0.72, `rgba(48, 209, 88, ${0.035 + burstBoost * 0.05})`);
      gradCore.addColorStop(1, 'rgba(5, 5, 7, 0)');
      ctx.fillStyle = gradCore;
      ctx.fillRect(0, 0, width, height);

      // Secondary opposing cyan-emerald drift orb
      const ox = cx + Math.cos(t * 0.34) * minDim * 0.26;
      const oy = cy + Math.sin(t * 0.27) * minDim * 0.18;
      const gradOrb = ctx.createRadialGradient(ox, oy, 0, ox, oy, minDim * 0.38);
      gradOrb.addColorStop(0, 'rgba(90, 200, 250, 0.08)');
      gradOrb.addColorStop(0.55, 'rgba(48, 209, 88, 0.035)');
      gradOrb.addColorStop(1, 'rgba(5, 5, 7, 0)');
      ctx.fillStyle = gradOrb;
      ctx.fillRect(0, 0, width, height);

      // 2. Precision azimuthal reticle rings (Polestar / Braun dial language)
      const ringRadii = [0.22, 0.34, 0.46];
      ringRadii.forEach((factor, idx) => {
        const r = minDim * factor * (1 + burstBoost * (0.08 + idx * 0.04));
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(t * (idx % 2 === 0 ? 0.055 : -0.038));

        // Base hairline ring
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(255, 255, 255, ${0.055 - idx * 0.012})`;
        ctx.lineWidth = 1;
        ctx.stroke();

        // Luminous sweeping plasma arc along the ring
        const arcStart = t * (0.45 + idx * 0.18) * (idx % 2 === 0 ? 1 : -1);
        const arcSpan = 0.72 + Math.sin(t * 0.8 + idx) * 0.18;
        ctx.beginPath();
        ctx.arc(0, 0, r, arcStart, arcStart + arcSpan);
        ctx.strokeStyle =
          idx === 0
            ? `rgba(255, 179, 64, ${0.38 + burstBoost * 0.35})`
            : idx === 1
              ? `rgba(48, 209, 88, ${0.26 + burstBoost * 0.3})`
              : `rgba(90, 200, 250, ${0.20 + burstBoost * 0.25})`;
        ctx.lineWidth = idx === 0 ? 1.8 : 1.3;
        ctx.lineCap = 'round';
        ctx.stroke();

        // Subtle degree tick marks on middle ring
        if (idx === 1) {
          const ticks = 48;
          for (let k = 0; k < ticks; k++) {
            const a = (k / ticks) * Math.PI * 2;
            const major = k % 6 === 0;
            const r0 = r - (major ? 6 : 3);
            const r1 = r + (major ? 2 : 0);
            ctx.beginPath();
            ctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
            ctx.lineTo(Math.cos(a) * r1, Math.sin(a) * r1);
            ctx.strokeStyle = major ? 'rgba(255, 255, 255, 0.18)' : 'rgba(255, 255, 255, 0.065)';
            ctx.lineWidth = major ? 1.2 : 0.8;
            ctx.stroke();
          }
        }
        ctx.restore();
      });

      // 3. Orbital photon stream particles
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        if (!reducedMotion) {
          p.angle += p.speed * dt * (1 + burstBoost * 3.2);
        }
        const wave = Math.sin(t * 1.1 + p.phase) * 0.025;
        const rad = minDim * (p.baseRadius + wave + burstBoost * 0.22);
        const px = cx + Math.cos(p.angle) * rad;
        const py = cy + Math.sin(p.angle) * rad * p.orbitTilt;

        // Subtle motion trail
        const trailAngle = p.angle - p.speed * (0.14 + burstBoost * 0.2);
        const tx = cx + Math.cos(trailAngle) * rad;
        const ty = cy + Math.sin(trailAngle) * rad * p.orbitTilt;

        const shimmer = 0.68 + 0.32 * Math.sin(t * 2.2 + p.phase);
        const a = Math.min(0.95, p.alpha * shimmer * (1 + burstBoost * 0.8));

        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(px, py);
        ctx.strokeStyle = colorRgba(p.hue, a * 0.45);
        ctx.lineWidth = p.size * 0.85;
        ctx.lineCap = 'round';
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(px, py, p.size, 0, Math.PI * 2);
        ctx.fillStyle = colorRgba(p.hue, a);
        ctx.fill();
      }
      ctx.restore();

      // 4. Shockwave ring on unlock burst
      if (burstBoost > 0.01) {
        const waveR = minDim * (0.12 + (1 - burstBoost) * 0.72);
        ctx.beginPath();
        ctx.arc(cx, cy, waveR, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(255, 179, 64, ${burstBoost * 0.55})`;
        ctx.lineWidth = 2.5 * burstBoost;
        ctx.stroke();
      }

      if (!reducedMotion) {
        rafId = window.requestAnimationFrame(drawFrame);
      }
    }

    rafId = window.requestAnimationFrame(drawFrame);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
      if (variant === 'lock') {
        window.removeEventListener('pointermove', onPointerMove);
      }
    };
  }, [variant]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className={`pointer-events-none block w-full h-full ${className}`}
    />
  );
}
