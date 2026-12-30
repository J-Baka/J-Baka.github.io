import { test, expect } from './fixtures.js';

const API = 'https://jbaka-docgen-api.fly.dev/demo/agent';
const CHAT_ID = '6f1c2a9e-1234-4abc-8def-000000000001';

const sse = (...events) => ({
  contentType: 'text/event-stream',
  body: events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join(''),
});

// Fake the chat proxy: records what the page sent and answers like the real one.
async function fakeAgent(page, { start, events = () => [] } = {}) {
  const sent = [];
  const ended = [];
  await page.route(`${API}/chats`, (r) =>
    start ? start(r) : r.fulfill({ status: 201, json: { chatId: CHAT_ID, welcome: 'Hi! Ask me about Matt.', maxMessages: 20, maxChars: 500 } })
  );
  await page.route(`${API}/chats/${CHAT_ID}/messages/stream`, (r) => {
    const { text } = r.request().postDataJSON();
    sent.push(text);
    return r.fulfill(sse(...events(text), ['done', { reply: `Answer to: ${text}`, remaining: 20 - sent.length }]));
  });
  await page.route(`${API}/chats/${CHAT_ID}/end`, (r) => {
    ended.push(CHAT_ID);
    return r.fulfill({ status: 204 });
  });
  return { sent, ended };
}

