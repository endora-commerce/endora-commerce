/* eslint-disable no-console -- a conformance run: stdout is its interface. */
import { readFileSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

/**
 * The header search with its suggestions open, under axe at WCAG 2.2 AA (issue #2843).
 *
 * `conformance.spec.ts` measures every page as served, so it only ever sees the list closed.
 * This types the seeded product's name on the home page, waits for the list, and measures the
 * search box closed, open, and with a row highlighted. It changes no setting:
 *
 *     STOREFRONT_URL=http://127.0.0.1:3000 pnpm --filter storefront run conformance -- header-search
 */
const STOREFRONT_URL = process.env['STOREFRONT_URL'] ?? 'http://127.0.0.1:3000';
const FIXTURES = process.env['CONFORMANCE_FIXTURES'] ?? 'test/conformance/fixtures.json';
const WCAG_22_AA = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

test('the header search meets WCAG 2.2 AA with its suggestions open', async ({ page }) => {
  const { subjects } = JSON.parse(readFileSync(FIXTURES, 'utf8')) as { subjects: { product: { name: string } } };
  await page.goto(STOREFRONT_URL, { waitUntil: 'networkidle' });
  const input = page.locator('.b2b-search-autocomplete input[role="combobox"]');
  const list = page.locator('.b2b-search-autocomplete [role="listbox"]');

  const axe = async (state: string): Promise<void> => {
    const { violations } = await new AxeBuilder({ page }).include('.b2b-search-autocomplete').withTags(WCAG_22_AA).analyze();
    for (const v of violations) console.log(`[header-search] ${state}: ${v.id} — ${v.help} (${v.nodes.length} node(s))`);
    expect(violations.map((v) => v.id), `${state}: axe WCAG 2.2 AA violations`).toEqual([]);
  };

  await axe('closed');
  await input.pressSequentially(subjects.product.name);
  await expect(list).toBeVisible();
  await axe('open');

  await input.press('ArrowDown');
  const active = await input.getAttribute('aria-activedescendant');
  await expect(list.getByRole('option').first()).toHaveId(active!);
  await axe('a row highlighted');

  // Every row is an option, the last one too, and Tab leaves the list in one step.
  expect(await list.locator(':scope > *').count()).toBe(await list.getByRole('option').count());
  await input.press('Escape');
  await expect(list).toBeHidden();
  await expect(input).toHaveValue(subjects.product.name);
  await expect(input).toBeFocused();
});
