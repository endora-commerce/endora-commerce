import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  RESOLVE_URL,
  renderRfqDetail,
  rfqPayloadWithLines,
  BUNDLE,
  type ExtraLine,
} from './rfq-reference-fixtures';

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

/**
 * The render spy: each line row draws its product picker once per render of that row, so the
 * picker's renders, by the line's key (its `id` is `rfq-modify-<key>-product`), are the rows'.
 */
const pickerRenders = new Map<string, number>();
vi.mock('@endora-commerce/admin-kit/components', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/components')>(
    '@endora-commerce/admin-kit/components',
  );
  return {
    ...actual,
    CustomFieldValuesPanel: () => null,
    ProductPicker: (props: { id?: string }) => {
      const key = /^rfq-modify-(.+)-product$/.exec(props.id ?? '')?.[1];
      if (key) pickerRenders.set(key, (pickerRenders.get(key) ?? 0) + 1);
      return null;
    },
  };
});

const { RfqDetail } = await import('../../../../packages/modules/quote_requests/src/admin/pages/RfqDetail');

const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const REFERENCE = { amount: 10, currency: 'PLN', capturedAt: '2026-10-01T10:00:00.000Z' };
const COUNT = 30;

/** Priced lines with a stored reference: the form opens with nothing left to ask for. */
function lines(): ExtraLine[] {
  return Array.from({ length: COUNT }, (_, i) => ({
    id: uuid(10000 + i),
    productId: uuid(20000 + i),
    productName: `Line ${i}`,
    quantity: i + 1,
    desiredUnitPrice: null,
    agreedUnitPrice: 9.5,
    referencePrice: REFERENCE,
  }));
}

function serve(payload: Record<string, unknown>): void {
  getSpy.mockImplementation((url: string) =>
    Promise.resolve(url.startsWith('/api/v1/admin/quote-requests/') ? { data: structuredClone(payload) } : { data: {} }),
  );
}

/** Two groups of lines, the rest ungrouped: the editor then draws handles and *Move to group* menus. */
function grouped(payload: Record<string, unknown>): Record<string, unknown> {
  const items = payload['items'] as Array<Record<string, unknown>>;
  return {
    ...payload,
    itemGroups: [
      { id: uuid(30001), name: 'Hall', position: 0 },
      { id: uuid(30002), name: 'Office', position: 1 },
    ],
    items: items.map((item, index) => ({
      ...item,
      groupId: index < 10 ? uuid(30001) : index < 20 ? uuid(30002) : null,
    })),
  };
}

function row(index: number): HTMLElement {
  return screen.getByRole('group', { name: `Line ${index}` });
}

async function openedForm(payload: Record<string, unknown>): Promise<void> {
  serve(payload);
  renderRfqDetail(RfqDetail, 'en', BUNDLE, { search: '?tab=modify', strict: false });
  await waitFor(() => expect(pickerRenders.size).toBe(COUNT));
  // Let whatever the opening still settles (the sidebar's reads, the status region) land first.
  await new Promise((resolve) => setTimeout(resolve, 50));
  pickerRenders.clear();
}

/** The rows drawn since the last clear, other than `except`. */
function otherRowsRendered(except: number | null): string[] {
  const own = except === null ? null : uuid(10000 + except);
  return [...pickerRenders.keys()].filter((key) => key !== own);
}

beforeEach(() => {
  getSpy.mockReset();
  postSpy.mockReset();
  postSpy.mockImplementation((url: string) => Promise.resolve(url === RESOLVE_URL ? { data: [] } : { data: {} }));
  pickerRenders.clear();
});

/**
 * Issue #3700 — on the edit form every keystroke re-rendered every line row: 94–120 ms a key at
 * 1,000 lines. Typing in one line now draws that line alone, and typing in the request's terms
 * (the note, the validity days) draws no line at all.
 */
describe.each([
  ['ungrouped', (payload: Record<string, unknown>) => payload],
  ['grouped', grouped],
])('RfqDetail Modify — a keystroke re-renders only what it changed (%s lines)', (_label, shape) => {
  it('typing in one line’s quantity re-renders that line and no other', async () => {
    await openedForm(shape(rfqPayloadWithLines(lines())));
    const user = userEvent.setup();
    const quantity = within(row(5)).getByRole('spinbutton', { name: 'rfq.detail.modify.quantity' });
    await user.type(quantity, '7');
    expect(quantity).toHaveValue(67);
    expect(pickerRenders.get(uuid(10005)) ?? 0).toBeGreaterThan(0);
    expect(otherRowsRendered(5)).toEqual([]);
  });

  it('typing in one line’s agreed price re-renders that line and no other', async () => {
    await openedForm(shape(rfqPayloadWithLines(lines())));
    const user = userEvent.setup();
    const agreed = within(row(12)).getByRole('spinbutton', { name: 'rfq.detail.modify.agreedUnitPrice' });
    await user.type(agreed, '5');
    // The field opens with the stored 9.5 as `9.50` (four places at most, at least two).
    expect(agreed).toHaveValue(9.505);
    expect(otherRowsRendered(12)).toEqual([]);
  });

  it('typing in the header note re-renders no line', async () => {
    await openedForm(shape(rfqPayloadWithLines(lines())));
    const user = userEvent.setup();
    const note = document.getElementById('modify-note') as HTMLTextAreaElement;
    await user.type(note, 'Rabat');
    expect(note).toHaveValue('Rabat');
    expect(otherRowsRendered(null)).toEqual([]);
  });

  it('typing in the validity days re-renders no line', async () => {
    await openedForm(shape(rfqPayloadWithLines(lines())));
    const user = userEvent.setup();
    const days = document.getElementById('modify-expires-in-days') as HTMLInputElement;
    await user.type(days, '14');
    expect(days).toHaveValue(14);
    expect(otherRowsRendered(null)).toEqual([]);
  });
});
