import { test, expect } from './fixtures.js';

test.describe('page', () => {
  test('renders every section and the share preview tags', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveTitle(/Matt Hernandez/);
    for (const id of ['skills', 'about', 'certifications', 'experience', 'projects']) {
      await expect(page.locator(`#${id}`)).toBeAttached();
    }
    await expect(page.getByRole('heading', { name: 'Matt Hernandez', level: 1 })).toBeVisible();
    await expect(page.locator('meta[property="og:image"]')).toHaveAttribute('content', /og-image\.png$/);
  });

  test('the share preview image is published', async ({ request }) => {
    const res = await request.get('/og-image.png');
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type']).toContain('image/png');
  });

  test('has no horizontal overflow', async ({ page }) => {
    await page.goto('/');
    await page.locator('#projects').scrollIntoViewIfNeeded();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });
});

test.describe('DocGen demo', () => {
  test('regenerates the preview from the record and downloads a file', async ({ page }) => {
    await page.goto('/#projects');
    const demo = page.locator('docgen-demo');
    await demo.scrollIntoViewIfNeeded();

    const name = demo.getByLabel('Client name');
    await name.fill('Test Person');
    await expect(demo.getByLabel('Generated document')).toContainText('Test Person');
    await expect(demo.getByText(/tokens resolved/)).toBeVisible();

    const download = page.waitForEvent('download');
    await demo.getByRole('button', { name: 'Download .docx' }).click();
    expect((await download).suggestedFilename()).toBe('Enrollment_Summary_PE-000123.docx');
    await expect(page.getByRole('link', { name: 'Service code on GitHub ↗' }).first()).toHaveAttribute(
      'href',
      'https://github.com/J-Baka/jbaka-docgen-service'
    );
  });
});

test.describe('Property map demo', () => {
  test('shows the PostGIS search results', async ({ page }) => {
    await page.goto('/#projects');
    const demo = page.locator('property-map-demo');
    await demo.scrollIntoViewIfNeeded();
    await expect(demo.getByRole('status')).toContainText('1 available · 1 opening');
    await expect(demo.getByRole('status')).toContainText('PostGIS query 4 ms');
  });
});

test.describe('Storefront demo', () => {
  test('adds an item and moves to the next step', async ({ page }) => {
    await page.goto('/#projects');
    const demo = page.locator('storefront-demo');
    await demo.scrollIntoViewIfNeeded();

    const next = demo.getByRole('button', { name: 'Next' });
    await expect(next).toBeDisabled();

    const card = demo.locator('store-card').first();
    await card.getByRole('button', { name: 'Add' }).click();
    await expect(card.getByRole('button', { name: '✓ Added' })).toBeVisible();
    await expect(demo.getByText('1 item in request')).toBeVisible();

    await next.click();
    await expect(demo.locator('[aria-current="step"]')).toContainText('Configure');
  });
});
