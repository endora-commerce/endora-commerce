import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { RfqDetail, RfqSummary } from '../../../lib/api/rfq';
import { POLISH_DIACRITIC, visibleText, withoutZloty } from './text';

/**
 * Issue #85 — the account's quote-request pages render the shop's language.
 *
 * Both pages were Polish-only: an English shop showed "Zapytania ofertowe",
 * "Oczekuje akceptacji" and Polish history events. Each is rendered here in
 * `en-US` and `pl-PL`, through the page component the router calls.
 */

let locale = 'en-US';

const summary: RfqSummary = {
  id: '11111111-2222-4333-8444-555555555555',
  businessId: 'RFQ-0001',
  organizationId: 'org-1',
  customerAccountId: 'acc-1',
  status: 'Pending',
  awaitingCustomerRevisionAcceptance: false,
  lineCount: 2,
  totalAtCustomerPrice: null,
  totalAtAgreedPrice: null,
  currency: 'PLN',
  submittedAt: '2026-10-01T10:00:00.000Z',
  expiresAt: null,
  createdAt: '2026-10-01T10:00:00.000Z',
  updatedAt: '2026-10-01T10:00:00.000Z',
  version: 1,
};

const detail: RfqDetail = {
  id: summary.id,
  businessId: 'RFQ-0001',
  organizationId: 'org-1',
  customerAccountId: 'acc-1',
  status: 'Approved',
  awaitingCustomerRevisionAcceptance: false,
  currentRevisionNumber: 1,
  lastCustomerSeenRevisionNumber: 1,
  headerNote: 'Deliver on Monday',
  cancellationReason: null,
  items: [
    {
      id: 'l1',
      productId: 'p1',
      productName: 'Widget',
      productSlug: 'widget',
      variantId: null,
      variantLabel: null,
      quantity: 2,
      desiredUnitPrice: 10,
      agreedUnitPrice: 9,
      lineNote: null,
      lineCurrency: 'PLN',
      discountPercent: null,
    },
  ],
  events: [
    {
      id: 'e1',
      eventType: 'customer-accepted-revision',
      actorCustomerAccountId: null,
      actorRoleLabel: null,
      payload: {},
      revisionId: null,
      createdAt: '2026-10-02T10:00:00.000Z',
    },
  ],
  comparisonAgainstLastSeen: null,
  submittedAt: '2026-10-01T10:00:00.000Z',
  approvedAt: null,
  canceledAt: null,
  completedAt: null,
  expiredAt: null,
  expiresAt: null,
  convertedOrderId: null,
  taxRate: 0.23,
  createdAt: '2026-10-01T10:00:00.000Z',
  updatedAt: '2026-10-01T10:00:00.000Z',
  version: 1,
};

let rows: RfqSummary[] = [];

vi.mock('../../../lib/session', () => ({ getSessionCookie: async () => 'session-cookie' }));
vi.mock('../../../lib/server-context', () => ({
  getServerContext: async () => ({ locale, ctx: { locale } }),
}));
vi.mock('../../../lib/api/rfq', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/api/rfq')>('../../../lib/api/rfq');
  return {
    ...actual,
    listRfqSection: async () => ({ data: rows, counts: { current: rows.length, closed: 0 } }),
    getRfqById: async () => detail,
  };
});

async function renderList(): Promise<string> {
  const { default: Page } = await import('../../../app/(account)/quote-requests/page');
  return visibleText(renderToString((await Page()) as React.ReactElement));
}

async function renderDetail(): Promise<string> {
  const { default: Page } = await import('../../../app/(account)/quote-requests/[id]/page');
  const element = await Page({ params: Promise.resolve({ id: detail.id }), searchParams: Promise.resolve({}) });
  return visibleText(renderToString(element as React.ReactElement));
}

