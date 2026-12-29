/* =============================================================
   Front-end monitoring with Sentry (project: jbaka-portfolio).

   - Errors: uncaught exceptions and unhandled promise rejections,
     grouped into issues with stack traces.
   - Tracing: page loads and navigation timing (Web Vitals).
   - Logs: the demos log the problems they recover from (a service
     that didn't answer, a request refused), which never throw and
     so would otherwise go unseen. See demoProblem() below.

   Session Replay is left out on purpose: it records visitors'
   screens and adds a lot of download weight.

   The SDK itself (./sentry.js) is loaded with a dynamic import so it
   doesn't delay the first render. Until it arrives, this file keeps
   any uncaught error and hands it over once Sentry is running, so
   errors during page start-up are still reported.

   Sends only from production builds (the live site), unless
   VITE_SENTRY_DEV=true is set for local testing. The DSN is public
   by design: it only lets a browser send events to this project.
   ============================================================= */

const enabled = import.meta.env.PROD || import.meta.env.VITE_SENTRY_DEV === 'true';

let sentry = null; // Promise of the ./sentry.js module once loading starts

if (enabled) {
  const early = [];
  const onError = (e) => early.push(e.error ?? new Error(e.message));
  const onRejection = (e) => early.push(e.reason);
  addEventListener('error', onError);
  addEventListener('unhandledrejection', onRejection);

  sentry = import('./sentry.js')
    .then((m) => {
      m.init(); // installs Sentry's own global handlers from here on
      removeEventListener('error', onError);
      removeEventListener('unhandledrejection', onRejection);
      for (const err of early) m.captureException(err, { mechanism: { handled: false, type: 'early-onerror' } });
      return m;
    })
    .catch(() => null); // e.g. blocked by an ad blocker: the site works the same without it
}

/**
 * Record a problem a demo recovered from (it showed the visitor a message instead of breaking).
 * demo: 'docgen' | 'property-map' | 'storefront'; action: what it was doing.
 */
export function demoProblem(demo, action, err) {
  sentry?.then((m) =>
    m?.warn(`${demo}: ${action} failed`, {
      demo,
      action,
      message: String(err?.message ?? err).slice(0, 300),
      online: navigator.onLine,
    })
  );
}
