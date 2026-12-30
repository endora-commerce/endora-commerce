// @vitest-environment jsdom
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * PR #3716 review (issue #943) — the draft is submitted through a server action, and Next refuses
 * an action body past its own limit (1 MB by default, `next.config.js` sets none) before the
 * action runs: the buyer saw Next's production placeholder ("An error occurred in the Server
 * Components render…") and the API was never reached. So the draft measures what it is about to
 * send, and past {@link SERVER_ACTION_BODY_BUDGET_BYTES} shows the API's own too-large sentence,
 * sends nothing and keeps everything typed. An action that fails before it answers (a rejected
 * promise, a network error) shows the draft's generic sentence instead of the error's text.
 *
 * The sizes here are measured with React's own `encodeReply` — the encoder Next's client calls
 * for a server action's arguments — and never with the helper under test.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TOO_LARGE_EN = 'This quote request is too large to send. Shorten the notes, or split it into several quote requests.';
const TOO_LARGE_PL = 'To zapytanie ofertowe jest za duże, aby je wysłać. Skróć uwagi albo podziel je na kilka zapytań ofertowych.';
const GENERIC_EN = 'Could not submit the quote request.';
const GENERIC_PL = 'Nie udało się złożyć zapytania ofertowego.';

const pushed: string[] = [];
const submitQuoteRequest = vi.fn();

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: (to: string) => void pushed.push(to) }) }));
vi.mock('../../app/(commerce)/quote-request/actions', () => ({
  readDraftProducts: async () => ({ minimums: {}, variantNames: {} }),
  submitQuoteRequest: (...args: unknown[]) => submitQuoteRequest(...args),
}));

const { RfqDraftView, buildSubmitItems } = await import('../../components/rfq/RfqDraftView');
const { RFQ_DRAFT_STORAGE_KEY, RFQ_DRAFT_NOTE_STORAGE_KEY, readRfqDraft, readRfqDraftNote } = await import('../../lib/rfqDraft');
const { SERVER_ACTION_BODY_BUDGET_BYTES, serverActionBodyBytes } = await import('../../lib/server-action-body');

const { encodeReply } = createRequire(import.meta.url)('next/dist/compiled/react-server-dom-webpack/client.edge') as {
  encodeReply: (value: unknown) => Promise<string | FormData>;
};

/** The bytes Next's client puts on the wire for these action arguments. */
async function wireBytes(args: unknown[]): Promise<number> {
  const body = await encodeReply(args);
  if (typeof body !== 'string') throw new Error('expected a text body: the draft sends no files');
  return new TextEncoder().encode(body).byteLength;
}

/** 1,000 lines, as many as a quote request takes, each with a proposed price. */
const LINES = Array.from({ length: 1000 }, (_, i) => ({
  productId: `0b6f3a1e-7c2d-4e5f-8a9b-${String(i).padStart(12, '0')}`,
  slug: `scale-product-${i}`,
  name: `Scale product ${i}`,
  unitPrice: { amount: 12.5, currency: 'PLN' },
  proposedUnitPrice: 11.25,
  quantity: 3,
}));

/** An ASCII note whose submit body, as Next encodes it, is exactly `bytes` long. */
async function noteForBody(bytes: number): Promise<string> {
  const items = buildSubmitItems(LINES, true);
  const base = await wireBytes([{ headerNote: 'x', items }]);
  const note = 'x'.repeat(bytes - base + 1);
  expect(await wireBytes([{ headerNote: note, items }])).toBe(bytes);
  return note;
}

let host: HTMLElement | null = null;
let root: Root | null = null;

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
  submitQuoteRequest.mockReset();
  submitQuoteRequest.mockResolvedValue({ ok: true, id: 'rfq-1' });
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  host = null;
  root = null;
});

async function renderDraft(locale = 'en-US'): Promise<HTMLElement> {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<RfqDraftView locale={locale} priceProposalsAllowed />));
  return host;
}

async function submit(view: HTMLElement, label: string): Promise<HTMLButtonElement> {
  const button = [...view.querySelectorAll('button')].find((b) => b.textContent === label)!;
  await act(async () => button.click());
  return button;
}