describe('account quote-request list — the shop language (issue #85)', () => {
  beforeEach(() => {
    rows = [];
  });

  it('renders the empty list in English', async () => {
    locale = 'en-US';
    const text = await renderList();
    expect(text).toContain('Quote requests');
    expect(text).toContain('Browse the catalog');
    expect(text).toContain('You don’t have any quote requests yet.');
    expect(text).not.toMatch(POLISH_DIACRITIC);
  });

  it('renders the empty list in Polish', async () => {
    locale = 'pl-PL';
    const text = await renderList();
    expect(text).toContain('Zapytania ofertowe');
    expect(text).toContain('Przeglądaj katalog');
    expect(text).toContain('Nie masz jeszcze żadnych zapytań ofertowych.');
  });

  it('renders the table headings and the status badge in both languages', async () => {
    rows = [summary, { ...summary, id: 'x', awaitingCustomerRevisionAcceptance: true }];
    locale = 'en-US';
    const en = await renderList();
    expect(en).toContain('Number Date Items Value net Status');
    expect(en).toContain('Pending');
    expect(en).toContain('Awaiting your acceptance');
    expect(en).toContain('Details');
    expect(en).not.toMatch(POLISH_DIACRITIC);

    locale = 'pl-PL';
    const pl = await renderList();
    expect(pl).toContain('Numer Data Pozycji Wartość netto Status');
    expect(pl).toContain('Oczekuje akceptacji');
    expect(pl).toContain('Szczegóły');
  });
});

