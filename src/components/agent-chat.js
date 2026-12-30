import { LitElement, html, css, nothing } from 'lit';
import { startChat, sendMessage, endChat, documentUrl } from '../lib/agent-api.js';
import { demoProblem } from '../lib/monitoring.js';

const SUGGESTIONS = [
  'Which Salesforce certifications does Matt have?',
  'Find 2-bedroom listings near Chicago',
  'Generate a sample document',
  'What has Matt built with Agentforce?',
];

/**
 * Floating "Ask my Agentforce agent" chat. The session starts when the
 * panel first opens, and ends when the visitor resets it or leaves.
 */
class AgentChat extends LitElement {
  static properties = {
    open: { state: true },
    messages: { state: true }, // [{ from: 'agent' | 'me', text } | { from: 'action', action }]
    working: { state: true }, // what the agent says it is doing, e.g. 'Searching the listings'
    status: { state: true }, // 'idle' | 'starting' | 'ready' | 'thinking' | 'ended'
    error: { state: true },
    remaining: { state: true },
    draft: { state: true },
  };

  static styles = css`
    :host {
      position: fixed;
      right: clamp(0.75rem, 3vw, 1.5rem);
      bottom: clamp(0.75rem, 3vw, 1.5rem);
      z-index: 60; /* above the sticky header (50) */
      font-family: var(--ff-sans);
    }
    .launcher {
      display: inline-flex;
      align-items: center;
      gap: 0.55rem;
      padding: 0.8rem 1.1rem;
      border: 0;
      border-radius: 999px;
      background: var(--accent);
      color: var(--accent-contrast);
      font: inherit;
      font-weight: var(--fw-semibold);
      box-shadow: var(--shadow);
      cursor: pointer;
      transition: transform var(--transition), background var(--transition);
    }
    .launcher:hover {
      background: var(--accent-strong);
      transform: translateY(-2px);
    }
    .launcher svg {
      width: 20px;
      height: 20px;
      flex: none;
    }
    .panel {
      width: min(380px, calc(100vw - 1.5rem));
      height: min(560px, calc(100dvh - 6rem));
      display: flex;
      flex-direction: column;
      background: var(--surface);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      box-shadow: var(--shadow);
      overflow: hidden;
    }
    header {
      display: flex;
      align-items: flex-start;
      gap: 0.75rem;
      padding: 0.9rem 1rem;
      border-bottom: 1px solid var(--border);
      background: var(--bg-elevated);
    }
    header .title {
      flex: 1;
      min-width: 0;
    }
    header h2 {
      margin: 0;
      font-size: 1rem;
      font-weight: var(--fw-bold);
    }
    header p {
      margin: 0.15rem 0 0;
      font-size: 0.78rem;
      color: var(--text-muted);
    }
    .icon-btn {
      display: grid;
      place-items: center;
      width: 32px;
      height: 32px;
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      background: var(--surface);
      color: var(--text-muted);
      cursor: pointer;
      flex: none;
    }
    .icon-btn:hover {
      color: var(--accent);
      border-color: var(--accent);
    }
    .icon-btn svg {
      width: 16px;
      height: 16px;
    }
    .log {
      flex: 1;
      overflow-y: auto;
      padding: 1rem;
      display: flex;
      flex-direction: column;
      gap: 0.6rem;
    }
    .msg {
      max-width: 85%;
      padding: 0.6rem 0.8rem;
      border-radius: 12px;
      font-size: 0.92rem;
      line-height: 1.45;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .msg.agent {
      align-self: flex-start;
      background: var(--accent-tint);
      border-bottom-left-radius: 4px;
    }
    .msg.me {
      align-self: flex-end;
      background: var(--accent);
      color: var(--accent-contrast);
      border-bottom-right-radius: 4px;
    }
    .working {
      margin-left: 0.4rem;
      font-size: 0.85rem;
      color: var(--text-muted);
    }
    .card {
      width: 85%;
      box-sizing: border-box;
      padding: 0.75rem 0.85rem;
      border: 1px solid var(--border);
      border-radius: 12px;
      background: var(--bg-elevated);
      font-size: 0.85rem;
      line-height: 1.4;
    }
    .card-title {
      margin: 0;
      font-weight: var(--fw-semibold);
    }
    .card ul {
      margin: 0.4rem 0 0;
      padding: 0;
      list-style: none;
    }
    .card li {
      padding: 0.4rem 0;
      border-top: 1px solid var(--border);
    }
    .card li strong,
    .card li span {
      display: block;
    }
    .card li strong {
      font-weight: var(--fw-semibold);
    }
    .card li span,
    .card-note {
      color: var(--text-muted);
    }
    .card-note {
      margin: 0.5rem 0 0;
      font-size: 0.75rem;
    }
    .download {
      display: inline-block;
      margin-top: 0.6rem;
      padding: 0.5rem 0.8rem;
      border-radius: var(--radius-sm);
      background: var(--accent);
      color: var(--accent-contrast);
      font-weight: var(--fw-semibold);
      text-decoration: none;
    }
    .download:hover {
      background: var(--accent-strong);
    }
    .note {
      font-size: 0.82rem;
      color: var(--text-muted);
      text-align: center;
      margin: 0.25rem 0;
    }
    .note.error {
      color: #c2410c;
    }
    .dots span {
      display: inline-block;
      width: 6px;
      height: 6px;
      margin: 0 2px;
      border-radius: 50%;
      background: currentColor;
      opacity: 0.4;
      animation: blink 1.2s infinite;
    }
    .dots span:nth-child(2) {
      animation-delay: 0.2s;
    }
    .dots span:nth-child(3) {
      animation-delay: 0.4s;
    }
    @keyframes blink {
      40% {
        opacity: 1;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .dots span {
        animation: none;
      }
      .launcher:hover {
        transform: none;
      }
    }
    .suggestions {
      display: flex;
      flex-wrap: wrap;
      gap: 0.4rem;
      padding: 0 1rem 0.75rem;
    }
    .suggestions button {
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--text);
      border-radius: 999px;
      padding: 0.35rem 0.7rem;
      font: inherit;
      font-size: 0.8rem;
      cursor: pointer;
      text-align: left;
    }
    .suggestions button:hover {
      border-color: var(--accent);
      color: var(--accent);
    }
    form {
      display: flex;
      gap: 0.5rem;
      padding: 0.75rem;
      border-top: 1px solid var(--border);
    }
    input {
      flex: 1;
      min-width: 0;
      padding: 0.6rem 0.75rem;
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      background: var(--bg);
      color: var(--text);
      font: inherit;
      font-size: 0.92rem;
    }
    input:focus-visible,
    button:focus-visible,
    .download:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
    }
    form button {
      padding: 0 0.9rem;
      border: 0;
      border-radius: var(--radius-sm);
      background: var(--accent);
      color: var(--accent-contrast);
      font: inherit;
      font-weight: var(--fw-semibold);
      cursor: pointer;
    }
    form button:disabled,
    input:disabled {
      opacity: 0.55;
      cursor: not-allowed;
    }
    .link {
      border: 0;
      background: none;
      padding: 0;
      color: var(--accent);
      font: inherit;
      font-weight: var(--fw-semibold);
      text-decoration: underline;
      cursor: pointer;
    }
    .sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip: rect(0 0 0 0);
      white-space: nowrap;
    }
  `;

