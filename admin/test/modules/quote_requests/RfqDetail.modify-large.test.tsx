import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PRICE_BOOK_MAX_RESOLVE_LINES } from '@endora-commerce/contracts';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import {
  RESOLVE_URL,
  probeCalls,
  renderRfqDetail,
  rfqPayloadWithLines,
  BUNDLE,
  type ExtraLine,
  type ProbeRequest,
} from './rfq-reference-fixtures';

const getSpy = vi.fn();
const postSpy = vi.fn();
const patchSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: (...args: unknown[]) => postSpy(...args),
      put: vi.fn(),
      patch: (...args: unknown[]) => patchSpy(...args),
      delete: vi.fn(),
    },
  };
});

vi.mock('@endora-commerce/admin-kit/components', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/components')>(
    '@endora-commerce/admin-kit/components',
  );
  return { ...actual, CustomFieldValuesPanel: () => null, ProductPicker: () => null };
});

const { RfqDetail } = await import('../../../../packages/modules/quote_requests/src/admin/pages/RfqDetail');

const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const REFERENCE = { amount: 1, currency: 'PLN', capturedAt: '2026-10-01T10:00:00.000Z' };

/** Lines no price is defined on: neither agreed nor proposed, so the edit form prefills them. */
function unpricedLines(count: number, withReference = false): ExtraLine[] {
  return Array.from({ length: count }, (_, i) => ({
    id: uuid(10000 + i),
    productId: uuid(20000 + i),
    productName: `Line ${i}`,
    quantity: i + 1,
    desiredUnitPrice: null,
    agreedUnitPrice: null,
    ...(withReference ? { referencePrice: REFERENCE } : {}),
  }));
}

/** Line `i` costs `i.37 PLN`: an answer is recognisable as its own line's. */
function priceFor(productId: string): string {
  return `${Number(productId.slice(-5)) - 20000}.37`;
}

/** Every line of the request answered — in reverse order, so an answer is matched by its key. */
function probeResponse(body: ProbeRequest): { data: unknown[] } {
  return {
    data: body.lines
      .map((line) => ({
        key: line.key,
        price: { amount: priceFor(line.productId), currency: 'PLN', source: 'buyer' },
        explanation: { tier: 'buyer', precedenceVersion: 1 },
      }))
      .reverse(),
  };
}

function serve(payload: Record<string, unknown>): void {
  getSpy.mockImplementation((url: string) =>
    Promise.resolve(url.startsWith('/api/v1/admin/quote-requests/') ? { data: structuredClone(payload) } : { data: {} }),
  );
}

/** The edit form's agreed-price inputs, by the line's number. */
function agreedInputs(): Map<number, HTMLInputElement> {
  const inputs = new Map<number, HTMLInputElement>();
  for (const group of document.querySelectorAll<HTMLElement>('[data-testid="rfq-modify-panel"] [role="group"]')) {
    const match = /^Line (\d+)$/.exec(group.getAttribute('aria-label') ?? '');
    const input = group.querySelector<HTMLInputElement>('input[aria-label="rfq.detail.modify.agreedUnitPrice"]');
    if (match && input) inputs.set(Number(match[1]), input);
  }
  return inputs;
}

beforeEach(() => {
  getSpy.mockReset();
  postSpy.mockReset();
  patchSpy.mockReset();
  postSpy.mockImplementation((url: string, body: ProbeRequest) =>
    Promise.resolve(url === RESOLVE_URL ? probeResponse(body) : { data: {} }),
  );
});

/**
 * Issue #943 — the edit form of a 1,000-line quote. Its agreed-price prefill asked one request per
 * line with no limit; it now goes through the Overview's batched helper, in chunks of at most
 * `PRICE_BOOK_MAX_RESOLVE_LINES`, one form update per chunk, every line prefilled with its own
 * line's price. A chunk that fails leaves only its own lines empty.
 */
