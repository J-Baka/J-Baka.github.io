import { test, expect } from './fixtures.js';
import { catalog } from '../src/data/storefront-catalog.js';

/* The storefront from an empty cart to a fulfilled request. Supabase is a local stand-in
   running the real migration (see supabase-fake.js): nothing reaches the live project. */

async function openStorefront(page) {
  await page.goto('/#projects');
  const demo = page.locator('storefront-demo');
  await demo.scrollIntoViewIfNeeded();
  return demo;
}

const card = (demo, name) => demo.locator('store-card').filter({ has: demo.page().getByRole('heading', { name, exact: true }) });
const addItem = (demo, name) => card(demo, name).getByRole('button', { name: 'Add', exact: true }).click();
const next = (demo) => demo.getByRole('button', { name: 'Next' }).click();
const currentStatus = (demo) => demo.getByRole('list', { name: 'Request status' }).locator('[aria-current="step"]');
const requests = (demo) => demo.locator('.reqs li');

// Browse -> Review with a monitor in the cart.
async function reviewMonitor(demo) {
  await addItem(demo, '27" Monitor');
  await next(demo);
  await next(demo);
  await expect(demo.getByRole('heading', { name: 'Review and submit' })).toBeVisible();
}

async function submit(demo) {
  await demo.getByRole('button', { name: 'Submit request' }).click();
  await expect(demo.getByRole('heading', { name: 'Request submitted' })).toBeVisible();
  return demo.locator('.done-panel code').innerText();
}