describe('serverActionBodyBytes — what the draft measures (PR #3716 review)', () => {
  it('is the byte length Next sends for the action arguments', async () => {
    const args = [{ headerNote: 'Dostawa na bramę północną — 😀 "pilne"\n', items: buildSubmitItems(LINES, true) }];
    expect(serverActionBodyBytes(args)).toBe(await wireBytes(args));
  });

  it('counts a note that begins with "$" as Next escapes it', async () => {
    const args = [{ headerNote: '$100 off, please', items: buildSubmitItems(LINES.slice(0, 3), false) }];
    expect(serverActionBodyBytes(args)).toBe(await wireBytes(args));
  });

  it('keeps a reserve under Next’s 1 MB default, which next.config.js does not change', () => {
    expect(SERVER_ACTION_BODY_BUDGET_BYTES).toBe(900 * 1024);
    expect(SERVER_ACTION_BODY_BUDGET_BYTES).toBeLessThan(1024 * 1024);
    expect(readFileSync(resolve(import.meta.dirname, '../../next.config.js'), 'utf8')).not.toMatch(/bodySizeLimit/);
  });
});

describe('the quote-request draft — a body past the server action budget (PR #3716 review)', () => {
  it('sends a draft whose body is exactly the budget', async () => {
    window.localStorage.setItem(RFQ_DRAFT_NOTE_STORAGE_KEY, await noteForBody(SERVER_ACTION_BODY_BUDGET_BYTES));
    const view = await renderDraft();

    await submit(view, 'Submit quote request');

    expect(submitQuoteRequest).toHaveBeenCalledTimes(1);
    expect(view.querySelector('[role="alert"]')).toBeNull();
    expect(pushed).toEqual(['/quote-requests/success?id=rfq-1']);
  });

  it('sends nothing one byte past it, shows the too-large sentence and keeps the draft', async () => {
    const note = await noteForBody(SERVER_ACTION_BODY_BUDGET_BYTES + 1);
    window.localStorage.setItem(RFQ_DRAFT_NOTE_STORAGE_KEY, note);
    const view = await renderDraft();

    const button = await submit(view, 'Submit quote request');

    expect(submitQuoteRequest).not.toHaveBeenCalled();
    expect(view.querySelector('[role="alert"]')?.textContent).toBe(TOO_LARGE_EN);
    expect(pushed).toEqual([]);
    expect(view.querySelector<HTMLTextAreaElement>('#rfq-note')!.value).toBe(note);
    expect(readRfqDraftNote()).toBe(note);
    expect(readRfqDraft()).toHaveLength(1000);
    expect(view.querySelectorAll('input[aria-label="Quantity"]')).toHaveLength(1000);
    expect(button.disabled).toBe(false);
  });

  it('says it in Polish on a Polish storefront', async () => {
    window.localStorage.setItem(RFQ_DRAFT_NOTE_STORAGE_KEY, await noteForBody(SERVER_ACTION_BODY_BUDGET_BYTES + 1));
    const view = await renderDraft('pl-PL');

    await submit(view, 'Złóż zapytanie ofertowe');

    expect(submitQuoteRequest).not.toHaveBeenCalled();
    expect(view.querySelector('[role="alert"]')?.textContent).toBe(TOO_LARGE_PL);
  });
});

describe('the quote-request draft — an action that fails before it answers (PR #3716 review)', () => {
  it.each([
    ['a rejected action', new Error('An error occurred in the Server Components render. The specific message is omitted in production builds.')],
    ['a network error', new TypeError('Failed to fetch')],
  ])('%s shows the generic sentence and keeps the draft', async (_case, failure) => {
    submitQuoteRequest.mockRejectedValue(failure);
    window.localStorage.setItem(RFQ_DRAFT_NOTE_STORAGE_KEY, 'Dostawa na bramę północną.');
    const view = await renderDraft();

    const button = await submit(view, 'Submit quote request');

    expect(submitQuoteRequest).toHaveBeenCalledTimes(1);
    expect(view.querySelector('[role="alert"]')?.textContent).toBe(GENERIC_EN);
    expect(pushed).toEqual([]);
    expect(view.querySelector<HTMLTextAreaElement>('#rfq-note')!.value).toBe('Dostawa na bramę północną.');
    expect(readRfqDraftNote()).toBe('Dostawa na bramę północną.');
    expect(readRfqDraft()).toHaveLength(1000);
    expect(button.disabled).toBe(false);
    expect(button.textContent).toBe('Submit quote request');
  });

  it('says it in Polish on a Polish storefront', async () => {
    submitQuoteRequest.mockRejectedValue(new TypeError('Failed to fetch'));
    const view = await renderDraft('pl-PL');

    await submit(view, 'Złóż zapytanie ofertowe');

    expect(view.querySelector('[role="alert"]')?.textContent).toBe(GENERIC_PL);
  });
});
