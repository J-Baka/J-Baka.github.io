/* Shared test setup: every outside service the site talks to is replaced with a fake,
   so the tests check this site's code and never depend on (or send data to) the real
   DocGen API, Supabase, LocationIQ or Sentry. */
import { test as base, expect } from '@playwright/test';
import { createStoreDb, FakeSupabase } from './supabase-fake.js';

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
    // Off unless a test asks for the `supabase` fixture. page.route doesn't cover WebSockets (Realtime).
    await page.route(/supabase\.co/, (r) => r.abort());
    await page.routeWebSocket(/supabase\.co/, (ws) => ws.close());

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

  // One database per worker (it takes a moment to start). Tests share it, but every test is a
  // new guest, and row level security keeps guests apart.
  storeDb: [
    async ({}, use) => {
      const db = await createStoreDb();
      await use(db);
      await db.close();
    },
    { scope: 'worker' },
  ],

  // A working stand-in for the storefront's Supabase project, connected to `page`.
  supabase: async ({ page, storeDb }, use) => {
    const supabase = new FakeSupabase(storeDb);
    await supabase.attach(page);
    await use(supabase);
    await supabase.close();
    expect(supabase.unexpected, 'Supabase calls the fake does not support').toEqual([]);
  },
});

export { expect };
