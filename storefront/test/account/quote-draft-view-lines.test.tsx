import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildSubmitItems } from '../../components/rfq/RfqDraftView';
import { readRfqDraft, RFQ_DRAFT_STORAGE_KEY, type RfqDraftItem } from '../../lib/rfqDraft';

/**
 * `specs/208-quote-line-editing/` T057 — the customer's own draft never
 * carries the representative's description or separators. The storefront's
 * draft view (`RfqDraftView`) is the browser-held basket of a request not yet
 * sent: it has no server lines, so there is nothing of the representative's to
 * show there. What this pins is the other half of the rule: a stored draft
 * that someone padded with `lineDescription` or `separators` loses both when
 * read, and the body sent on submit carries neither key (security: a customer
 * write carrying them must persist nothing — the backend half is
 * `separators-customer-edit.test.ts`).
 */

function stubStorage(value: unknown): void {
  const store = new Map<string, string>([[RFQ_DRAFT_STORAGE_KEY, JSON.stringify(value)]]);
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, v: string) => store.set(key, v),
      removeItem: (key: string) => store.delete(key),
    },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the customer draft never carries descriptions or separators (208 T057)', () => {
  it('a padded stored draft is read back without them', () => {
    stubStorage([
      { productId: 'p1', slug: 'p1', name: 'Bolt', quantity: 2, lineDescription: 'Injected', separators: [{ title: 'X' }] },
    ]);
    const items = readRfqDraft();
    expect(items).toHaveLength(1);
    expect(Object.keys(items[0]!)).not.toContain('lineDescription');
    expect(Object.keys(items[0]!)).not.toContain('separators');
  });

  it('the submit body picks its keys explicitly: neither lineDescription nor separators is sent', () => {
    const padded = [
      { productId: 'p1', slug: 'p1', name: 'Bolt', quantity: 2, proposedUnitPrice: 5, lineDescription: 'Injected', separators: [] },
    ] as unknown as RfqDraftItem[];
    for (const proposalsAllowed of [true, false]) {
      const body = buildSubmitItems(padded, proposalsAllowed);
      expect(JSON.stringify(body)).not.toMatch(/lineDescription|separators/);
      expect(Object.keys(body[0]!).sort()).toEqual(proposalsAllowed ? ['desiredUnitPrice', 'productId', 'quantity'] : ['productId', 'quantity']);
    }
  });
});