test.describe('Storefront with Supabase', () => {
  test('saves the cart and restores it after a reload', async ({ page, supabase }) => {
    let demo = await openStorefront(page);
    expect(supabase.userIds, 'no guest is created before something is added').toHaveLength(0);

    await addItem(demo, 'Laptop 14"');
    await next(demo);
    await demo.getByRole('button', { name: 'Increase' }).click();
    await demo.getByLabel('Keyboard layout').selectOption('Spanish');
    await expect(demo.getByText('Cart saved')).toBeVisible();

    const [userId] = supabase.userIds;
    const savedLines = async () => (await supabase.asVisitor(userId, 'select lines from store_carts'))[0]?.lines;
    await expect.poll(savedLines).toEqual([{ id: 'LAP-14', quantity: 2, option: 'Spanish' }]);

    await page.reload();
    demo = page.locator('storefront-demo');
    await expect(demo.getByText('Saved cart restored')).toBeVisible();
    await next(demo);
    await expect(demo.getByRole('group', { name: 'Quantity for Laptop 14"' }).locator('output')).toHaveText('2');
    await expect(demo.getByLabel('Keyboard layout')).toHaveValue('Spanish');
    expect(supabase.userIds, 'the same guest came back').toHaveLength(1);
  });

  test('submits a request priced by the database and empties the saved cart', async ({ page, supabase }) => {
    let demo = await openStorefront(page);
    await addItem(demo, '27" Monitor');
    await addItem(demo, 'Noise-Cancelling Headset');
    await next(demo);
    await demo.getByRole('group', { name: 'Quantity for 27" Monitor' }).getByRole('button', { name: 'Increase' }).click();
    await next(demo);
    // 2 x 329 + 179 = 837, plus 8% tax
    await expect(demo.getByRole('row', { name: /^Total/ }).last()).toContainText('$903.96');

    // Submitted straight away, before the delayed cart save has run.
    const number = await submit(demo);
    expect(number).toMatch(/^REQ-\d{6}$/);
    await expect(demo.getByText(`Request ${number} for $903.96 is saved in Supabase.`)).toBeVisible();
    await expect(currentStatus(demo)).toHaveText('Submitted');

    const [userId] = supabase.userIds;
    const [saved] = await supabase.asVisitor(
      userId,
      `select r.request_number, r.subtotal::float, r.tax::float, r.total::float, c.lines as cart,
              (select json_agg(json_build_array(l.product_id, l.unit_price, l.quantity, l.option) order by l.product_id)
                 from store_request_lines l where l.request_id = r.id) as lines
         from store_requests r join store_carts c on c.user_id = r.user_id`
    );
    expect(saved).toEqual({
      request_number: number,
      subtotal: 837,
      tax: 66.96,
      total: 903.96,
      cart: [],
      lines: [
        ['HDS-01', 179, 1, 'Over-ear'],
        ['MON-27', 329, 2, 'Height-adjustable'],
      ],
    });

    // The request is still listed after a reload, and its items aren't back in the cart.
    await page.reload();
    demo = page.locator('storefront-demo');
    await expect(requests(demo)).toHaveCount(1);
    await expect(requests(demo)).toContainText(number);
    await expect(requests(demo)).toContainText('$903.96');
    await expect(demo.getByText('0 items in request')).toBeVisible();
  });

  test('shows each status change live, without a reload', async ({ page, supabase }) => {
    const demo = await openStorefront(page);
    await reviewMonitor(demo);
    await submit(demo);
    await expect.poll(() => supabase.channels.size, 'subscribed to Realtime').toBe(1);

    await supabase.runStatusJob({ seconds: 0 });
    await expect(currentStatus(demo), 'a request waits before it moves on').toHaveText('Submitted');

    for (const status of ['Approved', 'Ordered', 'Fulfilled']) {
      await supabase.runStatusJob();
      await expect(currentStatus(demo)).toHaveText(status);
      await expect(requests(demo).locator('.chip')).toHaveText(status);
    }
  });

  test('says why a request was refused and stays on Review', async ({ page, supabase }) => {
    const demo = await openStorefront(page);
    await reviewMonitor(demo);
    await expect(demo.getByText('Cart saved')).toBeVisible();

    // This guest has already used up the hourly limit.
    await supabase.db.query(
      `insert into store_requests (request_number, user_id, subtotal, tax, total)
       select 'LIMIT-' || $1 || '-' || n, $1::uuid, 1, 0, 1 from generate_series(1, 20) n`,
      [supabase.userIds[0]]
    );
    await demo.getByRole('button', { name: 'Submit request' }).click();
    await expect(demo.getByRole('status')).toHaveText('Too many requests in the last hour. Try again later.');
    await expect(demo.getByRole('heading', { name: 'Review and submit' })).toBeVisible();
    await expect(demo.getByRole('button', { name: 'Submit request' })).toBeEnabled();
  });

  test("keeps one visitor's requests hidden from another", async ({ page, supabase }) => {
    const demo = await openStorefront(page);
    await reviewMonitor(demo);
    await submit(demo);
    const [owner] = supabase.userIds;

    const count = async (userId) => (await supabase.asVisitor(userId, 'select id from store_requests')).length;
    expect(await count(owner)).toBe(1);

    const stranger = '00000000-0000-4000-8000-000000000001';
    expect(await count(stranger)).toBe(0);
    await expect(
      supabase.asVisitor(owner, `update store_requests set total = 0`),
      'requests are only written by the database functions'
    ).rejects.toThrow(/permission denied/);
  });

  test('the page and the database agree on products, prices and options', async ({ supabase }) => {
    const { rows } = await supabase.db.query('select id, name, price::float, options from store_products order by id');
    const onPage = catalog
      .map(({ id, name, price, options }) => ({ id, name, price, options: options?.values ?? null }))
      .sort((a, b) => (a.id < b.id ? -1 : 1));
    expect(rows).toEqual(onPage);
  });
});

test.describe('Storefront without Supabase', () => {
  test('still reaches Confirm and says the request was not saved', async ({ page }) => {
    const demo = await openStorefront(page);
    await reviewMonitor(demo);
    await submit(demo);
    await expect(demo.getByText(/^Not saved:/)).toBeVisible();
    await expect(requests(demo)).toHaveCount(0);
  });
});
