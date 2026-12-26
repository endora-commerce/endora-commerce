import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { ReactElement } from 'react';
import type { RfqDetail, RfqItem, RfqSeparator } from '../../lib/api/rfq';

/**
 * `specs/208-quote-line-editing/` T055 (FR-002, FR-023; `contracts/admin-ui.md`
 * §4) — the buyer's offer page shows the representative's description under
 * its line, after the customer's note, and the separators as bands among the
 * lines, grouped or flat. Rendered through the page component the router calls.
 */

const RFQ_ID = '11111111-2222-4333-8444-555555555555';
const G1 = '00000000-0000-4000-8000-0000000208a1';
const G2 = '00000000-0000-4000-8000-0000000208a2';
const G3 = '00000000-0000-4000-8000-0000000208a3';
const G4 = '00000000-0000-4000-8000-0000000208a4';

const item = (n: number, over: Partial<RfqItem> = {}): RfqItem => ({
  id: `l${n}`,
  productId: `p${n}`,
  productName: `line:${n}`,
  productSlug: null,
  variantId: null,
  variantLabel: null,
  quantity: 1,
  desiredUnitPrice: null,
  agreedUnitPrice: 10,
  lineNote: null,
  lineCurrency: 'PLN',
  discountPercent: null,
  groupId: null,
  position: 0,
  ...over,
});
const sep = (title: string, groupId: string | null, lineIndex: number, ordinal = 0): RfqSeparator => ({
  id: `sep-${title}`,
  title,
  groupId,
  lineIndex,
  ordinal,
});

const base: RfqDetail = {
  id: RFQ_ID,
  businessId: 'RFQ-0208',
  organizationId: 'org-1',
  customerAccountId: 'acc-1',
  status: 'Approved',
  awaitingCustomerRevisionAcceptance: false,
  currentRevisionNumber: 1,
  lastCustomerSeenRevisionNumber: 1,
  headerNote: null,
  cancellationReason: null,
  items: [],
  events: [],
  comparisonAgainstLastSeen: null,
  submittedAt: '2026-10-01T10:00:00.000Z',
  approvedAt: '2026-10-02T10:00:00.000Z',
  canceledAt: null,
  completedAt: null,
  expiredAt: null,
  expiresAt: null,
  convertedOrderId: null,
  taxRate: 0.23,
  currency: 'PLN',
  salesChannelName: null,
  parties: {
    branch: { organizationId: 'org-1', name: 'Branch', taxId: null, address: null, deleted: false },
    payer: null,
    contact: { customerAccountId: 'acc-1', name: 'Anna', email: 'anna@example.test', organizationId: 'org-1', role: 'branch', status: 'active' },
  },
  createdAt: '2026-10-01T10:00:00.000Z',
  updatedAt: '2026-10-02T10:00:00.000Z',
  version: 3,
};

const current = vi.hoisted(() => ({ detail: null as unknown, locale: 'en-US' }));

vi.mock('../../lib/session', () => ({ getSessionCookie: async () => 'session' }));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({ locale: current.locale, ctx: { locale: current.locale } }),
}));
vi.mock('../../lib/actions/cart', () => ({
  getCommerceViewerAction: async () => ({ abilities: { editCart: true, requestQuote: true }, organizationId: 'org-1' }),
}));
vi.mock('../../lib/api/rfq', async () => {
  const actual = await vi.importActual<typeof import('../../lib/api/rfq')>('../../lib/api/rfq');
  return { ...actual, getRfqById: async () => current.detail };
});
vi.mock('../../lib/api/sales-channel', () => ({ getSalesChannelAccess: vi.fn() }));
vi.mock('../../lib/quote-requests/convert-action', () => ({ convertQuoteToOrder: vi.fn() }));
vi.mock('../../components/rfq/RfqDetailActions', () => ({ RfqDetailActions: (): null => null }));

async function render(detail: RfqDetail, locale = 'en-US'): Promise<string> {
  current.detail = detail;
  current.locale = locale;
  const { default: Page } = await import('../../app/(account)/quote-requests/[id]/page');
  const element = await Page({ params: Promise.resolve({ id: RFQ_ID }), searchParams: Promise.resolve({}) });
  return renderToString(element as ReactElement);
}

