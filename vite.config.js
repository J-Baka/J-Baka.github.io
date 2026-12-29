import { defineConfig } from 'vite';

// User site (J-Baka.github.io) is served from the domain root, so base is '/'.
export default defineConfig({
  base: '/',
  // Sentry release: the commit GitHub Actions is building (empty for local builds).
  define: {
    __APP_RELEASE__: JSON.stringify(process.env.GITHUB_SHA ? `jbaka-portfolio@${process.env.GITHUB_SHA.slice(0, 7)}` : ''),
  },
  build: {
    outDir: 'dist',
    target: 'es2020',
  },
});
