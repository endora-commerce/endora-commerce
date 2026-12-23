import { describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { CatalogToolbar } from '../../components/CatalogToolbar';

/**
 * Issue #1326 — the toolbar's range line on an empty listing.
 *
 * It printed `1–{shown}` whatever `shown` was, so a search with no hit read
 * "Showing 1–0 results" ("Wyświetlono 1–0 wyników") above the empty state. An
 * empty listing has no range: the line says how many results there are.
 */
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined }),
  usePathname: () => '/search',
}));

function rangeLine(shown: number, locale: string, paging: { page?: number; limit?: 24 | 48 | 96 } = {}): string {
  const html = renderToString(
    <CatalogToolbar
      shown={shown}
      {...(paging.page !== undefined ? { page: paging.page } : {})}
      sort="relevance"
      limit={paging.limit ?? 24}
      view="grid"
      baseQuery={{ q: 'bearing' }}
      locale={locale}
      priceOrdering={false}
      priceControlsActive={false}
    />,
  ).replaceAll('<!-- -->', '');
  const match = /<span class="max-md:text-\[12px\]">(.*?)<\/span><\/div>/.exec(html);
  if (!match?.[1]) throw new Error(`no range line in ${html}`);
  return match[1].replace(/<[^>]+>/g, '');
}

describe('CatalogToolbar — the range line', () => {
  it.each([
    ['en-US', '0 results'],
    ['pl-PL', '0 wyników'],
  ])('reads a count, not a range, on an empty listing (%s: "%s")', (locale, expected) => {
    const line = rangeLine(0, locale);
    expect(line).toBe(expected);
    expect(line).not.toContain('1–0');
  });

  it.each([
    ['en-US', 'Showing 1–12 results'],
    ['pl-PL', 'Wyświetlono 1–12 wyników'],
  ])('keeps the range when there are results (%s)', (locale, expected) => {
    expect(rangeLine(12, locale)).toBe(expected);
  });
});

/**
 * `specs/221-numbered-pagination/` FR-015 — on page N of a numbered listing the
 * line shows the page's own positions in the whole listing.
 */
describe('CatalogToolbar — the range line on a numbered page (FR-015)', () => {
  it.each([
    ['en-US', 'Showing 25–48 results'],
    ['pl-PL', 'Wyświetlono 25–48 wyników'],
  ])('page 2 of 24 a page shows 25–48 (%s)', (locale, expected) => {
    expect(rangeLine(24, locale, { page: 2, limit: 24 })).toBe(expected);
  });

  it('a short last page ends at its last position', () => {
    expect(rangeLine(5, 'en-US', { page: 3, limit: 48 })).toBe('Showing 97–101 results');
  });

  it('page 1, or no page, starts at 1 as before', () => {
    expect(rangeLine(24, 'en-US', { page: 1, limit: 24 })).toBe('Showing 1–24 results');
    expect(rangeLine(24, 'en-US', { limit: 48 })).toBe('Showing 1–24 results');
  });
});