/** The table body's rows as keys: `<group>:head`, `sep:<title>`, `line:<n>`; summary rows skipped. */
function rowKeys(html: string): string[] {
  const body = html.slice(html.indexOf('<tbody>'), html.indexOf('</tbody>'));
  const keys: string[] = [];
  for (const match of body.matchAll(/<tr([^>]*)>([\s\S]*?)<\/tr>/g)) {
    const attrs = match[1]!;
    const inner = match[2]!;
    const text = inner.replace(/<[^>]+>/g, '');
    if (attrs.includes('line-group__summary')) continue;
    if (attrs.includes('line-group__heading')) keys.push(`${text === 'Other items' ? 'ungrouped' : text}:head`);
    else if (attrs.includes('line-separator')) keys.push(`sep:${text}`);
    else keys.push(/<strong>(line:\d+)<\/strong>/.exec(inner)![1]!);
  }
  return keys;
}

/**
 * The parity literal (A-18, N-05): written out, not derived. The quote PDF's
 * test (`quote-lines.test.ts`, T052) pins the same order.
 */
const PARITY_ROWS = [
  'g1:head', 'sep:A', 'line:1', 'line:2', 'sep:B', 'line:3',
  'g2:head', 'line:4', 'line:5', 'line:6', 'sep:C',
  'g3:head', 'line:7', 'line:8',
  'ungrouped:head', 'line:9', 'sep:D', 'line:10',
];

function parityDetail(): RfqDetail {
  const groupOf = [G1, G1, G1, G2, G2, G2, G3, G3, null, null];
  const positions = [0, 1, 2, 0, 1, 2, 0, 1, 0, 1];
  return {
    ...base,
    itemGroups: [
      { id: G1, name: 'g1', position: 0 },
      { id: G2, name: 'g2', position: 1 },
      { id: G3, name: 'g3', position: 2 },
    ],
    items: groupOf.map((groupId, i) => item(i + 1, { groupId, position: positions[i]! })),
    separators: [sep('B', G1, 2), sep('A', G1, 0), sep('C', G2, 3), sep('D', null, 1), sep('E', G4, 0)],
  };
}

beforeEach(() => {
  current.detail = null;
});

