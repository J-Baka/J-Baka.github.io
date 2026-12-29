/* Shared test setup: every outside service the site talks to is replaced with a fake,
   so the tests check this site's code and never depend on (or send data to) the real
   DocGen API, Supabase, LocationIQ or Sentry. */
import { test as base, expect } from '@playwright/test';

const API = 'https://jbaka-docgen-api.fly.dev';

// Two listings near the default search point (Chicago), shaped like the real API's response.
export const NEAR_RESULT = {
  radiusMi: 10,
  windowDays: 30,
  queryMs: 4,
  available: [
    { id: '1', address: '1 Test St', metro: 'Chicago, IL', bedrooms: 2, rent: 1800, inUnitAccess: 'Yes', availableOn: '2026-12-01', available: true, lat: 41.88, lon: -87.63, distanceMi: 0.2 },
  ],
  openingSoon: [
    { id: '2', address: '2 Test St', metro: 'Chicago, IL', bedrooms: 1, rent: 1400, inUnitAccess: 'No', availableOn: '2027-01-15', available: false, lat: 41.89, lon: -87.64, distanceMi: 0.9 },
  ],
  nearest: null,
};

export const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.route('**/*.sentry.io/**', (r) => r.fulfill({ status: 200, body: '{}' }));
    await page.route(/locationiq\.com/, (r) => r.fulfill({ status: 204 }));
    await page.route(/supabase\.co/, (r) => r.abort());

    await page.route(`${API}/demo/properties/near*`, (r) => r.fulfill({ json: NEAR_RESULT }));
    await page.route(`${API}/demo/properties/in-view*`, (r) =>
      r.fulfill({ json: { ...NEAR_RESULT, truncated: false } })
    );
    await page.route(`${API}/demo/generations`, (r) =>
      r.fulfill({ status: 202, json: { id: 'job-1', status: 'succeeded', fileUrl: '/demo/generations/job-1/file', durationMs: 900 } })
    );
    await page.route(`${API}/demo/generations/job-1/file`, (r) =>
      r.fulfill({ body: Buffer.from('PK fake docx'), contentType: 'application/octet-stream' })
    );

    await use(page);
    expect(errors, 'uncaught errors on the page').toEqual([]);
  },
});

export { expect };
