import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { PRICE_BOOK_MAX_RESOLVE_LINES } from '@endora-commerce/contracts';
import {
  RESOLVE_URL,
  probeCalls,
  renderRfqDetail,
  rfqPayloadWithLines,
  type ExtraLine,
  type ProbeRequest,
} from './rfq-reference-fixtures';
import { answerConfirm } from '../../helpers/confirm-dialog';

const getSpy = vi.fn();
const postSpy = vi.fn();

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
      patch: vi.fn(),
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

function lines(count: number): ExtraLine[] {
  return Array.from({ length: count }, (_, i) => ({
    id: uuid(10000 + i),
    productId: uuid(20000 + i),
    productName: `Line ${i}`,
    quantity: i + 1,
  }));
}

/** The lines the probes asked about so far, as `{ productId, quantity }`, in the order asked. */
function probes(): Array<{ productId: string; quantity: string | null }> {
  return probeCalls(postSpy).flatMap((request) =>
    request.lines.map((line) => ({ productId: line.productId, quantity: String(line.quantity) })),
  );
}

function detailCalls(): number {
  return getSpy.mock.calls.filter((c) => String(c[0]).startsWith('/api/v1/admin/quote-requests/')).length;
}

/**
 * The probe answer: a price derived from the product, so each line's cell is recognisable — line
 * `i` costs `i.37 PLN`, an amount no other cell of the row shows.
 */
function priceFor(productId: string): { amount: string; currency: string } {
  return { amount: `${Number(productId.slice(-5)) - 20000}.37`, currency: 'PLN' };
}

/** Answers every line of a request — in reverse order, so an answer is matched by its key, never by its position. */
function probeResponse(body: ProbeRequest, omit: ReadonlySet<string> = new Set()): { data: unknown[] } {
  return {
    data: body.lines
      .filter((line) => !omit.has(line.productId))
      .map((line) => ({
        key: line.key,
        price: { ...priceFor(line.productId), source: 'buyer' },
        explanation: { tier: 'buyer', precedenceVersion: 1 },
      }))
      .reverse(),
  };
}

/** Approve and the other writes answer empty; the price explanation answers a price per product. */
function installPost(): void {
  postSpy.mockImplementation((url: string, body: ProbeRequest) =>
    Promise.resolve(url === RESOLVE_URL ? probeResponse(body) : { data: {} }),
  );
}

function serve(payload: Record<string, unknown>): void {
  getSpy.mockImplementation((url: string) =>
    Promise.resolve(url.startsWith('/api/v1/admin/quote-requests/') ? { data: structuredClone(payload) } : { data: {} }),
  );
}

/** The Overview's line rows, by the line's number. */
function rowsByLine(): Map<number, HTMLElement> {
  const rows = new Map<number, HTMLElement>();
  for (const row of document.querySelectorAll<HTMLElement>('tr')) {
    const name = row.querySelector('strong')?.textContent ?? '';
    const match = /^Line (\d+)$/.exec(name);
    if (match) rows.set(Number(match[1]), row);
  }
  return rows;
}

beforeEach(() => {
  getSpy.mockReset();
  postSpy.mockReset();
  postSpy.mockResolvedValue({ data: {} });
});

/**
 * Feature 146, review fix round 1 (part B, S4) — the current-price probe of the lines with no
 * stored reference survives a refresh that changed nothing, and re-asks only for the line that
 * did change.
 *
 * Issue #943 — at 1,000 lines it no longer asks once per line, four at a time, re-rendering the
 * table on every answer: the lines go in chunks of at most `PRICE_BOOK_MAX_RESOLVE_LINES` per
 * call, and each chunk's answers land at once. A chunk that fails leaves its own lines with no
 * price and every other line with its own; an answer is matched to its line by key.
 */