  constructor() {
    super();
    this.open = false;
    this.messages = [];
    this.working = '';
    this.status = 'idle';
    this.error = '';
    this.remaining = null;
    this.draft = '';
    this.chatId = null;
    this.maxChars = 500;
    this._onPageHide = () => this.#end();
  }

  connectedCallback() {
    super.connectedCallback();
    window.addEventListener('pagehide', this._onPageHide);
  }

  disconnectedCallback() {
    window.removeEventListener('pagehide', this._onPageHide);
    super.disconnectedCallback();
  }

  #end() {
    if (this.chatId) endChat(this.chatId);
    this.chatId = null;
  }

  async #start() {
    this.status = 'starting';
    this.error = '';
    try {
      const chat = await startChat();
      this.chatId = chat.chatId;
      this.maxChars = chat.maxChars ?? 500;
      this.remaining = chat.maxMessages ?? null;
      this.messages = [{ from: 'agent', text: chat.welcome || 'Hi! Ask me about Matt’s Salesforce work.' }];
      this.status = 'ready';
    } catch (err) {
      this.status = 'idle';
      this.error = err.message;
      demoProblem('agent-chat', 'start', err);
    }
  }

  async #send(text) {
    text = text.trim();
    if (!text || this.status !== 'ready') return;
    this.messages = [...this.messages, { from: 'me', text }];
    this.draft = '';
    this.status = 'thinking';
    this.error = '';
    this.working = '';
    const before = this.messages;
    const cards = [];
    let written = '';
    // Cards go above the reply that talks about them.
    const show = () => {
      this.messages = [...before, ...cards, ...(written ? [{ from: 'agent', text: written }] : [])];
    };
    try {
      const { reply, remaining } = await sendMessage(this.chatId, text, (e) => {
        if (e.event === 'progress') this.working = e.text;
        else if (e.event === 'text') written += e.text;
        else if (e.event === 'reset') written = '';
        else if (e.event === 'action') cards.push({ from: 'action', action: e });
        show();
      });
      written = reply;
      show();
      this.remaining = remaining;
      this.status = remaining === 0 ? 'ended' : 'ready';
    } catch (err) {
      written = ''; // half an answer reads like a whole one
      show();
      this.error = err.message;
      // 410: the chat expired or the server restarted; 429 from the per-chat cap ends it too
      this.status = err.status === 410 || /limit/i.test(err.message) ? 'ended' : 'ready';
      if (this.status === 'ended') this.chatId = null;
      demoProblem('agent-chat', 'send', err);
    }
  }

  #card(action) {
    if (action.type === 'listings') {
      return html`<div class="card">
        <p class="card-title">${action.totalCount} sample listing${action.totalCount === 1 ? '' : 's'} within ${action.radiusMi} mi of ${action.place}</p>
        ${action.listings.length
          ? html`<ul>
              ${action.listings.map(
                (l) => html`<li>
                  <strong>${l.address}</strong>
                  <span>${l.bedrooms === 0 ? 'Studio' : `${l.bedrooms} bd`} · $${l.rent.toLocaleString('en-US')}/mo · ${l.distanceMi} mi</span>
                </li>`
              )}
            </ul>`
          : nothing}
        <p class="card-note">Made-up data, searched live with PostGIS</p>
      </div>`;
    }
    const url = action.type === 'document' && documentUrl(action.path);
    if (!url) return nothing;
    return html`<div class="card">
      <p class="card-title">Enrollment summary for ${action.clientName}</p>
      <a class="download" href=${url} target="_blank" rel="noopener">Download ${action.format === 'docx' ? 'Word document' : 'PDF'}</a>
      <p class="card-note">Made-up data, generated by the DocGen service</p>
    </div>`;
  }

  #toggle() {
    this.open = !this.open;
    if (this.open && this.status === 'idle' && !this.error) this.#start();
    this.updateComplete.then(() => {
      if (this.open) this.renderRoot.querySelector('input')?.focus();
      else this.renderRoot.querySelector('.launcher')?.focus();
    });
  }

  #reset() {
    this.#end();
    this.messages = [];
    this.remaining = null;
    this.#start();
  }

  updated(changed) {
    if (changed.has('messages') || changed.has('status')) {
      const log = this.renderRoot.querySelector('.log');
      if (log) log.scrollTop = log.scrollHeight;
    }
    // The input is disabled while the agent connects or answers, which drops focus to the page.
    // Put it back when the agent is ready, unless the visitor has moved on to something else.
    if (changed.has('status') && this.status === 'ready' && this.open) {
      const active = document.activeElement;
      if (!active || active === document.body || active === this) this.renderRoot.querySelector('input')?.focus();
    }
  }

  #onKeydown(e) {
    if (e.key === 'Escape') this.#toggle();
  }

  render() {
    if (!this.open) {
      return html`<button class="launcher" @click=${this.#toggle} aria-expanded="false" aria-controls="agent-chat-panel">
        ${chatIcon} Ask my Agentforce agent
      </button>`;
    }
    const busy = this.status === 'starting' || this.status === 'thinking';
    const writing = this.status === 'thinking' && this.messages.at(-1)?.from === 'agent';
    const canType = this.status === 'ready';
    const showSuggestions = this.status === 'ready' && !this.messages.some((m) => m.from === 'me');
    return html`
      <section class="panel" id="agent-chat-panel" role="dialog" aria-label="Chat with Matt's Agentforce agent" @keydown=${this.#onKeydown}>
        <header>
          <div class="title">
            <h2>Portfolio Guide</h2>
            <p>An Agentforce agent built in Agent Script, reached through the Salesforce Agent API. It can make mistakes.</p>
          </div>
          <button class="icon-btn" title="Start over" aria-label="Start a new chat" @click=${this.#reset} ?disabled=${busy}>${resetIcon}</button>
          <button class="icon-btn" title="Close" aria-label="Close chat" @click=${this.#toggle}>${closeIcon}</button>
        </header>
        <div class="log" role="log" aria-live="polite">
          ${this.messages.map((m, i) =>
            m.from === 'action'
              ? this.#card(m.action)
              : html`<div class="msg ${m.from}" aria-busy=${writing && i === this.messages.length - 1 ? 'true' : 'false'}
                  ><span class="sr-only">${m.from === 'me' ? 'You' : 'Agent'}: </span>${m.text}</div
                >`
          )}
          ${busy && !writing
            ? html`<div class="msg agent" aria-label=${this.status === 'starting' ? 'Connecting to the agent' : 'The agent is typing'}>
                <span class="dots"><span></span><span></span><span></span></span>
                ${this.status === 'thinking' && this.working ? html`<span class="working">${this.working}</span>` : nothing}
              </div>`
            : nothing}
          ${this.status === 'starting' ? html`<p class="note">Connecting to Salesforce. The first answer can take a few seconds.</p>` : nothing}
          ${this.error ? html`<p class="note error" role="alert">${this.error}</p>` : nothing}
          ${this.status === 'ended'
            ? html`<p class="note">This chat has ended. Use the ↻ button to start a new one.</p>`
            : nothing}
          ${this.status === 'idle' && this.error
            ? html`<p class="note"><button class="link" @click=${this.#start}>Try again</button></p>`
            : nothing}
        </div>
        ${showSuggestions
          ? html`<div class="suggestions">
              ${SUGGESTIONS.map((q) => html`<button @click=${() => this.#send(q)}>${q}</button>`)}
            </div>`
          : nothing}
        <form
          @submit=${(e) => {
            e.preventDefault();
            this.#send(this.draft);
          }}
        >
          <label class="sr-only" for="agent-chat-input">Your question</label>
          <input
            id="agent-chat-input"
            .value=${this.draft}
            @input=${(e) => (this.draft = e.target.value)}
            maxlength=${this.maxChars}
            placeholder=${canType ? 'Ask about Matt’s Salesforce work…' : ''}
            ?disabled=${!canType}
            autocomplete="off"
          />
          <button type="submit" ?disabled=${!canType || !this.draft.trim()}>Send</button>
        </form>
      </section>
    `;
  }
}

const chatIcon = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`;
const closeIcon = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>`;
const resetIcon = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>`;

customElements.define('agent-chat', AgentChat);