describe('offer page — descriptions and separators (208 T055)', () => {
  it('prints the rows of a grouped offer in the parity order; a line-less group’s separator is hidden with it', async () => {
    const html = await render(parityDetail());
    expect(rowKeys(html)).toEqual(PARITY_ROWS);
    expect(html).not.toContain('sep-E');
    expect(html).not.toMatch(/>E</);
  });

  it('the offer stays the customer’s view: no thumbnail and no per-kind summary appear', async () => {
    const html = await render(parityDetail());
    const body = html.slice(html.indexOf('<tbody>'), html.indexOf('</tbody>'));
    expect(body).not.toMatch(/<img\b/);
    expect(html).not.toMatch(/kind-summary|KindSummary|Unclassified/);
  });

  it('places separators in a flat offer, an index past the end after the last line', async () => {
    const html = await render({
      ...base,
      items: [item(1), item(2)],
      separators: [sep('Kitchen', null, 0), sep('Late', null, 9)],
    });
    expect(rowKeys(html)).toEqual(['sep:Kitchen', 'line:1', 'line:2', 'sep:Late']);
  });

  it('an offer with no separator renders its rows as before', async () => {
    const html = await render({ ...base, items: [item(1), item(2)] });
    expect(rowKeys(html)).toEqual(['line:1', 'line:2']);
    expect(html).not.toContain('line-separator');
  });

  it('shows the description under its line, labelled, after the customer’s note — in English and Polish', async () => {
    const detail = { ...base, items: [item(1, { lineNote: 'Customer note', lineDescription: 'Oak, matt' }), item(2)] };
    const en = await render(detail);
    expect(en.indexOf('Customer note')).toBeGreaterThan(-1);
    expect(en.indexOf('Customer note')).toBeLessThan(en.indexOf('Oak, matt'));
    // The owner's wording (2026-12-11): the seller's note, not the PDF's *Description*.
    expect(en).toMatch(/Seller(?:'|&#x27;)s note:<\/span>(?:<!-- -->)?\s*(?:<!-- -->)?Oak, matt/);
    expect(en.match(/line-description/g)).toHaveLength(1);
    const pl = await render(detail, 'pl-PL');
    expect(pl).toMatch(/Opis od sprzedawcy:<\/span>(?:<!-- -->)?\s*(?:<!-- -->)?Oak, matt/);
  });

  it('in a narrow table says the quantity and the prices under the product, and folds their columns (issue #3339)', async () => {
    const html = (await render({
      ...base,
      items: [item(1, { quantity: 3, agreedUnitPrice: 9.5, desiredUnitPrice: 8 }), item(2, { quantity: 4, agreedUnitPrice: null })],
    })).replace(/<!-- -->/g, '');
    const lines = [...html.matchAll(/<small aria-hidden="true"[^>]*@min-\[600px\]:hidden[^>]*>([\s\S]*?)<\/small>/g)].map((m) =>
      m[1]!.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
    );
    expect(lines).toEqual(['3 × PLN 9.50 net Requested price net: PLN 8.00', 'Quantity: 4']);
    // Three headings and three cells per line; the product and the total keep their room.
    expect(html.match(/<t[hd] class="@max-\[600px\]:w-0 /g)).toHaveLength(3 + 2 * 3);
  });

  it('section totals are unchanged by separators', async () => {
    const withSeparators = await render(parityDetail());
    const without = await render({ ...parityDetail(), separators: [] });
    const summaries = (html: string) => [...html.matchAll(/line-group__summary[\s\S]*?<\/tr>/g)].map((m) => m[0]);
    expect(summaries(withSeparators)).toEqual(summaries(without));
    expect(summaries(withSeparators)).toHaveLength(4);
  });

  it('the band and the label use storefront tokens only; a long title wraps', async () => {
    const long = 'x'.repeat(120);
    const html = await render({
      ...base,
      items: [item(1, { lineDescription: 'Oak' })],
      separators: [sep(long, null, 0)],
    });
    const band = /<tr class="line-separator"><th([^>]*)>/.exec(html)![1]!;
    const bandClass = /class="([^"]*)"/.exec(band)![1]!.split(' ');
    // Printed as typed (Q-5): the table's uppercase header style is undone; no fill, so the
    // group heading stays the stronger band; a long word wraps anywhere.
    expect(bandClass).toEqual(
      expect.arrayContaining(['normal-case', 'tracking-normal', 'text-[13px]', 'font-semibold', 'text-fg-soft', 'border-y', 'border-line', '[overflow-wrap:anywhere]']),
    );
    for (const absent of ['bg-surface-alt', 'text-sm', 'break-words', 'uppercase']) expect(bandClass).not.toContain(absent);
    expect(band).toContain('scope="rowgroup"');
    const label = /<div class="line-description ([^"]*)"><span class="([^"]*)">/.exec(html)!;
    // Below the product name, keeping the textarea's line breaks.
    expect(label[1]!.split(' ')).toEqual(expect.arrayContaining(['text-xs', 'text-fg-soft', 'whitespace-pre-line', '[overflow-wrap:anywhere]']));
    expect(label[1]!.split(' ')).not.toContain('break-words');
    expect(label[2]!.split(' ')).toEqual(['text-muted']);
    for (const cls of [...bandClass, ...label[1]!.split(' '), ...label[2]!.split(' ')]) {
      // No raw colour: no hex or colour function, no palette class (`text-red-500`, `bg-[#…]`).
      expect(cls).not.toMatch(/#|rgb|hsl|-(?:red|green|blue|gray|slate|zinc|neutral|stone|amber|yellow)-\d/);
    }
    expect(html).not.toMatch(/line-separator[^>]*style=/);
  });

  it('a description and a title holding markup and a merge field render as text (S9)', async () => {
    const typed = '<script>alert(1)</script> {{customerName}}';
    const html = await render({
      ...base,
      items: [item(1, { lineDescription: typed })],
      separators: [sep(typed, null, 0)],
    });
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html.match(/&lt;script&gt;alert\(1\)&lt;\/script&gt; \{\{customerName\}\}/g)).toHaveLength(2);
  });
});
