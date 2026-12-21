export interface Sample {
  ts: number;
  ts_ms?: number;
  mode: number;
  mode_label: string;
  pv_w: number;
  pv1_w: number;
  pv1_v: number;
  pv1_a: number;
  pv2_w: number;
  pv2_v: number;
  pv2_a: number;
  pv_chg_w: number;
  pv_chg_a: number;
  bat_w: number;
  bat_v: number;
  bat_a: number;
  bat_soc: number;
  bat_est?: string;
  load_w: number;
  load_va: number;
  load_pct: number;
  out_v: number;
  out_a: number;
  out_hz: number;
  grid_w: number;
  grid_v: number;
  grid_a: number;
  grid_hz: number;
  inv_w: number;
  t_inv: number;
  t_dc: number;
  t_pv: number;
  day_kwh: number;
  fault: number;
  warning: number;
  rtt_ms: number;
}

export interface HistoryBucket {
  label: string;
  pv: number;
  load: number;
  grid: number;
  bat_chg: number;
  bat_dis: number;
  peak_pv: number;
  peak_load?: number;
  min_soc: number | null;
  max_soc: number | null;
}

export interface HistorySummary {
  pv_kwh: number;
  load_kwh: number;
  grid_kwh: number;
  bat_charge_kwh: number;
  bat_discharge_kwh: number;
  peak_pv_w: number;
  peak_load_w: number;
  avg_load_kwh: number;
  best_label: string | null;
  best_pv_kwh: number;
  self_powered_pct: number;
  grid_pct: number;
  direct_solar_pct: number;
  battery_pct: number;
  min_soc: number | null;
  max_soc: number | null;
}

export interface HistoryResponse {
  range: 'day' | 'month' | 'year' | 'total';
  title: string;
  subtitle: string;
  unit: string;
  buckets: HistoryBucket[];
  summary: HistorySummary;
}

export interface ZoomSeriesBucket {
  label: string;
  pv: number | null;
  load: number | null;
  grid: number | null;
  bat_chg: number | null;
  bat_dis: number | null;
  soc: number | null;
}

export interface ZoomSeriesResponse {
  ok: boolean;
  has_raw: boolean;
  step_s: number;
  unit: string;
  buckets: ZoomSeriesBucket[];
}

export interface SystemEvent {
  id: number;
  ts: number;
  kind: string;
  severity: 'info' | 'warning' | 'danger' | 'success';
  title: string;
  detail: string;
  duration_s?: number | null;
}

export interface LiveSnapshot {
  connected: boolean;
  state?: 'live' | 'connecting' | 'scanning' | 'reconnecting';
  last_sample_ts?: number | null;
  last_error?: string | null;
  uptime_s: number;
  poll_interval: number;
  cloud_relay?: {
    enabled: boolean;
    connected: boolean;
    host: string;
    frames_relayed: number;
    last_ts: number | null;
  };
  collector?: {
    logger_ip?: string;
    local_ip?: string;
    pn?: string;
    firmware?: string;
    hardware?: string;
    protocol_descriptor?: string;
    cloud_endpoint?: string;
    baudrate?: string;
  };
  inverter?: {
    model_code?: number;
    layout_code?: number;
    serial?: string;
    model_label?: string;
    config?: Record<string, string | number | undefined>;
  };
  sample?: Sample | null;
  recent?: Sample[];
  db?: {
    size_bytes: number;
    samples: number;
    hours: number;
    last_backup?: {
      file: string;
      size_bytes: number;
      ts: number;
      count: number;
    } | null;
  };
  today?: {
    date: string;
    summary: HistorySummary;
    hours: HistoryBucket[];
  };
  rolling_15m?: {
    bat_w: number | null;
    load_w: number | null;
    pv_w: number | null;
    count: number;
  };
  grid_outage?: {
    active: boolean;
    since: number | null;
    state?: 'down' | 'qualifying' | null;
    grid_seen_since?: number | null;
    restarts?: number;
  };
  events?: SystemEvent[];
  system?: {
    battery_kwh?: number;
    array_kwp?: number;
    inverter_label?: string;
    forecast_city?: string;
    forecast_lat?: number;
    forecast_lon?: number;
  };
  version?: {
    sha: string | null;
    full_sha?: string | null;
    branch?: string | null;
    committed_at?: string | null;
    deployed_at?: string | null;
  } | null;
}