describe('RfqDetail current-price probe', () => {
  it('asks for the lines in chunks of at most 200, each line once, and shows each line its own price', async () => {
    serve(rfqPayloadWithLines(lines(450)));
    installPost();

    renderRfqDetail(RfqDetail);
    await screen.findByText('Line 0');
    await waitFor(() => expect(rowsByLine().get(449)?.textContent).toContain('PLN\u00a0449.37'), { timeout: 10_000 });

    const calls = probeCalls(postSpy);
    expect(calls.length).toBeGreaterThanOrEqual(3);
    // One call per chunk, not one per line: StrictMode's aborted first run may double it, no more.
    expect(calls.length).toBeLessThanOrEqual(2 * Math.ceil(450 / PRICE_BOOK_MAX_RESOLVE_LINES));
    for (const call of calls) expect(call.lines.length).toBeLessThanOrEqual(PRICE_BOOK_MAX_RESOLVE_LINES);
    // Every line asked for (StrictMode's first run is aborted, and asks again).
    expect(new Set(probes().map((probe) => probe.productId)).size).toBe(450);
    const rows = rowsByLine();
    for (let i = 0; i < 450; i += 1) expect(rows.get(i)?.textContent, `line ${i}`).toContain(`PLN\u00a0${i}.37`);
  }, 30_000);

  it('a chunk that fails leaves its lines with no price and every other line with its own', async () => {
    const all = lines(450);
    serve(rfqPayloadWithLines(all));
    const failing = all[250]!.productId;
    // The chunk holding line 250 fails, every time it is asked.
    postSpy.mockImplementation((url: string, body: ProbeRequest) => {
      if (url !== RESOLVE_URL) return Promise.resolve({ data: {} });
      if (body.lines.some((line) => line.productId === failing)) return Promise.reject(new Error('boom'));
      return Promise.resolve(probeResponse(body));
    });

    renderRfqDetail(RfqDetail);
    await screen.findByText('Line 0');
    await waitFor(() => expect(rowsByLine().get(250)?.textContent).toContain('rfq.detail.reference.none'), {
      timeout: 10_000,
    });
    const failed = new Set(
      probeCalls(postSpy)
        .filter((call) => call.lines.some((line) => line.productId === failing))
        .flatMap((call) => call.lines.map((line) => line.productId)),
    );
    // The whole chunk failed with it, not line 250 alone.
    expect(failed.size).toBeGreaterThan(1);
    expect(failed.size).toBeLessThanOrEqual(PRICE_BOOK_MAX_RESOLVE_LINES);
    await waitFor(
      () => {
        const rows = rowsByLine();
        for (let i = 0; i < 450; i += 1) {
          const text = rows.get(i)?.textContent ?? '';
          if (failed.has(all[i]!.productId)) expect(text, `line ${i}`).toContain('rfq.detail.reference.none');
          else expect(text, `line ${i}`).toContain(`PLN\u00a0${i}.37`);
        }
      },
      { timeout: 10_000 },
    );
    // No line shows a price that is not its own.
    const rows = rowsByLine();
    for (let i = 0; i < 450; i += 1) {
      // Cell by cell: a row's text runs its cells together (a quantity of 1 before PLN 0.37).
      const prices = [...(rows.get(i)?.querySelectorAll('td') ?? [])].flatMap(
        (cell) => cell.textContent?.match(/^PLN\s\d+\.37/) ?? [],
      );
      expect(prices.every((price) => price === `PLN\u00a0${i}.37`), `line ${i}: ${prices.join(', ')}`).toBe(true);
    }
  }, 30_000);

  it('a line the answer leaves out shows no price; no line takes another line\'s answer', async () => {
    const all = lines(3);
    serve(rfqPayloadWithLines(all));
    const omit = new Set([all[1]!.productId]);
    postSpy.mockImplementation((url: string, body: ProbeRequest) =>
      Promise.resolve(url === RESOLVE_URL ? probeResponse(body, omit) : { data: {} }),
    );

    renderRfqDetail(RfqDetail);
    await waitFor(() => expect(rowsByLine().get(2)?.textContent).toContain('PLN\u00a02.37'));
    const rows = rowsByLine();
    expect(rows.get(0)?.textContent).toContain('PLN\u00a00.37');
    expect(rows.get(1)?.textContent).toContain('rfq.detail.reference.none');
    for (const cell of rows.get(1)?.querySelectorAll('td') ?? []) expect(cell.textContent).not.toMatch(/^PLN\s\d+\.37/);
  });

  it('a refresh with unchanged lines asks nothing again and keeps the prices shown', async () => {
    serve(rfqPayloadWithLines(lines(2)));
    installPost();

    renderRfqDetail(RfqDetail);
    await waitFor(() => expect(screen.getByText('PLN 1.37')).toBeInTheDocument());
    const before = probes().length;
    const detailsBefore = detailCalls();

    fireEvent.click(screen.getByRole('button', { name: /rfq\.detail\.approve/ }));
    // Approve asks first since #1497 (SALES-12).
    await answerConfirm(true);
    await waitFor(() => expect(detailCalls()).toBe(detailsBefore + 1));
    await screen.findByText('Line 0');
    expect(screen.getByText('PLN 0.37')).toBeInTheDocument();
    expect(screen.getByText('PLN 1.37')).toBeInTheDocument();
    // Let any effect the refresh scheduled run.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(probes().length).toBe(before);
  });

  it('a refresh that changed one line re-asks for that line only', async () => {
    const original = lines(2);
    const changed = original.map((line, i) => (i === 1 ? { ...line, quantity: 7 } : line));
    let payload = rfqPayloadWithLines(original);
    getSpy.mockImplementation((url: string) =>
      Promise.resolve(url.startsWith('/api/v1/admin/quote-requests/') ? { data: structuredClone(payload) } : { data: {} }),
    );
    installPost();

    renderRfqDetail(RfqDetail);
    await waitFor(() => expect(screen.getByText('PLN 1.37')).toBeInTheDocument());
    const before = probes().length;

    payload = rfqPayloadWithLines(changed);
    fireEvent.click(screen.getByRole('button', { name: /rfq\.detail\.approve/ }));
    // Approve asks first since #1497 (SALES-12).
    await answerConfirm(true);
    await waitFor(() => expect(probes().length).toBe(before + 1));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(probes().slice(before)).toEqual([{ productId: original[1]!.productId, quantity: '7' }]);
    expect(screen.getByText('PLN 0.37')).toBeInTheDocument();
    expect(screen.getByText('PLN 1.37')).toBeInTheDocument();
  });
});
