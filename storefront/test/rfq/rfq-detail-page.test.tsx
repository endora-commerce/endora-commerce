import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { ReactElement } from 'react';
import type { RfqDetail } from '../../lib/api/rfq';
import { tForLocale } from '../../lib/i18n/messages';
import { format } from '../../lib/i18n/format';

/**
 * `specs/199-quote-request-parties/` checkpoint B — the buyer's quote page, rendered through the
 * page component the router calls (the storefront harness is SSR-only):
 *
 * - D-9: a refused conversion's banner sits above the parties block, near the action that caused
 *   it, and is announced (`role="alert"`);
 * - CR-8 (FR-023): every unit price and the header name the quote's currency;
 * - CR-8 (T049): *Place order* is wired to `convertQuoteToOrder` with this request's id, its own
 *   convert call, the buyer's storefront addresses and the configured site address.
 */

const RFQ_ID = '11111111-2222-4333-8444-555555555555';
const SESSION = 'session-cookie';
const t = tForLocale('en-US');

const detail: RfqDetail = {
  id: RFQ_ID,
  businessId: 'RFQ-0007',
  organizationId: 'org-1',
  customerAccountId: 'acc-1',
  status: 'Approved',
  awaitingCustomerRevisionAcceptance: false,
  currentRevisionNumber: 1,
  lastCustomerSeenRevisionNumber: 1,
  headerNote: null,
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
      desiredUnitPrice: 10.5,
      agreedUnitPrice: 9.25,
      lineNote: null,
      lineCurrency: 'EUR',
      discountPercent: null,
    },
  ],
  events: [
    {
      id: 'e1',
      eventType: 'shared',
      actorCustomerAccountId: null,
      actorRoleLabel: 'Platform administrator',
      payload: {},
      revisionId: null,
      createdAt: '2026-10-02T10:00:00.000Z',
    },
  ],
  comparisonAgainstLastSeen: null,
  submittedAt: '2026-10-01T10:00:00.000Z',
  approvedAt: '2026-10-02T10:00:00.000Z',
  canceledAt: null,
  completedAt: null,
  expiredAt: null,
  expiresAt: null,
  convertedOrderId: null,
  taxRate: 0,
  currency: 'EUR',
  salesChannelName: null,
  parties: {
    branch: { organizationId: 'org-1', name: 'Branch North Ltd', taxId: null, address: null, deleted: false },
    payer: null,
    contact: { customerAccountId: 'acc-1', name: 'Anna Nowak', email: 'anna@example.test', organizationId: 'org-1', role: 'branch', status: 'active' },
  },
  createdAt: '2026-10-01T10:00:00.000Z',
  updatedAt: '2026-10-02T10:00:00.000Z',
  version: 3,
};

const captured = vi.hoisted(() => ({ actions: null as null | Record<string, unknown> }));
const convertQuoteToOrder = vi.hoisted(() => vi.fn(async () => undefined as never));
const convertRfqToOrder = vi.hoisted(() => vi.fn(async () => ({ cartId: 'c', checkoutUrl: '/checkout' })));
const getSalesChannelAccess = vi.hoisted(() => vi.fn());
const viewer = vi.hoisted(() => ({ organizationId: 'org-1' as string | null }));

vi.mock('../../lib/session', () => ({ getSessionCookie: async () => SESSION }));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({ locale: 'en-US', ctx: { locale: 'en-US' } }),
}));
vi.mock('../../lib/actions/cart', () => ({
  getCommerceViewerAction: async () => ({
    abilities: { editCart: true, requestQuote: true },
    organizationId: viewer.organizationId,
  }),
}));
vi.mock('../../lib/api/rfq', async () => {
  const actual = await vi.importActual<typeof import('../../lib/api/rfq')>('../../lib/api/rfq');
  return { ...actual, getRfqById: async () => detail, convertRfqToOrder };
});
vi.mock('../../lib/api/sales-channel', () => ({ getSalesChannelAccess }));
vi.mock('../../lib/quote-requests/convert-action', () => ({ convertQuoteToOrder }));
vi.mock('../../components/rfq/RfqDetailActions', () => ({
  RfqDetailActions: (props: Record<string, unknown>): null => {
    captured.actions = props;
    return null;
  },
}));

async function renderDetail(searchParams: { error?: string } = {}): Promise<string> {
  const { default: Page } = await import('../../app/(account)/quote-requests/[id]/page');
  const element = await Page({ params: Promise.resolve({ id: RFQ_ID }), searchParams: Promise.resolve(searchParams) });
  return renderToString(element as ReactElement);
}

beforeEach(() => {
  captured.actions = null;
  viewer.organizationId = 'org-1';
  convertQuoteToOrder.mockClear();
  convertRfqToOrder.mockClear();
  getSalesChannelAccess.mockReset();
});

