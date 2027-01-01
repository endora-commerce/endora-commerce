// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Issue #943 — a quote request past its size limit is refused `413 QUOTE_REQUEST_TOO_LARGE`, with
 * a sentence telling the buyer to shorten the notes or split the quote. The draft shows that
 * sentence where it shows every refusal, and keeps what the buyer typed: the lines, their prices
 * and the request's note stay on the form and in the stored draft, so the buyer can shorten them.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SENTENCE = 'This quote request is too large to send. Shorten the notes, or split it into several quote requests.';
const pushed: string[] = [];

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: (to: string) => void pushed.push(to) }) }));
vi.mock('../../app/(commerce)/quote-request/actions', () => ({
  readDraftProducts: async () => ({ minimums: {}, variantNames: {} }),
  submitQuoteRequest: async () => ({ ok: false, reason: 'error', message: SENTENCE }),
}));

const { RfqDraftView } = await import('../../components/rfq/RfqDraftView');
const { RFQ_DRAFT_STORAGE_KEY, readRfqDraft, readRfqDraftNote } = await import('../../lib/rfqDraft');

let host: HTMLElement | null = null;
let root: Root | null = null;

const LINES = [
  { productId: 'prod-1', slug: 'widget', name: 'Widget', quantity: 3, proposedUnitPrice: 12.5 },
  { productId: 'prod-2', slug: 'gadget', name: 'Gadget', quantity: 5 },
];

function memoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    key: (i: number) => [...store.keys()][i] ?? null,
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
  };
}

beforeEach(() => {
  Object.defineProperty(window, 'localStorage', { value: memoryStorage(), configurable: true });
  window.localStorage.setItem(RFQ_DRAFT_STORAGE_KEY, JSON.stringify(LINES));
  pushed.length = 0;
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  host = null;
  root = null;
});

describe('the quote-request draft — a request too large to send (issue #943)', () => {
  it('shows the sentence and keeps the lines, their prices and the request note', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root!.render(<RfqDraftView locale="en-US" priceProposalsAllowed />));

    const note = host.querySelector<HTMLTextAreaElement>('#rfq-note')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    act(() => {
      setter.call(note, 'Dostawa na bramę północną.');
      note.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const submit = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Submit quote request')!;
    await act(async () => submit.click());

    expect(host.querySelector('[role="alert"]')?.textContent).toContain(SENTENCE);
    expect(pushed).toEqual([]);
    expect(host.querySelector<HTMLTextAreaElement>('#rfq-note')!.value).toBe('Dostawa na bramę północną.');
    expect(readRfqDraftNote()).toBe('Dostawa na bramę północną.');
    expect(readRfqDraft()).toEqual([
      expect.objectContaining({ productId: 'prod-1', quantity: 3, proposedUnitPrice: 12.5 }),
      expect.objectContaining({ productId: 'prod-2', quantity: 5 }),
    ]);
    expect(host.textContent).toContain('Widget');
    expect(host.textContent).toContain('Gadget');
    // The submit is offered again once the buyer has shortened the request.
    expect(submit.disabled).toBe(false);
  });
});
