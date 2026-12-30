// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const read = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => '/quote-request',
  useParams: () => ({}),
}));
vi.mock('../../app/(commerce)/quote-request/actions', () => ({ readDraftProducts: read, submitQuoteRequest: vi.fn() }));

import { RfqDraftView } from '../../components/rfq/RfqDraftView';
import { RFQ_DRAFT_STORAGE_KEY } from '../../lib/rfqDraft';

/** Issue #3855 — the quote form names a line's variant by what it is chosen by, beside its SKU. */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;

beforeEach(() => {
  window.localStorage.setItem(
    RFQ_DRAFT_STORAGE_KEY,
    JSON.stringify([
      { productId: 'p1', variantId: 'v1', variantSku: 'TEE-B', slug: 'tee', name: 'Tee', unitPrice: null, quantity: 3 },
      { productId: 'p1', variantId: 'v2', variantSku: 'TEE-X', slug: 'tee', name: 'Tee', unitPrice: null, quantity: 1 },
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

it('names each variant that has a name, and keeps the SKU of both', async () => {
  read.mockResolvedValue({ minimums: { tee: null }, variantNames: { v1: 'Kolor: Niebieski · Rozmiar: M' } });
  await act(async () => root.render(<RfqDraftView locale="pl-PL" priceProposalsAllowed />));
  expect(read).toHaveBeenCalledWith(['tee'], ['v1', 'v2']);
  expect(host.textContent!.split('Kolor: Niebieski · Rozmiar: M')).toHaveLength(2);
  expect(host.textContent).toContain('TEE-B');
  expect(host.textContent).toContain('TEE-X');
});