describe('quote page — the way back (225, FR-038)', () => {
  afterEach(() => {
    detail.status = 'Approved';
  });

  it.each([
    ['Pending', '/quote-requests'],
    ['Completed', '/quote-requests'],
    ['Canceled', '/quote-requests/closed'],
    ['Expired', '/quote-requests/closed'],
    ['Superseded', '/quote-requests/closed'],
  ] as const)('leads from a %s quote to the section that lists it', async (status, href) => {
    detail.status = status;
    const html = await renderDetail();
    const back = [...html.matchAll(/<a([^>]*)>([^<]*)<\/a>/g)].find((m) => m[2] === t('account.quoteRequest.backToList'));
    expect(/href="([^"]*)"/.exec(back?.[1] ?? '')?.[1]).toBe(href);
  });
});

describe('quote page — the refused conversion banner (checkpoint B D-9)', () => {
  it('renders the banner above the parties block, as an alert', async () => {
    const html = await renderDetail({ error: 'CHECKOUT_ADDRESS_REFUSED' });
    const sentence = t('account.quoteRequest.error.CHECKOUT_ADDRESS_REFUSED');
    const banner = html.indexOf(sentence.slice(0, 20));
    const parties = html.indexOf('Branch North Ltd');
    expect(banner).toBeGreaterThan(-1);
    expect(parties).toBeGreaterThan(-1);
    expect(banner).toBeLessThan(parties);
    expect(html).toMatch(/<p[^>]*role="alert"[^>]*>[^<]*Your basket is ready/);
  });

  it('makes the banner focusable and focuses it on mount (issue #2371)', async () => {
    const html = await renderDetail({ error: 'CHECKOUT_ADDRESS_REFUSED' });
    expect(html).toMatch(/id="rfq-error-banner"/);
    expect(html).toMatch(/<p[^>]*tabindex="-1"[^>]*role="alert"|<p[^>]*role="alert"[^>]*tabindex="-1"/);
    expect(html).toContain('data-focus-target="rfq-error-banner"');
  });

  it('renders no alert when nothing was refused', async () => {
    const html = await renderDetail();
    expect(html).not.toContain('role="alert"');
    expect(html).not.toContain('rfq-error-banner');
  });
});

describe('quote page — the currency on every price (checkpoint B CR-8, FR-023)', () => {
  it('names the currency in the header and beside each unit price', async () => {
    const html = await renderDetail();
    expect(html).toContain(format(t('account.quoteRequest.currency'), { currency: 'EUR' }));
    // Owner manual test 2026-12-04, item 7: unit prices through the formatter the totals use.
    // EUR is formatted in its home locale (de-DE): comma decimals, a no-break space, the symbol after.
    expect(html).toContain('€10.50');
    expect(html).toContain('€9.25');
    expect(html).toContain('€18.50');
    expect(html).not.toContain('10.50 EUR');
    expect(html).not.toContain('9.25 EUR');
  });
});

