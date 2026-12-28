import { expect, test, type Page } from '@playwright/test';
import type { CategoryNode, PublicSalesChannelResponse } from '@endora-commerce/contracts';

/**
 * The subcategories of a category page (`components/TwoRowList.tsx`): what is cut, what the button
 * does to the focus, and what is left without a script. All of it is layout, so only a browser can
 * say. It changes no setting. The shop needs one category with a subcategory; the test fills its row
 * to 24 links, two of them with a name of 60 characters.
 *
 *     STOREFRONT_URL=http://127.0.0.1:3000 PUBLIC_API_BASE_URL=http://127.0.0.1:3001 \
 *       pnpm --filter storefront run conformance -- subcategories
 */
const STOREFRONT_URL = process.env['STOREFRONT_URL'] ?? 'http://127.0.0.1:3000';
const BACKEND_URL = process.env['PUBLIC_API_BASE_URL'] ?? 'http://127.0.0.1:3001';
const CHANNEL = process.env['SALES_CHANNEL_CODE'];
const HEADERS: Record<string, string> = CHANNEL ? { 'x-sales-channel': CHANNEL } : {};

const NAV = 'nav[aria-labelledby="subcategories"]';
const LONG = 'Hexagon head bolts, strength class 10.9, hot-dip galvanised!';
const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1360, height: 900 };

let address = '';

test.beforeAll(async () => {
  const read = async <T>(path: string): Promise<T> => (await (await fetch(`${BACKEND_URL}${path}`, { headers: HEADERS })).json()) as T;
  const channel = (await read<PublicSalesChannelResponse>('/api/v1/storefront/sales-channel')).data;
  const main = channel.urlLanguages.find((language) => language.isDefault)!;
  const parent = (await read<{ data: CategoryNode[] }>('/api/v1/catalog/categories')).data.find((node) => node.children.length > 0);
  expect(parent, 'run against a shop with a category that has a subcategory').toBeDefined();
  address = `${STOREFRONT_URL}${main.prefixed ? `/${main.prefix}` : ''}/c/${parent!.urlKey}`;
});

/** Opens the page with 24 links in the row, as the server would send them. `scripts: false` holds the scripts back. */
async function open(page: Page, scripts: boolean): Promise<void> {
  await page.route((url) => url.href === address, async (route) => {
    const response = await route.fetch();
    const html = await response.text();
    const nav = html.indexOf('aria-labelledby="subcategories"');
    const first = html.indexOf('<li', nav);
    const last = html.indexOf('</ul>', first);
    const item = html.slice(first, html.indexOf('</li>', first) + 5);
    const items = Array.from({ length: 24 }, (_, i) =>
      item.replace(/>([^<>]+)<\/a>/, () => `>${i === 1 || i === 9 ? LONG : `Category number ${i}`}</a>`),
    );
    await route.fulfill({ response, body: html.slice(0, first) + items.join('') + html.slice(last) });
  });
  if (!scripts) await page.route(/\/_next\/static\/.*\.js/, (route) => route.abort());
  await page.goto(address, { waitUntil: 'load' });
}

/** The same row on a page whose scripts run: added once React has taken over, which leaves it alone. */
async function fill(page: Page): Promise<void> {
  await page.goto(address, { waitUntil: 'networkidle' });
  await page.locator(`${NAV} ul`).evaluate((list, long) => {
    const model = list.querySelector('li')!;
    for (let i = list.children.length; i < 24; i++) {
      const item = model.cloneNode(true) as HTMLElement;
      item.querySelector('a')!.textContent = i === 5 || i === 9 ? long : `Category number ${i}`;
      list.append(item);
    }
  }, LONG);
}