describe('RfqDetail Modify — a 1,000-line quote', () => {
  it('prefills every agreed price of 1,000 lines without reference prices, asking in chunks of at most 200', async () => {
    serve(rfqPayloadWithLines(unpricedLines(1000)));
    renderRfqDetail(RfqDetail, 'en', BUNDLE, { search: '?tab=modify' });
    await waitFor(
      () => {
        const inputs = agreedInputs();
        expect(inputs.size).toBe(1000);
        for (let i = 0; i < 1000; i += 1) expect(inputs.get(i)!.value, `line ${i}`).toBe(`${i}.37`);
      },
      { timeout: 30_000 },
    );
    const calls = probeCalls(postSpy);
    for (const call of calls) expect(call.lines.length).toBeLessThanOrEqual(PRICE_BOOK_MAX_RESOLVE_LINES);
    // The Overview's probe and the prefill, five chunks each; StrictMode's aborted first run may
    // double that, but never one call per line.
    expect(calls.length).toBeLessThanOrEqual(4 * Math.ceil(1000 / PRICE_BOOK_MAX_RESOLVE_LINES));
  }, 60_000);

  it('a chunk that fails leaves its own lines empty and prefills every other line with its own price', async () => {
    const lines = unpricedLines(450);
    serve(rfqPayloadWithLines(lines));
    const failing = lines[250]!.productId;
    postSpy.mockImplementation((url: string, body: ProbeRequest) => {
      if (url !== RESOLVE_URL) return Promise.resolve({ data: {} });
      if (body.lines.some((line) => line.productId === failing)) return Promise.reject(new Error('boom'));
      return Promise.resolve(probeResponse(body));
    });
    renderRfqDetail(RfqDetail, 'en', BUNDLE, { search: '?tab=modify' });
    await waitFor(() => expect(agreedInputs().get(449)?.value).toBe('449.37'), { timeout: 10_000 });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const failed = new Set(
      probeCalls(postSpy)
        .filter((call) => call.lines.some((line) => line.productId === failing))
        .flatMap((call) => call.lines.map((line) => line.productId)),
    );
    expect(failed.size).toBeGreaterThan(1);
    const inputs = agreedInputs();
    for (let i = 0; i < 450; i += 1) {
      expect(inputs.get(i)!.value, `line ${i}`).toBe(failed.has(lines[i]!.productId) ? '' : `${i}.37`);
    }
  }, 30_000);

  it('mounts the form once on a quote not shared yet: the prefill is asked once', async () => {
    // Quote B — created by the operator, not shared yet. The lines carry a stored reference, so
    // the Overview asks nothing; only the edit form's prefill asks.
    serve({ ...rfqPayloadWithLines(unpricedLines(3, true)), sharedWithCustomer: false, shareValidityDays: 14 });
    renderRfqDetail(RfqDetail, 'en', BUNDLE, { search: '?tab=modify', strict: false });
    await waitFor(() => expect(agreedInputs().get(2)?.value).toBe('2.37'));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(probeCalls(postSpy)).toHaveLength(1);
    expect(probeCalls(postSpy)[0]!.lines).toHaveLength(3);
  });

  it('a save refused 413 QUOTE_REQUEST_TOO_LARGE says why and keeps the draft', async () => {
    const sentence = 'This quote request is too large to send. Shorten the notes, or split it into several quote requests.';
    serve(rfqPayloadWithLines(unpricedLines(2, true)));
    patchSpy.mockRejectedValue(new ApiError(413, { error: { code: 'QUOTE_REQUEST_TOO_LARGE', message: sentence } }));
    renderRfqDetail(RfqDetail, 'en', BUNDLE, { search: '?tab=modify' });
    await waitFor(() => expect(agreedInputs().get(1)?.value).toBe('1.37'));
    const user = userEvent.setup();
    const agreed = agreedInputs().get(0)!;
    await user.clear(agreed);
    await user.type(agreed, '9.5');
    const note = document.getElementById('modify-note') as HTMLTextAreaElement;
    await user.type(note, 'Rabat za ilość.');

    await user.click(screen.getByRole('button', { name: 'rfq.detail.modify.saveRevision' }));
    await waitFor(() => expect(patchSpy).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByText(sentence)).toBeInTheDocument());
    expect(screen.getByText(sentence).closest('[role="alert"]')).not.toBeNull();
    expect(agreedInputs().get(0)!.value).toBe('9.5');
    expect(agreedInputs().get(1)!.value).toBe('1.37');
    expect((document.getElementById('modify-note') as HTMLTextAreaElement).value).toBe('Rabat za ilość.');
  });
});