export interface ForecastHour {
  hour: number;
  kwh: number;
  cloud: number;
  temp?: number;
}

export interface ForecastDay {
  date: string;
  est_kwh: number;
  peak_kw: number;
  cloud_pct: number;
  condition: string;
  max_temp: number | null;
  min_temp?: number | null;
  sunshine_hrs?: number | null;
  hours?: ForecastHour[];
}

export interface ForecastResponse {
  ok: boolean;
  city: string;
  lat: number;
  lon: number;
  array_kwp: number;
  remaining_today_kwh: number;
  calibrated_pr?: number;
  default_pr?: number;
  calibration_source?: 'auto' | 'default';
  calibration_days?: number;
  accuracy_pct?: number | null;
  days: ForecastDay[];
  advice: string;
  updated_at: number;
}

export interface UserPrefs {
  currency: string;
  rate: number;
  city: string;
  lat: number;
  lon: number;
  kwp: number;
  /** Time-of-Use Peak tariff settings (e.g., utility evening peak 18:00-22:00) */
  touEnabled?: boolean;
  peakRate?: number;
  peakStart?: number;
  peakEnd?: number;
  /** Optional total solar+battery investment in user currency for ROI payback tracking */
  systemCost?: number;
  /** Live event UI feedback */
  toastAlerts?: boolean;
  soundAlerts?: boolean;
}

export interface PlannerHourSlot {
  hour: number;
  baseline_w: number;
  raw_avg_w: number;
  p25_w: number;
  p75_w: number;
  sample_days: number;
}

export interface PlannerSpike {
  ts: number;
  duration_min: number;
  peak_w: number;
  baseline_w: number;
  extra_w: number;
}

export interface PlannerProfileResponse {
  ok: boolean;
  window_days: number;
  spike_max_min: number;
  days_with_data: number;
  raw_minutes_analyzed: number;
  spikes_filtered_count: number;
  avg_bias_removed_w: number;
  hourly_profile: PlannerHourSlot[];
  recent_spikes: PlannerSpike[];
  /** True when computed client-side via /api/history fallback */
  client_fallback?: boolean;
}

export interface BatteryCalibrationLeg {
  kind: 'charge' | 'discharge';
  start_ts: number;
  end_ts: number;
  duration_min: number;
  soc_start: number;
  soc_end: number;
  delta_soc: number;
  net_kwh: number;
  implied_kwh: number;
  implied_ah: number;
  r2: number;
  avg_a: number;
  avg_v: number;
  high_snr: boolean;
}

export interface BatteryHealthResponse {
  ok: boolean;
  nominal_kwh: number;
  nominal_ah: number;
  measured_kwh: number | null;
  measured_ah: number | null;
  health_pct: number | null;
  capacity_confidence: 'high' | 'moderate' | 'calibrating';
  dcir: {
    median_mohm: number | null;
    p25_mohm: number | null;
    p75_mohm: number | null;
    transitions: number;
    status: 'excellent' | 'good' | 'elevated' | 'calibrating';
  };
  efficiency: {
    system_rte: {
      rte_pct: number;
      hours: number;
      soc_start: number;
      soc_end: number;
      charge_kwh: number;
      discharge_kwh: number;
      method: string;
    } | null;
    voltage_eff_pct: number | null;
    avg_charge_v: number | null;
    avg_discharge_v: number | null;
  };
  voltage_envelope: {
    min_v: number | null;
    max_v: number | null;
    avg_charge_v: number | null;
    avg_discharge_v: number | null;
  };
  lifecycle: {
    total_charge_kwh: number;
    total_discharge_kwh: number;
    throughput_mwh?: number;
    full_equivalent_cycles: number;
    rated_cycles: number;
    remaining_pct: number;
    cycles_per_day: number;
    est_years_to_eol: number | null;
    days_tracked: number;
  };
  guardian?: {
    last_full_ts: number | null;
    days_since_top_balance: number | null;
    peak_soc_14d: number | null;
    top_balance_status: 'balanced' | 'due_soon' | 'overdue' | 'calibrating';
    top_balance_advice: string;
    low_soc_watch: {
      status: 'healthy' | 'watch' | 'alert' | 'no_low_soc_events';
      min_v_under_25: number | null;
      median_v_at_20: number | null;
      sag_v_per_kw: number | null;
      min_soc_7d: number | null;
      samples_below_25: number;
      note: string;
    };
  };
  soc_residency: Array<{ band: string; pct: number }>;
  calibration_legs: BatteryCalibrationLeg[];
  raw_samples_analyzed: number;
}

