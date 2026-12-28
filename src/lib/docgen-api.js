/* =============================================================
   Client for the DocGen service's public demo endpoints.

   The service (Node + Postgres job queue + LibreOffice, on Fly.io)
   fills a real Word template with the token JSON this demo builds,
   and can convert it to PDF. The demo routes need no API key: they
   only render one fixed template and are rate limited server side.
   ============================================================= */

export const DOCGEN_API = (import.meta.env.VITE_DOCGEN_API_URL || 'https://jbaka-docgen-api.fly.dev').replace(/\/$/, '');

const POLL_MS = 1000;
const TIMEOUT_MS = 90_000; // a cold start (API + LibreOffice) can take ~25s

async function readError(res) {
  try {
    const body = await res.json();
    return body.error || body.message || `HTTP ${res.status}`;
  } catch {
    return `HTTP ${res.status}`;
  }
}

/**
 * Queue a generation, wait for it, and return the file as a Blob.
 * onPhase receives 'sending' | 'queued' | 'processing' | 'downloading'.
 */
export async function generateOnServer(tokens, format, { onPhase = () => {}, signal } = {}) {
  onPhase('sending');
  const res = await fetch(`${DOCGEN_API}/demo/generations`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ format, data: tokens }),
    signal,
  });
  if (res.status === 429) throw new Error((await readError(res)).replace(/^Rate limit exceeded.*/i, 'Too many requests. Wait a minute and try again.'));
  if (!res.ok) throw new Error(await readError(res));
  let job = await res.json();

  const deadline = Date.now() + TIMEOUT_MS;
  while (job.status === 'queued' || job.status === 'processing') {
    onPhase(job.status);
    if (Date.now() > deadline) throw new Error('The server took too long. Please try again.');
    await new Promise((r) => setTimeout(r, POLL_MS));
    const poll = await fetch(`${DOCGEN_API}/demo/generations/${job.id}`, { signal });
    if (!poll.ok) throw new Error(await readError(poll));
    job = await poll.json();
  }
  if (job.status !== 'succeeded') throw new Error('The server could not generate the document.');

  onPhase('downloading');
  const file = await fetch(`${DOCGEN_API}${job.fileUrl}`, { signal });
  if (!file.ok) throw new Error(await readError(file));
  return { blob: await file.blob(), durationMs: job.durationMs };
}

export function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
