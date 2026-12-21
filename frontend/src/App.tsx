import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type TouchEvent } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Toaster, toast } from 'sonner';
import { AlertTriangle, WifiOff } from 'lucide-react';
import { DEFAULT_API_URL, DEFAULT_ARRAY_KWP, DEFAULT_BATTERY_KWH, isLocalOrigin, STORAGE_KEYS } from './config';
import type {
  EnergyMood,
  ForecastResponse,
  HomeTabId,
  LiveSnapshot,
  PageId,
  Sample,
  UserPrefs,
  WorkspaceId,
} from './types';
import { fmtDur, fmtIsoDate } from './utils';
import { AuthLockScreen } from './components/AuthLockScreen';
import { NavShell, type StatusInfo } from './components/NavShell';
import { OverviewPage } from './pages/OverviewPage';

// Code-split secondary routes & overlays to keep initial PWA cold-load bundle lean
const PlannerPage = lazy(() => import('./pages/PlannerPage').then((m) => ({ default: m.PlannerPage })));
const HistoryPage = lazy(() => import('./pages/HistoryPage').then((m) => ({ default: m.HistoryPage })));
const InverterPage = lazy(() => import('./pages/InverterPage').then((m) => ({ default: m.InverterPage })));
const SystemPage = lazy(() => import('./pages/SystemPage').then((m) => ({ default: m.SystemPage })));
const HomePage = lazy(() => import('./pages/HomePage').then((m) => ({ default: m.HomePage })));
const CommandPalette = lazy(() => import('./components/CommandPalette').then((m) => ({ default: m.CommandPalette })));
const KioskOverlay = lazy(() => import('./components/KioskOverlay').then((m) => ({ default: m.KioskOverlay })));

const ANALYTICS_TTL_MS: ReadonlyArray<[string, number]> = [
  ['/api/history', 90_000],
  ['/api/series', 90_000],
  ['/api/planner', 120_000],
  ['/api/mppt', 90_000],
  ['/api/battery-health', 120_000],
];

function getAnalyticsTtl(path: string): number {
  if (path.includes('_r=')) return 0;
  for (const [prefix, ttl] of ANALYTICS_TTL_MS) {
    if (path.startsWith(prefix)) return ttl;
  }
  return 0;
}

function RouteFallback() {
  return (
    <div className="space-y-4 animate-pulse py-2" aria-busy="true">
      <div className="glass-card rounded-2xl h-36 border border-[var(--glass-border)]" />
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="glass-card rounded-2xl h-56 border border-[var(--glass-border)]" />
        <div className="glass-card rounded-2xl h-56 border border-[var(--glass-border)]" />
      </div>
    </div>
  );
}

const DEFAULT_PREFS: UserPrefs = {
  currency: 'USD',
  rate: 0.15,
  city: 'London',
  lat: 51.5072,
  lon: -0.1276,
  kwp: DEFAULT_ARRAY_KWP,
  touEnabled: false,
  peakRate: 0.25,
  peakStart: 18,
  peakEnd: 22,
  systemCost: 0,
  toastAlerts: true,
  soundAlerts: false,
};

function playAlertChime(kind: 'outage' | 'restore') {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const notes = kind === 'outage' ? [660, 440] : [523.25, 659.25, 783.99];
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + i * 0.14);
      gain.gain.setValueAtTime(0.0001, now + i * 0.14);
      gain.gain.exponentialRampToValueAtTime(0.09, now + i * 0.14 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.14 + 0.24);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + i * 0.14);
      osc.stop(now + i * 0.14 + 0.26);
    });
    window.setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 1000);
  } catch {
    // Web Audio unavailable or blocked by autoplay policy
  }
}

function loadInitialConnection(): { apiBase: string; apiToken: string } {
  const params = new URLSearchParams(window.location.search);
  let urlChanged = false;
  if (params.get('api')) {
    localStorage.setItem(STORAGE_KEYS.apiUrl, params.get('api')!.replace(/\/+$/, ''));
    params.delete('api');
    urlChanged = true;
  }
  if (params.get('token')) {
    localStorage.setItem(STORAGE_KEYS.apiToken, params.get('token')!);
    params.delete('token');
    urlChanged = true;
  }
  if (urlChanged) {
    const clean = params.toString();
    window.history.replaceState({}, '', window.location.pathname + (clean ? `?${clean}` : ''));
  }

  const stored = (localStorage.getItem(STORAGE_KEYS.apiUrl) || '').replace(/\/+$/, '');
  const apiBase = stored || (isLocalOrigin() ? '' : DEFAULT_API_URL);
  const apiToken = localStorage.getItem(STORAGE_KEYS.apiToken) || '';
  return { apiBase, apiToken };
}

interface CachedTelemetry {
  apiBase: string;
  savedAt: number;
  forecastAt: number;
  snap: LiveSnapshot | null;
  liveSeries: Sample[];
  forecast: ForecastResponse | null;
}

const CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const FORECAST_FRESH_MS = 10 * 60 * 1000;

function loadCachedTelemetry(apiBase: string): CachedTelemetry | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.cache);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedTelemetry>;
    if ((parsed.apiBase ?? '') !== apiBase) return null;
    if (!parsed.savedAt || Date.now() - parsed.savedAt > CACHE_MAX_AGE_MS) return null;
    return {
      apiBase,
      savedAt: parsed.savedAt,
      forecastAt: parsed.forecastAt ?? 0,
      snap: parsed.snap ?? null,
      liveSeries: Array.isArray(parsed.liveSeries) ? parsed.liveSeries.slice(-90) : [],
      forecast: parsed.forecast ?? null,
    };
  } catch {
    return null;
  }
}

function saveCachedTelemetry(payload: CachedTelemetry): void {
  try {
    localStorage.setItem(
      STORAGE_KEYS.cache,
      JSON.stringify({
        ...payload,
        liveSeries: payload.liveSeries.slice(-60),
      })
    );
  } catch {
    // Quota exceeded or private browsing — best-effort cache
  }
}

function loadPrefs(): UserPrefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.prefs);
    if (!raw) return DEFAULT_PREFS;
    return { ...DEFAULT_PREFS, ...JSON.parse(raw) } as UserPrefs;
  } catch {
    return DEFAULT_PREFS;
  }
}

const PAGE_ORDER: PageId[] = ['overview', 'planner', 'history', 'inverter', 'system'];
const HOME_TAB_ORDER: HomeTabId[] = ['remotes', 'learn', 'hubs'];

const PAGE_SWIPE_VARIANTS = {
  enter: (dir: number) => ({
    x: dir === 0 ? 0 : dir > 0 ? '42%' : '-42%',
    opacity: 0,
  }),
  center: {
    x: '0%',
    opacity: 1,
  },
  exit: (dir: number) => ({
    x: dir === 0 ? 0 : dir > 0 ? '-42%' : '42%',
    opacity: 0,
  }),
};

