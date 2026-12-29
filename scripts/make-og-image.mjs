// Renders scripts/og-image.html to public/og-image.png (1200x630), the share preview.
// Usage: npm run og-image
import { chromium } from '@playwright/test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
await page.goto(pathToFileURL(here('./og-image.html')).href, { waitUntil: 'networkidle' });
await page.evaluate(() => document.fonts.ready);
await page.screenshot({ path: here('../public/og-image.png') });
await browser.close();
console.log('Wrote public/og-image.png');
