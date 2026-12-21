import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { ZoomSeriesResponse } from '../types';

export interface ScrollableZoomState {
  scrollerRef: RefObject<HTMLDivElement | null>;
  chartWidth: number;
  chartHeight: number;
  scale: number;
  isZoomed: boolean;
  visStartFrac: number;
  visEndFrac: number;
  reset: () => void;
}

/**
 * Native Apple/TradingView-style continuous pinch-to-zoom scrollable timeline hook.
 * - Zero buttons, zero sliders — pure gesture UX.
 * - Mobile: 2-finger pinch continuously scales chart width anchored between your fingers;
 *   lifting fingers leaves a native momentum-scrollable horizontal timeline (`overflow-x: auto`).
 * - Desktop: trackpad pinch (Ctrl+wheel) continuously zooms anchored at cursor;
 *   horizontal two-finger scroll pans smoothly.
 * - Double-tap (or pinch back to 1x) resets cleanly to full timeline.
 */
export function useScrollableChartZoom(
  pointCount: number,
  resetKey: string,
  defaultHeight = 240,
  maxScaleCap = 14
): ScrollableZoomState {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const [viewportWidth, setViewportWidth] = useState(340);
  const [chartHeight, setChartHeight] = useState(defaultHeight);
  const [scale, setScale] = useState(1);
  const [visFrac, setVisFrac] = useState<[number, number]>([0, 1]);

  const scaleRef = useRef(1);
  const pendingScrollLeftRef = useRef<number | null>(null);
  const lastTapRef = useRef(0);

  // Measure visible viewport width & height
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const update = () => {
      if (el.clientWidth > 0) setViewportWidth(el.clientWidth);
      if (el.clientHeight > 0) setChartHeight(el.clientHeight);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Reset zoom when switching chart mode or history range/date
  useEffect(() => {
    scaleRef.current = 1;
    pendingScrollLeftRef.current = 0;
    setScale(1);
    setVisFrac([0, 1]);
  }, [resetKey]);

  // Apply focal-point scrollLeft synchronously right after width update paints & update visible fraction
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    if (pendingScrollLeftRef.current !== null) {
      el.scrollLeft = Math.max(0, pendingScrollLeftRef.current);
      pendingScrollLeftRef.current = null;
    }
    const totalW = Math.max(1, Math.round(viewportWidth * scale));
    if (scale <= 1.04) {
      setVisFrac([0, 1]);
    } else {
      const s = Math.max(0, Math.min(1, el.scrollLeft / totalW));
      const e = Math.max(s, Math.min(1, (el.scrollLeft + el.clientWidth) / totalW));
      setVisFrac([s, e]);
    }
  }, [scale, viewportWidth]);

  // Track horizontal scroll position smoothly so Y-axes auto-scale to the visible window
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    let rafId = 0;
    const onScroll = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        const totalW = Math.max(1, el.scrollWidth);
        if (scaleRef.current <= 1.04 || totalW <= el.clientWidth + 2) {
          setVisFrac([0, 1]);
          return;
        }
        const s = Math.max(0, Math.min(1, el.scrollLeft / totalW));
        const e = Math.max(s, Math.min(1, (el.scrollLeft + el.clientWidth) / totalW));
        setVisFrac([s, e]);
      });
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      el.removeEventListener('scroll', onScroll);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, []);

  // Appropriate upper zoom limit: scales smoothly all the way down to sub-minute/minute detail
  const maxScale = Math.max(
    4,
    Math.min(maxScaleCap, (Math.max(24, pointCount) * 64) / Math.max(280, viewportWidth))
  );

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;

    let pinching = false;
    let startDist = 0;
    let startScale = 1;
    let contentFocalX = 0;
    let screenFocalX = 0;

    const getDist = (t1: Touch, t2: Touch) =>
      Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);

    const applyZoom = (nextRaw: number, focalScreenX: number, baseScrollLeft: number, baseScale: number) => {
      const next = Math.max(1, Math.min(maxScale, nextRaw));
      const snapped = next < 1.03 ? 1 : Number(next.toFixed(3));
      const contentX = baseScrollLeft + focalScreenX;
      const targetScroll = snapped === 1 ? 0 : (contentX / baseScale) * snapped - focalScreenX;
      scaleRef.current = snapped;
      pendingScrollLeftRef.current = targetScroll;
      setScale(snapped);
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        // Prevent Android Chrome from hijacking pinch into page-level browser zoom
        e.preventDefault();
        pinching = true;
        startDist = Math.max(10, getDist(e.touches[0], e.touches[1]));
        startScale = scaleRef.current;
        const rect = el.getBoundingClientRect();
        const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
        screenFocalX = Math.max(0, Math.min(rect.width, midX - rect.left));
        contentFocalX = el.scrollLeft + screenFocalX;
      } else if (e.touches.length === 1) {
        pinching = false;
        const now = Date.now();
        if (now - lastTapRef.current < 280 && scaleRef.current > 1.05) {
          scaleRef.current = 1;
          pendingScrollLeftRef.current = 0;
          setScale(1);
          lastTapRef.current = 0;
        } else {
          lastTapRef.current = now;
        }
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      if (pinching && e.touches.length === 2) {
        e.preventDefault();
        const dist = getDist(e.touches[0], e.touches[1]);
        const rect = el.getBoundingClientRect();
        const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
        const curFocalX = Math.max(0, Math.min(rect.width, midX - rect.left));
        const nextScale = startScale * (dist / startDist);
        const clamped = Math.max(1, Math.min(maxScale, nextScale));
        const snapped = clamped < 1.03 ? 1 : Number(clamped.toFixed(3));
        const targetScroll = snapped === 1 ? 0 : (contentFocalX / startScale) * snapped - curFocalX;
        scaleRef.current = snapped;
        pendingScrollLeftRef.current = targetScroll;
        setScale(snapped);
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) {
        pinching = false;
      }
    };

    // Desktop trackpad pinch (ctrlKey=true on Chrome/Safari/Firefox)
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const rect = el.getBoundingClientRect();
        const focalX = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
        const factor = Math.exp(-e.deltaY * 0.01);
        applyZoom(scaleRef.current * factor, focalX, el.scrollLeft, scaleRef.current);
      }
    };

    el.addEventListener('touchstart', onTouchStart, { passive: false });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', onTouchEnd, { passive: true });
    el.addEventListener('wheel', onWheel, { passive: false });

    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
      el.removeEventListener('wheel', onWheel);
    };
  }, [maxScale]);

  const reset = () => {
    scaleRef.current = 1;
    pendingScrollLeftRef.current = 0;
    setScale(1);
  };

  const chartWidth = Math.max(viewportWidth, Math.round(viewportWidth * scale));

  return {
    scrollerRef,
    chartWidth,
    chartHeight,
    scale,
    isZoomed: scale > 1.04,
    visStartFrac: visFrac[0],
    visEndFrac: visFrac[1],
    reset,
  };
}

