import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type TouchEvent as ReactTouchEvent,
  type WheelEvent as ReactWheelEvent,
} from 'react';

const MOVE_THRESHOLD_PX = 8;
const TOUCH_MOUSE_COOLDOWN_MS = 650;

export interface UseChartTooltipGuardOptions {
  /** Optional zoom scale; any change immediately dismisses an active tooltip */
  scale?: number;
  /** Optional scroll container ref to detect horizontal scroll offsets during touch */
  scrollerRef?: RefObject<HTMLDivElement | null>;
}

export interface ChartTooltipGuard {
  /** True while a touch pinch/scroll gesture is active or tooltip is dismissed on touch */
  suppressed: boolean;
  /** Pass directly to Recharts <Tooltip active={guard.tooltipActive} /> */
  tooltipActive: false | undefined;
  /** Manually dismiss any open tooltip */
  dismiss: () => void;
  /** Spread onto the container element wrapping the Recharts chart */
  bind: {
    ref: (node: HTMLDivElement | null) => void;
    'data-tooltip-suppressed': 'true' | undefined;
    'data-no-page-swipe': 'true';
    onTouchStart: (e: ReactTouchEvent<HTMLDivElement>) => void;
    onTouchMove: (e: ReactTouchEvent<HTMLDivElement>) => void;
    onTouchEnd: (e: ReactTouchEvent<HTMLDivElement>) => void;
    onTouchCancel: () => void;
    onPointerMove: (e: ReactPointerEvent<HTMLDivElement>) => void;
    onScroll: () => void;
    onWheel: (e: ReactWheelEvent<HTMLDivElement>) => void;
  };
}

function clearRechartsHover(container: HTMLDivElement | null) {
  const wrapper = container?.querySelector('.recharts-wrapper');
  if (wrapper) {
    wrapper.dispatchEvent(
      new MouseEvent('mouseout', {
        bubbles: true,
        cancelable: true,
        relatedTarget: null,
      })
    );
  }
}

/**
 * Guards Recharts tooltips against accidental activation during touch pinch-zoom
 * or horizontal/vertical scrolling:
 * - Desktop mouse hover works normally.
 * - Touch pinch (touches.length >= 2) and scroll/pan (movement >= 8px) strictly suppress the tooltip.
 * - Single-finger tap-and-release (< 8px movement, not a pinch) intentionally reveals the tooltip
 *   at the tapped timestamp, and tapping outside or starting a scroll/pinch cleanly dismisses it.
 */
