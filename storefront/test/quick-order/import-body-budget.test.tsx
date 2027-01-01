// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formActionWireBytes } from './form-action-wire';

/**
 * Issue #3729 — the quick-order import sends the uploaded file's contents (base64, in
 * `quickOrderFileContent`) or the pasted list (`csv`) through a server action, and Next refuses an
 * action body past 1 MB before the action runs: the buyer saw Next's generic error. The page now
 * measures the body in the browser before sending; past the 900 KiB budget it sends nothing, says
 * how large a file or list may be and that it can be split, and keeps the file or the text.
 *
 * Every size here is measured with React's real `encodeReply` and Node's real multipart encoder
 * (`./form-action-wire`), at the longest boundary a browser may use (70), never with the helper the
 * page uses.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BUDGET = 900 * 1024;
const BOUNDARY = 70;

let locale = 'en-US';
const redirects: string[] = [];
const EMPTY_IMPORT = {
  recognized: [],
  rejected: [],
  summary: { recognizedCount: 0, rejectedCount: 0, mergedCount: 0, truncated: false },
};
const importQuickOrderCsv = vi.fn(async (..._args: unknown[]) => EMPTY_IMPORT);
const importQuickOrderFile = vi.fn(async (..._args: unknown[]) => EMPTY_IMPORT);

vi.mock('../../lib/api/account', () => ({
  getMe: async () => ({
    customerAccount: {
      organizationRole: { id: 'role-admin', kind: 'administrator', name: 'Administrator' },
      permissions: ['carts.create', 'quote_requests.create'],
    },
    organization: null,
    impersonation: null,
  }),
}));
vi.mock('../../lib/session', () => ({ getSessionCookie: async () => 'session-cookie' }));
vi.mock('../../lib/server-context', () => ({ getServerContext: async () => ({ locale, ctx: { locale } }) }));
vi.mock('../../lib/i18n/navigation', () => ({
  localeRedirect: async (to: string) => void redirects.push(to),
}));
vi.mock('../../lib/api/rfq', () => ({ getRfqById: async () => ({ businessId: 'RFQ-1' }) }));
vi.mock('../../lib/api/quick-order', () => ({
  searchProducts: async () => [],
  buildQuickOrder: async () => ({ target: 'cart', cartId: 'c1', rejected: [] }),
  importQuickOrderCsv: (...args: unknown[]) => importQuickOrderCsv(...args),
  importQuickOrderFile: (...args: unknown[]) => importQuickOrderFile(...args),
}));
vi.mock('../../lib/api/quick-order-preview', () => ({
  readQuickOrderPreview: async () => null,
  writeQuickOrderPreview: async () => true,
  clearQuickOrderPreview: async () => undefined,
}));

const { default: QuickOrderPage } = await import('../../app/(account)/quick-order/page');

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
  Object.defineProperty(window, 'sessionStorage', { value: memoryStorage(), configurable: true });
  locale = 'en-US';
  redirects.length = 0;
  importQuickOrderCsv.mockClear();
  importQuickOrderFile.mockClear();
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  host = null;
  root = null;
});

async function load(): Promise<HTMLElement> {
  const tree = await QuickOrderPage({ searchParams: Promise.resolve({}) });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<>{tree}</>));
  return host;
}

/** Lets the file reader, the submit and the action's transition run. */
async function settle(until: () => boolean = () => false, rounds = 200): Promise<void> {
  for (let i = 0; i < rounds && !until(); i += 1) {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 5)));
  }
}