const NO_SWIPE_SELECTOR =
  'input, textarea, select, [role="slider"], [data-no-page-swipe], [data-vaul-drawer], svg, canvas, .recharts-wrapper, .recharts-surface';

function shouldIgnoreSwipeStart(target: EventTarget | null): boolean {
  const startEl =
    target instanceof Element
      ? target
      : target instanceof Node
        ? target.parentElement
        : null;
  if (!startEl) return false;
  if (startEl.closest(NO_SWIPE_SELECTOR)) return true;

  let el: Element | null = startEl;
  while (el) {
    if (el instanceof HTMLElement && el.scrollWidth > el.clientWidth + 6) {
      const ovX = window.getComputedStyle(el).overflowX;
      if (ovX === 'auto' || ovX === 'scroll') return true;
    }
    el = el.parentElement;
  }
  return false;
}

export default function App() {
  const initConn = useMemo(loadInitialConnection, []);
  const initCache = useMemo(() => loadCachedTelemetry(initConn.apiBase), [initConn.apiBase]);
  const [apiBase, setApiBase] = useState(initConn.apiBase);
  const [apiToken, setApiToken] = useState(initConn.apiToken);
  const [prefs, setPrefs] = useState<UserPrefs>(loadPrefs);
  const [theme, setTheme] = useState<'dark' | 'light'>(() =>
    localStorage.getItem(STORAGE_KEYS.theme) === 'light' ? 'light' : 'dark'
  );
  const [workspace, setWorkspace] = useState<WorkspaceId>('solar');
  const [page, setPage] = useState<PageId>('overview');
  const [homeTab, setHomeTab] = useState<HomeTabId>('remotes');
  const [pageDir, setPageDir] = useState(0);

  // Touch horizontal swipe state for native iOS pill-connected swiping
  const swipeStageRef = useRef<HTMLDivElement | null>(null);
  const swipeRef = useRef<{
    active: boolean;
    lockedAxis: 'none' | 'x' | 'y';
    startX: number;
    startY: number;
    startT: number;
    lastDx: number;
  }>({ active: false, lockedAxis: 'none', startX: 0, startY: 0, startT: 0, lastDx: 0 });

  const handleSelectPage = useCallback((next: PageId) => {
    setWorkspace('solar');
    setPage((prev) => {
      if (prev === next) return prev;
      const d = PAGE_ORDER.indexOf(next) - PAGE_ORDER.indexOf(prev);
      setPageDir(d >= 0 ? 1 : -1);
      return next;
    });
  }, []);

  const handleSelectHomeTab = useCallback((next: HomeTabId) => {
    setWorkspace('home');
    setHomeTab((prev) => {
      if (prev === next) return prev;
      const d = HOME_TAB_ORDER.indexOf(next) - HOME_TAB_ORDER.indexOf(prev);
      setPageDir(d >= 0 ? 1 : -1);
      return next;
    });
  }, []);

  const handleSelectWorkspace = useCallback((next: WorkspaceId) => {
    setPageDir(0);
    setWorkspace(next);
  }, []);

  const cancelPageSwipe = useCallback(() => {
    swipeRef.current.active = false;
    swipeRef.current.lockedAxis = 'none';
    swipeRef.current.lastDx = 0;
    if (swipeStageRef.current) {
      swipeStageRef.current.style.transition = 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1)';
      swipeStageRef.current.style.transform = 'translate3d(0px, 0, 0)';
    }
  }, []);

  const handleStageTouchStart = useCallback(
    (e: TouchEvent<HTMLDivElement>) => {
      if (e.touches.length !== 1) {
        cancelPageSwipe();
        return;
      }
      if (shouldIgnoreSwipeStart(e.target)) {
        cancelPageSwipe();
        return;
      }
      const t = e.touches[0];
      swipeRef.current = {
        active: true,
        lockedAxis: 'none',
        startX: t.clientX,
        startY: t.clientY,
        startT: performance.now(),
        lastDx: 0,
      };
    },
    [cancelPageSwipe]
  );

  const handleStageTouchMove = useCallback(
    (e: TouchEvent<HTMLDivElement>) => {
      if (e.touches.length > 1) {
        cancelPageSwipe();
        return;
      }
      const s = swipeRef.current;
      if (!s.active || e.touches.length !== 1) return;
      const t = e.touches[0];
      const dx = t.clientX - s.startX;
      const dy = t.clientY - s.startY;

      if (s.lockedAxis === 'none') {
        if (Math.abs(dx) < 12 && Math.abs(dy) < 12) return;
        s.lockedAxis = Math.abs(dx) > Math.abs(dy) * 1.35 ? 'x' : 'y';
      }

      if (s.lockedAxis !== 'x') return;

      s.lastDx = dx;
      const idx =
        workspace === 'solar' ? PAGE_ORDER.indexOf(page) : HOME_TAB_ORDER.indexOf(homeTab);
      const maxIdx = workspace === 'solar' ? PAGE_ORDER.length - 1 : HOME_TAB_ORDER.length - 1;
      const atEdge = (dx > 0 && idx === 0) || (dx < 0 && idx === maxIdx);
      const damp = atEdge ? 0.14 : 0.34;
      const offset = Math.max(-52, Math.min(52, dx * damp));
      if (swipeStageRef.current) {
        swipeStageRef.current.style.transition = 'none';
        swipeStageRef.current.style.transform = `translate3d(${offset.toFixed(1)}px, 0, 0)`;
      }
    },
    [cancelPageSwipe, homeTab, page, workspace]
  );

  const handleStageTouchEnd = useCallback(() => {
    const s = swipeRef.current;
    const wasActive = s.active;
    const lockedAxis = s.lockedAxis;
    const lastDx = s.lastDx;
    const startT = s.startT;

    swipeRef.current.active = false;
    swipeRef.current.lockedAxis = 'none';
    swipeRef.current.lastDx = 0;

    if (swipeStageRef.current) {
      swipeStageRef.current.style.transition = 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)';
      swipeStageRef.current.style.transform = 'translate3d(0px, 0, 0)';
    }

    if (!wasActive || lockedAxis !== 'x') return;
    const dt = Math.max(1, performance.now() - startT);
    const velocity = Math.abs(lastDx) / dt;
    const triggered = Math.abs(lastDx) >= 56 || (velocity > 0.38 && Math.abs(lastDx) >= 28);
    if (!triggered) return;

    if (workspace === 'solar') {
      const idx = PAGE_ORDER.indexOf(page);
      const nextIdx = lastDx < 0 ? idx + 1 : idx - 1;
      if (nextIdx >= 0 && nextIdx < PAGE_ORDER.length) {
        try {
          navigator.vibrate?.(8);
        } catch {
          // haptics optional
        }
        handleSelectPage(PAGE_ORDER[nextIdx]);
      }
    } else {
      const idx = HOME_TAB_ORDER.indexOf(homeTab);
      const nextIdx = lastDx < 0 ? idx + 1 : idx - 1;
      if (nextIdx >= 0 && nextIdx < HOME_TAB_ORDER.length) {
        try {
          navigator.vibrate?.(8);
        } catch {
          // haptics optional
        }
        handleSelectHomeTab(HOME_TAB_ORDER[nextIdx]);
      }
    }
  }, [handleSelectHomeTab, handleSelectPage, homeTab, page, workspace]);

  const [cmdOpen, setCmdOpen] = useState(false);
  const [kioskOpen, setKioskOpen] = useState(false);

  // Global ⌘K / Ctrl+K shortcut so CommandPalette stays lazy-loaded until first use
  useEffect(() => {
    if (cmdOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [cmdOpen]);

  const wakeLockSupported = typeof navigator !== 'undefined' && 'wakeLock' in navigator;
  const [wakeLockActive, setWakeLockActive] = useState(false);
  const wakeLockDesiredRef = useRef(false);
  const wakeLockSentinelRef = useRef<WakeLockSentinel | null>(null);

  const [authEnabled, setAuthEnabled] = useState(false);
  const [locked, setLocked] = useState(
    () => !isLocalOrigin() && Boolean(initConn.apiBase) && !initConn.apiToken
  );
  const [lockError, setLockError] = useState('');

  const [snap, setSnap] = useState<LiveSnapshot | null>(() => initCache?.snap ?? null);
  const [liveSeries, setLiveSeries] = useState<Sample[]>(() => initCache?.liveSeries ?? []);
  const [forecast, setForecast] = useState<ForecastResponse | null>(() => initCache?.forecast ?? null);
  const [serverOnline, setServerOnline] = useState(false);
  const [connecting, setConnecting] = useState(
    () => isLocalOrigin() || Boolean(initConn.apiBase && initConn.apiToken)
  );
  const [nowSec, setNowSec] = useState(() => Date.now() / 1000);
  const hasSavedPrefsRef = useRef<boolean>(Boolean(localStorage.getItem(STORAGE_KEYS.prefs)));
  const syncedSystemPrefsRef = useRef<boolean>(false);

  const esRef = useRef<EventSource | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const bgCloseTimerRef = useRef<number | null>(null);
  const connectGraceTimerRef = useRef<number | null>(null);
  const backoffAttemptRef = useRef(0);
  const lastEventAtRef = useRef(0);
  const receivedAnyRef = useRef(false);
  const hadOfflineErrorRef = useRef(false);
  const forecastAtRef = useRef<number>(initCache?.forecastAt ?? 0);
  const lastCacheWriteRef = useRef(0);
  const analyticsCacheRef = useRef<Map<string, { ts: number; data: unknown }>>(new Map());
  const inflightFetchRef = useRef<Map<string, Promise<unknown>>>(new Map());
  const prefsRef = useRef(prefs);
  const lockedRef = useRef(locked);
  const fetchForecastRef = useRef<(p?: UserPrefs, force?: boolean) => Promise<void>>(async () => {});
  const latestCacheRef = useRef<{
    apiBase: string;
    snap: LiveSnapshot | null;
    liveSeries: Sample[];
    forecast: ForecastResponse | null;
  }>({
    apiBase: initConn.apiBase,
    snap: initCache?.snap ?? null,
    liveSeries: initCache?.liveSeries ?? [],
    forecast: initCache?.forecast ?? null,
  });
  const prevStateRef = useRef<{
    initialized: boolean;
    outage: boolean;
    soc: number | null;
    online: boolean;
  }>({ initialized: false, outage: false, soc: null, online: false });

  // Sync theme to DOM + meta theme-color
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem(STORAGE_KEYS.theme, theme);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'light' ? '#f3f2ee' : '#070709');
  }, [theme]);

  // Compute & apply living telemetry-reactive energy mood to DOM
  const energyMood: EnergyMood = useMemo(() => {
    const s = snap?.sample;
    if (snap?.grid_outage?.active || (s && s.grid_v < 80)) return 'outage';
    if (s && s.pv_w > 250) return 'solar';
    if (s && s.grid_w > 150) return 'grid';
    if (s && (s.bat_w < -50 || s.bat_soc > 20)) return 'battery';
    return 'night';
  }, [snap]);

  useEffect(() => {
    document.documentElement.dataset.energyMood = energyMood;
  }, [energyMood]);

  // Screen Wake Lock lifecycle
  const acquireWakeLock = useCallback(async () => {
    if (!wakeLockSupported) return false;
    try {
      const sentinel = await navigator.wakeLock.request('screen');
      wakeLockSentinelRef.current = sentinel;
      setWakeLockActive(true);
      sentinel.addEventListener('release', () => {
        if (!wakeLockDesiredRef.current) setWakeLockActive(false);
      });
      return true;
    } catch {
      setWakeLockActive(false);
      return false;
    }
  }, [wakeLockSupported]);

  const handleToggleWakeLock = useCallback(async () => {
    if (!wakeLockSupported) {
      toast.error('Screen Wake Lock is not supported in this browser.');
      return;
    }
    if (wakeLockDesiredRef.current) {
      wakeLockDesiredRef.current = false;
      try {
        await wakeLockSentinelRef.current?.release();
      } catch {
        // ignore
      }
      wakeLockSentinelRef.current = null;
      setWakeLockActive(false);
      toast.info('Screen Wake Lock disabled');
    } else {
      wakeLockDesiredRef.current = true;
      const ok = await acquireWakeLock();
      if (ok) toast.success('Keep Screen Awake enabled');
      else {
        wakeLockDesiredRef.current = false;
        toast.error('Could not acquire Screen Wake Lock');
      }
    }
  }, [acquireWakeLock, wakeLockSupported]);

  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === 'visible' && wakeLockDesiredRef.current) {
        void acquireWakeLock();
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      void wakeLockSentinelRef.current?.release().catch(() => {});
    };
  }, [acquireWakeLock]);

  // Keep latest cache mirror updated & flush on page hide / throttled every 10s
  useEffect(() => {
    prefsRef.current = prefs;
    lockedRef.current = locked;
    latestCacheRef.current = { apiBase, snap, liveSeries, forecast };
    if (!snap || locked) return;
    const now = Date.now();
    if (now - lastCacheWriteRef.current >= 10_000) {
      lastCacheWriteRef.current = now;
      saveCachedTelemetry({
        apiBase,
        savedAt: now,
        forecastAt: forecastAtRef.current,
        snap,
        liveSeries,
        forecast,
      });
    }
  }, [apiBase, forecast, liveSeries, locked, snap]);

  useEffect(() => {
    const flushCache = () => {
      const cur = latestCacheRef.current;
      if (!cur.snap || locked) return;
      saveCachedTelemetry({
        apiBase: cur.apiBase,
        savedAt: Date.now(),
        forecastAt: forecastAtRef.current,
        snap: cur.snap,
        liveSeries: cur.liveSeries,
        forecast: cur.forecast,
      });
    };
    const onVisHide = () => {
      if (document.visibilityState === 'hidden') flushCache();
    };
    window.addEventListener('pagehide', flushCache);
    document.addEventListener('visibilitychange', onVisHide);
    return () => {
      window.removeEventListener('pagehide', flushCache);
      document.removeEventListener('visibilitychange', onVisHide);
    };
  }, [locked]);

  // 1-second UI watchdog clock for staleness & outage duration (paused while tab is hidden)
  useEffect(() => {
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        setNowSec(Date.now() / 1000);
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  // Live SSE transition notifications (Sonner toasts + optional Web Audio chime)
  useEffect(() => {
    const outageNow = Boolean(snap?.grid_outage?.active);
    const socNow = snap?.sample?.bat_soc ?? null;
    const prev = prevStateRef.current;

    if (!prev.initialized) {
      if (snap && serverOnline) {
        prevStateRef.current = {
          initialized: true,
          outage: outageNow,
          soc: socNow,
          online: serverOnline,
        };
      }
      return;
    }

    const alertsOn = prefs.toastAlerts !== false;

    const batteryKwh = snap?.system?.battery_kwh ?? DEFAULT_BATTERY_KWH;

    if (outageNow && !prev.outage) {
      if (alertsOn) {
        toast.error('Grid Outage Detected', {
          description: `Running on ${batteryKwh} kWh battery (${socNow ?? '—'}% SOC).`,
          duration: 6500,
        });
      }
      if (prefs.soundAlerts) playAlertChime('outage');
    } else if (!outageNow && prev.outage) {
      if (alertsOn) {
        toast.success('Utility Grid Restored', {
          description: `Grid back at ${snap?.sample?.grid_v?.toFixed(0) ?? '230'} V.`,
          duration: 5000,
        });
      }
      if (prefs.soundAlerts) playAlertChime('restore');
    }

    if (socNow === 100 && prev.soc !== null && prev.soc < 100 && alertsOn) {
      toast.success('Battery Fully Charged (100%)', {
        description: `${batteryKwh} kWh LiFePO4 pack reached full capacity.`,
      });
    }

    if (serverOnline && !prev.online && hadOfflineErrorRef.current && alertsOn) {
      hadOfflineErrorRef.current = false;
      toast.success('Reconnected to Solara telemetry stream');
    }

    prevStateRef.current = {
      initialized: true,
      outage: outageNow,
      soc: socNow,
      online: serverOnline,
    };
  }, [snap, serverOnline, prefs.toastAlerts, prefs.soundAlerts]);

  const buildUrl = useCallback(
    (path: string, baseOverride?: string, tokenOverride?: string) => {
      const base = (baseOverride ?? apiBase).replace(/\/+$/, '');
      const tok = tokenOverride ?? apiToken;
      const u = `${base}${path}`;
      if (!tok) return u;
      return `${u}${u.includes('?') ? '&' : '?'}token=${encodeURIComponent(tok)}`;
    },
    [apiBase, apiToken]
  );

  const apiFetch = useCallback(
    async <T,>(path: string, baseOverride?: string, tokenOverride?: string): Promise<T> => {
      const base = (baseOverride ?? apiBase).replace(/\/+$/, '');
      const tok = tokenOverride ?? apiToken;
      const cacheKey = `${base}${path}`;
      const ttl = getAnalyticsTtl(path);

      if (ttl > 0) {
        const hit = analyticsCacheRef.current.get(cacheKey);
        if (hit && Date.now() - hit.ts < ttl) {
          return hit.data as T;
        }
        const pending = inflightFetchRef.current.get(cacheKey);
        if (pending) {
          return (await pending) as T;
        }
      }

      const headers: Record<string, string> = {};
      if (tok) headers.Authorization = `Bearer ${tok}`;

      const reqPromise = (async () => {
        const r = await fetch(cacheKey, { headers });
        if (r.status === 401) {
          setAuthEnabled(true);
          setLocked(true);
          setLockError('Session expired — please sign in again.');
          throw new Error('401 Unauthorized');
        }
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const json = (await r.json()) as T;
        if (ttl > 0) {
          // Bound cache size to avoid unbounded memory growth over long sessions
          if (analyticsCacheRef.current.size > 40) {
            const oldestKey = analyticsCacheRef.current.keys().next().value;
            if (oldestKey) analyticsCacheRef.current.delete(oldestKey);
          }
          analyticsCacheRef.current.set(cacheKey, { ts: Date.now(), data: json });
        }
        return json;
      })();

      if (ttl > 0) {
        inflightFetchRef.current.set(cacheKey, reqPromise);
        try {
          return await reqPromise;
        } finally {
          inflightFetchRef.current.delete(cacheKey);
        }
      }
      return await reqPromise;
    },
    [apiBase, apiToken]
  );

  const apiPost = useCallback(
    async <T,>(path: string, body?: Record<string, unknown>): Promise<T> => {
      const base = apiBase.replace(/\/+$/, '');
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiToken) headers.Authorization = `Bearer ${apiToken}`;
      const r = await fetch(`${base}${path}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body ?? {}),
      });
      if (r.status === 401) {
        setAuthEnabled(true);
        setLocked(true);
        setLockError('Session expired — please sign in again.');
        throw new Error('401 Unauthorized');
      }
      const data = (await r.json().catch(() => ({}))) as T & { error?: string };
      if (!r.ok && !(data && typeof data === 'object' && 'ok' in data)) {
        throw new Error(data?.error || `HTTP ${r.status}`);
      }
      return data;
    },
    [apiBase, apiToken]
  );

  const handleExportCsv = useCallback(async () => {
    try {
      const headers: Record<string, string> = apiToken ? { Authorization: `Bearer ${apiToken}` } : {};
      const res = await fetch(`${apiBase}/api/export.csv`, { headers });
      if (!res.ok) throw new Error('Export failed');
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = `solar-history-${fmtIsoDate(new Date())}.csv`;
      a.click();
      URL.revokeObjectURL(objUrl);
      toast.success('SQLite CSV backup downloaded');
    } catch {
      toast.error('Failed to download CSV backup');
    }
  }, [apiBase, apiToken]);

  const ingestSnapshot = useCallback((d: Partial<LiveSnapshot>, isDelta = false) => {
    lastEventAtRef.current = performance.now();
    receivedAnyRef.current = true;
    backoffAttemptRef.current = 0;
    setConnecting(false);
    setServerOnline(true);
    setLocked(false);

    if (isDelta) {
      setSnap((prev) => (prev ? { ...prev, ...d } : (d as LiveSnapshot)));
    } else {
      setSnap((prev) => (prev ? { ...prev, ...d } : (d as LiveSnapshot)));
    }

    // Populate initial location & array kWp from backend system metadata if user has no saved browser prefs
    if (!hasSavedPrefsRef.current && !syncedSystemPrefsRef.current && d.system) {
      const sys = d.system;
      syncedSystemPrefsRef.current = true;
      setPrefs((prev) => {
        const next: UserPrefs = {
          ...prev,
          city: sys.forecast_city || prev.city,
          lat:
            typeof sys.forecast_lat === 'number' && Number.isFinite(sys.forecast_lat)
              ? sys.forecast_lat
              : prev.lat,
          lon:
            typeof sys.forecast_lon === 'number' && Number.isFinite(sys.forecast_lon)
              ? sys.forecast_lon
              : prev.lon,
          kwp:
            typeof sys.array_kwp === 'number' && sys.array_kwp > 0
              ? sys.array_kwp
              : prev.kwp,
        };
        prefsRef.current = next;
        return next;
      });
    }

    if (!isDelta && d.recent && d.recent.length > 0) {
      setLiveSeries(d.recent.slice(-90));
    } else if (d.sample) {
      const incoming = d.sample;
      setLiveSeries((prev) => {
        if (prev.length > 0) {
          const last = prev[prev.length - 1];
          if (incoming.ts_ms && last.ts_ms && last.ts_ms === incoming.ts_ms) return prev;
          if (last.ts === incoming.ts) {
            // Update latest second in-place if a faster tick landed in the same integer second
            return [...prev.slice(0, -1), incoming];
          }
        }
        return [...prev, incoming].slice(-90);
      });
    }
  }, []);

  const fetchForecast = useCallback(
    async (p: UserPrefs = prefsRef.current, force = false) => {
      if (!force && forecastAtRef.current && Date.now() - forecastAtRef.current < FORECAST_FRESH_MS) {
        return;
      }
      try {
        const qs = new URLSearchParams({
          lat: String(p.lat),
          lon: String(p.lon),
          kwp: String(p.kwp),
          city: p.city,
        });
        const f = await apiFetch<ForecastResponse>(`/api/forecast?${qs.toString()}`);
        if (f && f.ok) {
          forecastAtRef.current = Date.now();
          setForecast(f);
        }
      } catch {
        // Forecast is best-effort
      }
    },
    [apiFetch]
  );

  useEffect(() => {
    fetchForecastRef.current = fetchForecast;
  }, [fetchForecast]);

  // 1-round-trip compact SSE boot + instant mobile resume & background idle pause
  useEffect(() => {
    let cancelled = false;
    receivedAnyRef.current = false;
    backoffAttemptRef.current = 0;

    function clearTimers() {
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      if (bgCloseTimerRef.current !== null) {
        window.clearTimeout(bgCloseTimerRef.current);
        bgCloseTimerRef.current = null;
      }
      if (connectGraceTimerRef.current !== null) {
        window.clearTimeout(connectGraceTimerRef.current);
        connectGraceTimerRef.current = null;
      }
    }

    function closeStream() {
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      if (esRef.current) {
        esRef.current.close();
        esRef.current = null;
      }
    }

    function scheduleReconnect(immediate = false) {
      if (cancelled || document.visibilityState === 'hidden') return;
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      const delays = [400, 1000, 2000, 4000, 5000];
      const delay = immediate
        ? 0
        : delays[Math.min(backoffAttemptRef.current, delays.length - 1)];
      if (!immediate) backoffAttemptRef.current += 1;
      reconnectTimerRef.current = window.setTimeout(() => {
        reconnectTimerRef.current = null;
        openStream();
      }, delay);
    }

    async function verifyAuthAfterStreamError() {
      try {
        const headers: Record<string, string> = apiToken ? { Authorization: `Bearer ${apiToken}` } : {};
        const r = await fetch(`${apiBase}/api/live`, { headers });
        if (cancelled) return;
        if (r.status === 401) {
          setAuthEnabled(true);
          setLocked(true);
          setConnecting(false);
          setLockError('Session expired — please sign in again.');
          closeStream();
          return;
        }
        if (r.ok) {
          const data = (await r.json()) as LiveSnapshot;
          if (!cancelled) {
            ingestSnapshot(data, false);
            scheduleReconnect(true);
          }
          return;
        }
      } catch {
        // Server genuinely unreachable right now
      }
      if (!cancelled) {
        hadOfflineErrorRef.current = true;
        setConnecting(false);
        setServerOnline(false);
        scheduleReconnect(false);
      }
    }

    function openStream() {
      closeStream();
      if (cancelled) return;

      const es = new EventSource(buildUrl('/api/stream?mode=compact'));
      esRef.current = es;

      es.addEventListener('snapshot', (ev: MessageEvent) => {
        try {
          const data = JSON.parse(ev.data) as LiveSnapshot;
          ingestSnapshot(data, false);
        } catch {
          // ignore malformed event
        }
      });

      es.addEventListener('sample', (ev: MessageEvent) => {
        try {
          const data = JSON.parse(ev.data) as Partial<LiveSnapshot>;
          ingestSnapshot(data, true);
        } catch {
          // ignore malformed event
        }
      });

      es.onmessage = (ev: MessageEvent) => {
        try {
          const data = JSON.parse(ev.data) as LiveSnapshot;
          ingestSnapshot(data, false);
        } catch {
          // ignore malformed event
        }
      };

      es.onerror = () => {
        es.close();
        if (esRef.current === es) esRef.current = null;
        if (cancelled) return;
        if (document.visibilityState === 'hidden') return;

        // If SSE failed before ever delivering a frame, check whether token expired (401)
        if (!receivedAnyRef.current) {
          void verifyAuthAfterStreamError();
          return;
        }

        hadOfflineErrorRef.current = true;
        setConnecting(false);
        setServerOnline(false);
        scheduleReconnect(false);
      };
    }

    async function boot() {
      clearTimers();
      closeStream();
      setLockError('');

      // Remote deployment (e.g. Vercel) without VITE_API_URL or saved URL:
      // do not trap user on lock screen; let them configure backend in System -> Remote Connection.
      if (!isLocalOrigin() && !apiBase) {
        setLocked(false);
        setConnecting(false);
        setServerOnline(false);
        return;
      }

      // Fast path: if we already have a token or are on local LAN/Tailnet, skip /api/health & /api/live
      // and open the compact SSE stream directly (1 round-trip, zero CORS preflight!)
      if (apiToken || isLocalOrigin()) {
        setConnecting(true);
        connectGraceTimerRef.current = window.setTimeout(() => {
          if (!cancelled && !receivedAnyRef.current) {
            setConnecting(false);
          }
        }, 6000);
        openStream();
        void fetchForecastRef.current(prefsRef.current, false);
        return;
      }

      // Unauthenticated remote origin: check /api/health once to see if login is required
      try {
        const health = await fetch(`${apiBase}/api/health`).then((r) => (r.ok ? r.json() : null));
        if (cancelled) return;
        if (health && health.auth_enabled) {
          setAuthEnabled(true);
          if (!health.lan_bypass) {
            setLocked(true);
            setConnecting(false);
            return;
          }
        } else {
          setAuthEnabled(false);
        }
        setLocked(false);
        setConnecting(true);
        openStream();
        void fetchForecastRef.current(prefsRef.current, false);
      } catch {
        if (cancelled) return;
        hadOfflineErrorRef.current = true;
        setConnecting(false);
        setServerOnline(false);
      }
    }

    const handleResume = () => {
      if (cancelled || lockedRef.current) return;
      if (bgCloseTimerRef.current !== null) {
        window.clearTimeout(bgCloseTimerRef.current);
        bgCloseTimerRef.current = null;
      }
      if (document.visibilityState !== 'visible') return;
      setNowSec(Date.now() / 1000);
      const staleStream =
        !esRef.current ||
        esRef.current.readyState !== EventSource.OPEN ||
        performance.now() - lastEventAtRef.current > 5000;
      if (staleStream) {
        backoffAttemptRef.current = 0;
        setConnecting(true);
        openStream();
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        handleResume();
      } else {
        // After 60s in background, close SSE cleanly to spare phone battery & home server threads
        if (bgCloseTimerRef.current !== null) window.clearTimeout(bgCloseTimerRef.current);
        bgCloseTimerRef.current = window.setTimeout(() => {
          bgCloseTimerRef.current = null;
          if (document.visibilityState === 'hidden') {
            closeStream();
          }
        }, 60_000);
      }
    };

    const handlePageShow = (ev: PageTransitionEvent) => {
      if (ev.persisted || document.visibilityState === 'visible') {
        handleResume();
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('pageshow', handlePageShow);
    window.addEventListener('online', handleResume);

    void boot();

    return () => {
      cancelled = true;
      clearTimers();
      closeStream();
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('pageshow', handlePageShow);
      window.removeEventListener('online', handleResume);
    };
  }, [apiBase, apiToken, buildUrl, ingestSnapshot]);

  // Refresh forecast every 15 minutes (when visible)
  useEffect(() => {
    const id = window.setInterval(() => {
      if (!locked && serverOnline && document.visibilityState === 'visible') {
        void fetchForecast(prefs, true);
      }
    }, 15 * 60 * 1000);
    return () => window.clearInterval(id);
  }, [fetchForecast, locked, prefs, serverOnline]);

  async function handleUnlock(username: string, password: string): Promise<string | null> {
    try {
      const r = await fetch(`${apiBase}/api/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        if (r.status === 429) {
          return `Too many attempts — wait ${d.retry_after_s ?? 60}s.`;
        }
        return d.error || `Login failed (${r.status})`;
      }
      localStorage.setItem(STORAGE_KEYS.apiToken, d.token || '');
      setApiToken(d.token || '');
      setLocked(false);
      setLockError('');
      return null;
    } catch {
      return 'Could not reach backend server. Make sure your server is online and reachable.';
    }
  }

  function handleSaveConnection(url: string, token: string) {
    const cleanUrl = url.replace(/\/+$/, '');
    if (cleanUrl) localStorage.setItem(STORAGE_KEYS.apiUrl, cleanUrl);
    else localStorage.removeItem(STORAGE_KEYS.apiUrl);
    if (token) localStorage.setItem(STORAGE_KEYS.apiToken, token);
    else localStorage.removeItem(STORAGE_KEYS.apiToken);
    analyticsCacheRef.current.clear();
    setApiBase(cleanUrl || (isLocalOrigin() ? '' : DEFAULT_API_URL));
    setApiToken(token);
  }

  function handleResetConnection() {
    localStorage.removeItem(STORAGE_KEYS.apiUrl);
    localStorage.removeItem(STORAGE_KEYS.apiToken);
    localStorage.removeItem(STORAGE_KEYS.cache);
    analyticsCacheRef.current.clear();
    setApiBase(isLocalOrigin() ? '' : DEFAULT_API_URL);
    setApiToken('');
  }

  function handleSignOut() {
    localStorage.removeItem(STORAGE_KEYS.apiToken);
    localStorage.removeItem(STORAGE_KEYS.cache);
    analyticsCacheRef.current.clear();
    setApiToken('');
    setLocked(true);
    setLockError('Signed out.');
  }

  function handleSavePrefs(next: UserPrefs) {
    hasSavedPrefsRef.current = true;
    setPrefs(next);
    localStorage.setItem(STORAGE_KEYS.prefs, JSON.stringify(next));
    void fetchForecast(next, true);
  }

  const batteryKwh = snap?.system?.battery_kwh ?? DEFAULT_BATTERY_KWH;
  const needsRemoteSetup = !isLocalOrigin() && !apiBase;

  // Smart 4-state connection & staleness assessment
  const sampleAgeSec = snap?.last_sample_ts ? Math.max(0, Math.round(nowSec - snap.last_sample_ts)) : null;
  const stale = !connecting && (!serverOnline || !snap?.connected || (sampleAgeSec !== null && sampleAgeSec > 14));

  const statusInfo: StatusInfo = useMemo(() => {
    const state = snap?.state;
    const ip = snap?.collector?.logger_ip || '—';

    if (needsRemoteSetup) {
      return {
        tone: 'warn',
        desktopLabel: 'Setup needed',
        mobileLabel: 'Setup',
        subtitle: 'Configure backend URL in System → Remote Connection',
      };
    }
    if (!serverOnline && connecting) {
      return {
        tone: 'warn',
        desktopLabel: 'Syncing…',
        mobileLabel: 'Syncing',
        subtitle: apiBase ? `Connecting to ${apiBase.replace(/^https?:\/\//, '')}` : 'Connecting to local backend…',
      };
    }
    if (!serverOnline) {
      return {
        tone: 'offline',
        desktopLabel: 'Server offline',
        mobileLabel: 'Offline',
        subtitle: apiBase ? `Cannot reach ${apiBase.replace(/^https?:\/\//, '')}` : 'Reconnecting to local backend…',
      };
    }
    if (state === 'scanning') {
      return {
        tone: 'warn',
        desktopLabel: 'Scanning Wi-Fi…',
        mobileLabel: 'Scanning',
        subtitle: 'Searching LAN for EyeBond logger IP…',
      };
    }
    if (state === 'reconnecting' || state === 'connecting' || !snap?.connected) {
      return {
        tone: 'warn',
        desktopLabel: 'Logger reconnecting…',
        mobileLabel: 'Reconnecting',
        subtitle: `Waiting for logger at ${ip}`,
      };
    }
    if (sampleAgeSec !== null && sampleAgeSec > 14) {
      return {
        tone: 'warn',
        desktopLabel: `Delayed · ${sampleAgeSec}s ago`,
        mobileLabel: `${sampleAgeSec}s ago`,
        subtitle: `Last reading ${sampleAgeSec}s ago · ${ip}`,
      };
    }
    const rtt = snap?.sample?.rtt_ms;
    const pollSec = snap?.poll_interval ?? 1;
    const pollLabel = Number.isInteger(pollSec) ? `${pollSec}s` : `${pollSec.toFixed(1)}s`;
    return {
      tone: 'live',
      desktopLabel: rtt ? `${rtt}ms · ${pollLabel}` : `Live · ${pollLabel}`,
      mobileLabel: rtt ? `${rtt}ms` : 'Live',
      subtitle: `${snap?.collector?.pn || 'Logger'} · ${ip}`,
    };
  }, [apiBase, connecting, needsRemoteSetup, sampleAgeSec, serverOnline, snap]);

  const brandSub = useMemo(() => {
    const pn = snap?.collector?.pn || 'Logger';
    const host = apiBase ? apiBase.replace(/^https?:\/\//, '').split('/')[0] : 'Local';
    return `${pn} · ${host}`;
  }, [apiBase, snap?.collector?.pn]);

  const statusBanner = useMemo(() => {
    if (needsRemoteSetup) {
      return {
        tone: 'warn' as const,
        title: 'Backend URL not configured',
        detail:
          'Go to System → Remote Connection to enter your backend HTTPS URL (e.g. Tailscale Funnel), or set VITE_API_URL in your deployment environment.',
        actionLabel: 'Open Setup',
      };
    }
    if (!serverOnline && connecting) {
      return null;
    }
    if (!serverOnline) {
      return {
        tone: 'danger' as const,
        title: 'Backend server unreachable',
        detail: apiBase
          ? `Cannot reach ${apiBase}. Make sure your backend host and remote tunnel are online.`
          : 'Waiting for the Python backend to come back online…',
      };
    }
    if (snap?.state === 'scanning') {
      return {
        tone: 'warn' as const,
        title: 'Logger Wi-Fi IP changed — auto-scanning your LAN…',
        detail: 'Sweeping your subnet to rediscover your EyeBond logger automatically.',
      };
    }
    if (snap && !snap.connected) {
      return {
        tone: 'warn' as const,
        title: 'Inverter logger disconnected',
        detail: snap.last_error
          ? `Last status: ${snap.last_error}. Retrying automatically every few seconds.`
          : 'Waiting for the EyeBond Wi-Fi logger to respond…',
      };
    }
    if (sampleAgeSec !== null && sampleAgeSec > 14) {
      return {
        tone: 'warn' as const,
        title: `Live telemetry delayed (${sampleAgeSec}s since last reading)`,
        detail: 'Showing last known values while waiting for the next Modbus frame.',
      };
    }
    return null;
  }, [apiBase, connecting, needsRemoteSetup, sampleAgeSec, serverOnline, snap]);

  const outageActive = Boolean(snap?.grid_outage?.active);
  const outageElapsed =
    outageActive && snap?.grid_outage?.since
      ? fmtDur((nowSec - snap.grid_outage.since) / 3600)
      : 'just now';

  const gridQualifying = outageActive && snap?.grid_outage?.state === 'qualifying';
  const qualifyElapsed =
    gridQualifying && snap?.grid_outage?.grid_seen_since
      ? Math.max(0, Math.floor(nowSec - snap.grid_outage.grid_seen_since))
      : 0;
  const gridRestarts = snap?.grid_outage?.restarts ?? 0;

  return (
    <div className="min-h-screen relative">
      {/* Subtle Static Studio Backdrop for Liquid Glass */}
      <div className="ambient-mesh" aria-hidden="true" />

      {/* Sonner Liquid Glass Live Toasts */}
      <Toaster
        position="top-center"
        theme={theme}
        richColors
        toastOptions={{
          style: { fontFamily: 'inherit' },
        }}
      />

      <div className="relative z-10 min-h-screen">
        <div className="max-w-[1260px] mx-auto px-4 md:px-6 pb-28 md:pb-12">
          <NavShell
            workspace={workspace}
            onSelectWorkspace={handleSelectWorkspace}
            page={page}
            onSelect={handleSelectPage}
            homeTab={homeTab}
            onSelectHomeTab={handleSelectHomeTab}
            theme={theme}
            onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            status={statusInfo}
            brandSub={brandSub}
            sample={snap?.sample}
            onOpenCmd={() => setCmdOpen(true)}
            onOpenKiosk={() => setKioskOpen(true)}
          />

          {/* LIVE GRID OUTAGE BANNER */}
          <AnimatePresence>
            {outageActive && (
              <motion.div
                initial={{ opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                className="mb-4 rounded-xl px-4 py-3 flex items-center justify-between gap-3 flex-wrap border border-[var(--glass-border)] border-l-[3px] bg-[var(--surface-0)]"
                style={{
                  borderLeftColor: gridQualifying ? 'var(--warn, #f59e0b)' : 'var(--danger)',
                  backgroundImage: gridQualifying
                    ? 'linear-gradient(90deg, rgba(245,158,11,0.14) 0%, rgba(245,158,11,0.02) 48%, transparent 100%)'
                    : 'linear-gradient(90deg, rgba(239,68,68,0.12) 0%, rgba(239,68,68,0.02) 48%, transparent 100%)',
                }}
              >
                <div
                  className="flex items-center gap-2.5 text-[13px] font-semibold"
                  style={{ color: gridQualifying ? 'var(--warn, #f59e0b)' : 'var(--danger)' }}
                >
                  <AlertTriangle className="w-4 h-4 shrink-0 animate-warn-dot" />
                  <span>
                    {gridQualifying
                      ? 'Grid detected — inverter is verifying it (still on battery)'
                      : `Grid Outage Detected — Running on ${batteryKwh} kWh Battery`}
                  </span>
                </div>
                <span className="mono text-[11px] text-[var(--txt-2)]">
                  {gridQualifying
                    ? `Waiting ${qualifyElapsed}s · ${snap?.sample?.grid_v?.toFixed(0) ?? 0} V · ${snap?.sample?.grid_hz?.toFixed(2) ?? '—'} Hz${
                        gridRestarts ? ` · restarted ${gridRestarts}×` : ''
                      }`
                    : `Out for ${outageElapsed} · Grid ${snap?.sample?.grid_v?.toFixed(0) ?? 0} V${
                        gridRestarts ? ` · ${gridRestarts} dropout${gridRestarts > 1 ? 's' : ''} during restore` : ''
                      }`}
                </span>
              </motion.div>
            )}
          </AnimatePresence>

          {/* SMART LOGGER / SERVER STATUS BANNER */}
          <AnimatePresence>
            {statusBanner && (
              <motion.div
                initial={{ opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                className="mb-4 rounded-xl px-4 py-3 flex items-center justify-between gap-3 flex-wrap border border-[var(--glass-border)] border-l-[3px] bg-[var(--surface-0)]"
                style={{
                  borderLeftColor:
                    statusBanner.tone === 'danger' ? 'var(--danger)' : 'var(--solar)',
                  backgroundImage:
                    statusBanner.tone === 'danger'
                      ? 'linear-gradient(90deg, rgba(239,68,68,0.10) 0%, transparent 50%)'
                      : 'linear-gradient(90deg, rgba(245,158,11,0.10) 0%, transparent 50%)',
                }}
              >
                <div className="flex items-center gap-2.5">
                  <WifiOff
                    className="w-4 h-4 shrink-0"
                    style={{
                      color: statusBanner.tone === 'danger' ? 'var(--danger)' : 'var(--solar)',
                    }}
                  />
                  <div>
                    <div className="text-[12.5px] font-semibold text-[var(--txt-1)]">
                      {statusBanner.title}
                    </div>
                    <div className="text-[11.5px] text-[var(--txt-2)]">{statusBanner.detail}</div>
                  </div>
                </div>
                {statusBanner.actionLabel ? (
                  <button
                    type="button"
                    onClick={() => handleSelectPage('system')}
                    className="rounded-lg border border-[var(--solar)]/40 bg-[var(--solar)]/15 hover:bg-[var(--solar)]/25 px-3 py-1.5 text-[11.5px] font-semibold text-[var(--solar)] cursor-pointer transition-colors"
                  >
                    {statusBanner.actionLabel}
                  </button>
                ) : (
                  <span className="kicker">Auto-recovering</span>
                )}
              </motion.div>
            )}
          </AnimatePresence>

          {/* SIMULTANEOUS APPLE PILL-CONNECTED HORIZONTAL SWIPE CAROUSEL */}
          <div
            ref={swipeStageRef}
            onTouchStart={handleStageTouchStart}
            onTouchMove={handleStageTouchMove}
            onTouchEnd={handleStageTouchEnd}
            onTouchCancel={handleStageTouchEnd}
            className="relative overflow-x-clip"
          >
            <AnimatePresence mode="popLayout" initial={false} custom={pageDir}>
              <motion.div
                key={workspace === 'solar' ? `solar:${page}` : `home:${homeTab}`}
                custom={pageDir}
                variants={PAGE_SWIPE_VARIANTS}
                initial="enter"
                animate="center"
                exit="exit"
                transition={{
                  x: { type: 'spring', stiffness: 340, damping: 32, mass: 0.82 },
                  opacity: { duration: 0.2, ease: 'easeOut' },
                }}
                className="w-full will-change-transform"
              >
                {workspace === 'home' ? (
                  <Suspense fallback={<RouteFallback />}>
                    <HomePage
                      tab={homeTab}
                      onSelectTab={handleSelectHomeTab}
                      snap={snap}
                      apiFetch={apiFetch}
                      apiPost={apiPost}
                    />
                  </Suspense>
                ) : page === 'overview' ? (
                  <OverviewPage
                    snap={snap}
                    liveSeries={liveSeries}
                    forecast={forecast}
                    prefs={prefs}
                    stale={stale}
                    apiFetch={apiFetch}
                  />
                ) : (
                  <Suspense fallback={<RouteFallback />}>
                    {page === 'planner' && (
                      <PlannerPage
                        snap={snap}
                        forecast={forecast}
                        prefs={prefs}
                        apiFetch={apiFetch}
                      />
                    )}
                    {page === 'history' && (
                      <HistoryPage
                        apiFetch={apiFetch}
                        events={snap?.events ?? []}
                        prefs={prefs}
                        batteryKwh={batteryKwh}
                      />
                    )}
                    {page === 'inverter' && (
                      <InverterPage snap={snap} apiFetch={apiFetch} prefs={prefs} />
                    )}
                    {page === 'system' && (
                      <SystemPage
                        snap={snap}
                        liveSeries={liveSeries}
                        apiBase={apiBase}
                        apiToken={apiToken}
                        authEnabled={authEnabled}
                        prefs={prefs}
                        wakeLockActive={wakeLockActive}
                        wakeLockSupported={wakeLockSupported}
                        onToggleWakeLock={() => void handleToggleWakeLock()}
                        onOpenKiosk={() => setKioskOpen(true)}
                        onSaveConnection={handleSaveConnection}
                        onResetConnection={handleResetConnection}
                        onSignOut={handleSignOut}
                        onSavePrefs={handleSavePrefs}
                      />
                    )}
                  </Suspense>
                )}
              </motion.div>
            </AnimatePresence>
          </div>
        </div>
      </div>

      {/* GLOBAL COMMAND PALETTE (⌘K) — lazy loaded on first open */}
      {cmdOpen && (
        <Suspense fallback={null}>
          <CommandPalette
            open={cmdOpen}
            onOpenChange={setCmdOpen}
            workspace={workspace}
            onSelectWorkspace={handleSelectWorkspace}
            page={page}
            onSelectPage={handleSelectPage}
            theme={theme}
            onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            onOpenKiosk={() => setKioskOpen(true)}
            wakeLockActive={wakeLockActive}
            onToggleWakeLock={() => void handleToggleWakeLock()}
            onExportCsv={() => void handleExportCsv()}
          />
        </Suspense>
      )}

      {/* FULLSCREEN WALL-MOUNT / AMBIENT KIOSK DISPLAY — lazy loaded on first open */}
      {kioskOpen && (
        <Suspense fallback={null}>
          <KioskOverlay
            open={kioskOpen}
            onClose={() => setKioskOpen(false)}
            snap={snap}
            prefs={prefs}
            wakeLockActive={wakeLockActive}
            onToggleWakeLock={() => void handleToggleWakeLock()}
          />
        </Suspense>
      )}

      {/* APPLE LIQUID GLASS SIGN-IN LOCK SCREEN */}
      <AuthLockScreen
        visible={locked}
        initialError={lockError}
        onUnlock={handleUnlock}
      />
    </div>
  );
}
