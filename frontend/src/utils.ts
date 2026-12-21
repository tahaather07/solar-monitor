import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import type { UserPrefs } from './types';

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

export function fmtW(w: number | null | undefined): string {
  if (w === null || w === undefined || Number.isNaN(w)) return '—';
  const abs = Math.abs(w);
  const sign = w < 0 ? '−' : '';
  return abs >= 1000 ? `${sign}${(abs / 1000).toFixed(2)} kW` : `${sign}${Math.round(abs)} W`;
}

export function fmtSignedW(w: number | null | undefined): string {
  if (w === null || w === undefined || Number.isNaN(w)) return '—';
  return (w > 15 ? '+' : '') + fmtW(w);
}

export function fmtKwh(v: number | null | undefined): string {
  if (v === null || v === undefined || Number.isNaN(v)) return '—';
  if (v >= 1000) return `${(v / 1000).toFixed(2)} MWh`;
  return `${v.toFixed(v >= 100 ? 1 : 2)} kWh`;
}

export function fmtMoney(kwh: number | null | undefined, prefs: UserPrefs): string {
  if (kwh === null || kwh === undefined || Number.isNaN(kwh)) return '—';
  const val = kwh * (prefs.rate || 0);
  const formatted =
    Math.abs(val) >= 100
      ? Math.round(val).toLocaleString()
      : val.toLocaleString(undefined, { maximumFractionDigits: 2 });
  return `${prefs.currency || 'USD'} ${formatted}`;
}

export function fmtCurrencyAmount(amount: number | null | undefined, prefs: UserPrefs): string {
  if (amount === null || amount === undefined || Number.isNaN(amount)) return '—';
  const formatted =
    Math.abs(amount) >= 100
      ? Math.round(amount).toLocaleString()
      : amount.toLocaleString(undefined, { maximumFractionDigits: 2 });
  return `${prefs.currency || 'USD'} ${formatted}`;
}

export function isPeakHour(hour: number, prefs: UserPrefs): boolean {
  if (!prefs.touEnabled) return false;
  const start = prefs.peakStart ?? 18;
  const end = prefs.peakEnd ?? 22;
  if (start <= end) return hour >= start && hour < end;
  return hour >= start || hour < end;
}

export function getEffectiveRate(hour: number, prefs: UserPrefs): number {
  if (isPeakHour(hour, prefs)) {
    return prefs.peakRate ?? Number(((prefs.rate || 0.15) * 1.25).toFixed(2));
  }
  return prefs.rate || 0;
}

/** Grid emission factor (~0.45 kg CO2 / kWh global average grid mix) */
export function calcCo2Kg(kwh: number): number {
  return Math.max(0, kwh * 0.45);
}

/** Equivalent mature trees absorbing CO2 over a year (~21 kg CO2/tree/yr) */
export function calcTrees(kwh: number): number {
  return calcCo2Kg(kwh) / 21;
}

export function fmtDur(hours: number): string {
  if (!Number.isFinite(hours) || hours <= 0) return '0m';
  if (hours >= 96) return '>4 days';
  const h = Math.floor(hours);
  const m = Math.round((hours - h) * 60);
  if (h === 0) return `${m}m`;
  if (m === 60) return `${h + 1}h 00m`;
  return `${h}h ${String(m).padStart(2, '0')}m`;
}

export function fmtEtaClock(hoursFromNow: number, prefix = 'until'): string {
  if (!Number.isFinite(hoursFromNow) || hoursFromNow <= 0 || hoursFromNow >= 96) return '';
  const eta = new Date(Date.now() + hoursFromNow * 3600 * 1000);
  const now = new Date();
  const isTmrw = eta.getDate() !== now.getDate();
  const t = eta.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return isTmrw ? `${prefix} ${t} tmrw` : `${prefix} ${t}`;
}

export function fmtBytes(b: number | null | undefined): string {
  if (!b) return '0 KB';
  return b >= 1048576 ? `${(b / 1048576).toFixed(2)} MB` : `${(b / 1024).toFixed(1)} KB`;
}

export function fmtUptime(s: number | null | undefined): string {
  if (s === null || s === undefined) return '—';
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m ${s % 60}s`;
}

export function fmtAge(sec: number): string {
  if (sec < 60) return `${sec}s ago`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m}m ${sec % 60}s ago`;
  return `${Math.floor(m / 60)}h ${m % 60}m ago`;
}

