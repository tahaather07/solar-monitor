import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import QRCode from 'qrcode';
import {
  Check,
  CheckCircle2,
  Droplets,
  Edit3,
  Eye,
  EyeOff,
  Fan,
  Flame,
  Minus,
  Pause,
  Play,
  Plus,
  Power,
  QrCode,
  Radio,
  RefreshCw,
  Router,
  Send,
  SkipBack,
  SkipForward,
  Snowflake,
  Sparkles,
  Trash2,
  Tv,
  Volume1,
  Volume2,
  Wifi,
  Wind,
  X,
  Zap,
} from 'lucide-react';
import { toast } from 'sonner';
import type {
  HomeCloudRemote,
  HomeIrHub,
  HomeLocalRemote,
  HomeOverviewResponse,
  HomeTabId,
  LiveSnapshot,
} from '../types';

export interface HomePageProps {
  tab: HomeTabId;
  onSelectTab: (tab: HomeTabId) => void;
  snap: LiveSnapshot | null;
  apiFetch: <T>(path: string) => Promise<T>;
  apiPost: <T>(path: string, body?: Record<string, unknown>) => Promise<T>;
}

const AC_MODES: { value: number; label: string; icon: typeof Snowflake }[] = [
  { value: 0, label: 'Cool', icon: Snowflake },
  { value: 4, label: 'Dry', icon: Droplets },
  { value: 3, label: 'Fan', icon: Wind },
  { value: 1, label: 'Heat', icon: Flame },
  { value: 2, label: 'Auto', icon: Sparkles },
];

const AC_FANS: { value: number; label: string }[] = [
  { value: 0, label: 'Auto' },
  { value: 1, label: 'Low' },
  { value: 2, label: 'Mid' },
  { value: 3, label: 'High' },
];

const QUICK_BUTTON_PRESETS = [
  'Power',
  'Vol +',
  'Vol -',
  'Mute',
  'HDMI',
  'Ch +',
  'Ch -',
  'AC On 24°C',
  'AC Off',
  'Swing',
];

interface LoadWatch {
  remoteId: string;
  actionLabel: string;
  beforeW: number;
  startedAt: number;
  confirmedDeltaW?: number;
  rttMs?: number;
  transport?: 'cloud' | 'local';
}

function fmtKwDelta(deltaW: number): string {
  const sign = deltaW > 0 ? '+' : '-';
  const abs = Math.abs(deltaW);
  if (abs >= 1000) return `${sign}${(abs / 1000).toFixed(2)} kW`;
  return `${sign}${Math.round(abs)} W`;
}

