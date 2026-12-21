import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/instrument-sans';
import '@fontsource-variable/space-grotesk';
import '@fontsource-variable/jetbrains-mono';
import './index.css';
import { DEFAULT_API_URL, isLocalOrigin, STORAGE_KEYS } from './config';
import App from './App';

// Pre-warm DNS + TLS to the configured backend immediately before React mounts
try {
  const stored = (localStorage.getItem(STORAGE_KEYS.apiUrl) || '').replace(/\/+$/, '');
  const base = stored || (isLocalOrigin() ? '' : DEFAULT_API_URL);
  if (base && /^https?:\/\//.test(base)) {
    const origin = new URL(base).origin;
    if (origin !== window.location.origin) {
      const pre = document.createElement('link');
      pre.rel = 'preconnect';
      pre.href = origin;
      pre.crossOrigin = 'anonymous';
      document.head.appendChild(pre);
    }
  }
} catch {
  // Ignore invalid stored URL
}

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // Service worker registration is best-effort
    });
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
