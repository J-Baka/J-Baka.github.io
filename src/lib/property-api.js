/* =============================================================
   Client for the property search endpoints on the same Fly.io
   service as DocGen. Listings live in Postgres (Supabase) with
   PostGIS; the radius and map-area searches run in the database
   against a GiST spatial index.
   ============================================================= */

import { DOCGEN_API } from './docgen-api.js';

const TIMEOUT_MS = 30_000; // covers a cold start of the Fly machine

async function getJson(path, params, signal) {
  const url = new URL(`${DOCGEN_API}${path}`);
  url.search = new URLSearchParams(params);
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  let res;
  try {
    res = await fetch(url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  } catch (err) {
    if (err.name === 'AbortError' && signal?.aborted) throw err;
    throw new Error('The property search service did not respond. Try again in a moment.');
  }
  if (res.status === 429) throw new Error('Too many searches in a short time. Give it a few seconds and try again.');
  let body = null;
  try {
    body = await res.json();
  } catch {
    /* fall through */
  }
  if (!res.ok) throw new Error(body?.error || body?.message || `Property search returned HTTP ${res.status}.`);
  return body;
}

/** Listings within radiusMi of origin, nearest first: { available, openingSoon, nearest, queryMs } */
export function searchNear({ lat, lon }, radiusMi, { windowDays = 30, signal } = {}) {
  return getJson('/demo/properties/near', { lat, lon, radiusMi, windowDays }, signal);
}

/** Listings inside a map viewport: { available, openingSoon, truncated, queryMs } */
export function searchInView({ west, south, east, north }, { signal } = {}) {
  return getJson('/demo/properties/in-view', { west, south, east, north }, signal);
}
