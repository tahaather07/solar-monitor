export const DEFAULT_API_URL =
  (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/+$/, '') || '';

export const DEFAULT_BATTERY_KWH = 10.0;
export const DEFAULT_ARRAY_KWP = 5.0;

export const STORAGE_KEYS = {
  apiUrl: 'solar_api_url',
  apiToken: 'solar_api_token',
  theme: 'solar_theme',
  prefs: 'solar_prefs_v1',
  cache: 'solar_cache_v1',
} as const;

export function isLocalOrigin(): boolean {
  const h = window.location.hostname;
  return (
    h === 'localhost' ||
    h === '127.0.0.1' ||
    h.startsWith('192.168.') ||
    h.startsWith('10.') ||
    h.endsWith('.ts.net')
  );
}
