// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QUOTE_REQUEST_NOTE_MAX } from '@endora-commerce/contracts';

/**
 * Issue #3700 — the quote-request draft's note is held to the length the API accepts
 * (`QUOTE_REQUEST_NOTE_MAX`), and the limit is said under the field, which points at it.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }) }));
vi.mock('../../app/(commerce)/quote-request/actions', () => ({
  readDraftProducts: async () => ({ minimums: {}, variantNames: {} }),
  submitQuoteRequest: async () => ({ ok: true, id: 'rfq-1' }),
}));

const { RfqDraftView } = await import('../../components/rfq/RfqDraftView');
const { RFQ_DRAFT_STORAGE_KEY } = await import('../../lib/rfqDraft');

let host: HTMLElement | null = null;
let root: Root | null = null;

/** An in-memory `Storage`: under this jsdom the window's own is not there. */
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

async function mount(locale: 'en-US' | 'pl-PL'): Promise<HTMLElement> {
  window.localStorage.setItem(
    RFQ_DRAFT_STORAGE_KEY,
    JSON.stringify([{ productId: 'prod-1', slug: 'widget', name: 'Widget', quantity: 3 }]),
  );
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<RfqDraftView locale={locale} priceProposalsAllowed />));
  return host;
}

/** The hint the note field names as its description. */
function hintOf(el: HTMLElement): string {
  const field = el.querySelector<HTMLTextAreaElement>('#rfq-note')!;
  const id = field.getAttribute('aria-describedby');
  expect(id).toBeTruthy();
  return el.ownerDocument.getElementById(id!)!.textContent ?? '';
}

beforeEach(() => {
  Object.defineProperty(window, 'localStorage', { value: memoryStorage(), configurable: true });
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  host = null;
  root = null;
});

describe('the quote-request draft note’s limit (issue #3700)', () => {
  it('takes no more characters than the API accepts', async () => {
    const el = await mount('en-US');
    expect(QUOTE_REQUEST_NOTE_MAX).toBe(2000);
    expect(el.querySelector<HTMLTextAreaElement>('#rfq-note')!.maxLength).toBe(QUOTE_REQUEST_NOTE_MAX);
  });

  it('says the limit under the field, in English', async () => {
    expect(hintOf(await mount('en-US'))).toBe('Up to 2,000 characters.');
  });

  it('says the limit under the field, in Polish', async () => {
    // Polish groups no four-digit number: 2000, not 2 000.
    expect(hintOf(await mount('pl-PL'))).toMatch(/^Maksymalnie 2\s?000 znaków\.$/u);
  });
});
