import { describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { CatalogToolbar } from '../../components/CatalogToolbar';
import { CreditLimitWidget } from '../../components/CreditLimitWidget';
import { strings as rfqDraftStrings } from '../../components/rfq/RfqDraftView';

/**
 * Issue #2436 — a counted sentence on a page whose language the catalogue does
 * not ship (`ja-JP`) reads the English group whole, with English plural rules
 * (spec 206, FR-015). Selecting the form with the reader's rules first picked
 * `.other` for a count of 1 — Japanese has no `one` — and rendered "1 items".
 */
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined }),
  usePathname: () => '/catalog',
}));

const UNSHIPPED = 'ja-JP';

function text(html: string): string {
  return html.replaceAll('<!-- -->', '').replace(/<[^>]+>/g, '');
}

describe('counted sentences for a locale the catalogue does not ship', () => {
  it('CatalogToolbar reads "1 result", not "1 results"', () => {
    const html = renderToString(
      <CatalogToolbar
        shown={1}
        sort="relevance"
        limit={24}
        view="grid"
        baseQuery={{}}
        locale={UNSHIPPED}
        priceOrdering={false}
        priceControlsActive={false}
      />,
    );
    expect(text(html)).toContain('Showing 1–1 result');
    expect(text(html)).not.toContain('1–1 results');
  });

  it('CreditLimitWidget reads "across 1 order", not "across 1 orders"', () => {
    const html = renderToString(
      <CreditLimitWidget timeZone="Europe/Warsaw"
        locale={UNSHIPPED}
        limit={{
          organizationId: 'org-1',
          grantedAmount: 1000,
          availableAmount: 900,
          currency: 'PLN',
          activeReservationCount: 1,
          activeReservations: [],
          grantedAt: '2026-01-01T00:00:00.000Z',
        }}
      />,
    );
    expect(text(html)).toMatch(/reserved across 1 order(?!s)/);
  });

  it('the quote-request draft reads "1 product" and "1 item"', () => {
    const s = rfqDraftStrings(UNSHIPPED);
    expect(s.subheading(1)).toBe('1 product in your request.');
    expect(s.itemCount(1)).toBe('1 item');
    expect(s.itemCount(3)).toBe('3 items');
  });
});