/** What a visitor sees of the row. */
const seen = (page: Page) =>
  page.locator(NAV).evaluate((nav) => {
    const list = nav.querySelector('ul')!;
    const box = list.parentElement!.getBoundingClientRect();
    const items = [...list.children].map((item) => item.getBoundingClientRect());
    const rows = [...new Set(items.map((item) => Math.round(item.top)))].sort((a, b) => a - b);
    const cover = nav.querySelector('button')?.parentElement?.getBoundingClientRect();
    const covered = cover !== undefined && cover.height > 0 && cover.top >= box.top && cover.top < box.bottom;
    const end = covered && nav.querySelector('button')!.getAttribute('aria-expanded') === 'false' ? cover.top : box.bottom + 1;
    return {
      rows: rows.length,
      visibleRows: new Set(items.filter((item) => item.bottom <= end).map((item) => Math.round(item.top))).size,
      cut: items.filter((item) => item.top < end - 1 && item.bottom > end + 1).length,
      button: covered,
      coveredToTheEnd: !covered || end > box.bottom || cover.bottom >= box.bottom,
      pageScrollsSideways: document.documentElement.scrollWidth > innerWidth,
      smallestTarget: Math.min(...[...list.querySelectorAll('a')].map((link) => link.getBoundingClientRect().height)),
    };
  });

test('a phone has one row that scrolls sideways, and no button', async ({ page }) => {
  await page.setViewportSize(PHONE);
  await fill(page);
  await expect(page.locator(`${NAV} button`)).toHaveCount(0);
  const row = await seen(page);
  expect(row).toMatchObject({ rows: 1, visibleRows: 1, cut: 0, pageScrollsSideways: false });
  expect(row.smallestTarget).toBeGreaterThanOrEqual(44);
});

for (const width of [768, 1100, 1360]) {
  test(`${width} px has two whole rows and the button, and the script changes nothing about it`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await open(page, false);
    const served = await seen(page);
    expect(served).toMatchObject({ visibleRows: 2, cut: 0, button: true, coveredToTheEnd: true, pageScrollsSideways: false });
    expect(served.rows).toBeGreaterThan(2);
    await page.unrouteAll();
    await fill(page);
    await expect(page.locator(`${NAV} button`)).toBeVisible();
    expect(await seen(page)).toMatchObject({ visibleRows: 2, cut: 0, button: true, coveredToTheEnd: true, pageScrollsSideways: false });
  });
}

test('the keyboard is moved to the first link the button reveals, and a mouse is not', async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await fill(page);
  const button = page.locator(`${NAV} button`);
  await expect(button).toBeVisible();
  const links = page.locator(`${NAV} a`);
  const focused = () => links.evaluateAll((all) => all.indexOf(document.activeElement as HTMLAnchorElement));
  const firstHidden = await links.evaluateAll((all) => {
    const tops = [...new Set(all.map((link) => Math.round(link.closest('li')!.getBoundingClientRect().top)))].sort((a, b) => a - b);
    return all.findIndex((link) => Math.round(link.closest('li')!.getBoundingClientRect().top) === tops[2]);
  });

  await button.focus();
  await page.keyboard.press('Enter');
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  expect(await focused()).toBe(firstHidden);

  await button.focus();
  await page.keyboard.press('Enter');
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await expect(button).toBeFocused();

  await button.click();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await expect(button).toBeFocused();
  await button.click();

  // Tabbing past the second row opens the list too.
  await links.nth(firstHidden - 1).focus();
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.press('Tab');
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  expect(await focused()).toBe(firstHidden);
});

test('without a script every link shows and there is no button', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, viewport: DESKTOP });
  const page = await context.newPage();
  await open(page, true);
  await expect(page.locator(`${NAV} button`)).toBeHidden();
  const box = await page.locator(`${NAV} ul`).boundingBox();
  const last = await page.locator(`${NAV} a`).last().boundingBox();
  const outer = await page.locator(`${NAV} ul`).locator('..').boundingBox();
  expect(last!.y + last!.height).toBeLessThanOrEqual(outer!.y + outer!.height);
  expect(box!.height).toBeLessThanOrEqual(outer!.height);
  await context.close();
});