function formOf(view: HTMLElement, field: string): HTMLFormElement {
  return view.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[name="${field}"]`)!.form!;
}

function alertIn(form: HTMLFormElement): string {
  return form.querySelector('[role="alert"]')?.textContent ?? '';
}

// ---------------------------------------------------------------------------------------------
// The pasted list
// ---------------------------------------------------------------------------------------------

/** A pasted list whose body, as the real encoders send it, is exactly `bytes` long. */
async function pasteForBody(view: HTMLElement, bytes: number): Promise<string> {
  const textarea = view.querySelector<HTMLTextAreaElement>('textarea[name="csv"]')!;
  textarea.value = '';
  const base = await formActionWireBytes(new FormData(textarea.form!), BOUNDARY);
  const text = 'x'.repeat(bytes - base);
  textarea.value = text;
  expect(await formActionWireBytes(new FormData(textarea.form!), BOUNDARY)).toBe(bytes);
  return text;
}

async function paste(view: HTMLElement, text: string): Promise<HTMLTextAreaElement> {
  const textarea = view.querySelector<HTMLTextAreaElement>('textarea[name="csv"]')!;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(textarea, text);
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  });
  return textarea;
}

async function submitPaste(view: HTMLElement): Promise<void> {
  const button = formOf(view, 'csv').querySelector<HTMLButtonElement>('button[type="submit"]')!;
  await act(async () => button.click());
}

describe('quick order — a pasted list past the server action budget (issue #3729)', () => {
  it('imports a list whose body is exactly the budget', async () => {
    const view = await load();
    const text = await pasteForBody(view, BUDGET);
    await paste(view, text);

    await submitPaste(view);
    await settle(() => importQuickOrderCsv.mock.calls.length > 0);

    expect(importQuickOrderCsv).toHaveBeenCalledTimes(1);
    expect(importQuickOrderCsv.mock.calls[0]![1]).toBe(text);
    expect(alertIn(formOf(view, 'csv'))).toBe('');
  });

  it('sends nothing one byte past it, names the limit and keeps the list', async () => {
    const view = await load();
    const text = await pasteForBody(view, BUDGET + 1);
    const room = text.length - 1;
    const textarea = await paste(view, text);

    await submitPaste(view);
    await settle();

    expect(importQuickOrderCsv).not.toHaveBeenCalled();
    expect(redirects).toEqual([]);
    expect(alertIn(textarea.form!)).toBe(
      `The pasted list is larger than ${Math.floor(room / 1024)} KB, the most this page can send. ` +
        'Split it into smaller lists and import them one at a time.',
    );
    expect(textarea.value).toBe(text);
  });

  it('says it in Polish on a Polish storefront', async () => {
    locale = 'pl-PL';
    const view = await load();
    const text = await pasteForBody(view, BUDGET + 1);
    const textarea = await paste(view, text);

    await submitPaste(view);
    await settle();

    expect(importQuickOrderCsv).not.toHaveBeenCalled();
    expect(alertIn(textarea.form!)).toBe(
      `Wklejona lista jest większa niż ${Math.floor((text.length - 1) / 1024)} KB, czyli więcej, niż ta strona może wysłać. ` +
        'Podziel ją na mniejsze listy i zaimportuj je po kolei.',
    );
  });
});

// ---------------------------------------------------------------------------------------------
// The uploaded file
// ---------------------------------------------------------------------------------------------

const FILE_NAME = 'zamówienie.csv';

/**
 * The largest file whose body fits the budget: the dropzone sends it as base64, four characters
 * for every three bytes. Both sides of the bound are confirmed with the real encoders.
 */
async function largestFittingFile(view: HTMLElement): Promise<number> {
  const form = formOf(view, 'quickOrderFileContent');
  const fields = (content: string): FormData => {
    const data = new FormData(form);
    data.set('quickOrderFilename', FILE_NAME);
    data.set('quickOrderFileContent', content);
    return data;
  };
  const room = BUDGET - (await formActionWireBytes(fields(''), BOUNDARY));
  const largest = 3 * Math.floor(room / 4);
  const base64 = (size: number) => Buffer.alloc(size, 'x').toString('base64');
  expect(await formActionWireBytes(fields(base64(largest)), BOUNDARY)).toBeLessThanOrEqual(BUDGET);
  expect(await formActionWireBytes(fields(base64(largest + 1)), BOUNDARY)).toBeGreaterThan(BUDGET);
  return largest;
}

async function choose(view: HTMLElement, size: number): Promise<void> {
  const input = view.querySelector<HTMLInputElement>('input[type="file"]')!;
  const file = new File(['x'.repeat(size)], FILE_NAME, { type: 'text/csv' });
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
}

describe('quick order — an uploaded file past the server action budget (issue #3729)', () => {
  it('imports the largest file that fits', async () => {
    const view = await load();
    const size = await largestFittingFile(view);

    await choose(view, size);
    await settle(() => importQuickOrderFile.mock.calls.length > 0);

    expect(importQuickOrderFile).toHaveBeenCalledTimes(1);
    expect(importQuickOrderFile.mock.calls[0]![1]).toBe(FILE_NAME);
    expect(Buffer.from(importQuickOrderFile.mock.calls[0]![2] as string, 'base64').byteLength).toBe(size);
    expect(alertIn(formOf(view, 'quickOrderFileContent'))).toBe('');
  });

  it('sends nothing for a byte more, names the limit and keeps the file chosen', async () => {
    const view = await load();
    const size = await largestFittingFile(view);
    const form = formOf(view, 'quickOrderFileContent');

    await choose(view, size + 1);
    await settle(() => alertIn(form) !== '');
    await settle(undefined, 10);

    expect(importQuickOrderFile).not.toHaveBeenCalled();
    expect(redirects).toEqual([]);
    expect(alertIn(form)).toBe(
      `The file is larger than ${Math.floor(size / 1024)} KB, the most this page can send. ` +
        'Split it into smaller files and import them one at a time.',
    );
    expect(form.textContent).toContain(`Selected: ${FILE_NAME}`);
    expect(form.querySelector<HTMLInputElement>('input[name="quickOrderFilename"]')!.value).toBe(FILE_NAME);
  });

  it('imports a smaller file chosen after the refusal, and the sentence goes', async () => {
    const view = await load();
    const size = await largestFittingFile(view);
    const form = formOf(view, 'quickOrderFileContent');

    await choose(view, size + 1);
    await settle(() => alertIn(form) !== '');
    await choose(view, 1024);
    await settle(() => importQuickOrderFile.mock.calls.length > 0);

    expect(importQuickOrderFile).toHaveBeenCalledTimes(1);
    expect(alertIn(form)).toBe('');
  });

  it('says it in Polish on a Polish storefront', async () => {
    locale = 'pl-PL';
    const view = await load();
    const size = await largestFittingFile(view);
    const form = formOf(view, 'quickOrderFileContent');

    await choose(view, size + 1);
    await settle(() => alertIn(form) !== '');

    expect(importQuickOrderFile).not.toHaveBeenCalled();
    expect(alertIn(form)).toBe(
      `Plik jest większy niż ${Math.floor(size / 1024)} KB, czyli więcej, niż ta strona może wysłać. ` +
        'Podziel go na mniejsze pliki i zaimportuj je po kolei.',
    );
  });

  it('keeps the announcement region on the page before it has anything to say', async () => {
    const view = await load();
    for (const field of ['csv', 'quickOrderFileContent']) {
      expect(formOf(view, field).querySelector('[role="alert"]')).not.toBeNull();
      expect(alertIn(formOf(view, field))).toBe('');
    }
  });
});