export function fmtIsoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export interface SunMetrics {
  sunriseHour: number;
  sunsetHour: number;
  solarNoonHour: number;
  nowHour: number;
  /** 0 at sunrise, 0.5 at solar noon, 1 at sunset; clamped [0,1] */
  progress: number;
  isDaylight: boolean;
  daylightTotalHrs: number;
  daylightLeftHrs: number;
  hrsUntilSunrise: number;
  sunriseLabel: string;
  sunsetLabel: string;
  noonLabel: string;
  elevationDeg: number;
}

function fmtFracHour(h: number): string {
  const norm = ((h % 24) + 24) % 24;
  const hh = Math.floor(norm);
  const mm = Math.round((norm - hh) * 60);
  const carryH = mm === 60 ? (hh + 1) % 24 : hh;
  const finalM = mm === 60 ? 0 : mm;
  const ampm = carryH >= 12 ? 'PM' : 'AM';
  const h12 = carryH % 12 || 12;
  return `${h12}:${String(finalM).padStart(2, '0')} ${ampm}`;
}

/** Accurate solar sunrise/sunset/elevation calculator (NOAA simplified equations, zero deps). */
export function calcSunMetrics(lat: number, lon: number, now: Date = new Date()): SunMetrics {
  const startOfYear = new Date(now.getFullYear(), 0, 0);
  const dayOfYear = Math.floor((now.getTime() - startOfYear.getTime()) / 86400000);
  const rad = Math.PI / 180;

  // Solar declination
  const decl = 23.44 * Math.sin(((2 * Math.PI) / 365) * (dayOfYear - 81));
  const latR = lat * rad;
  const declR = decl * rad;

  // Equation of time (minutes)
  const b = ((2 * Math.PI) / 365) * (dayOfYear - 81);
  const eotMin = 9.87 * Math.sin(2 * b) - 7.53 * Math.cos(b) - 1.5 * Math.sin(b);

  // Timezone offset in hours (e.g. UTC+0, UTC+5)
  const tzOffsetHrs = -now.getTimezoneOffset() / 60;
  const lstm = 15 * tzOffsetHrs;
  const tcMin = 4 * (lon - lstm) + eotMin;
  const solarNoonHour = 12 - tcMin / 60;

  // Sunrise/sunset hour angle (with -0.833° atmospheric refraction)
  const cosH = Math.max(
    -1,
    Math.min(1, (Math.sin(-0.833 * rad) - Math.sin(latR) * Math.sin(declR)) / (Math.cos(latR) * Math.cos(declR)))
  );
  const halfDayHrs = (Math.acos(cosH) / rad) / 15;
  const sunriseHour = solarNoonHour - halfDayHrs;
  const sunsetHour = solarNoonHour + halfDayHrs;

  const nowHour = now.getHours() + now.getMinutes() / 60 + now.getSeconds() / 3600;
  const daylightTotalHrs = Math.max(0.1, sunsetHour - sunriseHour);
  const isDaylight = nowHour >= sunriseHour && nowHour <= sunsetHour;
  const progress = Math.max(0, Math.min(1, (nowHour - sunriseHour) / daylightTotalHrs));
  const daylightLeftHrs = isDaylight ? Math.max(0, sunsetHour - nowHour) : 0;
  const hrsUntilSunrise = nowHour < sunriseHour ? sunriseHour - nowHour : 24 - nowHour + sunriseHour;

  // Instantaneous solar elevation angle
  const hourAngleDeg = (nowHour - solarNoonHour) * 15;
  const sinElev =
    Math.sin(latR) * Math.sin(declR) +
    Math.cos(latR) * Math.cos(declR) * Math.cos(hourAngleDeg * rad);
  const elevationDeg = Math.asin(Math.max(-1, Math.min(1, sinElev))) / rad;

  return {
    sunriseHour,
    sunsetHour,
    solarNoonHour,
    nowHour,
    progress,
    isDaylight,
    daylightTotalHrs,
    daylightLeftHrs,
    hrsUntilSunrise,
    sunriseLabel: fmtFracHour(sunriseHour),
    sunsetLabel: fmtFracHour(sunsetHour),
    noonLabel: fmtFracHour(solarNoonHour),
    elevationDeg,
  };
}
