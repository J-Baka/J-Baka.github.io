import { defineConfig } from 'vite';
import { sentryVitePlugin } from '@sentry/bundler-plugins/vite';

// Sentry release: the commit GitHub Actions is building (empty for local builds).
const release = process.env.GITHUB_SHA ? `jbaka-portfolio@${process.env.GITHUB_SHA.slice(0, 7)}` : '';

// User site (J-Baka.github.io) is served from the domain root, so base is '/'.
export default defineConfig({
  base: '/',
  define: {
    __APP_RELEASE__: JSON.stringify(release),
  },
  build: {
    outDir: 'dist',
    target: 'es2020',
    // build.sourcemap is left unset on purpose: when it can upload, the Sentry plugin turns on
    // hidden source maps, uploads them, then deletes them from dist so they're never published.
  },
  plugins: [
    // Must stay last. Uploads source maps so Sentry shows the original code in stack traces.
    // Only active when SENTRY_AUTH_TOKEN is set (the GitHub Actions deploy); local builds skip it.
    sentryVitePlugin({
      org: 'matthew-hernandez',
      project: 'jbaka-portfolio',
      authToken: process.env.SENTRY_AUTH_TOKEN,
      disable: !process.env.SENTRY_AUTH_TOKEN,
      release: release ? { name: release } : undefined,
      telemetry: false,
    }),
  ],
});
