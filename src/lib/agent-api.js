/* =============================================================
   Client for the portfolio chat: an Agentforce agent (Agent Script,
   "Portfolio_Guide") reached through the Salesforce Agent API.

   The browser can't hold Salesforce credentials, so it talks to a
   small proxy in the DocGen service on Fly.io, which holds the
   External Client App secret and relays each message. When the agent
   runs an action, the proxy sends its result along for a card.
   ============================================================= */

import { DOCGEN_API } from './docgen-api.js';

const TIMEOUT_MS = 60_000; // a cold start (Fly machine + Agent API session) can take a while

/** POST and return whatever read(res, stillAlive) makes of a successful response. */
async function post(path, body, read) {
  const ctrl = new AbortController();
  let timer;
  const stillAlive = () => {
    clearTimeout(timer);
    timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  };
  stillAlive();
  try {
    const res = await fetch(`${DOCGEN_API}/demo/agent${path}`, {
      method: 'POST',
      headers: body ? { 'content-type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      const err = new Error(
        res.status === 429 && /rate limit/i.test(data.message ?? data.error ?? '')
          ? 'Too many messages. Wait a minute and try again.'
          : data.error || `The assistant is unavailable (HTTP ${res.status}).`
      );
      err.status = res.status;
      throw err;
    }
    return await read(res, stillAlive);
  } catch (err) {
    if (err.name === 'AbortError') throw new Error('The assistant took too long to answer. Please try again.');
    if (err instanceof TypeError) throw new Error("Couldn't reach the assistant. Check your connection and try again.");
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

const call = (path, body) => post(path, body, (res) => res.json());

/** Start a chat → { chatId, welcome, maxMessages, maxChars } */
export const startChat = () => call('/chats');

/**
 * Send one message and follow the answer as it is written. onEvent receives:
 *   { event: 'progress', text }           the agent is working, e.g. running an action
 *   { event: 'text', text }               the next piece of the reply
 *   { event: 'reset' }                    drop the pieces so far
 *   { event: 'action', type, ...result }  what an action returned: 'listings' or 'document'
 * Resolves to { reply, remaining }; reply replaces the pieces.
 */
export async function sendMessage(chatId, text, onEvent = () => {}) {
  try {
    return await post(`/chats/${chatId}/messages/stream`, { text }, (res, stillAlive) => readReply(res, onEvent, stillAlive));
  } catch (err) {
    // 404: the service is still on a version without streaming (unknown chats answer 410)
    if (err.status !== 404) throw err;
    const { actions = [], ...answer } = await call(`/chats/${chatId}/messages`, { text });
    actions.forEach((action) => onEvent({ event: 'action', ...action }));
    return answer;
  }
}

async function readReply(res, onEvent, stillAlive) {
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) throw new Error('The assistant stopped answering. Please try again.');
    stillAlive();
    buffer += value;
    const events = buffer.split('\n\n');
    buffer = events.pop();
    for (const block of events) {
      const event = block.match(/^event: (.*)$/m)?.[1];
      const data = JSON.parse(block.match(/^data: (.*)$/m)?.[1] ?? '{}');
      if (event === 'done') return data;
      if (event === 'error') throw Object.assign(new Error(data.error), { status: data.status });
      onEvent({ event, ...data });
    }
  }
}

/** Where to download a document the agent generated, or null if the path isn't one of ours. */
export const documentUrl = (path) =>
  /^\/demo\/generations\/[0-9a-f-]{36}\/file(\?wait=\d+)?$/.test(path) ? `${DOCGEN_API}${path}` : null;

/** End a chat. Uses a beacon so it still goes out while the page is closing. */
export function endChat(chatId) {
  const url = `${DOCGEN_API}/demo/agent/chats/${chatId}/end`;
  if (!navigator.sendBeacon?.(url)) fetch(url, { method: 'POST', keepalive: true }).catch(() => {});
}