/** Return the visible slice of chart data based on horizontal scroll & zoom. */
export function getVisibleSlice<T>(data: T[], startFrac: number, endFrac: number): T[] {
  if (data.length <= 2 || (startFrac <= 0.005 && endFrac >= 0.995)) return data;
  const s = Math.max(0, Math.floor(startFrac * (data.length - 1)));
  const e = Math.min(data.length - 1, Math.ceil(endFrac * (data.length - 1)));
  return data.slice(s, Math.max(s + 1, e + 1));
}

/** Compute clean dynamic [min, max] SOC% bounds when zoomed in (0..100 at 1x). */
export function computeSocDomain(socs: Array<number | null | undefined>, isZoomed: boolean): [number, number] {
  if (!isZoomed) return [0, 100];
  const valid = socs.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  if (!valid.length) return [0, 100];
  let lo = Math.min(...valid);
  let hi = Math.max(...valid);
  const pad = Math.max(2, Math.round((hi - lo) * 0.25));
  lo = Math.max(0, Math.floor((lo - pad) / 4) * 4);
  hi = Math.min(100, Math.ceil((hi + pad) / 4) * 4);
  if (hi - lo < 12) {
    const mid = Math.round((lo + hi) / 2);
    lo = Math.max(0, Math.floor((mid - 6) / 4) * 4);
    hi = Math.min(100, lo + 12);
    if (hi === 100) lo = 88;
  }
  return [lo, hi];
}

/** Round up to a clean human-readable axis ceiling (e.g. 0.25, 0.4, 1.2, 2.5, 4, 800, 3000). */
export function computeNiceMax(rawMax: number, minFallback = 1): number {
  const v = Math.max(minFallback, rawMax * 1.12);
  const exp = Math.pow(10, Math.floor(Math.log10(v)));
  const norm = v / exp;
  const nice =
    norm <= 1.0 ? 1.0 :
    norm <= 1.2 ? 1.2 :
    norm <= 1.5 ? 1.5 :
    norm <= 2.0 ? 2.0 :
    norm <= 2.5 ? 2.5 :
    norm <= 3.0 ? 3.0 :
    norm <= 4.0 ? 4.0 :
    norm <= 5.0 ? 5.0 :
    norm <= 6.0 ? 6.0 :
    norm <= 8.0 ? 8.0 : 10;
  return Number((nice * exp).toPrecision(3));
}

