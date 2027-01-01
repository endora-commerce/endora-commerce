// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => '/quote-request',
  useParams: () => ({}),
}));
vi.mock('../../app/(commerce)/quote-request/actions', () => ({
  readDraftProducts: async () => ({ minimums: {}, variantNames: {} }),
  submitQuoteRequest: vi.fn(),
}));

import { RfqDraftView } from '../../components/rfq/RfqDraftView';
import { RFQ_DRAFT_STORAGE_KEY } from '../../lib/rfqDraft';

/**
 * Issue #3259 — the quote basket holds net amounts and says so, in the words
 * and the format of the page's language, whatever the shop shows elsewhere.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;

beforeEach(() => {
  window.localStorage.setItem(
    RFQ_DRAFT_STORAGE_KEY,
    JSON.stringify([
      { productId: 'p1', slug: 'drill', name: 'Drill', unitPrice: { amount: 14.49, currency: 'PLN' }, quantity: 3 },
    ]),
  );
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  window.localStorage.clear();
});

async function text(locale: string, priceProposalsAllowed = true): Promise<string> {
  await act(async () => root.render(<RfqDraftView locale={locale} priceProposalsAllowed={priceProposalsAllowed} />));
  return (host.textContent ?? '').replace(/\u00a0/g, ' ');
}

describe('the quote basket says its amounts are net (issue #3259)', () => {
  it('in Polish', async () => {
    const page = await text('pl-PL');
    expect(page).toContain('14,49 zł netto / szt.');
    expect(page).toContain('43,47 zł netto');
    expect(page).toContain('Proponowana cena netto');
    expect(page).toContain('Szacowana wartość netto43,47 zł');
    expect(host.querySelector('input[aria-label="Proponowana cena netto"]')).not.toBeNull();
  });

  it('in English, with the amounts in the English format', async () => {
    const page = await text('en-US');
    expect(page).toContain('PLN 14.49 net / pc.');
    expect(page).toContain('PLN 43.47 net');
    expect(page).toContain('Proposed price net');
    expect(page).toContain('Estimated total netPLN 43.47');
  });

  it('beside the catalogue price of a buyer who may not propose one', async () => {
    const page = await text('pl-PL', false);
    expect(page).toContain('Cena katalogowa netto14,49 zł');
    expect(page).not.toContain('Proponowana cena');
  });

  // On a phone the row has three columns and the first is as wide as the picture.
  it('gives the price field more than the picture column on a phone', async () => {
    await text('pl-PL');
    expect(host.querySelector('input[inputmode="decimal"]')?.closest('label')?.className).toContain('max-[720px]:col-span-2');
  });

  it('and puts no such word beside a price on request', async () => {
    window.localStorage.setItem(
      RFQ_DRAFT_STORAGE_KEY,
      JSON.stringify([{ productId: 'p1', slug: 'drill', name: 'Drill', unitPrice: null, quantity: 1 }]),
    );
    const page = await text('pl-PL');
    expect(page).toContain('Cena na zapytanie / szt.');
    expect(page).not.toMatch(/(zapytanie|—) netto/);
  });
});