export interface MpptCurvePoint {
  label: string;
  pv1_w: number;
  pv2_w: number;
  pv1_w_panel: number;
  pv2_w_panel: number;
  pv1_v: number;
  pv2_v: number;
  pv1_a: number;
  pv2_a: number;
  shaded: 'pv1' | 'pv2' | null;
  bypass_diode: 'pv1' | 'pv2' | null;
  deficit_pct: number;
  loss_wh: number;
}

export interface MpptShadingEvent {
  string: 'pv1' | 'pv2';
  start: string;
  end: string;
  duration_min: number;
  loss_kwh: number;
  peak_deficit_pct: number;
  min_v: number;
  bypass_triggered: boolean;
}

export interface MpptDiagnosticsResponse {
  ok: boolean;
  selected_date: string;
  available_dates: string[];
  window_days: number;
  topology: {
    total_panels: number;
    pv1_panels: number;
    pv2_panels: number;
    pv1_kwp: number;
    pv2_kwp: number;
    pv1_vmp: number;
    pv2_vmp: number;
    pv1_v_per_panel: number | null;
    pv2_v_per_panel: number | null;
    unshaded_norm_ratio: number;
  };
  day_summary: {
    pv1_kwh: number;
    pv2_kwh: number;
    pv1_specific_yield: number;
    pv2_specific_yield: number;
    peak_pv1_w: number;
    peak_pv2_w: number;
    peak_pv1_w_panel: number;
    peak_pv2_w_panel: number;
    shading_loss_kwh: number;
  };
  window_summary: {
    pv1_kwh: number;
    pv2_kwh: number;
    pv1_specific_yield: number;
    pv2_specific_yield: number;
  };
  soiling?: {
    status: 'clean' | 'mild_dust' | 'wash_recommended' | 'calibrating';
    soiling_loss_pct: number | null;
    est_weekly_loss_kwh: number | null;
    benchmark_peak_w: number | null;
    benchmark_date: string | null;
    recent_peak_w: number | null;
    sunny_days_analyzed: number;
    mppt_diff_pct: number;
    mppt_balance_note: string;
    advice: string;
  };
  shading_events: MpptShadingEvent[];
  curve: MpptCurvePoint[];
}

export type EnergyMood = 'solar' | 'battery' | 'grid' | 'outage' | 'night';

export type WorkspaceId = 'solar' | 'home';

export type PageId = 'overview' | 'planner' | 'history' | 'inverter' | 'system';

export type HomeTabId = 'remotes' | 'learn' | 'hubs';

export interface HomeIrHub {
  id: string;
  name: string;
  product_id: string;
  ip: string;
  has_local_key: boolean;
  version: number;
  control_type: number;
  online: boolean;
  last_seen_ts: number;
}

export interface HomeCloudRemoteState {
  power?: boolean;
  temp?: number;
  mode?: number;
  fan?: number;
}

export interface HomeCloudRemote {
  id: string;
  name: string;
  display_name: string;
  custom_name: string;
  room: string;
  category: string;
  product_name: string;
  online: boolean;
  hidden: boolean;
  functions: string[];
  state: HomeCloudRemoteState;
  updated_ts: number;
}

export interface HomeLocalButton {
  id: string;
  remote_id: string;
  label: string;
  icon: string;
  group_name: string;
  sort_order: number;
}

export interface HomeLocalRemote {
  id: string;
  name: string;
  room: string;
  category: string;
  hub_id: string;
  icon: string;
  buttons: HomeLocalButton[];
  created_ts: number;
}

export interface HomeOverviewResponse {
  ok: boolean;
  linked: boolean;
  drivers: {
    tuya_sharing: boolean;
    tinytuya: boolean;
  };
  hubs: HomeIrHub[];
  cloud_remotes: HomeCloudRemote[];
  local_remotes: HomeLocalRemote[];
  hidden_count: number;
}