/** Issue #3166 — a quote that became an order shows the VAT its order was placed with. */
describe('quote page — the VAT of a quote that became an order', () => {
  const saved = { ...detail };
  afterEach(() => {
    Object.assign(detail, saved);
    delete (detail as { taxRateStatus?: unknown }).taxRateStatus;
  });
  const vatLabel = (rate: string): string => format(t('account.quoteRequest.totals.vat'), { rate });

  it('prints one VAT row per rate its order charged', async () => {
    Object.assign(detail, {
      taxRate: 0,
      taxRateStatus: 'mixed',
      items: [
        { ...saved.items[0]!, taxRate: 0.23 },
        { ...saved.items[0]!, id: 'line-2', taxRate: 0.08 },
      ],
    });
    const html = await renderDetail();
    expect(html).toContain(vatLabel('23'));
    expect(html).toContain(vatLabel('8'));
    // 2 × 18.50 net; 4.26 at 23 % (4.255) and 1.48 at 8 %; 42.74 gross.
    expect(html).toContain('€4.26');
    expect(html).toContain('€1.48');
    expect(html).toContain('€42.74');
  });

  // Issue #3222 — the amount to pay says it is gross also when no VAT stands above it.
  it('says the total is gross on a quote without VAT, and prints no VAT row', async () => {
    Object.assign(detail, { taxRate: 0 });
    const html = await renderDetail();
    expect(html).toMatch(/Gross total<\/th>.*?<td[^>]*>€18\.50</);
    expect(html).not.toContain(t('account.quoteRequest.totals.net'));
    expect(html).not.toMatch(/VAT \(/);
  });

  it('writes the summary of a group in the page language too (issue #3222)', async () => {
    const group = { id: 'g1', name: 'Hall A', position: 0 };
    Object.assign(detail, { taxRate: 0.23, itemGroups: [group], items: [{ ...saved.items[0]!, groupId: 'g1', position: 0 }] });
    expect(await renderDetail()).toContain('net €18.50 · VAT €4.26 · gross €22.76');
  });

  it('says whose VAT it shows: the payer’s once another organization is printed as payer (issue #3309)', async () => {
    const { branch, contact } = saved.parties!;
    const withParties = (payer?: typeof branch) =>
      Object.assign(detail, { taxRate: 0.23, parties: { branch, contact, ...(payer ? { payer: { ...payer, kind: 'linked' } } : {}) } });
    const [ofPayer, ofBuyer] = [t('account.quoteRequest.totals.vatOfPayer'), t('account.quoteRequest.totals.vatMayChange')];

    withParties({ ...branch, organizationId: 'org-payer', name: 'Payer SA' });
    let html = await renderDetail();
    expect([html.includes(ofPayer), html.includes(ofBuyer)]).toEqual([true, false]);
    for (const payer of [undefined, branch]) {
      withParties(payer);
      html = await renderDetail();
      expect([html.includes(ofPayer), html.includes(ofBuyer)]).toEqual([false, true]);
    }
  });

  it('prints the net and names no VAT when its order cannot be read', async () => {
    Object.assign(detail, { taxRate: 0, taxRateStatus: 'unknown' });
    const html = await renderDetail();
    expect(html).toContain(t('account.quoteRequest.totals.net'));
    expect(html).not.toContain(t('account.quoteRequest.totals.gross'));
    expect(html).not.toMatch(/VAT \(/);
  });
});

describe('quote page — the history actor (owner manual test 2026-12-04, item 8)', () => {
  it('says the stored actor label through the catalogue', async () => {
    const html = await renderDetail();
    expect(html).toContain(`· ${t('account.quoteRequest.role.platformAdministrator')}`);
  });
});

describe('quote page — Place order wiring (checkpoint B CR-8, T049)', () => {
  it('hands convertQuoteToOrder this request, its convert call and the buyer storefront addresses', async () => {
    await renderDetail();
    const convertAction = captured.actions?.['convertAction'] as ((form: FormData) => Promise<void>) | undefined;
    expect(convertAction).toBeTypeOf('function');
    const form = new FormData();
    form.set('rfqId', RFQ_ID);
    await convertAction!(form);
    expect(convertQuoteToOrder).toHaveBeenCalledTimes(1);
    const [rfqId, deps] = convertQuoteToOrder.mock.calls[0] as unknown as [
      string,
      {
        convert: (id: string) => Promise<unknown>;
        storefrontAddresses: () => Promise<unknown>;
        ownAddresses: unknown[];
        allowHttp: boolean;
      },
    ];
    expect(rfqId).toBe(RFQ_ID);
    expect(deps.ownAddresses).toEqual([process.env['NEXT_PUBLIC_SITE_URL']]);
    expect(deps.allowHttp).toBe(process.env['NODE_ENV'] !== 'production');

    await deps.convert(RFQ_ID);
    expect(convertRfqToOrder).toHaveBeenCalledWith(SESSION, RFQ_ID);

    getSalesChannelAccess.mockResolvedValueOnce({
      permittedChannels: [{ storefrontUrl: 'https://pl.example.test' }, { storefrontUrl: null }],
    });
    expect(await deps.storefrontAddresses()).toEqual(['https://pl.example.test', null]);
    expect(getSalesChannelAccess).toHaveBeenCalledWith(expect.objectContaining({ viewerSession: SESSION }));

    getSalesChannelAccess.mockResolvedValueOnce(null);
    expect(await deps.storefrontAddresses()).toBeNull();
  });
});

describe('quote page — Place order for the quote organization only (checkpoint B D-8)', () => {
  it('lets a viewer of the quote organization (the branch) place the order', async () => {
    await renderDetail();
    expect(captured.actions?.['convertRefusal']).toBeNull();
  });

  it('tells a viewer of another organization (the head office) that the branch places it', async () => {
    viewer.organizationId = 'org-hq';
    await renderDetail();
    expect(captured.actions?.['convertRefusal']).toBe('head_office_contact');
  });

  it('leaves the button to the server when the viewer is unknown', async () => {
    viewer.organizationId = null;
    await renderDetail();
    expect(captured.actions?.['convertRefusal']).toBeNull();
  });
});

/**
 * `specs/199-quote-request-parties/` + issue #2371 — a resubmit from another Organization is
 * refused by the server; the page still passes `canResubmit` when the role allows it so the
 * actions row can show a disabled control with the outside-org note, instead of dropping
 * *Submit again* with no explanation. An unknown viewer keeps it.
 */
describe('quote page — Submit again ability for outside-organization viewers', () => {
  it('offers Submit again to a viewer of the quote organization', async () => {
    await renderDetail();
    expect(captured.actions?.['canResubmit']).toBe(true);
  });

  it('keeps canResubmit for another organization so the row can explain the refusal', async () => {
    viewer.organizationId = 'org-hq';
    await renderDetail();
    expect(captured.actions?.['canResubmit']).toBe(true);
    expect(captured.actions?.['convertRefusal']).toBe('head_office_contact');
  });

  it('keeps Submit again for an unknown viewer: the server stays the safety net', async () => {
    viewer.organizationId = null;
    await renderDetail();
    expect(captured.actions?.['canResubmit']).toBe(true);
  });
});
