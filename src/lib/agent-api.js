/* =============================================================
   Client for the portfolio chat: an Agentforce agent (Agent Script,
   "Portfolio_Guide") reached through the Salesforce Agent API.

   The browser can't hold Salesforce credentials, so it talks to a
   small proxy in the DocGen service on Fly.io, which holds the
   External Client App secret and relays each message.
   ============================================================= */

import { DOCGEN_API } from './docgen-api.js';

const TIMEOUT_MS = 60_000; // a cold start (Fly machine + Agent API session) can take a while

async function call(path, body) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${DOCGEN_API}/demo/agent${path}`, {
      method: 'POST',
      headers: body ? { 'content-type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(
        res.status === 429 && /rate limit/i.test(data.message ?? data.error ?? '')
          ? 'Too many messages. Wait a minute and try again.'
          : data.error || `The assistant is unavailable (HTTP ${res.status}).`
      );
      err.status = res.status;
      throw err;
    }
    return data;
  } catch (err) {
    if (err.name === 'AbortError') throw new Error('The assistant took too long to answer. Please try again.');
    if (err instanceof TypeError) throw new Error("Couldn't reach the assistant. Check your connection and try again.");
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** Start a chat → { chatId, welcome, maxMessages, maxChars } */
export const startChat = () => call('/chats');

/** Send one message → { reply, remaining } */
export const sendMessage = (chatId, text) => call(`/chats/${chatId}/messages`, { text });

/** End a chat. Uses a beacon so it still goes out while the page is closing. */
export function endChat(chatId) {
  const url = `${DOCGEN_API}/demo/agent/chats/${chatId}/end`;
  if (!navigator.sendBeacon?.(url)) fetch(url, { method: 'POST', keepalive: true }).catch(() => {});
}
