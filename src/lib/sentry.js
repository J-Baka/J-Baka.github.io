/* The Sentry SDK and its settings. Loaded on demand by monitoring.js, so its ~60 KB (gzip)
   downloads in parallel with the page instead of delaying the first render. */

import * as Sentry from '@sentry/browser';

const DSN =
  import.meta.env.VITE_SENTRY_DSN ||
  'https://fc2227b20bb6855897946b13fbec3ca9@o4512601619562496.ingest.us.sentry.io/4512685926514689';

export function init() {
  Sentry.init({
    dsn: DSN,
    // Only the real site counts as production; local builds and previews are kept apart.
    environment: location.hostname === 'j-baka.github.io' ? 'production' : import.meta.env.PROD ? 'preview' : 'development',
    // The commit being served, set at build time by vite.config.js (GITHUB_SHA in CI).
    release: __APP_RELEASE__ || undefined,
    integrations: [Sentry.browserTracingIntegration()],
    // A personal site gets little traffic, so keep every trace.
    tracesSampleRate: 1.0,
    // Trace headers only go to this site's own origin (the default), never to the Fly.io API
    // or Supabase, so their CORS settings don't have to allow extra headers.
    // Logs (Sentry.logger) are on by default in SDK v11.
    // Don't collect visitors' IP addresses or other user details.
    dataCollection: { userInfo: false },
    // Noise from browser extensions and injected scripts, not from this site's code.
    denyUrls: [/^chrome-extension:\/\//, /^moz-extension:\/\//, /^safari-(web-)?extension:\/\//],
    ignoreErrors: ['ResizeObserver loop completed with undelivered notifications', 'ResizeObserver loop limit exceeded'],
  });
}

export const captureException = (err, hint) => Sentry.captureException(err, hint);
export const warn = (message, attributes) => Sentry.logger.warn(message, attributes);