export function useChartTooltipGuard(
  options: UseChartTooltipGuardOptions = {}
): ChartTooltipGuard {
  const { scale = 1, scrollerRef } = options;

  const [suppressed, setSuppressed] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const suppressedRef = useRef(false);
  const touchOpenRef = useRef(false);
  const lastTouchTimeRef = useRef(0);
  const lastTapTimeRef = useRef(0);
  const prevScaleRef = useRef(scale);

  const gestureRef = useRef({
    active: false,
    pinched: false,
    moved: false,
    startX: 0,
    startY: 0,
    startScrollLeft: 0,
  });

  const setSuppressedSafe = useCallback((next: boolean) => {
    if (suppressedRef.current !== next) {
      suppressedRef.current = next;
      setSuppressed(next);
    }
  }, []);

  const dismiss = useCallback(() => {
    touchOpenRef.current = false;
    setSuppressedSafe(true);
    clearRechartsHover(containerRef.current);
  }, [setSuppressedSafe]);

  const setContainerNode = useCallback((node: HTMLDivElement | null) => {
    containerRef.current = node;
  }, []);

  // Dismiss tooltip whenever zoom scale changes (pinch or double-tap reset)
  useEffect(() => {
    if (Math.abs(scale - prevScaleRef.current) > 0.001) {
      prevScaleRef.current = scale;
      dismiss();
    }
  }, [dismiss, scale]);

  // Dismiss tooltip whenever the scrollable chart viewport scrolls (including momentum scroll)
  useEffect(() => {
    const el = scrollerRef?.current;
    if (!el) return;
    const onNativeScroll = () => {
      dismiss();
    };
    el.addEventListener('scroll', onNativeScroll, { passive: true });
    return () => {
      el.removeEventListener('scroll', onNativeScroll);
    };
  }, [dismiss, scrollerRef]);

  // Dismiss touch-opened tooltip on outside tap or page scroll
  useEffect(() => {
    const onDocTouchStart = (e: TouchEvent) => {
      if (!touchOpenRef.current) return;
      const el = containerRef.current;
      if (el && e.target instanceof Node && !el.contains(e.target)) {
        dismiss();
      }
    };
    const onDocPointerDown = (e: PointerEvent) => {
      if (!touchOpenRef.current || e.pointerType === 'mouse') return;
      const el = containerRef.current;
      if (el && e.target instanceof Node && !el.contains(e.target)) {
        dismiss();
      }
    };
    const onWinScroll = () => {
      if (touchOpenRef.current) {
        dismiss();
      }
    };

    document.addEventListener('touchstart', onDocTouchStart, { capture: true, passive: true });
    document.addEventListener('pointerdown', onDocPointerDown, { capture: true, passive: true });
    window.addEventListener('scroll', onWinScroll, { passive: true });
    return () => {
      document.removeEventListener('touchstart', onDocTouchStart, { capture: true });
      document.removeEventListener('pointerdown', onDocPointerDown, { capture: true });
      window.removeEventListener('scroll', onWinScroll);
    };
  }, [dismiss]);

  const onTouchStart = useCallback(
    (e: ReactTouchEvent<HTMLDivElement>) => {
      lastTouchTimeRef.current = performance.now();
      touchOpenRef.current = false;
      setSuppressedSafe(true);
      clearRechartsHover(containerRef.current);

      if (e.touches.length >= 2) {
        gestureRef.current.active = true;
        gestureRef.current.pinched = true;
        return;
      }

      if (e.touches.length === 1) {
        if (gestureRef.current.active) {
          gestureRef.current.pinched = true;
          return;
        }
        const t = e.touches[0];
        const scroller = scrollerRef?.current ?? containerRef.current;
        gestureRef.current = {
          active: true,
          pinched: false,
          moved: false,
          startX: t.clientX,
          startY: t.clientY,
          startScrollLeft: scroller ? scroller.scrollLeft : 0,
        };
      }
    },
    [scrollerRef, setSuppressedSafe]
  );

  const onTouchMove = useCallback(
    (e: ReactTouchEvent<HTMLDivElement>) => {
      lastTouchTimeRef.current = performance.now();
      if (e.touches.length >= 2) {
        gestureRef.current.pinched = true;
        setSuppressedSafe(true);
        return;
      }
      if (e.touches.length === 1 && gestureRef.current.active && !gestureRef.current.moved) {
        const t = e.touches[0];
        const dist = Math.hypot(
          t.clientX - gestureRef.current.startX,
          t.clientY - gestureRef.current.startY
        );
        if (dist >= MOVE_THRESHOLD_PX) {
          gestureRef.current.moved = true;
          setSuppressedSafe(true);
        }
      }
    },
    [setSuppressedSafe]
  );

  const onTouchEnd = useCallback(
    (e: ReactTouchEvent<HTMLDivElement>) => {
      const now = performance.now();
      lastTouchTimeRef.current = now;

      if (e.touches.length > 0) {
        gestureRef.current.pinched = true;
        setSuppressedSafe(true);
        return;
      }

      const g = gestureRef.current;
      gestureRef.current.active = false;

      const scroller = scrollerRef?.current ?? containerRef.current;
      const scrolled = scroller ? Math.abs(scroller.scrollLeft - g.startScrollLeft) > 2 : false;
      const t = e.changedTouches[0];
      const endDist = t
        ? Math.hypot(t.clientX - g.startX, t.clientY - g.startY)
        : MOVE_THRESHOLD_PX;

      // Double-tap while zoomed resets zoom rather than inspecting a point
      const isDoubleTapReset = scale > 1.05 && now - lastTapTimeRef.current < 300;
      lastTapTimeRef.current = now;

      if (!g.pinched && !g.moved && !scrolled && endDist < MOVE_THRESHOLD_PX && !isDoubleTapReset && t) {
        touchOpenRef.current = true;
        setSuppressedSafe(false);
        const wrapper = containerRef.current?.querySelector('.recharts-wrapper');
        if (wrapper) {
          wrapper.dispatchEvent(
            new MouseEvent('mousemove', {
              bubbles: true,
              cancelable: true,
              clientX: t.clientX,
              clientY: t.clientY,
            })
          );
        }
      } else {
        touchOpenRef.current = false;
        setSuppressedSafe(true);
        clearRechartsHover(containerRef.current);
      }
    },
    [scale, scrollerRef, setSuppressedSafe]
  );

  const onTouchCancel = useCallback(() => {
    gestureRef.current.active = false;
    gestureRef.current.pinched = true;
    dismiss();
  }, [dismiss]);

  const onPointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (
        e.pointerType === 'mouse' &&
        performance.now() - lastTouchTimeRef.current > TOUCH_MOUSE_COOLDOWN_MS
      ) {
        touchOpenRef.current = false;
        setSuppressedSafe(false);
      }
    },
    [setSuppressedSafe]
  );

  const onScroll = useCallback(() => {
    dismiss();
  }, [dismiss]);

  const onWheel = useCallback(
    (e: ReactWheelEvent<HTMLDivElement>) => {
      if (e.ctrlKey || e.metaKey || Math.abs(e.deltaX) > 2) {
        dismiss();
      }
    },
    [dismiss]
  );

  const bind = useMemo(
    () => ({
      ref: setContainerNode,
      'data-tooltip-suppressed': (suppressed ? 'true' : undefined) as 'true' | undefined,
      'data-no-page-swipe': 'true' as const,
      onTouchStart,
      onTouchMove,
      onTouchEnd,
      onTouchCancel,
      onPointerMove,
      onScroll,
      onWheel,
    }),
    [
      onPointerMove,
      onScroll,
      onTouchCancel,
      onTouchEnd,
      onTouchMove,
      onTouchStart,
      onWheel,
      setContainerNode,
      suppressed,
    ]
  );

  return {
    suppressed,
    tooltipActive: suppressed ? false : undefined,
    dismiss,
    bind,
  };
}