export function HomePage({ tab, onSelectTab, snap, apiFetch, apiPost }: HomePageProps) {
  const [data, setData] = useState<HomeOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [roomFilter, setRoomFilter] = useState<string>('All');
  const [showHidden, setShowHidden] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editRoom, setEditRoom] = useState('');
  const [lastFeedback, setLastFeedback] = useState<Record<string, LoadWatch>>({});

  // Learn Studio state
  const [learnHubId, setLearnHubId] = useState('');
  const [learnRemoteId, setLearnRemoteId] = useState('');
  const [newRemoteName, setNewRemoteName] = useState('');
  const [newRemoteRoom, setNewRemoteRoom] = useState('Lounge');
  const [newRemoteCat, setNewRemoteCat] = useState('tv');
  const [creatingRemote, setCreatingRemote] = useState(false);
  const [learnBtnLabel, setLearnBtnLabel] = useState('Power');
  const [listening, setListening] = useState(false);
  const [capturedCode, setCapturedCode] = useState<string | null>(null);
  const [capturedPulses, setCapturedPulses] = useState<number>(0);

  // Hubs & QR link state
  const [hubIpDrafts, setHubIpDrafts] = useState<Record<string, string>>({});
  const [hubTestResult, setHubTestResult] = useState<Record<string, string>>({});
  const [qrOpen, setQrOpen] = useState(false);
  const [qrUserCode, setQrUserCode] = useState('');
  const [qrToken, setQrToken] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [qrBusy, setQrBusy] = useState(false);

  const loadWRef = useRef<number | null>(null);
  const currentLoadW = snap?.sample?.load_w ?? null;
  loadWRef.current = currentLoadW;

  const refresh = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const res = await apiFetch<HomeOverviewResponse>('/api/home/overview');
        setData(res);
        setHubIpDrafts((prev) => {
          const next = { ...prev };
          for (const h of res.hubs) {
            if (!(h.id in next)) next[h.id] = h.ip || '';
          }
          return next;
        });
        setLearnHubId((prev) => {
          if (prev && res.hubs.some((h) => h.id === prev)) return prev;
          const onlineWithIp = res.hubs.find((h) => h.online && h.ip) || res.hubs[0];
          return onlineWithIp?.id || '';
        });
        setLearnRemoteId((prev) => {
          if (prev && res.local_remotes.some((r) => r.id === prev)) return prev;
          return res.local_remotes[0]?.id || '';
        });
      } catch (err) {
        if (!silent) {
          toast.error('Could not load Home remotes', {
            description: err instanceof Error ? err.message : 'Backend unavailable',
          });
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [apiFetch]
  );

  useEffect(() => {
    void refresh(false);
  }, [refresh]);

  // Closed-loop inverter load watcher: confirms AC power jumps/drops within 12s
  useEffect(() => {
    if (currentLoadW === null) return;
    const now = Date.now();
    setLastFeedback((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const [id, watch] of Object.entries(prev)) {
        if (watch.confirmedDeltaW !== undefined) continue;
        if (now - watch.startedAt > 12_000) continue;
        const delta = currentLoadW - watch.beforeW;
        if (Math.abs(delta) >= 220) {
          next[id] = { ...watch, confirmedDeltaW: delta };
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [currentLoadW]);

  const rooms = useMemo(() => {
    const set = new Set<string>();
    for (const r of data?.cloud_remotes ?? []) {
      if (!r.hidden || showHidden) set.add(r.room || 'Home');
    }
    for (const r of data?.local_remotes ?? []) {
      set.add(r.room || 'Lounge');
    }
    return ['All', ...Array.from(set).sort()];
  }, [data, showHidden]);

  const visibleCloudRemotes = useMemo(() => {
    return (data?.cloud_remotes ?? []).filter((r) => {
      if (r.hidden && !showHidden) return false;
      if (roomFilter !== 'All' && (r.room || 'Home') !== roomFilter) return false;
      return true;
    });
  }, [data, roomFilter, showHidden]);

  const visibleLocalRemotes = useMemo(() => {
    return (data?.local_remotes ?? []).filter((r) => {
      if (roomFilter !== 'All' && (r.room || 'Lounge') !== roomFilter) return false;
      return true;
    });
  }, [data, roomFilter]);

  const hubById = useMemo(() => {
    const m = new Map<string, HomeIrHub>();
    for (const h of data?.hubs ?? []) m.set(h.id, h);
    return m;
  }, [data]);

  async function handleSyncSmartLife() {
    setSyncing(true);
    try {
      const res = await apiPost<{ ok: boolean; hubs_synced?: number; remotes_synced?: number; error?: string }>(
        '/api/home/tuya/sync',
        {}
      );
      if (!res.ok) throw new Error(res.error || 'Sync failed');
      toast.success('Smart Life synced', {
        description: `${res.hubs_synced ?? 0} hubs · ${res.remotes_synced ?? 0} remotes refreshed.`,
      });
      await refresh(true);
    } catch (err) {
      toast.error('Smart Life sync failed', {
        description: err instanceof Error ? err.message : 'Check link in Hubs tab',
      });
    } finally {
      setSyncing(false);
    }
  }

  async function fireCloudCommand(
    remote: HomeCloudRemote,
    actionLabel: string,
    commands: Array<{ code: string; value: string | number | boolean }>,
    statePatch?: Record<string, unknown>
  ) {
    const key = `${remote.id}:${actionLabel}`;
    setBusyKey(key);
    const beforeW = loadWRef.current;

    // Optimistic state update
    if (statePatch) {
      setData((prev) =>
        prev
          ? {
              ...prev,
              cloud_remotes: prev.cloud_remotes.map((r) =>
                r.id === remote.id ? { ...r, state: { ...r.state, ...statePatch } } : r
              ),
            }
          : prev
      );
    }

    try {
      const res = await apiPost<{
        ok: boolean;
        rtt_ms?: number;
        load_before_w?: number | null;
        error?: string;
      }>('/api/home/cloud-remote/command', {
        remote_id: remote.id,
        commands,
        state_patch: statePatch,
      });
      if (!res.ok) throw new Error(res.error || 'Command rejected');

      const refLoad = res.load_before_w ?? beforeW;
      setLastFeedback((prev) => ({
        ...prev,
        [remote.id]: {
          remoteId: remote.id,
          actionLabel,
          beforeW: refLoad ?? 0,
          startedAt: Date.now(),
          rttMs: res.rtt_ms,
          transport: 'cloud',
          confirmedDeltaW: refLoad === null ? undefined : undefined,
        },
      }));
      try {
        navigator.vibrate?.(10);
      } catch {
        // haptics optional
      }
    } catch (err) {
      toast.error(`${remote.display_name}: failed`, {
        description: err instanceof Error ? err.message : 'Command error',
      });
    } finally {
      setBusyKey(null);
    }
  }

  async function saveRemoteMeta(remote: HomeCloudRemote, hiddenOverride?: boolean) {
    try {
      const res = await apiPost<{ ok: boolean; error?: string }>('/api/home/cloud-remote/meta', {
        remote_id: remote.id,
        custom_name: hiddenOverride === undefined ? editName : remote.custom_name,
        room: hiddenOverride === undefined ? editRoom : remote.room,
        hidden: hiddenOverride === undefined ? remote.hidden : hiddenOverride,
      });
      if (!res.ok) throw new Error(res.error || 'Save failed');
      setEditingId(null);
      await refresh(true);
      toast.success(hiddenOverride ? 'Remote hidden' : 'Remote updated');
    } catch (err) {
      toast.error('Could not update remote', {
        description: err instanceof Error ? err.message : 'Error',
      });
    }
  }

  async function fireLocalButton(remote: HomeLocalRemote, buttonId: string, label: string) {
    const key = `loc:${buttonId}`;
    setBusyKey(key);
    const beforeW = loadWRef.current;
    try {
      const res = await apiPost<{ ok: boolean; rtt_ms?: number; load_before_w?: number | null; error?: string }>(
        '/api/home/local-remote/send',
        { button_id: buttonId }
      );
      if (!res.ok) throw new Error(res.error || 'Local blast failed');
      setLastFeedback((prev) => ({
        ...prev,
        [remote.id]: {
          remoteId: remote.id,
          actionLabel: label,
          beforeW: res.load_before_w ?? beforeW ?? 0,
          startedAt: Date.now(),
          rttMs: res.rtt_ms,
          transport: 'local',
        },
      }));
      try {
        navigator.vibrate?.(8);
      } catch {
        // optional
      }
    } catch (err) {
      toast.error(`Local IR failed (${label})`, {
        description: err instanceof Error ? err.message : 'Check hub IP',
      });
    } finally {
      setBusyKey(null);
    }
  }

  async function handleCreateLocalRemote() {
    if (!newRemoteName.trim() || !learnHubId) {
      toast.error('Enter a remote name and select a hub');
      return;
    }
    setCreatingRemote(true);
    try {
      const res = await apiPost<{ ok: boolean; id?: string; error?: string }>(
        '/api/home/local-remote/create',
        {
          name: newRemoteName.trim(),
          hub_id: learnHubId,
          room: newRemoteRoom.trim() || 'Lounge',
          category: newRemoteCat,
        }
      );
      if (!res.ok || !res.id) throw new Error(res.error || 'Could not create remote');
      setNewRemoteName('');
      await refresh(true);
      setLearnRemoteId(res.id);
      toast.success('Local remote created');
    } catch (err) {
      toast.error('Create failed', { description: err instanceof Error ? err.message : 'Error' });
    } finally {
      setCreatingRemote(false);
    }
  }

  async function handleLearnSignal() {
    if (!learnHubId) {
      toast.error('Select an IR Hub first');
      return;
    }
    setListening(true);
    setCapturedCode(null);
    setCapturedPulses(0);
    try {
      const res = await apiPost<{ ok: boolean; base64_code?: string; pulse_count?: number; error?: string }>(
        '/api/home/learn',
        { hub_id: learnHubId, timeout_s: 15 }
      );
      if (!res.ok || !res.base64_code) throw new Error(res.error || 'No signal captured');
      setCapturedCode(res.base64_code);
      setCapturedPulses(res.pulse_count ?? 0);
      toast.success('IR signal captured locally!', {
        description: `${res.pulse_count ?? 0} pulses recorded — test or save it now.`,
      });
    } catch (err) {
      toast.error('Capture timed out', {
        description: err instanceof Error ? err.message : 'Try pointing closer to the IR blaster',
      });
    } finally {
      setListening(false);
    }
  }

  async function handleTestCaptured() {
    if (!capturedCode || !learnHubId) return;
    setBusyKey('test-captured');
    try {
      const res = await apiPost<{ ok: boolean; rtt_ms?: number; error?: string }>(
        '/api/home/local-remote/send',
        { hub_id: learnHubId, base64_code: capturedCode }
      );
      if (!res.ok) throw new Error(res.error || 'Blast failed');
      toast.success(`Test blast sent in ${res.rtt_ms ?? '—'} ms (Local LAN)`);
    } catch (err) {
      toast.error('Test blast failed', { description: err instanceof Error ? err.message : 'Error' });
    } finally {
      setBusyKey(null);
    }
  }

  async function handleSaveCapturedButton() {
    if (!capturedCode || !learnRemoteId || !learnBtnLabel.trim()) {
      toast.error('Pick a target remote and button label first');
      return;
    }
    setBusyKey('save-captured');
    try {
      const res = await apiPost<{ ok: boolean; error?: string }>('/api/home/local-remote/button/add', {
        remote_id: learnRemoteId,
        label: learnBtnLabel.trim(),
        base64_code: capturedCode,
      });
      if (!res.ok) throw new Error(res.error || 'Save failed');
      toast.success(`Saved "${learnBtnLabel.trim()}" to remote`);
      setCapturedCode(null);
      setCapturedPulses(0);
      await refresh(true);
    } catch (err) {
      toast.error('Could not save button', { description: err instanceof Error ? err.message : 'Error' });
    } finally {
      setBusyKey(null);
    }
  }

  async function handleDeleteLocalButton(buttonId: string) {
    try {
      await apiPost('/api/home/local-remote/button/delete', { button_id: buttonId });
      await refresh(true);
    } catch {
      toast.error('Could not remove button');
    }
  }

  async function handleDeleteLocalRemote(remoteId: string) {
    try {
      await apiPost('/api/home/local-remote/delete', { remote_id: remoteId });
      await refresh(true);
      toast.success('Local remote removed');
    } catch {
      toast.error('Could not remove remote');
    }
  }

  async function handleTestHub(hub: HomeIrHub) {
    const ip = (hubIpDrafts[hub.id] ?? hub.ip ?? '').trim();
    setBusyKey(`hub:${hub.id}`);
    setHubTestResult((prev) => ({ ...prev, [hub.id]: 'Pinging…' }));
    try {
      const res = await apiPost<{ ok: boolean; rtt_ms?: number; error?: string }>('/api/home/hub/test', {
        hub_id: hub.id,
        ip,
        version: hub.version,
      });
      if (!res.ok) throw new Error(res.error || 'No response');
      setHubTestResult((prev) => ({
        ...prev,
        [hub.id]: `Verified locally · ${res.rtt_ms ?? '—'} ms`,
      }));
      toast.success(`${hub.name} reachable locally (${res.rtt_ms} ms)`);
      await refresh(true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unreachable';
      setHubTestResult((prev) => ({ ...prev, [hub.id]: msg }));
      toast.error(`${hub.name} LAN probe failed`, { description: msg });
    } finally {
      setBusyKey(null);
    }
  }

  async function handleStartQr() {
    if (!qrUserCode.trim()) {
      toast.error('Enter your Smart Life User Code first');
      return;
    }
    setQrBusy(true);
    try {
      const res = await apiPost<{ ok: boolean; qr_token?: string; qr_uri?: string; error?: string }>(
        '/api/home/tuya/qr-start',
        { user_code: qrUserCode.trim() }
      );
      if (!res.ok || !res.qr_uri || !res.qr_token) {
        throw new Error(res.error || 'Failed to generate QR');
      }
      const dataUrl = await QRCode.toDataURL(res.qr_uri, { width: 240, margin: 2 });
      setQrToken(res.qr_token);
      setQrDataUrl(dataUrl);
    } catch (err) {
      toast.error('QR generation failed', { description: err instanceof Error ? err.message : 'Error' });
    } finally {
      setQrBusy(false);
    }
  }

  async function handleCompleteQr() {
    if (!qrToken || !qrUserCode.trim()) return;
    setQrBusy(true);
    try {
      const res = await apiPost<{ ok: boolean; error?: string }>('/api/home/tuya/qr-complete', {
        qr_token: qrToken,
        user_code: qrUserCode.trim(),
      });
      if (!res.ok) throw new Error(res.error || 'Not confirmed yet');
      toast.success('Smart Life account linked & synced!');
      setQrOpen(false);
      setQrDataUrl('');
      setQrToken('');
      await refresh(true);
    } catch (err) {
      toast.error('Link not confirmed yet', {
        description: err instanceof Error ? err.message : 'Scan in Smart Life and tap Confirm first',
      });
    } finally {
      setQrBusy(false);
    }
  }

  const onlineHubCount = (data?.hubs ?? []).filter((h) => h.online).length;

  return (
    <div className="space-y-4">
      {/* SUBTLE HOME HEADER & LIVE SOLAR LOAD BRIDGE */}
      <div className="glass-card rounded-2xl px-4 py-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h1 className="font-display text-[18px] font-semibold tracking-tight text-[var(--txt-1)]">
              {tab === 'remotes' ? 'Home Remotes' : tab === 'learn' ? 'Local IR Learn Studio' : 'IR Hubs & Smart Life'}
            </h1>
            {data?.linked && (
              <span className="glass-pill rounded-full px-2 py-0.5 text-[10.5px] font-medium text-[var(--battery)] inline-flex items-center gap-1">
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--battery)]" />
                {onlineHubCount} Hub{onlineHubCount === 1 ? '' : 's'} Online
              </span>
            )}
          </div>
          <p className="text-[12px] text-[var(--txt-3)] mt-0.5">
            {currentLoadW !== null ? (
              <span className="inline-flex items-center gap-1.5 mono">
                <Zap className="w-3 h-3 text-[var(--solar)]" />
                House load {currentLoadW >= 1000 ? `${(currentLoadW / 1000).toFixed(2)} kW` : `${Math.round(currentLoadW)} W`}
                {snap?.sample?.bat_soc !== undefined && (
                  <>
                    <span>·</span>
                    <span>Battery {Math.round(snap.sample.bat_soc)}%</span>
                  </>
                )}
              </span>
            ) : (
              'Unified Smart Life sync + direct local LAN IR blasters'
            )}
          </p>
        </div>

        <div className="flex items-center gap-2">
          {tab === 'remotes' && data?.linked && (
            <button
              type="button"
              onClick={() => void handleSyncSmartLife()}
              disabled={syncing}
              className="glass-pill rounded-full px-3 h-8 text-[12px] font-medium text-[var(--txt-2)] hover:text-[var(--txt-1)] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
              <span>Sync</span>
            </button>
          )}
          {tab === 'remotes' && (
            <button
              type="button"
              onClick={() => onSelectTab('learn')}
              className="glass-pill rounded-full px-3 h-8 text-[12px] font-semibold text-[var(--txt-1)] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5 text-[var(--solar)]" />
              <span>Learn Remote</span>
            </button>
          )}
        </div>
      </div>

      {loading && !data ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 animate-pulse">
          <div className="glass-card rounded-2xl h-64" />
          <div className="glass-card rounded-2xl h-64" />
        </div>
      ) : null}

      {/* ═══════════════════ TAB 1: REMOTES ═══════════════════ */}
      {tab === 'remotes' && data && (
        <>
          {/* Room filter bar */}
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5" data-no-page-swipe="true">
              {rooms.map((rm) => {
                const active = roomFilter === rm;
                return (
                  <button
                    key={rm}
                    type="button"
                    onClick={() => setRoomFilter(rm)}
                    className={`rounded-full px-3.5 py-1.5 text-[12px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                      active
                        ? 'glass-capsule text-[var(--txt-1)]'
                        : 'glass-pill text-[var(--txt-2)] hover:text-[var(--txt-1)]'
                    }`}
                  >
                    {rm}
                  </button>
                );
              })}
            </div>

            {data.hidden_count > 0 && (
              <button
                type="button"
                onClick={() => setShowHidden((v) => !v)}
                className="text-[11.5px] text-[var(--txt-3)] hover:text-[var(--txt-1)] inline-flex items-center gap-1 cursor-pointer"
              >
                {showHidden ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                <span>{showHidden ? 'Hide archived' : `Show hidden (${data.hidden_count})`}</span>
              </button>
            )}
          </div>

          {visibleCloudRemotes.length === 0 && visibleLocalRemotes.length === 0 ? (
            <div className="glass-card rounded-2xl p-8 text-center space-y-3">
              <Radio className="w-8 h-8 mx-auto text-[var(--txt-3)]" />
              <div className="text-[15px] font-semibold text-[var(--txt-1)]">No remotes yet</div>
              <p className="text-[12.5px] text-[var(--txt-3)] max-w-md mx-auto">
                Link your Smart Life account in the Hubs tab to import your AC & soundbar remotes automatically, or capture any physical remote locally in Learn Studio.
              </p>
              <div className="flex items-center justify-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => onSelectTab('hubs')}
                  className="glass-capsule rounded-full px-4 py-2 text-[12.5px] font-semibold text-[var(--txt-1)] cursor-pointer"
                >
                  Open Hubs & Link
                </button>
                <button
                  type="button"
                  onClick={() => onSelectTab('learn')}
                  className="glass-pill rounded-full px-4 py-2 text-[12.5px] font-medium text-[var(--txt-2)] cursor-pointer"
                >
                  Learn Local Remote
                </button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* Smart Life Cloud Remotes (AC & Audio) */}
              {visibleCloudRemotes.map((remote) => {
                const isAc = remote.category === 'infrared_ac';
                const isEditing = editingId === remote.id;
                const fb = lastFeedback[remote.id];
                const temp = typeof remote.state.temp === 'number' ? remote.state.temp : 24;
                const mode = typeof remote.state.mode === 'number' ? remote.state.mode : 0;
                const fan = typeof remote.state.fan === 'number' ? remote.state.fan : 0;

                return (
                  <div
                    key={remote.id}
                    className={`glass-card rounded-2xl p-4 sm:p-5 space-y-4 ${
                      remote.hidden ? 'opacity-65' : ''
                    }`}
                  >
                    {/* Card Header */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        {isEditing ? (
                          <div className="flex flex-wrap items-center gap-2" data-no-page-swipe="true">
                            <input
                              value={editName}
                              onChange={(e) => setEditName(e.target.value)}
                              placeholder="Display name"
                              className="glass-pill rounded-lg px-2.5 py-1 text-[13px] text-[var(--txt-1)] w-40 outline-none"
                            />
                            <input
                              value={editRoom}
                              onChange={(e) => setEditRoom(e.target.value)}
                              placeholder="Room"
                              className="glass-pill rounded-lg px-2.5 py-1 text-[12px] text-[var(--txt-1)] w-28 outline-none"
                            />
                            <button
                              type="button"
                              onClick={() => void saveRemoteMeta(remote)}
                              className="glass-capsule w-7 h-7 rounded-full grid place-items-center text-[var(--battery)] cursor-pointer"
                              title="Save"
                            >
                              <Check className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingId(null)}
                              className="glass-pill w-7 h-7 rounded-full grid place-items-center text-[var(--txt-3)] cursor-pointer"
                              title="Cancel"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ) : (
                          <>
                            <div className="flex items-center gap-2">
                              <span
                                className={`w-2 h-2 rounded-full shrink-0 ${
                                  remote.online
                                    ? 'bg-[var(--battery)] shadow-[0_0_6px_var(--battery)]'
                                    : 'bg-[var(--txt-3)] opacity-50'
                                }`}
                              />
                              <h2 className="font-display text-[16px] font-semibold tracking-tight text-[var(--txt-1)] truncate">
                                {remote.display_name}
                              </h2>
                              <span className="text-[11px] px-2 py-0.5 rounded-full bg-white/5 border border-[var(--glass-border)] text-[var(--txt-3)]">
                                {remote.room}
                              </span>
                            </div>
                            <div className="text-[11px] text-[var(--txt-3)] mt-0.5 flex items-center gap-1.5">
                              <span>{isAc ? 'Air Conditioner' : remote.product_name || 'IR Remote'}</span>
                              <span>·</span>
                              <span>{remote.online ? 'Smart Life Ready' : 'Hub Offline'}</span>
                            </div>
                          </>
                        )}
                      </div>

                      {!isEditing && (
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingId(remote.id);
                              setEditName(remote.display_name);
                              setEditRoom(remote.room);
                            }}
                            className="glass-pill w-7 h-7 rounded-full grid place-items-center text-[var(--txt-3)] hover:text-[var(--txt-1)] cursor-pointer"
                            title="Rename or change room"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void saveRemoteMeta(remote, !remote.hidden)}
                            className="glass-pill w-7 h-7 rounded-full grid place-items-center text-[var(--txt-3)] hover:text-[var(--txt-1)] cursor-pointer"
                            title={remote.hidden ? 'Unhide remote' : 'Hide remote'}
                          >
                            {remote.hidden ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                          </button>
                        </div>
                      )}
                    </div>

                    {/* AC CONTROLS */}
                    {isAc ? (
                      <div className="space-y-4">
                        {/* Power + Temperature Stepper */}
                        <div className="flex items-center justify-between gap-3 flex-wrap">
                          <div className="flex items-center gap-2">
                            <motion.button
                              whileTap={{ scale: 0.95 }}
                              type="button"
                              disabled={!remote.online || busyKey !== null}
                              onClick={() =>
                                void fireCloudCommand(
                                  remote,
                                  'Power On',
                                  [{ code: 'PowerOn', value: 'PowerOn' }],
                                  { power: true }
                                )
                              }
                              className={`rounded-full px-4 h-10 text-[13px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-45 ${
                                remote.state.power
                                  ? 'bg-[var(--battery)]/20 border border-[var(--battery)]/45 text-[var(--battery)]'
                                  : 'glass-pill text-[var(--txt-1)] hover:text-[var(--battery)]'
                              }`}
                            >
                              <Power className="w-3.5 h-3.5" />
                              <span>On</span>
                            </motion.button>
                            <motion.button
                              whileTap={{ scale: 0.95 }}
                              type="button"
                              disabled={!remote.online || busyKey !== null}
                              onClick={() =>
                                void fireCloudCommand(
                                  remote,
                                  'Power Off',
                                  [{ code: 'PowerOff', value: 'PowerOff' }],
                                  { power: false }
                                )
                              }
                              className="glass-pill rounded-full px-4 h-10 text-[13px] font-semibold text-[var(--txt-2)] hover:text-[var(--danger)] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
                            >
                              <Power className="w-3.5 h-3.5" />
                              <span>Off</span>
                            </motion.button>
                          </div>

                          <div className="flex items-center gap-3">
                            <motion.button
                              whileTap={{ scale: 0.9 }}
                              type="button"
                              disabled={!remote.online || temp <= 16 || busyKey !== null}
                              onClick={() => {
                                const nextT = Math.max(16, temp - 1);
                                void fireCloudCommand(
                                  remote,
                                  `${nextT}°C`,
                                  [{ code: 'T', value: nextT }],
                                  { power: true, temp: nextT }
                                );
                              }}
                              aria-label="Decrease temperature"
                              className="glass-pill w-10 h-10 rounded-full grid place-items-center text-[var(--txt-1)] cursor-pointer disabled:opacity-40"
                            >
                              <Minus className="w-4 h-4" />
                            </motion.button>

                            <div className="text-center min-w-[68px]">
                              <div className="font-display text-[32px] font-semibold leading-none tracking-tight tabular-nums text-[var(--txt-1)]">
                                {temp}°
                              </div>
                              <div className="text-[10px] uppercase tracking-wider text-[var(--txt-3)] mt-0.5">
                                Target °C
                              </div>
                            </div>

                            <motion.button
                              whileTap={{ scale: 0.9 }}
                              type="button"
                              disabled={!remote.online || temp >= 30 || busyKey !== null}
                              onClick={() => {
                                const nextT = Math.min(30, temp + 1);
                                void fireCloudCommand(
                                  remote,
                                  `${nextT}°C`,
                                  [{ code: 'T', value: nextT }],
                                  { power: true, temp: nextT }
                                );
                              }}
                              aria-label="Increase temperature"
                              className="glass-pill w-10 h-10 rounded-full grid place-items-center text-[var(--txt-1)] cursor-pointer disabled:opacity-40"
                            >
                              <Plus className="w-4 h-4" />
                            </motion.button>
                          </div>
                        </div>

                        {/* Mode Pills */}
                        <div className="space-y-1.5">
                          <div className="text-[10.5px] uppercase tracking-wider text-[var(--txt-3)] font-semibold">
                            Mode
                          </div>
                          <div className="grid grid-cols-5 gap-1.5">
                            {AC_MODES.map((m) => {
                              const Icon = m.icon;
                              const active = mode === m.value;
                              return (
                                <motion.button
                                  key={m.value}
                                  whileTap={{ scale: 0.95 }}
                                  type="button"
                                  disabled={!remote.online || busyKey !== null}
                                  onClick={() =>
                                    void fireCloudCommand(
                                      remote,
                                      m.label,
                                      [{ code: 'M', value: m.value }],
                                      { power: true, mode: m.value }
                                    )
                                  }
                                  className={`rounded-xl py-2 px-1 flex flex-col items-center gap-1 text-[11px] font-semibold cursor-pointer transition-colors disabled:opacity-45 ${
                                    active
                                      ? 'glass-capsule text-[var(--txt-1)]'
                                      : 'glass-pill text-[var(--txt-2)] hover:text-[var(--txt-1)]'
                                  }`}
                                >
                                  <Icon className="w-3.5 h-3.5" />
                                  <span>{m.label}</span>
                                </motion.button>
                              );
                            })}
                          </div>
                        </div>

                        {/* Fan Speed Pills */}
                        <div className="space-y-1.5">
                          <div className="text-[10.5px] uppercase tracking-wider text-[var(--txt-3)] font-semibold flex items-center gap-1">
                            <Fan className="w-3 h-3" />
                            <span>Fan Speed</span>
                          </div>
                          <div className="grid grid-cols-4 gap-1.5">
                            {AC_FANS.map((f) => {
                              const active = fan === f.value;
                              return (
                                <motion.button
                                  key={f.value}
                                  whileTap={{ scale: 0.95 }}
                                  type="button"
                                  disabled={!remote.online || busyKey !== null}
                                  onClick={() =>
                                    void fireCloudCommand(
                                      remote,
                                      `Fan ${f.label}`,
                                      [{ code: 'F', value: f.value }],
                                      { power: true, fan: f.value }
                                    )
                                  }
                                  className={`rounded-xl py-2 text-[12px] font-semibold cursor-pointer transition-colors disabled:opacity-45 ${
                                    active
                                      ? 'glass-capsule text-[var(--txt-1)]'
                                      : 'glass-pill text-[var(--txt-2)] hover:text-[var(--txt-1)]'
                                  }`}
                                >
                                  {f.label}
                                </motion.button>
                              );
                            })}
                          </div>
                        </div>
                      </div>
                    ) : (
                      /* AUDIO / AMPLIFIER / GENERIC SMART LIFE CONTROLS */
                      <div className="space-y-3">
                        <div className="flex items-center gap-2">
                          {remote.functions.includes('PowerOn') && (
                            <motion.button
                              whileTap={{ scale: 0.95 }}
                              type="button"
                              disabled={!remote.online || busyKey !== null}
                              onClick={() =>
                                void fireCloudCommand(remote, 'Power On', [{ code: 'PowerOn', value: 'PowerOn' }])
                              }
                              className="glass-pill rounded-full px-4 h-9 text-[12.5px] font-semibold text-[var(--txt-1)] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
                            >
                              <Power className="w-3.5 h-3.5 text-[var(--battery)]" />
                              <span>On</span>
                            </motion.button>
                          )}
                          {remote.functions.includes('PowerOff') && (
                            <motion.button
                              whileTap={{ scale: 0.95 }}
                              type="button"
                              disabled={!remote.online || busyKey !== null}
                              onClick={() =>
                                void fireCloudCommand(remote, 'Power Off', [{ code: 'PowerOff', value: 'PowerOff' }])
                              }
                              className="glass-pill rounded-full px-4 h-9 text-[12.5px] font-semibold text-[var(--txt-2)] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
                            >
                              <Power className="w-3.5 h-3.5 text-[var(--danger)]" />
                              <span>Off</span>
                            </motion.button>
                          )}
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                          {remote.functions
                            .filter((fn) => fn !== 'PowerOn' && fn !== 'PowerOff')
                            .map((fn) => {
                              const icon =
                                fn === 'Volume+' ? (
                                  <Volume2 className="w-4 h-4" />
                                ) : fn === 'Volume-' ? (
                                  <Volume1 className="w-4 h-4" />
                                ) : fn === 'Play' ? (
                                  <Play className="w-4 h-4" />
                                ) : fn === 'Pause' ? (
                                  <Pause className="w-4 h-4" />
                                ) : fn === 'Next' ? (
                                  <SkipForward className="w-4 h-4" />
                                ) : fn === 'Previous' ? (
                                  <SkipBack className="w-4 h-4" />
                                ) : (
                                  <Send className="w-3.5 h-3.5" />
                                );
                              return (
                                <motion.button
                                  key={fn}
                                  whileTap={{ scale: 0.95 }}
                                  type="button"
                                  disabled={!remote.online || busyKey !== null}
                                  onClick={() =>
                                    void fireCloudCommand(remote, fn, [{ code: fn, value: fn }])
                                  }
                                  className="glass-pill rounded-xl py-2.5 px-3 text-[12px] font-semibold text-[var(--txt-1)] inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-45"
                                >
                                  {icon}
                                  <span>{fn}</span>
                                </motion.button>
                              );
                            })}
                        </div>
                      </div>
                    )}

                    {/* Command Latency + Live Inverter Confirmation Footer */}
                    {fb && (
                      <div className="pt-2 border-t border-[var(--glass-border)] flex items-center justify-between gap-2 text-[11.5px] mono flex-wrap">
                        <span className="text-[var(--txt-2)]">
                          Sent <strong className="text-[var(--txt-1)]">{fb.actionLabel}</strong>
                          {fb.rttMs !== undefined ? ` · ${fb.rttMs} ms` : ''}
                        </span>
                        {fb.confirmedDeltaW !== undefined && (
                          <span className="inline-flex items-center gap-1 text-[var(--battery)] font-semibold">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Inverter confirmed {fmtKwDelta(fb.confirmedDeltaW)}</span>
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}

              {/* Direct Local LAN Remotes (~20 ms offline-proof) */}
              {visibleLocalRemotes.map((remote) => {
                const hub = hubById.get(remote.hub_id);
                const fb = lastFeedback[remote.id];
                return (
                  <div key={remote.id} className="glass-card rounded-2xl p-4 sm:p-5 space-y-4">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <Tv className="w-4 h-4 text-[var(--solar)]" />
                          <h2 className="font-display text-[16px] font-semibold tracking-tight text-[var(--txt-1)]">
                            {remote.name}
                          </h2>
                          <span className="text-[11px] px-2 py-0.5 rounded-full bg-white/5 border border-[var(--glass-border)] text-[var(--txt-3)]">
                            {remote.room}
                          </span>
                        </div>
                        <div className="text-[11px] text-[var(--txt-3)] mt-0.5 mono">
                          Direct Local LAN · {hub ? `${hub.name} (${hub.ip || 'no IP'})` : remote.hub_id}
                        </div>
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            setLearnRemoteId(remote.id);
                            if (hub) setLearnHubId(hub.id);
                            onSelectTab('learn');
                          }}
                          className="glass-pill rounded-full px-2.5 h-7 text-[11px] font-semibold text-[var(--txt-2)] hover:text-[var(--txt-1)] inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Plus className="w-3 h-3" />
                          <span>Button</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteLocalRemote(remote.id)}
                          className="glass-pill w-7 h-7 rounded-full grid place-items-center text-[var(--txt-3)] hover:text-[var(--danger)] cursor-pointer"
                          title="Delete remote"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {remote.buttons.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-[var(--glass-border)] p-4 text-center text-[12px] text-[var(--txt-3)]">
                        No buttons captured yet. Click <strong>+ Button</strong> to learn from your physical remote.
                      </div>
                    ) : (
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                        {remote.buttons.map((b) => (
                          <div key={b.id} className="relative group">
                            <motion.button
                              whileTap={{ scale: 0.95 }}
                              type="button"
                              disabled={busyKey !== null}
                              onClick={() => void fireLocalButton(remote, b.id, b.label)}
                              className="w-full glass-pill rounded-xl py-2.5 px-3 text-[12.5px] font-semibold text-[var(--txt-1)] hover:border-[var(--solar)]/40 cursor-pointer disabled:opacity-45 truncate"
                            >
                              {b.label}
                            </motion.button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteLocalButton(b.id)}
                              aria-label={`Remove ${b.label}`}
                              className="opacity-0 group-hover:opacity-100 transition-opacity absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-[var(--surface-0)] border border-[var(--glass-border)] grid place-items-center text-[var(--txt-3)] hover:text-[var(--danger)] cursor-pointer"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}

                    {fb && (
                      <div className="pt-2 border-t border-[var(--glass-border)] flex items-center justify-between gap-2 text-[11.5px] mono">
                        <span className="text-[var(--txt-2)]">
                          Blasted <strong className="text-[var(--txt-1)]">{fb.actionLabel}</strong>
                          {fb.rttMs !== undefined ? ` · ${fb.rttMs} ms LAN` : ''}
                        </span>
                        {fb.confirmedDeltaW !== undefined && (
                          <span className="inline-flex items-center gap-1 text-[var(--battery)] font-semibold">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>{fmtKwDelta(fb.confirmedDeltaW)}</span>
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {/* ═══════════════════ TAB 2: LEARN STUDIO (LOCAL LAN) ═══════════════════ */}
      {tab === 'learn' && data && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Step 1: Create or Pick a Local Remote */}
          <div className="glass-card rounded-2xl p-5 space-y-4" data-no-page-swipe="true">
            <div>
              <h2 className="font-display text-[15px] font-semibold text-[var(--txt-1)]">
                1. Choose Hub & Local Remote
              </h2>
              <p className="text-[12px] text-[var(--txt-3)] mt-0.5">
                Buttons learned here fire directly over LAN (~20 ms) with zero cloud dependency.
              </p>
            </div>

            <div className="space-y-3">
              <div>
                <label className="text-[11px] uppercase tracking-wider text-[var(--txt-3)] font-semibold block mb-1">
                  IR Blaster Hub
                </label>
                <select
                  value={learnHubId}
                  onChange={(e) => setLearnHubId(e.target.value)}
                  className="w-full glass-pill rounded-xl px-3 py-2 text-[13px] text-[var(--txt-1)] bg-transparent outline-none"
                >
                  {data.hubs.length === 0 && <option value="">No IR hubs found — link in Hubs tab</option>}
                  {data.hubs.map((h) => (
                    <option key={h.id} value={h.id} className="bg-[#14171c]">
                      {h.name} {h.ip ? `(${h.ip})` : '(set IP in Hubs tab)'} {h.online ? '· Online' : '· Offline'}
                    </option>
                  ))}
                </select>
              </div>

              {data.local_remotes.length > 0 && (
                <div>
                  <label className="text-[11px] uppercase tracking-wider text-[var(--txt-3)] font-semibold block mb-1">
                    Target Local Remote
                  </label>
                  <select
                    value={learnRemoteId}
                    onChange={(e) => setLearnRemoteId(e.target.value)}
                    className="w-full glass-pill rounded-xl px-3 py-2 text-[13px] text-[var(--txt-1)] bg-transparent outline-none"
                  >
                    {data.local_remotes.map((r) => (
                      <option key={r.id} value={r.id} className="bg-[#14171c]">
                        {r.name} · {r.room} ({r.buttons.length} buttons)
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="pt-3 border-t border-[var(--glass-border)] space-y-2.5">
                <div className="text-[11px] uppercase tracking-wider text-[var(--txt-3)] font-semibold">
                  Or Create a New Local Remote
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <input
                    value={newRemoteName}
                    onChange={(e) => setNewRemoteName(e.target.value)}
                    placeholder="e.g. Lounge TV"
                    className="sm:col-span-2 glass-pill rounded-xl px-3 py-2 text-[13px] text-[var(--txt-1)] outline-none"
                  />
                  <input
                    value={newRemoteRoom}
                    onChange={(e) => setNewRemoteRoom(e.target.value)}
                    placeholder="Room"
                    className="glass-pill rounded-xl px-3 py-2 text-[13px] text-[var(--txt-1)] outline-none"
                  />
                </div>
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-1.5">
                    {(['tv', 'ac', 'fan', 'audio', 'custom'] as const).map((c) => (
                      <button
                        key={c}
                        type="button"
                        onClick={() => setNewRemoteCat(c)}
                        className={`px-2.5 py-1 rounded-full text-[11px] font-semibold uppercase cursor-pointer ${
                          newRemoteCat === c ? 'glass-capsule text-[var(--txt-1)]' : 'glass-pill text-[var(--txt-3)]'
                        }`}
                      >
                        {c}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    disabled={creatingRemote || !learnHubId}
                    onClick={() => void handleCreateLocalRemote()}
                    className="glass-capsule rounded-full px-4 py-1.5 text-[12px] font-semibold text-[var(--txt-1)] inline-flex items-center gap-1 cursor-pointer disabled:opacity-45"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Create</span>
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Step 2: Capture Physical Remote Button */}
          <div className="glass-card rounded-2xl p-5 space-y-4" data-no-page-swipe="true">
            <div>
              <h2 className="font-display text-[15px] font-semibold text-[var(--txt-1)]">
                2. Capture & Test IR Signal
              </h2>
              <p className="text-[12px] text-[var(--txt-3)] mt-0.5">
                Tap Listen, point your physical remote directly at the IR puck, and press the button once.
              </p>
            </div>

            <div className="space-y-2">
              <label className="text-[11px] uppercase tracking-wider text-[var(--txt-3)] font-semibold block">
                Button Name
              </label>
              <input
                value={learnBtnLabel}
                onChange={(e) => setLearnBtnLabel(e.target.value)}
                placeholder="e.g. Power, Vol +, HDMI 1"
                className="w-full glass-pill rounded-xl px-3 py-2 text-[13px] text-[var(--txt-1)] outline-none"
              />
              <div className="flex flex-wrap gap-1.5 pt-1">
                {QUICK_BUTTON_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setLearnBtnLabel(preset)}
                    className={`rounded-full px-2.5 py-1 text-[11px] font-medium cursor-pointer ${
                      learnBtnLabel === preset
                        ? 'glass-capsule text-[var(--txt-1)]'
                        : 'glass-pill text-[var(--txt-3)] hover:text-[var(--txt-1)]'
                    }`}
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>

            <div className="pt-1 flex flex-wrap items-center gap-2">
              <motion.button
                whileTap={{ scale: 0.96 }}
                type="button"
                disabled={listening || !learnHubId}
                onClick={() => void handleLearnSignal()}
                className="glass-capsule rounded-full px-5 h-10 text-[13px] font-semibold text-[var(--txt-1)] inline-flex items-center gap-2 cursor-pointer disabled:opacity-50"
              >
                <Radio className={`w-4 h-4 text-[var(--solar)] ${listening ? 'animate-pulse' : ''}`} />
                <span>{listening ? 'Listening (15s) — Press remote now…' : 'Listen & Capture (15s)'}</span>
              </motion.button>
            </div>

            {capturedCode && (
              <div className="rounded-xl p-3.5 bg-white/[0.03] border border-[var(--battery)]/35 space-y-3">
                <div className="flex items-center justify-between gap-2 text-[12px]">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--battery)]">
                    <CheckCircle2 className="w-4 h-4" />
                    <span>Signal captured ({capturedPulses} pulses)</span>
                  </span>
                  <span className="mono text-[10.5px] text-[var(--txt-3)]">{capturedCode.length} B</span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={busyKey !== null}
                    onClick={() => void handleTestCaptured()}
                    className="glass-pill rounded-full px-3.5 h-9 text-[12px] font-semibold text-[var(--txt-1)] inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5 text-[var(--solar)]" />
                    <span>Test Blast (Local LAN)</span>
                  </button>
                  <button
                    type="button"
                    disabled={busyKey !== null || !learnRemoteId}
                    onClick={() => void handleSaveCapturedButton()}
                    className="rounded-full px-4 h-9 text-[12px] font-semibold bg-[var(--battery)]/20 border border-[var(--battery)]/45 text-[var(--battery)] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>Save "{learnBtnLabel || 'Button'}"</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ═══════════════════ TAB 3: HUBS & SMART LIFE LINK ═══════════════════ */}
      {tab === 'hubs' && data && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Physical IR Hubs */}
          <div className="glass-card rounded-2xl p-5 space-y-4" data-no-page-swipe="true">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="font-display text-[15px] font-semibold text-[var(--txt-1)] flex items-center gap-2">
                  <Router className="w-4 h-4 text-[var(--solar)]" />
                  <span>Physical IR Blasters (Local LAN)</span>
                </h2>
                <p className="text-[12px] text-[var(--txt-3)] mt-0.5">
                  Tuya local keys are stored securely on your backend host and never exposed to the browser.
                </p>
              </div>
            </div>

            {data.hubs.length === 0 ? (
              <div className="text-[12.5px] text-[var(--txt-3)] py-4">
                No IR blasters synced yet. Link Smart Life on the right to discover your hubs & local keys automatically.
              </div>
            ) : (
              <div className="space-y-3">
                {data.hubs.map((hub) => (
                  <div
                    key={hub.id}
                    className="rounded-xl p-3.5 border border-[var(--glass-border)] bg-white/[0.02] space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span
                          className={`w-2 h-2 rounded-full ${
                            hub.online ? 'bg-[var(--battery)]' : 'bg-[var(--txt-3)] opacity-50'
                          }`}
                        />
                        <span className="font-semibold text-[14px] text-[var(--txt-1)]">{hub.name}</span>
                        <span className="mono text-[10.5px] text-[var(--txt-3)]">
                          v{hub.version.toFixed(1)} · DP201
                        </span>
                      </div>
                      <span className="text-[11px] text-[var(--txt-3)]">
                        {hub.has_local_key ? 'Local key ready' : 'Missing key'}
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      <input
                        value={hubIpDrafts[hub.id] ?? hub.ip}
                        onChange={(e) =>
                          setHubIpDrafts((prev) => ({ ...prev, [hub.id]: e.target.value }))
                        }
                        placeholder="LAN IP (e.g. 192.168.18.100)"
                        className="flex-1 glass-pill rounded-xl px-3 py-1.5 text-[12.5px] mono text-[var(--txt-1)] outline-none"
                      />
                      <button
                        type="button"
                        disabled={busyKey === `hub:${hub.id}`}
                        onClick={() => void handleTestHub(hub)}
                        className="glass-capsule rounded-xl px-3.5 py-1.5 text-[12px] font-semibold text-[var(--txt-1)] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <Wifi className="w-3.5 h-3.5" />
                        <span>Ping LAN</span>
                      </button>
                    </div>

                    {hubTestResult[hub.id] && (
                      <div className="text-[11px] mono text-[var(--txt-2)]">{hubTestResult[hub.id]}</div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Smart Life Account & QR Re-Link */}
          <div className="glass-card rounded-2xl p-5 space-y-4" data-no-page-swipe="true">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="font-display text-[15px] font-semibold text-[var(--txt-1)] flex items-center gap-2">
                  <QrCode className="w-4 h-4 text-[var(--battery)]" />
                  <span>Smart Life Link</span>
                </h2>
                <p className="text-[12px] text-[var(--txt-3)] mt-0.5">
                  Auto-refreshing OAuth session via official Home Assistant Device Sharing SDK (no expiring developer trial).
                </p>
              </div>
              <span
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                  data.linked
                    ? 'bg-[var(--battery)]/15 text-[var(--battery)]'
                    : 'bg-white/5 text-[var(--txt-3)]'
                }`}
              >
                {data.linked ? 'Linked' : 'Not Linked'}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-[11.5px] mono text-[var(--txt-3)]">
              <span>Drivers:</span>
              <span className={data.drivers.tuya_sharing ? 'text-[var(--battery)]' : 'text-[var(--danger)]'}>
                tuya_sharing {data.drivers.tuya_sharing ? '✓' : '✗'}
              </span>
              <span>·</span>
              <span className={data.drivers.tinytuya ? 'text-[var(--battery)]' : 'text-[var(--danger)]'}>
                tinytuya {data.drivers.tinytuya ? '✓' : '✗'}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {data.linked && (
                <button
                  type="button"
                  disabled={syncing}
                  onClick={() => void handleSyncSmartLife()}
                  className="glass-capsule rounded-full px-4 h-9 text-[12.5px] font-semibold text-[var(--txt-1)] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
                  <span>Sync Remotes Now</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setQrOpen((v) => !v)}
                className="glass-pill rounded-full px-4 h-9 text-[12.5px] font-semibold text-[var(--txt-2)] hover:text-[var(--txt-1)] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <QrCode className="w-3.5 h-3.5" />
                <span>{data.linked ? 'Re-Link via QR' : 'Link via Smart Life QR'}</span>
              </button>
            </div>

            {qrOpen && (
              <div className="rounded-xl p-4 border border-[var(--glass-border)] bg-white/[0.02] space-y-3">
                <div className="text-[12px] text-[var(--txt-2)]">
                  Find your User Code in Smart Life → <strong>Me → Settings → Account & Security → User Code</strong>.
                </div>
                <div className="flex items-center gap-2">
                  <input
                    value={qrUserCode}
                    onChange={(e) => setQrUserCode(e.target.value)}
                    placeholder="Smart Life User Code (e.g. az168...)"
                    className="flex-1 glass-pill rounded-xl px-3 py-2 text-[12.5px] mono text-[var(--txt-1)] outline-none"
                  />
                  <button
                    type="button"
                    disabled={qrBusy}
                    onClick={() => void handleStartQr()}
                    className="glass-capsule rounded-xl px-3.5 py-2 text-[12px] font-semibold text-[var(--txt-1)] cursor-pointer disabled:opacity-50"
                  >
                    Generate QR
                  </button>
                </div>

                {qrDataUrl && (
                  <div className="flex flex-col items-center gap-3 pt-2">
                    <div className="p-2.5 bg-white rounded-2xl shadow-lg">
                      <img src={qrDataUrl} alt="Smart Life QR Code" className="w-48 h-48 block" />
                    </div>
                    <p className="text-[11.5px] text-[var(--txt-3)] text-center">
                      Open Smart Life → Home → <strong>+</strong> (top-right) → <strong>Scan</strong>, tap Confirm Login, then click below:
                    </p>
                    <button
                      type="button"
                      disabled={qrBusy}
                      onClick={() => void handleCompleteQr()}
                      className="rounded-full px-5 h-9 text-[12.5px] font-semibold bg-[var(--battery)]/20 border border-[var(--battery)]/45 text-[var(--battery)] cursor-pointer disabled:opacity-50"
                    >
                      {qrBusy ? 'Verifying…' : 'I Scanned & Confirmed'}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