describe('account quote-request detail — the shop language (issue #85)', () => {
  it('renders the detail in English', async () => {
    locale = 'en-US';
    const text = await renderDetail();
    expect(text).toContain('← Quote requests');
    expect(text).toContain('Quote request #RFQ-0001');
    expect(text).toContain('Approved');
    expect(text).toContain('Notes: Deliver on Monday');
    expect(text).toContain('Product Quantity Requested price net Agreed price net Total net');
    expect(text).toContain('Net total');
    expect(text).toContain('VAT (23%)');
    expect(text).toContain('Gross total');
    expect(text).toContain('Change history');
    expect(text).toContain('Customer accepted the changes');
    expect(text).toMatch(/Created \S/);
    expect(withoutZloty(text)).not.toMatch(POLISH_DIACRITIC);
  });

  it('renders the detail in Polish', async () => {
    locale = 'pl-PL';
    const text = await renderDetail();
    expect(text).toContain('← Zapytania ofertowe');
    expect(text).toContain('Zapytanie #RFQ-0001');
    expect(text).toContain('Zatwierdzone');
    expect(text).toContain('Uwagi: Deliver on Monday');
    expect(text).toContain('Produkt Ilość Cena żądana netto Cena uzgodniona netto Razem netto');
    expect(text).toContain('Suma netto');
    expect(text).toContain('Suma brutto');
    expect(text).toContain('Historia zmian');
    expect(text).toContain('Klient zaakceptował zmiany');
    expect(text).toMatch(/Utworzone \S/);
  });

  // Issue #2000 — the requested and agreed unit prices were bare decimals
  // (`10.00`) beside totals formatted as money, and the actor's recorded role
  // read in English on a Polish page.
  it('formats the unit prices as money and labels the actor role in the page language', async () => {
    const original = detail.events;
    detail.events = [
      { ...original[0]!, id: 'e2', eventType: 'approved', actorRoleLabel: 'Sales representative' },
      { ...original[0]!, id: 'e3', eventType: 'modified', actorRoleLabel: 'Platform administrator' },
      { ...original[0]!, id: 'e4', eventType: 'note-added', actorRoleLabel: 'Key account lead' },
    ];
    try {
      locale = 'pl-PL';
      const pl = await renderDetail();
      // Widget × 2: requested 10, agreed 9, line total 18 — every figure as money, first the line a narrow table shows.
      expect(pl).toMatch(/Widget\s*2 × 9,00\s*zł netto\s*Cena żądana netto: 10,00\s*zł 2 10,00\s*zł 9,00\s*zł 18,00\s*zł/);
      expect(pl).toContain('· Opiekun handlowy');
      expect(pl).toContain('· Administrator platformy');
      // A role an operator named is their own wording and passes through.
      expect(pl).toContain('· Key account lead');
      expect(pl).not.toContain('Sales representative');
      expect(pl).not.toContain('Platform administrator');

      locale = 'en-US';
      const en = await renderDetail();
      // Issue #3222 — amounts in the page's language.
      expect(en).toMatch(/Widget\s*2 × PLN\s*9\.00 net\s*Requested price net: PLN\s*10\.00 2 PLN\s*10\.00 PLN\s*9\.00 PLN\s*18\.00/);
      expect(en).toContain('· Sales representative');
      expect(en).toContain('· Platform administrator');
    } finally {
      detail.events = original;
    }
  });

  // The pairing itself is `test/rfq/quote-request-history.test.ts`'s; this is the page using it.
  it('shows a customer\'s acceptance as one history entry', async () => {
    const original = detail.events;
    detail.events = [
      { ...original[0]!, id: 'd', actorCustomerAccountId: 'acc-1' },
      { ...original[0]!, id: 's', eventType: 'approved', actorCustomerAccountId: 'acc-1' },
    ];
    try {
      locale = 'en-US';
      const text = await renderDetail();
      expect(text.split('Customer accepted the changes')).toHaveLength(2);
      // The status beside the heading is the one "Approved" left.
      expect(text.split('Approved')).toHaveLength(2);
    } finally {
      detail.events = original;
    }
  });

  it('formats the prices of the changes since the last visit as money (issue #2000)', async () => {
    detail.awaitingCustomerRevisionAcceptance = true;
    detail.comparisonAgainstLastSeen = {
      lastSeenRevisionNumber: 1,
      currentRevisionNumber: 2,
      diff: [
        { kind: 'line_added', productId: 'p2', productName: 'Bolt', quantity: 3, agreedUnitPrice: 10 },
        { kind: 'line_agreed_unit_price', productId: 'p1', productName: 'Widget', before: 9, after: 0.0125 },
      ],
    };
    try {
      locale = 'pl-PL';
      const pl = await renderDetail();
      expect(pl).toMatch(/Dodano: Bolt × 3 po 10,00\s*zł netto/);
      expect(pl).toMatch(/Widget: cena 9,00\s*zł netto → 0,0125\s*zł netto/);
    } finally {
      detail.awaitingCustomerRevisionAcceptance = false;
      detail.comparisonAgainstLastSeen = null;
    }
  });

  // `specs/192-quote-request-draft-share/` (FR-012) — a quote an operator shared
  // shows the customer a history that starts at the share, labelled, not its code.
  it('labels the share entry in both languages', async () => {
    const original = detail.events;
    detail.events = [
      {
        id: 'e0',
        eventType: 'shared',
        actorCustomerAccountId: null,
        actorRoleLabel: null,
        payload: {},
        revisionId: null,
        createdAt: '2026-10-01T10:00:00.000Z',
      },
    ];
    try {
      locale = 'en-US';
      const en = await renderDetail();
      expect(en).toContain('Quote prepared for you');
      expect(en).not.toMatch(/\bshared\b/);
      locale = 'pl-PL';
      expect(await renderDetail()).toContain('Przygotowano dla Ciebie ofertę');
    } finally {
      detail.events = original;
    }
  });

  // `specs/219-quote-base-document/` (FR-050, contracts/ui.md §5, §6) — the new status, the note on a
  // Superseded quote, the chain's terms and its history entries read in the shop language.
  it('renders a Superseded quote and its chain in Polish, with no English left', async () => {
    const newer = { id: 'bbbbbbbb-0000-4000-8000-000000000001', businessId: 'RFQ-0009', status: 'Pending' as const };
    const base = { id: 'aaaaaaaa-0000-4000-8000-000000000001', businessId: 'RFQ-0005', status: 'Completed' as const };
    const original = { status: detail.status, events: detail.events };
    Object.assign(detail, {
      status: 'Superseded',
      baseQuote: base,
      derivedQuotes: [newer],
      events: [
        { ...original.events[0]!, id: 'e1', eventType: 'created', relatedQuote: base },
        { ...original.events[0]!, id: 'e2', eventType: 'derived-quote-created', relatedQuote: newer },
        { ...original.events[0]!, id: 'e3', eventType: 'superseded', relatedQuote: null },
      ],
    });
    rows = [{ ...summary, status: 'Superseded' }];
    try {
      locale = 'pl-PL';
      const list = await renderList();
      expect(list).toContain('Zastąpione');
      expect(list).not.toContain('Superseded');

      const pl = await renderDetail();
      // Positive control: the page drew the Polish status and the chain.
      expect(pl).toContain('Zastąpione');
      expect(pl).toContain('#RFQ-0009');
      // No English and no raw key left anywhere on the page.
      expect(pl).not.toMatch(/Superseded|superseded|derived-quote-created|Based on|Newer quote|replaced/);
      expect(pl).not.toMatch(/account\.quoteRequest|quoteRequests\./);
    } finally {
      Object.assign(detail, { ...original, baseQuote: undefined, derivedQuotes: undefined });
    }
  });
});