test.describe('Agentforce chat', () => {
  test('opens, shows the welcome and answers a suggested and a typed question', async ({ page }) => {
    const agent = await fakeAgent(page);
    await page.goto('/');
    const chat = page.locator('agent-chat');

    await chat.getByRole('button', { name: 'Ask my Agentforce agent' }).click();
    const dialog = chat.getByRole('dialog', { name: /Agentforce agent/ });
    await expect(dialog.getByText('Hi! Ask me about Matt.')).toBeVisible();

    await dialog.getByRole('button', { name: 'Which Salesforce certifications does Matt have?' }).click();
    await expect(dialog.getByText('Answer to: Which Salesforce certifications does Matt have?')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'What has Matt built with Agentforce?' })).toHaveCount(0); // suggestions hide after the first question

    const input = dialog.getByLabel('Your question');
    await expect(input).toBeFocused();
    await input.fill('  What about Apex?  ');
    await input.press('Enter');
    await expect(dialog.getByText('Answer to: What about Apex?')).toBeVisible();
    await expect(input).toHaveValue('');
    expect(agent.sent).toEqual(['Which Salesforce certifications does Matt have?', 'What about Apex?']);

    // Close with Escape returns focus to the launcher
    await input.press('Escape');
    await expect(chat.getByRole('button', { name: 'Ask my Agentforce agent' })).toBeFocused();
  });

  test('starting over ends the old chat and opens a new one', async ({ page }) => {
    const agent = await fakeAgent(page);
    await page.goto('/');
    const chat = page.locator('agent-chat');
    await chat.getByRole('button', { name: 'Ask my Agentforce agent' }).click();
    await expect(chat.getByText('Hi! Ask me about Matt.')).toBeVisible();

    const ended = page.waitForRequest(`${API}/chats/${CHAT_ID}/end`);
    await chat.getByRole('button', { name: 'Start a new chat' }).click();
    await ended;
    await expect(chat.getByText('Hi! Ask me about Matt.')).toHaveCount(1);
    expect(agent.ended).toEqual([CHAT_ID]);
  });

  test('shows the error and recovers when the proxy is down', async ({ page }) => {
    let fail = true;
    await fakeAgent(page, {
      start: (r) =>
        fail
          ? r.fulfill({ status: 503, json: { error: 'The chat assistant is not available right now. Please use the contact links instead.' } })
          : r.fulfill({ status: 201, json: { chatId: CHAT_ID, welcome: 'Back online.', maxMessages: 20, maxChars: 500 } }),
    });
    await page.goto('/');
    const chat = page.locator('agent-chat');
    await chat.getByRole('button', { name: 'Ask my Agentforce agent' }).click();
    await expect(chat.getByRole('alert')).toContainText('not available right now');
    await expect(chat.getByLabel('Your question')).toBeDisabled();

    fail = false;
    await chat.getByRole('button', { name: 'Try again' }).click();
    await expect(chat.getByText('Back online.')).toBeVisible();
    await expect(chat.getByLabel('Your question')).toBeEnabled();
  });

  test('ends the chat when it has expired on the server', async ({ page }) => {
    await fakeAgent(page);
    await page.route(`${API}/chats/${CHAT_ID}/messages/stream`, (r) =>
      r.fulfill({ status: 410, json: { error: 'This chat has ended. Start a new one.' } })
    );
    await page.goto('/');
    const chat = page.locator('agent-chat');
    await chat.getByRole('button', { name: 'Ask my Agentforce agent' }).click();
    await chat.getByLabel('Your question').fill('Hello?');
    await chat.getByLabel('Your question').press('Enter');
    await expect(chat.getByRole('alert')).toContainText('This chat has ended');
    await expect(chat.getByLabel('Your question')).toBeDisabled();
  });

  test('shows cards for a listing search and a generated document', async ({ page }) => {
    const file = '/demo/generations/6f1c2a9e-1234-4abc-8def-000000000002/file?wait=45';
    await fakeAgent(page, {
      events: (text) =>
        /listings/.test(text)
          ? [
              ['progress', { text: 'Searching the listings' }],
              ['action', { type: 'listings', place: 'Chicago, IL', radiusMi: 10, totalCount: 12, listings: [{ address: '1 Test St', bedrooms: 2, rent: 1800, distanceMi: 0.2 }] }],
              ['text', { text: 'I found ' }],
            ]
          : [
              ['action', { type: 'document', path: file, format: 'pdf', clientName: 'Jordan Rivera' }],
              ['action', { type: 'document', path: '//evil.example/x', format: 'pdf', clientName: 'Mallory' }],
            ],
    });
    await page.goto('/');
    const chat = page.locator('agent-chat');
    await chat.getByRole('button', { name: 'Ask my Agentforce agent' }).click();

    await chat.getByRole('button', { name: 'Find 2-bedroom listings near Chicago' }).click();
    await expect(chat.getByText('12 sample listings within 10 mi of Chicago, IL')).toBeVisible();
    await expect(chat.getByText('2 bd · $1,800/mo · 0.2 mi')).toBeVisible();
    await expect(chat.getByText('Answer to: Find 2-bedroom listings near Chicago')).toBeVisible();
    await expect(chat.getByText('I found')).toHaveCount(0); // the full reply replaced the pieces

    await chat.getByLabel('Your question').fill('Generate a sample document');
    await chat.getByLabel('Your question').press('Enter');
    await expect(chat.getByRole('link', { name: 'Download PDF' })).toHaveAttribute('href', `https://jbaka-docgen-api.fly.dev${file}`);
    await expect(chat.getByText('Mallory')).toHaveCount(0); // only links to the DocGen service are shown
  });

  test('drops a half-written answer when the stream fails, and lets the visitor retry', async ({ page }) => {
    await fakeAgent(page);
    await page.route(`${API}/chats/${CHAT_ID}/messages/stream`, (r) =>
      r.fulfill(sse(['text', { text: 'Matt has fi' }], ['error', { status: 502, error: 'The assistant did not answer.' }]))
    );
    await page.goto('/');
    const chat = page.locator('agent-chat');
    await chat.getByRole('button', { name: 'Ask my Agentforce agent' }).click();
    await chat.getByLabel('Your question').fill('Hello?');
    await chat.getByLabel('Your question').press('Enter');
    await expect(chat.getByRole('alert')).toContainText('did not answer');
    await expect(chat.getByText('Matt has fi')).toHaveCount(0);
    await expect(chat.getByLabel('Your question')).toBeEnabled();
  });

  test('still works when the service has no streaming route yet', async ({ page }) => {
    await fakeAgent(page);
    await page.route(`${API}/chats/${CHAT_ID}/messages/stream`, (r) => r.fulfill({ status: 404, json: { error: 'Not Found' } }));
    await page.route(`${API}/chats/${CHAT_ID}/messages`, (r) => r.fulfill({ json: { reply: 'Plain answer', remaining: 19 } }));
    await page.goto('/');
    const chat = page.locator('agent-chat');
    await chat.getByRole('button', { name: 'Ask my Agentforce agent' }).click();
    await chat.getByLabel('Your question').fill('Hello?');
    await chat.getByLabel('Your question').press('Enter');
    await expect(chat.getByText('Plain answer')).toBeVisible();
  });
});