/** Compute clean [minVal, maxVal] + exact tick values so 0 always aligns cleanly when negative values exist. */
export function computeLeftBounds(
  rawMin: number,
  rawMax: number,
  minPosFallback = 0.2
): { domain: [number, number]; ticks: number[] } {
  const pos = Math.max(minPosFallback, rawMax * 1.12);
  const neg = rawMin < -0.0005 ? Math.abs(rawMin) * 1.12 : 0;

  if (neg <= 0) {
    const hi = computeNiceMax(pos, minPosFallback);
    return {
      domain: [0, hi],
      ticks: [hi, hi * 0.75, hi * 0.5, hi * 0.25, 0],
    };
  }

  // Pick a clean step so total span fits nicely into 4 equal intervals with 0 on a tick
  const rawStep = (pos + neg) / 4;
  const exp = Math.pow(10, Math.floor(Math.log10(Math.max(1e-6, rawStep))));
  const norm = rawStep / exp;
  const niceNorm = norm <= 1 ? 1 : norm <= 1.5 ? 1.5 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 3 ? 3 : norm <= 5 ? 5 : 10;
  const step = Number((niceNorm * exp).toPrecision(3));

  const posSteps = Math.max(1, Math.ceil(pos / step));
  const negSteps = Math.max(1, Math.ceil(neg / step));
  const hi = Number((posSteps * step).toPrecision(4));
  const lo = Number((-negSteps * step).toPrecision(4));
  const totalSteps = posSteps + negSteps;

  // Build evenly spaced ticks from hi down to lo (include 0 cleanly)
  const ticks: number[] = [];
  if (totalSteps <= 6) {
    for (let i = posSteps; i >= -negSteps; i--) {
      ticks.push(i === 0 ? 0 : Number((i * step).toPrecision(4)));
    }
  } else {
    const span = hi - lo;
    ticks.push(hi, hi - span * 0.25, hi - span * 0.5, hi - span * 0.75, lo);
  }
  return { domain: [lo, hi], ticks };
}

export function PinnedLeftAxis({
  ticks,
  format = (v: number) => (v >= 1000 || v <= -1000 ? `${(v / 1000).toFixed(1)}k` : Math.abs(v) < 10 ? v.toFixed(1) : `${Math.round(v)}`),
}: {
  ticks: number[];
  format?: (v: number) => string;
}) {
  return (
    <div
      className="w-[38px] shrink-0 flex flex-col justify-between items-end pr-1.5 pt-[4px] pb-[28px] text-[9.5px] mono text-[var(--txt-3)] select-none pointer-events-none"
      aria-hidden="true"
    >
      {ticks.map((v, i) => (
        <span key={i} className={`leading-none ${v === 0 ? 'text-[var(--txt-2)] font-semibold' : ''}`}>
          {format(v)}
        </span>
      ))}
    </div>
  );
}

export function PinnedRightSocAxis({ domain = [0, 100] }: { domain?: [number, number] }) {
  const [lo, hi] = domain;
  const span = hi - lo;
  const ticks = [hi, lo + span * 0.75, lo + span * 0.5, lo + span * 0.25, lo].map(
    (v) => `${Math.round(v)}%`
  );
  return (
    <div
      className="w-[34px] shrink-0 flex flex-col justify-between items-start pl-1.5 pt-[4px] pb-[28px] text-[9.5px] mono text-[var(--battery)] opacity-75 select-none pointer-events-none"
      aria-hidden="true"
    >
      {ticks.map((lbl, i) => (
        <span key={i} className="leading-none">
          {lbl}
        </span>
      ))}
    </div>
  );
}

/**
 * Automatically fetches higher-resolution buckets from `/api/series` as the user pinches deeper:
 * - Day: 1h -> 15m (>=1.55x) -> 5m (>=2.8x) -> 1m (>=5.5x)
 * - Month: 1d -> 6h (>=1.9x) -> 2h (>=4.0x)
 * Results are cached per (range, date, step) so zooming back & forth is instant.
 */
export function useZoomSeries(
  apiFetch: <T>(path: string) => Promise<T>,
  range: 'day' | 'month' | 'year' | 'total',
  dateStr: string,
  scale: number,
  enabled: boolean,
  baseStep: number | null = null
): { series: ZoomSeriesResponse | null; badge: string | null } {
  const cacheRef = useRef<Map<string, ZoomSeriesResponse>>(new Map());
  const [series, setSeries] = useState<ZoomSeriesResponse | null>(null);

  let desiredStep: number | null = null;
  if (enabled) {
    if (range === 'day') {
      if (scale >= 5.5) desiredStep = 60;
      else if (scale >= 2.8) desiredStep = 300;
      else if (scale >= 1.55) desiredStep = 900;
      else desiredStep = baseStep;
    } else if (range === 'month') {
      if (scale >= 4.0) desiredStep = 7200;
      else if (scale >= 1.9) desiredStep = 21600;
    }
  }

  useEffect(() => {
    if (!desiredStep || !dateStr) {
      setSeries(null);
      return;
    }
    const key = `${range}:${dateStr}:${desiredStep}`;
    const cached = cacheRef.current.get(key);
    if (cached) {
      setSeries(cached.has_raw && cached.buckets.length > 0 ? cached : null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      apiFetch<ZoomSeriesResponse>(`/api/series?range=${range}&date=${encodeURIComponent(dateStr)}&step=${desiredStep}`)
        .then((res) => {
          if (cancelled) return;
          cacheRef.current.set(key, res);
          setSeries(res.has_raw && res.buckets.length > 0 ? res : null);
        })
        .catch(() => {
          // Keep current resolution on transient error
        });
    }, 110);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [apiFetch, dateStr, desiredStep, range]);

  const badge =
    series && series.has_raw
      ? series.step_s === 60
        ? '1m'
        : series.step_s === 300
          ? '5m'
          : series.step_s === 900
            ? '15m'
            : series.step_s === 7200
              ? '2h'
              : series.step_s === 21600
                ? '6h'
                : null
      : null;

  return { series, badge };
}
