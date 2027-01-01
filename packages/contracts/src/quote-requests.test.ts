import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  createQuoteRequestSchema,
  patchQuoteRequestSchema,
  quoteRequestAccountNegotiationSchema,
  quoteRequestHistoryActorSchema,
  quoteRequestHistoryChangeSchema,
  quoteRequestHistoryEntryKindSchema,
  quoteRequestHistoryEntrySchema,
  quoteRequestHistorySchema,
  quoteRequestItemSchema,
  quoteRequestNegotiationOverrideSchema,
  quoteRequestOrgNegotiationSchema,
  quoteRequestAmountSchema,
  quoteRequestSchema,
  quoteRequestSummarySchema,
  setQuoteRequestAccountNegotiationSchema,
  setQuoteRequestOrgNegotiationSchema,
  storefrontQuoteRequestNegotiationSchema,
  type CreateForCustomerOptions,
  type CreateQuoteRequest,
  type QuoteRequest,
  type QuoteRequestHistoryEntry,
  type QuoteRequestLineRecord,
  type QuoteRequestReadPort,
  type QuoteRequestSummary,
  type RfqCustomerContext,
  type RfqCustomerPort,
  QUOTE_REQUEST_DOCUMENT_TYPE,
  QUOTE_REQUEST_PDF_LIMITS,
  quoteRequestDocumentChoicesSchema,
  quoteRequestDocumentDataSchema,
  quoteRequestPdfSendRequestSchema,
  quoteRequestPdfSendResultSchema,
  rfqEventTypeSchema,
  rfqDiffEntrySchema,
  rfqComparisonAgainstLastSeenSchema,
  setQuoteRequestDocumentTemplateSchema,
  adminCreateQuoteRequestSchema,
  adminPatchQuoteRequestSchema,
  QUOTE_VALIDITY_DAYS_MAX,
  quoteRequestDeliverySchema,
  type QuoteRequestDelivery,
  adminQuoteRequestCreateDefaultsSchema,
  adminShareQuoteRequestSchema,
  type QuoteRequestRecord,
  adminChangeQuoteRequestPartiesSchema,
  adminQuoteRequestPartyCandidatesQuerySchema,
  adminQuoteRequestPartyCandidatesResponseSchema,
  adminQuoteRequestBranchSearchQuerySchema,
  adminQuoteRequestBranchSearchResponseSchema,
  quoteRequestPartiesSchema,
  quoteRequestSeparatorSchema,
} from './quote-requests.js';
import * as qr from './quote-requests.js';
import { ERROR_CODES } from './errors.js';

/**
 * Feature 146 — the contract additions for the at-request reference price, the
 * readable history and the per-customer price-negotiation lock. Every shape is
 * pinned here before any service code reads it (Principle II).
 */

const ID = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const AT = '2026-10-14T10:00:00.000Z';

/** An item as the routes answered it before this feature. */
const ITEM = {
  id: ID(1),
  productId: ID(2),
  productName: 'Bolt M8',
  productSlug: 'bolt-m8',
  variantId: null,
  variantLabel: null,
  quantity: 10,
  desiredUnitPrice: null,
  agreedUnitPrice: 12.5,
  lineNote: null,
  lineCurrency: 'PLN',
  discountPercent: null,
  taxRate: 0.23,
};

const QUOTE = {
  id: ID(10),
  businessId: 'Q-1',
  organizationId: ID(11),
  customerAccountId: ID(12),
  status: 'Pending',
  awaitingCustomerRevisionAcceptance: false,
  currentRevisionNumber: 1,
  lastCustomerSeenRevisionNumber: 1,
  headerNote: null,
  cancellationReason: null,
  customFieldValues: {},
  items: [ITEM],
  events: [],
  comparisonAgainstLastSeen: null,
  submittedAt: AT,
  approvedAt: null,
  canceledAt: null,
  completedAt: null,
  expiredAt: null,
  expiresAt: null,
  convertedOrderId: null,
  taxRate: 0.23,
  createdAt: AT,
  updatedAt: AT,
  version: 1,
};

const LINE_REF = {
  productId: ID(2),
  variantId: null,
  productName: 'Bolt M8 (box of 50)',
  variantLabel: null,
};

const line = (n: number) => ({ productId: ID(100 + n), quantity: 1 });

describe('quote request item — admin additions', () => {
  it('parses an item without any of the new keys (customer replies stay unchanged)', () => {
    const parsed = quoteRequestItemSchema.parse(ITEM);
    expect(parsed).not.toHaveProperty('referencePrice');
    expect(parsed).not.toHaveProperty('customerProposedUnitPrice');
  });

  it('parses an item carrying the reference price, the proposal and the packaging snapshot', () => {
    const parsed = quoteRequestItemSchema.parse({
      ...ITEM,
      referencePrice: { amount: 11.99, currency: 'PLN', capturedAt: AT },
      customerProposedUnitPrice: 10,
      packagingUnitName: 'Box of 50',
      packagingUnitBaseQuantity: 50,
    });
    expect(parsed.referencePrice).toEqual({ amount: 11.99, currency: 'PLN', capturedAt: AT });
    expect(parsed.customerProposedUnitPrice).toBe(10);
    expect(parsed.packagingUnitName).toBe('Box of 50');
    expect(parsed.packagingUnitBaseQuantity).toBe(50);
  });

  it('accepts null for each new key', () => {
    const parsed = quoteRequestItemSchema.parse({
      ...ITEM,
      referencePrice: null,
      customerProposedUnitPrice: null,
      packagingUnitName: null,
      packagingUnitBaseQuantity: null,
    });
    expect(parsed.referencePrice).toBeNull();
    expect(parsed.customerProposedUnitPrice).toBeNull();
  });

  it('refuses a reference price whose currency is not a three-letter code', () => {
    expect(() =>
      quoteRequestItemSchema.parse({
        ...ITEM,
        referencePrice: { amount: 1, currency: 'ZLOTY', capturedAt: AT },
      }),
    ).toThrow();
  });

  it('refuses a non-positive packaging base quantity', () => {
    expect(() => quoteRequestItemSchema.parse({ ...ITEM, packagingUnitBaseQuantity: 0 })).toThrow();
  });

  it('carries salesChannelId on the request as an optional, nullable key', () => {
    expect(quoteRequestSchema.parse(QUOTE)).not.toHaveProperty('salesChannelId');
    expect(quoteRequestSchema.parse({ ...QUOTE, salesChannelId: null }).salesChannelId).toBeNull();
    expect(quoteRequestSchema.parse({ ...QUOTE, salesChannelId: ID(13) }).salesChannelId).toBe(ID(13));
  });

  it('carries salesChannelName, the quote store\'s name, as an optional, nullable key (199 FR-024)', () => {
    expect(quoteRequestSchema.parse(QUOTE)).not.toHaveProperty('salesChannelName');
    expect(quoteRequestSchema.parse({ ...QUOTE, salesChannelName: null }).salesChannelName).toBeNull();
    expect(quoteRequestSchema.parse({ ...QUOTE, salesChannelName: 'EU store' }).salesChannelName).toBe('EU store');
  });
});

describe('quote request history — changes', () => {
  const changes = [
    { kind: 'line_added', line: LINE_REF, quantity: 5, agreedUnitPrice: 9.5, currency: 'PLN' },
    { kind: 'line_removed', line: LINE_REF },
    { kind: 'line_quantity', line: LINE_REF, before: 5, after: 10 },
    { kind: 'line_agreed_unit_price', line: LINE_REF, before: null, after: 9.5, currency: 'PLN' },
    { kind: 'line_proposed_unit_price', line: LINE_REF, before: 8, after: null, currency: 'PLN' },
    { kind: 'line_note', line: LINE_REF, before: null, after: 'Deliver on pallets' },
    { kind: 'header_note', before: 'old', after: null },
    { kind: 'validity', before: null, after: AT },
    // `specs/192-quote-request-draft-share/` — the days of an unshared quote.
    { kind: 'validity_days', before: null, after: 30 },
    // Feature 159 — the grouping kinds.
    { kind: 'group_added', group: { id: ID(40), name: 'Ground floor' } },
    { kind: 'group_removed', group: { id: ID(40), name: 'Ground floor' } },
    { kind: 'group_renamed', groupId: ID(40), before: 'First floor', after: 'Floor 1' },
    { kind: 'line_group', line: LINE_REF, before: 'Ground floor', after: null },
    { kind: 'line_order' },
    // Spec 208 — the description and the separator kinds.
    { kind: 'line_description', line: LINE_REF, before: null, after: 'For the north wing' },
    { kind: 'separator_added', separator: { id: ID(41), title: 'Lighting' } },
    { kind: 'separator_removed', separator: { id: ID(41), title: 'Lighting' } },
    { kind: 'separator_renamed', separatorId: ID(41), before: 'Lighting', after: 'Lamps' },
    { kind: 'separator_group', separator: { id: ID(41), title: 'Lighting' }, before: null, after: 'Ground floor' },
  ];

  it('a line reference may name its group — `null` = ungrouped — where one product sits on several lines (N-32)', () => {
    for (const groupName of ['Hall A', null]) {
      const change = { kind: 'line_quantity', line: { ...LINE_REF, groupName }, before: 5, after: 3 };
      expect(quoteRequestHistoryChangeSchema.parse(change)).toEqual(change);
    }
    expect(quoteRequestHistoryChangeSchema.parse({ kind: 'line_removed', line: LINE_REF })).toEqual({
      kind: 'line_removed',
      line: LINE_REF,
    });
  });

  it.each(changes.map((c) => [c.kind, c]))('parses a %s change', (_kind, change) => {
    expect(quoteRequestHistoryChangeSchema.parse(change)).toEqual(change);
  });

  it('covers every change kind the contract declares, and no more', () => {
    const kinds = quoteRequestHistoryChangeSchema.options.map((o) => o.shape.kind.value).sort();
    expect(kinds).toEqual(changes.map((c) => c.kind).sort());
  });

  it('refuses an unknown change kind', () => {
    expect(() =>
      quoteRequestHistoryChangeSchema.parse({ kind: 'line_packaging', line: LINE_REF }),
    ).toThrow();
  });
});

describe('quote request history — actors', () => {
  it.each([
    [{ kind: 'admin', adminUserId: ID(20), name: 'Anna Nowak', recordedRole: 'Sales' }],
    [{ kind: 'customer', customerAccountId: ID(21), name: 'Jan Kowalski', email: 'jan@example.com', recordedRole: null }],
    [{ kind: 'system' }],
    [{ kind: 'unknown', recordedRole: null }],
  ])('parses %o', (actor) => {
    expect(quoteRequestHistoryActorSchema.parse(actor)).toEqual(actor);
  });

  it('refuses an unknown actor kind', () => {
    expect(() => quoteRequestHistoryActorSchema.parse({ kind: 'robot' })).toThrow();
  });

  it('never carries an administrator e-mail (T9): the admin arm declares no email key and strips one', () => {
    const adminArm = quoteRequestHistoryActorSchema.options.find((o) => o.shape.kind.value === 'admin');
    expect(adminArm).toBeDefined();
    expect(Object.keys(adminArm!.shape)).not.toContain('email');

    const parsed = quoteRequestHistoryActorSchema.parse({
      kind: 'admin',
      adminUserId: ID(20),
      name: null,
      recordedRole: null,
      email: 'admin@example.com',
    });
    expect(parsed).not.toHaveProperty('email');
  });
});

describe('quote request history — entries and response', () => {
  const ENTRY = {
    id: ID(30),
    eventIds: [ID(30), ID(31)],
    kind: 'modified',
    occurredAt: AT,
    actor: { kind: 'system' },
    revisionNumber: 2,
    note: null,
    reason: null,
    changes: [],
    relatedQuoteRequestId: null,
    orderId: null,
  };

  it('parses every entry kind', () => {
    for (const kind of quoteRequestHistoryEntryKindSchema.options) {
      expect(quoteRequestHistoryEntrySchema.parse({ ...ENTRY, kind }).kind).toBe(kind);
    }
    // 192 added `shared`; `specs/199-quote-request-parties/` added `parties_changed` and `parties_filled`;
    // `specs/219-quote-base-document/` added `derived_quote_created` (projected) and `superseded`;
    // issue #3558 added `variant_completed`; `specs/228-bulk-owner-reassignment/` added `assigned` (projected).
    // Exhaustive on purpose: a new kind fails here until it is named, and parsed below if it carries a payload.
    expect([...quoteRequestHistoryEntryKindSchema.options].sort()).toEqual(
      [
        'submitted',
        'resubmitted',
        'created_by_admin',
        'created',
        'modified',
        'approved',
        'accepted_by_customer',
        'rejected_by_customer',
        'canceled',
        'expired',
        'completed',
        'note_added',
        'pdf_sent',
        'custom_field_carry_skipped',
        'shared',
        'parties_changed',
        'parties_filled',
        'derived_quote_created',
        'superseded',
        'variant_completed',
        'assigned',
      ].sort(),
    );
  });

  it('228 — an assigned entry names who held the quote and who holds it, and the bulk change it was part of', () => {
    const assignment = { from: { adminUserId: ID(41), name: 'Anna Nowak' }, to: null, operationId: ID(42) };
    expect(quoteRequestHistoryEntrySchema.parse({ ...ENTRY, kind: 'assigned', assignment }).assignment).toEqual(assignment);
    expect(quoteRequestHistoryEntrySchema.parse(ENTRY)).not.toHaveProperty('assignment');
    expect(
      quoteRequestHistoryEntrySchema.safeParse({ ...ENTRY, kind: 'assigned', assignment: { ...assignment, from: { adminUserId: 'x', name: null } } })
        .success,
    ).toBe(false);
  });

  it('219 — an entry may name its related quote, as its reader may see it', () => {
    const related = { id: ID(40), businessId: 'Q-40', status: 'Superseded' };
    expect(quoteRequestHistoryEntrySchema.parse({ ...ENTRY, kind: 'derived_quote_created', relatedQuote: related }).relatedQuote).toEqual(related);
    expect(quoteRequestHistoryEntrySchema.parse({ ...ENTRY, kind: 'superseded', relatedQuote: null }).relatedQuote).toBeNull();
    expect(quoteRequestHistoryEntrySchema.parse(ENTRY)).not.toHaveProperty('relatedQuote');
    expect(quoteRequestHistoryEntrySchema.safeParse({ ...ENTRY, relatedQuote: { id: ID(40) } }).success).toBe(false);
    expect(rfqEventTypeSchema.parse('superseded')).toBe('superseded');
  });

  it('refuses an unknown entry kind', () => {
    expect(() => quoteRequestHistoryEntrySchema.parse({ ...ENTRY, kind: 'note-added' })).toThrow();
  });

  it('holds one or two merged event ids, never none and never three', () => {
    expect(() => quoteRequestHistoryEntrySchema.parse({ ...ENTRY, eventIds: [] })).toThrow();
    expect(() =>
      quoteRequestHistoryEntrySchema.parse({ ...ENTRY, eventIds: [ID(1), ID(2), ID(3)] }),
    ).toThrow();
  });

  it('answers { entries, truncated } (T9)', () => {
    const parsed = quoteRequestHistorySchema.parse({ entries: [ENTRY], truncated: true });
    expect(parsed.truncated).toBe(true);
    expect(parsed.entries).toHaveLength(1);
    expect(() => quoteRequestHistorySchema.parse({ entries: [ENTRY] })).toThrow();

    const typed: QuoteRequestHistoryEntry = parsed.entries[0]!;
    expect(typed.kind).toBe('modified');
  });
});

describe('price negotiation DTOs', () => {
  it('parses the organization value, with a null updatedAt when no row exists', () => {
    const value = { organizationId: ID(40), priceProposalsAllowed: true, updatedAt: null };
    expect(quoteRequestOrgNegotiationSchema.parse(value)).toEqual(value);
  });

  it('parses the account value with its effective source', () => {
    const value = {
      customerAccountId: ID(41),
      organizationId: ID(40),
      override: 'inherit',
      organizationPriceProposalsAllowed: false,
      effectivePriceProposalsAllowed: false,
      effectiveSource: 'organization',
      updatedAt: AT,
    };
    expect(quoteRequestAccountNegotiationSchema.parse(value)).toEqual(value);
    expect(() =>
      quoteRequestAccountNegotiationSchema.parse({ ...value, effectiveSource: 'channel' }),
    ).toThrow();
  });

  it('knows exactly three overrides', () => {
    expect(quoteRequestNegotiationOverrideSchema.options).toEqual(['inherit', 'allowed', 'not_allowed']);
  });

  it('the two admin set bodies refuse an unknown key (admin bodies stay strict)', () => {
    expect(setQuoteRequestOrgNegotiationSchema.parse({ priceProposalsAllowed: false })).toEqual({
      priceProposalsAllowed: false,
    });
    expect(() =>
      setQuoteRequestOrgNegotiationSchema.parse({ priceProposalsAllowed: false, organizationId: ID(1) }),
    ).toThrow();

    expect(setQuoteRequestAccountNegotiationSchema.parse({ override: 'allowed' })).toEqual({
      override: 'allowed',
    });
    expect(() =>
      setQuoteRequestAccountNegotiationSchema.parse({ override: 'allowed', customerAccountId: ID(1) }),
    ).toThrow();
  });

  it('the storefront read carries exactly one key — no id, no organization value, no override', () => {
    expect(Object.keys(storefrontQuoteRequestNegotiationSchema.shape)).toEqual(['priceProposalsAllowed']);
    expect(storefrontQuoteRequestNegotiationSchema.parse({ priceProposalsAllowed: true })).toEqual({
      priceProposalsAllowed: true,
    });
  });
});

describe('customer-facing request schemas (T11, M4)', () => {
  const items = (n: number) => Array.from({ length: n }, (_, i) => line(i));

  // Issue #943 — a quote request holds up to 1,000 lines.
  it('createQuoteRequestSchema accepts 1000 items and refuses 1001', () => {
    expect(createQuoteRequestSchema.parse({ items: items(1000) }).items).toHaveLength(1000);
    expect(() => createQuoteRequestSchema.parse({ items: items(1001) })).toThrow();
  });

  it('patchQuoteRequestSchema accepts 1000 items and refuses 1001', () => {
    expect(patchQuoteRequestSchema.parse({ items: items(1000) }).items).toHaveLength(1000);
    expect(() => patchQuoteRequestSchema.parse({ items: items(1001) })).toThrow();
  });

  it('createQuoteRequestSchema is not strict: an unknown line or body key is stripped, not refused', () => {
    const parsed = createQuoteRequestSchema.parse({
      items: [{ ...line(1), referenceUnitPrice: '1.00' }],
      lineReferencePrices: [{ amount: '1.00', currency: 'PLN' }],
    });
    expect(parsed.items[0]).not.toHaveProperty('referenceUnitPrice');
    expect(parsed).not.toHaveProperty('lineReferencePrices');
  });

  it('patchQuoteRequestSchema keeps the strictness it already had at the body level', () => {
    expect(() =>
      patchQuoteRequestSchema.parse({
        items: [line(1)],
        lineReferencePrices: [{ amount: '1.00', currency: 'PLN' }],
      }),
    ).toThrow();
  });
});

describe('in-process ports (type level)', () => {
  it('QuoteRequestLineRecord: a stub without the reference fields still satisfies QuoteRequestReadPort (additive)', async () => {
    const legacy = {
      id: ID(50),
      quoteRequestId: ID(10),
      productId: ID(2),
      productName: 'Bolt M8',
      variantId: null,
      quantity: 1,
      packagingUnitName: null,
      packagingUnitBaseQuantity: null,
      lineCurrency: 'PLN',
      agreedUnitPrice: null,
      desiredUnitPrice: null,
    };
    const port: QuoteRequestReadPort = {
      findById: async () => null,
      statusName: async (status) => status,
      listOpenForOrganizations: async () => [],
      listItems: async () => [legacy],
      findByBusinessId: async () => null,
      amountOf: async () => ({ amount: '0.00', currency: 'PLN', agreement: 'partial' }),
      findByIds: async () => [],
      amountsOf: async () => new Map(),
    };
    expect(await port.listItems(ID(10))).toEqual([legacy]);
  });

  it('QuoteRequestLineRecord carries the stored reference for export readers', () => {
    const withReference: QuoteRequestLineRecord = {
      id: ID(50),
      quoteRequestId: ID(10),
      productId: ID(2),
      productName: 'Bolt M8',
      variantId: null,
      quantity: 1,
      packagingUnitName: null,
      packagingUnitBaseQuantity: null,
      lineCurrency: 'PLN',
      agreedUnitPrice: null,
      desiredUnitPrice: null,
      referenceUnitPrice: '11.99',
      referenceCurrency: 'PLN',
    };
    expect(withReference.referenceUnitPrice).toBe('11.99');
  });

  it('RfqCustomerPort.createForCustomer takes an optional trailing options argument', async () => {
    const calls: Array<CreateForCustomerOptions | undefined> = [];
    const port: RfqCustomerPort = {
      createForCustomer: async (_ctx: RfqCustomerContext, _input: CreateQuoteRequest, options?: CreateForCustomerOptions) => {
        calls.push(options);
        return QUOTE as unknown as QuoteRequest;
      },
      listForCustomer: async (): Promise<QuoteRequestSummary[]> => [],
    };
    const ctx: RfqCustomerContext = { customerAccountId: ID(12), organizationId: ID(11) };
    const input: CreateQuoteRequest = { items: [line(1), line(2)] };

    await port.createForCustomer(ctx, input);
    await port.createForCustomer(ctx, input, {
      lineReferencePrices: [{ amount: '12.50', currency: 'PLN' }, null],
    });
    expect(calls).toEqual([undefined, { lineReferencePrices: [{ amount: '12.50', currency: 'PLN' }, null] }]);

    // A two-argument implementation — every existing one — still satisfies the port.
    const legacy: RfqCustomerPort = {
      createForCustomer: async (_ctx: RfqCustomerContext, _input: CreateQuoteRequest) => QUOTE as unknown as QuoteRequest,
      listForCustomer: async () => [],
    };
    expect(await legacy.listForCustomer(ctx)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Feature 153 — the quote PDF (`specs/153-quote-request-pdf-template/`)
// ---------------------------------------------------------------------------

describe('quote PDF — the remembered template and the choices (T020)', () => {
  it('names the document type', () => {
    expect(QUOTE_REQUEST_DOCUMENT_TYPE).toBe('quote_requests.quote_request');
  });

  it('the admin reply may carry documentTemplateId; older replies without it still parse', () => {
    const base = quoteRequestSchema.shape.documentTemplateId;
    expect(base.safeParse(undefined).success).toBe(true);
    expect(base.safeParse(null).success).toBe(true);
    expect(base.safeParse(ID(9)).success).toBe(true);
    expect(base.safeParse('nope').success).toBe(false);
  });

  it('the remember body is a uuid or null', () => {
    expect(setQuoteRequestDocumentTemplateSchema.parse({ documentTemplateId: null })).toEqual({ documentTemplateId: null });
    expect(setQuoteRequestDocumentTemplateSchema.safeParse({ documentTemplateId: 'x' }).success).toBe(false);
    expect(setQuoteRequestDocumentTemplateSchema.safeParse({}).success).toBe(false);
  });

  it('the choices answer', () => {
    const choices = {
      templates: [{ id: ID(1), name: 'A', salesChannelId: ID(2), languages: ['pl-PL'], isDefault: false }],
      rememberedTemplateId: ID(3),
      rememberedTemplateMissing: true,
      effectiveDefaultId: null,
      builtInLanguages: ['en-US', 'pl-PL'],
      suggestedLanguage: 'pl-PL',
      requesterEmail: 'buyer@example.com',
    };
    expect(quoteRequestDocumentChoicesSchema.parse(choices)).toEqual(choices);
    expect(quoteRequestDocumentChoicesSchema.safeParse({ ...choices, requesterEmail: null }).success).toBe(true);
  });

  it('the document data is JSON-serialisable and nullable where the quote may lack a value', () => {
    const data = {
      generatedAt: AT,
      quote: {
        id: ID(1), businessId: 'QR-1', status: 'pending', revisionNumber: 1, createdAt: AT, issuedAt: AT, submittedAt: null,
        approvedAt: null, expiresAt: null, headerNote: null, taxRate: 0.23, currency: 'PLN',
      },
      channel: null,
      buyer: { organizationName: 'Acme', legalName: null, taxId: '123', address: null, customerName: null, customerEmail: null },
      salesRep: null,
      details: [],
      lines: [
        {
          id: ID(2), productId: ID(3), productName: 'Bolt', variantLabel: null, sku: null, quantity: 3,
          packagingUnitName: null, packagingUnitBaseQuantity: null, agreedUnitPrice: null, proposedUnitPrice: null,
          referenceUnitPrice: null, referenceCurrency: null, lineCurrency: 'PLN', lineNote: null, attributes: {},
        },
      ],
    };
    // Feature 159 added `groups` and each line's `groupId`/`position`,
    // issue #1904 each line's `productUrl`, and spec 199 (T035) `payer`,
    // defaulted so data built before them still parses.
    expect(quoteRequestDocumentDataSchema.parse(JSON.parse(JSON.stringify(data)))).toEqual({
      ...data,
      payer: null,
      groups: [],
      // Spec 208 — `separators` and each line's `lineDescription`, defaulted likewise.
      separators: [],
      lines: data.lines.map((l) => ({ ...l, groupId: null, position: 0, productUrl: null, lineDescription: null })),
    });
  });
});

describe('quote PDF — sending (T055, owner answer Q4)', () => {
  it('the limits', () => {
    expect(QUOTE_REQUEST_PDF_LIMITS).toEqual({ maxRecipients: 5, maxMessageLength: 2000, maxAttachmentBytes: 10 * 1024 * 1024 });
  });

  it('trims and de-duplicates the recipients case-insensitively, keeping the first spelling', () => {
    const parsed = quoteRequestPdfSendRequestSchema.parse({
      recipients: [' Buyer@Example.com ', 'buyer@example.com', 'two@example.com'],
    });
    expect(parsed.recipients).toEqual(['Buyer@Example.com', 'two@example.com']);
  });

  it.each([
    ['no recipient', { recipients: [] }],
    ['a malformed address', { recipients: ['not-an-address'] }],
    ['six recipients', { recipients: ['a@x.pl', 'b@x.pl', 'c@x.pl', 'd@x.pl', 'e@x.pl', 'f@x.pl'] }],
    ['an over-long message', { recipients: ['a@x.pl'], message: 'x'.repeat(2001) }],
    ['a template id that is no uuid', { recipients: ['a@x.pl'], templateId: 'x' }],
    ['a language outside the grammar', { recipients: ['a@x.pl'], language: 'polish' }],
  ])('refuses %s', (_label, body) => {
    expect(quoteRequestPdfSendRequestSchema.safeParse(body).success).toBe(false);
  });

  it('five distinct recipients, a message, a template and a language are accepted', () => {
    expect(
      quoteRequestPdfSendRequestSchema.safeParse({
        recipients: ['a@x.pl', 'b@x.pl', 'c@x.pl', 'd@x.pl', 'e@x.pl', 'A@x.pl'],
        message: 'Hello',
        templateId: ID(1),
        language: 'pl-PL',
      }).success,
    ).toBe(true);
  });

  it('the result', () => {
    const result = { sent: ['a@x.pl'], failed: [], templateId: null, templateSource: 'built_in', requestedTemplateMissing: false };
    expect(quoteRequestPdfSendResultSchema.parse(result)).toEqual(result);
  });

  it('a pdf-sent event and a pdf_sent history entry with its delivery', () => {
    expect(rfqEventTypeSchema.parse('pdf-sent')).toBe('pdf-sent');
    const entry = quoteRequestHistoryEntrySchema.parse({
      id: ID(30),
      eventIds: [ID(30)],
      kind: 'pdf_sent',
      occurredAt: AT,
      actor: { kind: 'admin', adminUserId: ID(5), name: 'Rep', recordedRole: null },
      revisionNumber: null,
      note: null,
      reason: null,
      changes: null,
      relatedQuoteRequestId: null,
      orderId: null,
      delivery: { recipients: ['a@x.pl'], templateName: null, language: 'pl-PL', message: null },
    });
    expect(entry.delivery?.recipients).toEqual(['a@x.pl']);
  });

  it('declares the three error codes', () => {
    for (const code of ['QUOTE_REQUEST_PDF_TOO_LARGE', 'QUOTE_REQUEST_PDF_EMAIL_UNAVAILABLE', 'QUOTE_REQUEST_PDF_SEND_FAILED']) {
      expect((ERROR_CODES as Record<string, string>)[code]).toBe(code);
    }
  });
});

// ---------------------------------------------------------------------------
// Feature 159 — line groups (`specs/159-quote-request-item-groups/`)
// ---------------------------------------------------------------------------

describe('line groups — admin request bodies (T005)', () => {
  const G = ID(50);
  const patchLine = (n: number, groupKey?: string | null) => ({
    productId: ID(100 + n),
    quantity: 1,
    ...(groupKey === undefined ? {} : { groupKey }),
  });
  const paths = (result: { error?: { issues: { path: PropertyKey[] }[] } }) =>
    (result.error?.issues ?? []).map((issue) => issue.path.join('.'));

  it('PATCH accepts groups with lines naming them, and ungrouped lines', () => {
    const parsed = adminPatchQuoteRequestSchema.parse({
      groups: [
        { key: 'g1', id: G, name: ' Ground floor ' },
        { key: 'n1', name: 'Options' },
      ],
      items: [patchLine(1, 'g1'), patchLine(2, 'n1'), patchLine(3, null), patchLine(4)],
    });
    expect(parsed.groups?.[0]).toEqual({ key: 'g1', id: G, name: 'Ground floor' });
    expect(parsed.items?.map((item) => item.groupKey)).toEqual(['g1', 'n1', null, undefined]);
  });

  it('PATCH refuses groups without items at `groups`', () => {
    const result = adminPatchQuoteRequestSchema.safeParse({ groups: [{ key: 'g1', name: 'A' }] });
    expect(paths(result)).toEqual(['groups']);
  });

  it('PATCH refuses an unknown groupKey, duplicate keys and ids, an empty name and 51 groups', () => {
    expect(
      paths(adminPatchQuoteRequestSchema.safeParse({ items: [patchLine(1, 'nope')] })),
    ).toEqual(['items.0.groupKey']);
    expect(
      paths(
        adminPatchQuoteRequestSchema.safeParse({
          groups: [
            { key: 'a', name: 'A' },
            { key: 'a', name: 'B' },
          ],
          items: [patchLine(1)],
        }),
      ),
    ).toEqual(['groups.1.key']);
    expect(
      paths(
        adminPatchQuoteRequestSchema.safeParse({
          groups: [
            { key: 'a', id: G, name: 'A' },
            { key: 'b', id: G, name: 'B' },
          ],
          items: [patchLine(1)],
        }),
      ),
    ).toEqual(['groups.1.id']);
    expect(
      paths(
        adminPatchQuoteRequestSchema.safeParse({
          groups: [{ key: 'a', name: '  ' }],
          items: [patchLine(1)],
        }),
      ),
    ).toEqual(['groups.0.name']);
    const many = Array.from({ length: 51 }, (_, i) => ({ key: `k${i}`, name: `G${i}` }));
    expect(
      paths(adminPatchQuoteRequestSchema.safeParse({ groups: many, items: [patchLine(1)] })),
    ).toContain('groups');
  });

  it('PATCH stays strict at the body level', () => {
    expect(
      adminPatchQuoteRequestSchema.safeParse({ items: [patchLine(1)], itemGroups: [] }).success,
    ).toBe(false);
  });

  it('POST create accepts groups without ids and refuses an id', () => {
    const base = { organizationId: ID(11), customerAccountId: ID(12) };
    const item = (groupKey?: string) => ({
      productId: ID(2),
      quantity: 1,
      agreedUnitPrice: 1,
      ...(groupKey ? { groupKey } : {}),
    });
    const ok = adminCreateQuoteRequestSchema.safeParse({
      ...base,
      groups: [{ key: 'g', name: 'A' }],
      items: [item('g'), item()],
    });
    expect(ok.success).toBe(true);
    expect(
      adminCreateQuoteRequestSchema.safeParse({
        ...base,
        groups: [{ key: 'g', id: ID(5), name: 'A' }],
        items: [item('g')],
      }).success,
    ).toBe(false);
    expect(paths(adminCreateQuoteRequestSchema.safeParse({ ...base, items: [item('x')] }))).toEqual(
      ['items.0.groupKey'],
    );
  });

  it('customer schemas carry no grouping key: create strips it, PATCH refuses `groups`', () => {
    const created = createQuoteRequestSchema.parse({
      items: [{ ...line(1), groupKey: 'g' }],
      groups: [{ key: 'g', name: 'A' }],
    });
    expect(created).not.toHaveProperty('groups');
    expect(created.items[0]).not.toHaveProperty('groupKey');
    expect(
      patchQuoteRequestSchema.safeParse({ items: [line(1)], groups: [{ key: 'g', name: 'A' }] })
        .success,
    ).toBe(false);
    const patched = patchQuoteRequestSchema.parse({ items: [{ ...line(1), groupKey: 'g' }] });
    expect(patched.items?.[0]).not.toHaveProperty('groupKey');
  });
});

describe('line groups — replies (T005)', () => {
  it('an item written before the feature parses with groupId null and position 0', () => {
    const parsed = quoteRequestItemSchema.parse(ITEM);
    expect(parsed.groupId).toBeNull();
    expect(parsed.position).toBe(0);
  });

  it('an item carries its group and position', () => {
    const parsed = quoteRequestItemSchema.parse({ ...ITEM, groupId: ID(50), position: 3 });
    expect(parsed).toMatchObject({ groupId: ID(50), position: 3 });
    expect(quoteRequestItemSchema.safeParse({ ...ITEM, position: -1 }).success).toBe(false);
  });

  it('a quote reply defaults itemGroups to [] and carries groups when given', () => {
    expect(quoteRequestSchema.parse(QUOTE).itemGroups).toEqual([]);
    const groups = [{ id: ID(50), name: 'Ground floor', position: 0 }];
    expect(quoteRequestSchema.parse({ ...QUOTE, itemGroups: groups }).itemGroups).toEqual(groups);
  });

  it('the customer comparison may say the grouping changed, with no other key', () => {
    expect(rfqDiffEntrySchema.parse({ kind: 'grouping' })).toEqual({ kind: 'grouping' });
    const parsed = rfqComparisonAgainstLastSeenSchema.parse({
      diff: [{ kind: 'grouping', groupName: 'leak' }],
      lastSeenRevisionNumber: 1,
      currentRevisionNumber: 2,
    });
    expect(parsed.diff[0]).toEqual({ kind: 'grouping' });
  });

  it('an admin PATCH line may name the stored line it was split off (N-33)', () => {
    const body = {
      items: [
        { id: ID(60), productId: ID(2), quantity: 5 },
        { productId: ID(2), quantity: 3, splitFromId: ID(60) },
      ],
    };
    expect(adminPatchQuoteRequestSchema.parse(body).items?.[1]).toMatchObject({ splitFromId: ID(60) });
    expect(() =>
      adminPatchQuoteRequestSchema.parse({ items: [{ productId: ID(2), quantity: 3, splitFromId: 'nope' }] }),
    ).toThrow();
  });

  it('a line entry of the comparison may name its group where one product sits on several lines (N-32)', () => {
    const base = { kind: 'line_quantity', productId: ID(2), productName: 'Bolt', before: 5, after: 3 } as const;
    expect(rfqDiffEntrySchema.parse(base)).toEqual(base);
    expect(rfqDiffEntrySchema.parse({ ...base, groupName: 'Hall A' })).toEqual({ ...base, groupName: 'Hall A' });
    expect(rfqDiffEntrySchema.parse({ ...base, groupName: null })).toEqual({ ...base, groupName: null });
    for (const kind of ['line_added', 'line_removed', 'line_agreed_unit_price'] as const) {
      const option = rfqDiffEntrySchema.options.find((o) => o.shape.kind.value === kind)!;
      expect(Object.keys(option.shape)).toContain('groupName');
    }
  });

  it("the document data carries non-empty groups and each line's group and position", () => {
    const shape = quoteRequestDocumentDataSchema.shape;
    expect(shape.groups.parse([{ id: ID(50), name: 'A', position: 0 }])).toHaveLength(1);
    const lineShape = shape.lines.element;
    expect(lineShape.shape.groupId.parse(ID(50))).toBe(ID(50));
    expect(lineShape.shape.position.parse(undefined)).toBe(0);
  });

  it("issue #1904 — each line carries its product page's address, null where there is none", () => {
    const lineShape = quoteRequestDocumentDataSchema.shape.lines.element;
    expect(lineShape.shape.productUrl.parse(undefined)).toBeNull();
    expect(lineShape.shape.productUrl.parse('https://shop.example.com/p/bolt')).toBe('https://shop.example.com/p/bolt');
  });

  it('a read-port line record without group or position still satisfies the port (additive)', () => {
    const record: QuoteRequestLineRecord = {
      id: ID(1),
      quoteRequestId: ID(2),
      productId: ID(3),
      productName: 'Bolt',
      variantId: null,
      quantity: 1,
      packagingUnitName: null,
      packagingUnitBaseQuantity: null,
      lineCurrency: 'PLN',
      agreedUnitPrice: null,
      desiredUnitPrice: null,
    };
    const grouped: QuoteRequestLineRecord = {
      ...record,
      position: 2,
      group: { id: ID(50), name: 'A', position: 0 },
    };
    expect(grouped.group?.name).toBe('A');
    expect(record.group).toBeUndefined();
  });
});

describe('feature 162 — the custom-field-carry-skipped history event', () => {
  it('is an event type', () => {
    expect(rfqEventTypeSchema.parse('custom-field-carry-skipped')).toBe('custom-field-carry-skipped');
  });

  it('projects to a custom_field_carry_skipped entry naming its source and every skipped key', () => {
    expect(quoteRequestHistoryEntryKindSchema.parse('custom_field_carry_skipped')).toBe('custom_field_carry_skipped');
    const entry = quoteRequestHistoryEntrySchema.parse({
      id: ID(40),
      eventIds: [ID(40)],
      kind: 'custom_field_carry_skipped',
      occurredAt: AT,
      actor: { kind: 'system' },
      revisionNumber: null,
      note: null,
      reason: null,
      changes: null,
      relatedQuoteRequestId: null,
      orderId: null,
      customFieldCarry: {
        source: { entityType: 'opportunity', recordId: ID(41), reference: 'OPP-7' },
        skipped: [{ key: 'order_source', reason: 'audience_mismatch' }],
      },
    });
    expect(entry.customFieldCarry?.skipped).toEqual([{ key: 'order_source', reason: 'audience_mismatch' }]);
  });

  it('refuses a carry entry that skipped nothing or names another source type', () => {
    const base = {
      id: ID(42),
      eventIds: [ID(42)],
      kind: 'custom_field_carry_skipped',
      occurredAt: AT,
      actor: { kind: 'system' },
      revisionNumber: null,
      note: null,
      reason: null,
      changes: null,
      relatedQuoteRequestId: null,
      orderId: null,
    };
    const source = { entityType: 'opportunity', recordId: ID(43), reference: 'OPP-8' };
    expect(
      quoteRequestHistoryEntrySchema.safeParse({ ...base, customFieldCarry: { source, skipped: [] } }).success,
    ).toBe(false);
    expect(
      quoteRequestHistoryEntrySchema.safeParse({
        ...base,
        customFieldCarry: {
          source: { ...source, entityType: 'order' },
          skipped: [{ key: 'k', reason: 'value_invalid' }],
        },
      }).success,
    ).toBe(false);
  });
});

describe('163 — the operator names the channel an on-behalf quote request is raised on (T155 §1.5c)', () => {
  const base = {
    organizationId: ID(1),
    customerAccountId: ID(2),
    items: [{ productId: ID(3), quantity: 1, agreedUnitPrice: 1 }],
  };

  it('carries an optional `salesChannelId`, kept as sent', () => {
    expect(adminCreateQuoteRequestSchema.parse({ ...base, salesChannelId: ID(4) }).salesChannelId).toBe(ID(4));
    expect(adminCreateQuoteRequestSchema.parse(base)).not.toHaveProperty('salesChannelId');
  });

  it('refuses a channel that is not an id', () => {
    expect(adminCreateQuoteRequestSchema.safeParse({ ...base, salesChannelId: 'b2c' }).success).toBe(false);
  });
});

describe('issue #456 — one rule for what a quote request is worth', () => {
  it('the amount is a two-place string, with its currency and how far it is agreed', () => {
    for (const agreement of ['agreed', 'partial', 'none'] as const) {
      expect(quoteRequestAmountSchema.parse({ amount: '37.50', currency: 'PLN', agreement })).toEqual({
        amount: '37.50',
        currency: 'PLN',
        agreement,
      });
    }
  });

  it('a quote without any price has no amount — not 0.00 (PO ruling of 2026-11-08)', () => {
    expect(quoteRequestAmountSchema.parse({ amount: null, currency: null, agreement: 'none' }).amount).toBeNull();
  });

  it('refuses an amount that is not two places, an unknown agreement and the old boolean', () => {
    for (const amount of ['37.5', '37', '37.505', '-1.00', 37.5]) {
      expect(() => quoteRequestAmountSchema.parse({ amount, currency: 'PLN', agreement: 'agreed' })).toThrow();
    }
    expect(() => quoteRequestAmountSchema.parse({ amount: '1.00', currency: 'PLN', agreement: 'some' })).toThrow();
    expect(() => quoteRequestAmountSchema.parse({ amount: '1.00', currency: 'PLN', partiallyAgreed: true })).toThrow();
  });

  it('the admin list row carries the amount and the agreement; the customer row may omit them', () => {
    const row = {
      id: ID(10),
      businessId: 'QR-1',
      organizationId: ID(1),
      customerAccountId: ID(2),
      status: 'Pending',
      awaitingCustomerRevisionAcceptance: false,
      lineCount: 2,
      totalAtCustomerPrice: null,
      totalAtAgreedPrice: null,
      currency: 'PLN',
      submittedAt: null,
      expiresAt: null,
      createdAt: '2026-11-08T10:00:00.000Z',
      updatedAt: '2026-11-08T10:00:00.000Z',
      version: 1,
    };
    expect(quoteRequestSummarySchema.parse({ ...row, amount: '12.34', agreement: 'partial' })).toMatchObject({
      amount: '12.34',
      agreement: 'partial',
    });
    expect(quoteRequestSummarySchema.parse({ ...row, amount: null, agreement: 'none' }).amount).toBeNull();
    expect(quoteRequestSummarySchema.parse(row).amount).toBeUndefined();
    expect(() => quoteRequestSummarySchema.parse({ ...row, amount: '12.3', agreement: 'partial' })).toThrow();
  });
});

describe('179 — notification deliveries under an admin history entry (contracts/delivery-and-ports.md §4)', () => {
  const ENTRY = {
    id: ID(60),
    eventIds: [ID(60)],
    kind: 'submitted',
    occurredAt: AT,
    actor: { kind: 'system' },
    revisionNumber: null,
    note: null,
    reason: null,
    changes: null,
    relatedQuoteRequestId: null,
    orderId: null,
  };
  const DELIVERY: QuoteRequestDelivery = {
    id: ID(61),
    channel: 'admin_email',
    recipient: { kind: 'admin', id: ID(62), displayName: 'Anna Nowak' },
    status: 'sent',
    attempts: 1,
    lastError: null,
    closedAt: AT,
  };

  it('parses a delivery of every channel and every status', () => {
    const channels = ['admin_in_app', 'admin_email', 'customer_email', 'customer_in_app', 'customer_push'] as const;
    const statuses = [
      'pending',
      'sent',
      'skipped_stale',
      'skipped_module_off',
      'skipped_deactivated',
      'skipped_no_transport',
      'skipped_logged',
      'skipped_no_recipient',
      'skipped_preference',
      'skipped_no_subscription',
      'failed',
    ] as const;
    for (const channel of channels) {
      const kind = channel.startsWith('admin') ? 'admin' : 'customer';
      expect(
        quoteRequestDeliverySchema.parse({ ...DELIVERY, channel, recipient: { ...DELIVERY.recipient, kind } }).channel,
      ).toBe(channel);
    }
    for (const status of statuses) {
      expect(quoteRequestDeliverySchema.parse({ ...DELIVERY, status }).status).toBe(status);
    }
    expect(quoteRequestDeliverySchema.shape.channel.options).toEqual(channels);
    expect(quoteRequestDeliverySchema.shape.status.options).toEqual(statuses);
  });

  it('carries a pending delivery (not closed) and a failed one with its last error', () => {
    const pending = { ...DELIVERY, status: 'pending', attempts: 0, closedAt: null };
    expect(quoteRequestDeliverySchema.parse(pending)).toEqual(pending);
    const failed = { ...DELIVERY, status: 'failed', attempts: 5, lastError: 'SMTP 421' };
    expect(quoteRequestDeliverySchema.parse(failed).lastError).toBe('SMTP 421');
  });

  it("accepts '' as the display name of a person who is gone", () => {
    expect(
      quoteRequestDeliverySchema.parse({ ...DELIVERY, recipient: { ...DELIVERY.recipient, displayName: '' } }).recipient
        .displayName,
    ).toBe('');
  });

  it('is strict and refuses an unknown channel, status, recipient kind or a negative attempt count', () => {
    expect(quoteRequestDeliverySchema.safeParse({ ...DELIVERY, address: 'a@example.com' }).success).toBe(false);
    expect(quoteRequestDeliverySchema.safeParse({ ...DELIVERY, channel: 'sms' }).success).toBe(false);
    expect(quoteRequestDeliverySchema.safeParse({ ...DELIVERY, status: 'queued' }).success).toBe(false);
    expect(
      quoteRequestDeliverySchema.safeParse({ ...DELIVERY, recipient: { ...DELIVERY.recipient, kind: 'guest' } })
        .success,
    ).toBe(false);
    expect(
      quoteRequestDeliverySchema.safeParse({
        ...DELIVERY,
        recipient: { ...DELIVERY.recipient, email: 'a@example.com' },
      }).success,
    ).toBe(false);
    expect(quoteRequestDeliverySchema.safeParse({ ...DELIVERY, attempts: -1 }).success).toBe(false);
    expect(quoteRequestDeliverySchema.safeParse({ ...DELIVERY, attempts: 1.5 }).success).toBe(false);
    expect(quoteRequestDeliverySchema.safeParse({ ...DELIVERY, closedAt: 'never' }).success).toBe(false);
  });

  it('is optional on a history entry: an entry without deliveries parses unchanged', () => {
    const parsed = quoteRequestHistoryEntrySchema.parse(ENTRY);
    expect(parsed).not.toHaveProperty('deliveries');
  });

  it('keeps the deliveries of an entry that carries them, and refuses an invalid one', () => {
    const parsed = quoteRequestHistoryEntrySchema.parse({ ...ENTRY, deliveries: [DELIVERY] });
    expect(parsed.deliveries).toEqual([DELIVERY]);
    expect(quoteRequestHistoryEntrySchema.parse({ ...ENTRY, deliveries: [] }).deliveries).toEqual([]);
    expect(
      quoteRequestHistoryEntrySchema.safeParse({ ...ENTRY, deliveries: [{ ...DELIVERY, status: 'queued' }] }).success,
    ).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// `specs/192-quote-request-draft-share/` — operator quotes stay unshared until shared
// ---------------------------------------------------------------------------

describe('192 — sharing an operator quote with its customer (contracts/admin-api.md §2–§8)', () => {
  const createBase = {
    organizationId: ID(1),
    customerAccountId: ID(2),
    items: [{ productId: ID(3), quantity: 1, agreedUnitPrice: 1 }],
  };

  it('a reply written before the feature parses without the four sharing keys', () => {
    const parsed = quoteRequestSchema.parse(QUOTE);
    for (const key of ['sharedWithCustomer', 'sharedAt', 'sharedByAdminUserId', 'shareValidityDays']) {
      expect(parsed).not.toHaveProperty(key);
    }
    expect(quoteRequestSummarySchema.shape.sharedWithCustomer.safeParse(undefined).success).toBe(true);
  });

  it('an admin reply carries the four sharing keys', () => {
    const parsed = quoteRequestSchema.parse({
      ...QUOTE,
      sharedWithCustomer: true,
      sharedAt: AT,
      sharedByAdminUserId: ID(5),
      shareValidityDays: 30,
    });
    expect(parsed).toMatchObject({ sharedWithCustomer: true, sharedAt: AT, sharedByAdminUserId: ID(5), shareValidityDays: 30 });
    expect(quoteRequestSchema.parse({ ...QUOTE, sharedWithCustomer: false, sharedAt: null, sharedByAdminUserId: null, shareValidityDays: null }).sharedWithCustomer).toBe(false);
    expect(quoteRequestSchema.safeParse({ ...QUOTE, shareValidityDays: -1 }).success).toBe(false);
  });

  it('validity days are bounded at QUOTE_VALIDITY_DAYS_MAX (3650) on the create and the edit', () => {
    expect(QUOTE_VALIDITY_DAYS_MAX).toBe(3650);
    for (const days of [0, 3650, null]) {
      expect(adminCreateQuoteRequestSchema.safeParse({ ...createBase, expiresInDays: days }).success, String(days)).toBe(true);
      expect(adminPatchQuoteRequestSchema.safeParse({ expiresInDays: days }).success, String(days)).toBe(true);
    }
    for (const days of [3651, -1, 1.5, 1e9]) {
      expect(adminCreateQuoteRequestSchema.safeParse({ ...createBase, expiresInDays: days }).success, String(days)).toBe(false);
      expect(adminPatchQuoteRequestSchema.safeParse({ expiresInDays: days }).success, String(days)).toBe(false);
    }
  });

  it('a `shared` event and a `shared` history entry', () => {
    expect(rfqEventTypeSchema.parse('shared')).toBe('shared');
    expect(quoteRequestHistoryEntryKindSchema.parse('shared')).toBe('shared');
  });

  it('`expiresInDays: null` parses on the admin create and patch bodies', () => {
    expect(adminCreateQuoteRequestSchema.parse({ ...createBase, expiresInDays: null }).expiresInDays).toBeNull();
    expect(adminPatchQuoteRequestSchema.parse({ expiresInDays: null }).expiresInDays).toBeNull();
    expect(adminCreateQuoteRequestSchema.safeParse({ ...createBase, expiresInDays: -1 }).success).toBe(false);
  });

  it('an admin create line may omit its agreed price, or send null (FR-013)', () => {
    const withoutPrice = adminCreateQuoteRequestSchema.parse({
      ...createBase,
      items: [{ productId: ID(3), quantity: 1 }, { productId: ID(4), quantity: 2, agreedUnitPrice: null }],
    });
    expect(withoutPrice.items[0]).not.toHaveProperty('agreedUnitPrice');
    expect(withoutPrice.items[1]!.agreedUnitPrice).toBeNull();
  });

  it('the customer create body is unchanged: no agreed price, no validity', () => {
    const parsed = createQuoteRequestSchema.parse({
      items: [{ productId: ID(3), quantity: 1, agreedUnitPrice: 5 }],
      expiresInDays: 3,
    });
    expect(parsed.items[0]).not.toHaveProperty('agreedUnitPrice');
    expect(parsed).not.toHaveProperty('expiresInDays');
  });

  it('create defaults answer a positive number of days or null', () => {
    expect(adminQuoteRequestCreateDefaultsSchema.parse({ validityDays: 30 })).toEqual({ validityDays: 30 });
    expect(adminQuoteRequestCreateDefaultsSchema.parse({ validityDays: null })).toEqual({ validityDays: null });
    expect(adminQuoteRequestCreateDefaultsSchema.safeParse({ validityDays: 0 }).success).toBe(false);
  });

  it('the read-port record says whether the customer may see the quote (required)', () => {
    const record = { sharedWithCustomer: false } satisfies Pick<QuoteRequestRecord, 'sharedWithCustomer'>;
    expect(record.sharedWithCustomer).toBe(false);
  });

  it('the share body is empty: `{}` parses, any key is refused', () => {
    expect(adminShareQuoteRequestSchema.parse({})).toEqual({});
    expect(adminShareQuoteRequestSchema.safeParse({ notify: false }).success).toBe(false);
  });

  it('declares the three minted error codes', () => {
    for (const code of ['RFQ_ALREADY_SHARED', 'RFQ_SHARE_CUSTOMER_UNAVAILABLE', 'RFQ_NOT_SHARED']) {
      expect((ERROR_CODES as Record<string, string>)[code]).toBe(code);
    }
  });
});

// ---------------------------------------------------------------------------
// `specs/199-quote-request-parties/` — payer, branch, contact and the document currency
// ---------------------------------------------------------------------------

describe('199 — quote request parties (contracts/admin-api.md §1–§6, §10)', () => {
  const createBase = {
    organizationId: ID(1),
    customerAccountId: ID(2),
    items: [{ productId: ID(3), quantity: 1, agreedUnitPrice: 1 }],
  };
  const ADDRESS = { recipientName: 'Head office', street: 'Main 1', city: 'Lodz', postalCode: '90-001', country: 'PL' };
  const PARTIES = {
    branch: { organizationId: ID(11), name: 'Branch North', taxId: '1234567890', address: ADDRESS, deleted: false },
    payer: { organizationId: ID(20), name: 'Head office', taxId: '1234567890', address: ADDRESS, kind: 'root', deleted: false },
    contact: {
      customerAccountId: ID(12),
      name: 'Anna Nowak',
      email: 'anna@example.com',
      organizationId: ID(20),
      role: 'head_office',
      status: 'active',
    },
    payerFixedAt: null,
    payerChangeable: 'open',
  };

  it('the admin create takes an optional payer', () => {
    expect(adminCreateQuoteRequestSchema.parse(createBase)).not.toHaveProperty('payerOrganizationId');
    expect(adminCreateQuoteRequestSchema.parse({ ...createBase, payerOrganizationId: ID(9) }).payerOrganizationId).toBe(ID(9));
    expect(adminCreateQuoteRequestSchema.safeParse({ ...createBase, payerOrganizationId: 'acme' }).success).toBe(false);
    expect(adminCreateQuoteRequestSchema.safeParse({ ...createBase, payerOrganizationId: null }).success).toBe(false);
  });

  it('change parties is strict and needs at least one key', () => {
    expect(adminChangeQuoteRequestPartiesSchema.parse({ customerAccountId: ID(1) })).toEqual({ customerAccountId: ID(1) });
    expect(
      adminChangeQuoteRequestPartiesSchema.parse({ organizationId: ID(2), payerOrganizationId: ID(3), customerAccountId: ID(4) }),
    ).toEqual({ organizationId: ID(2), payerOrganizationId: ID(3), customerAccountId: ID(4) });
    expect(adminChangeQuoteRequestPartiesSchema.safeParse({}).success).toBe(false);
    expect(adminChangeQuoteRequestPartiesSchema.safeParse({ customerAccountId: ID(1), headerNote: 'x' }).success).toBe(false);
    expect(adminChangeQuoteRequestPartiesSchema.safeParse({ payerOrganizationId: null }).success).toBe(false);
    expect(adminChangeQuoteRequestPartiesSchema.safeParse({ organizationId: 'acme' }).success).toBe(false);
  });

  it('the party-candidates query names the branch, and optionally the channel and the quote', () => {
    expect(adminQuoteRequestPartyCandidatesQuerySchema.parse({ organizationId: ID(1) })).toEqual({ organizationId: ID(1) });
    expect(
      adminQuoteRequestPartyCandidatesQuerySchema.parse({ organizationId: ID(1), salesChannelId: ID(2), quoteRequestId: ID(3) }),
    ).toEqual({ organizationId: ID(1), salesChannelId: ID(2), quoteRequestId: ID(3) });
    expect(adminQuoteRequestPartyCandidatesQuerySchema.safeParse({}).success).toBe(false);
    expect(adminQuoteRequestPartyCandidatesQuerySchema.safeParse({ organizationId: 'x' }).success).toBe(false);
  });

  it('the party-candidates response: branch, root, candidates, preset and contacts with eligibility', () => {
    const response = {
      branch: { organizationId: ID(11), name: 'Branch North', taxId: '1234567890', isRoot: false },
      root: { organizationId: ID(20), name: 'Head office', taxId: '1234567890' },
      candidates: [
        { organizationId: ID(30), name: 'Payer Ltd', taxId: '5555555555', kind: 'linked', address: ADDRESS },
        { organizationId: ID(20), name: 'Head office', taxId: '1234567890', kind: 'root', address: null },
        { organizationId: ID(11), name: 'Branch North', taxId: null, kind: 'self', address: null },
      ],
      preset: ID(30),
      storedPayerIsCandidate: true,
      contacts: [
        { customerAccountId: ID(12), name: 'Anna Nowak', email: 'a@example.com', organizationId: ID(11), role: 'branch', eligibility: 'eligible' },
        { customerAccountId: ID(13), name: null, email: 'b@example.com', organizationId: ID(20), role: 'head_office', eligibility: 'no_rollup' },
        { customerAccountId: ID(14), name: 'C', email: 'c@example.com', organizationId: ID(11), role: 'branch', eligibility: 'inactive' },
        { customerAccountId: ID(15), name: 'D', email: 'd@example.com', organizationId: ID(11), role: 'branch', eligibility: 'blocked' },
      ],
    };
    const parsed = adminQuoteRequestPartyCandidatesResponseSchema.safeParse(response);
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
    // A root branch has no root; `storedPayerIsCandidate` is only for the change dialog.
    const { storedPayerIsCandidate: _omitted, ...withoutStored } = response;
    expect(adminQuoteRequestPartyCandidatesResponseSchema.safeParse({ ...withoutStored, root: null, preset: null }).success).toBe(true);
    expect(
      adminQuoteRequestPartyCandidatesResponseSchema.safeParse({
        ...response,
        candidates: [{ ...response.candidates[0], kind: 'region' }],
      }).success,
    ).toBe(false);
    expect(
      adminQuoteRequestPartyCandidatesResponseSchema.safeParse({
        ...response,
        contacts: [{ ...response.contacts[0], eligibility: 'not_member' }],
      }).success,
    ).toBe(false);
  });

  it('the branch search reads q (2–200 characters) and a bounded limit, default 20', () => {
    expect(adminQuoteRequestBranchSearchQuerySchema.parse({ q: ' acme ' })).toEqual({ q: 'acme', limit: 20 });
    expect(adminQuoteRequestBranchSearchQuerySchema.parse({ q: 'ac', limit: '50' })).toEqual({ q: 'ac', limit: 50 });
    expect(adminQuoteRequestBranchSearchQuerySchema.safeParse({ q: 'a' }).success).toBe(false);
    expect(adminQuoteRequestBranchSearchQuerySchema.safeParse({ q: 'a'.repeat(201) }).success).toBe(false);
    expect(adminQuoteRequestBranchSearchQuerySchema.safeParse({ q: 'acme', limit: '51' }).success).toBe(false);
    expect(adminQuoteRequestBranchSearchQuerySchema.safeParse({ q: 'acme', limit: '0' }).success).toBe(false);
    expect(adminQuoteRequestBranchSearchQuerySchema.safeParse({}).success).toBe(false);
  });

  it('the branch search answers each reachable Organization with its root', () => {
    const parsed = adminQuoteRequestBranchSearchResponseSchema.safeParse({
      items: [
        {
          organizationId: ID(11),
          name: 'Branch North',
          taxId: '1234567890',
          depth: 1,
          isRoot: false,
          root: { organizationId: ID(20), name: 'Head office', taxId: '1234567890' },
        },
        {
          organizationId: ID(20),
          name: 'Head office',
          taxId: null,
          depth: 0,
          isRoot: true,
          root: { organizationId: ID(20), name: 'Head office', taxId: null },
        },
        { organizationId: ID(12), name: 'Branch South', taxId: null, depth: 1, isRoot: false, root: { name: 'Head office', outOfReach: true } },
      ],
    });
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
  });

  it('a reply written before the feature parses without parties and currency', () => {
    const parsed = quoteRequestSchema.parse(QUOTE);
    expect(parsed).not.toHaveProperty('parties');
    expect(parsed).not.toHaveProperty('currency');
    const summary = quoteRequestSummarySchema.parse({
      id: ID(10),
      businessId: 'Q-1',
      organizationId: ID(11),
      customerAccountId: ID(12),
      status: 'Pending',
      awaitingCustomerRevisionAcceptance: false,
      lineCount: 0,
      totalAtCustomerPrice: null,
      totalAtAgreedPrice: null,
      currency: 'PLN',
      submittedAt: null,
      expiresAt: null,
      createdAt: AT,
      updatedAt: AT,
      version: 1,
    });
    for (const key of ['payerOrganizationId', 'payerName', 'contactDisplayName']) {
      expect(summary).not.toHaveProperty(key);
    }
  });

  it('an admin reply carries parties and currency; a deleted Organization stays named', () => {
    const parsed = quoteRequestSchema.safeParse({ ...QUOTE, currency: 'EUR', parties: PARTIES });
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
    expect(parsed.data?.currency).toBe('EUR');
    expect(
      quoteRequestSchema.safeParse({
        ...QUOTE,
        parties: { ...PARTIES, payer: { ...PARTIES.payer, deleted: true }, payerFixedAt: AT, payerChangeable: 'none' },
      }).success,
    ).toBe(true);
    expect(quoteRequestSchema.safeParse({ ...QUOTE, currency: 'eur' }).success).toBe(false);
  });

  it('parties: an empty payer, a payer the customer may not see yet, and every contact status', () => {
    expect(quoteRequestPartiesSchema.parse({ ...PARTIES, payer: null, payerChangeable: 'fill' }).payer).toBeNull();
    // A customer reply leaves the payer out until it is fixed (I-5), and never carries `payerChangeable`.
    const { payer: _payer, payerChangeable: _changeable, ...customerParties } = PARTIES;
    expect(quoteRequestPartiesSchema.safeParse(customerParties).success).toBe(true);
    for (const status of ['active', 'inactive', 'blocked', 'left']) {
      expect(quoteRequestPartiesSchema.safeParse({ ...PARTIES, contact: { ...PARTIES.contact, status } }).success, status).toBe(true);
    }
    expect(quoteRequestPartiesSchema.safeParse({ ...PARTIES, contact: { ...PARTIES.contact, status: 'gone' } }).success).toBe(false);
    expect(quoteRequestPartiesSchema.safeParse({ ...PARTIES, contact: { ...PARTIES.contact, role: 'region' } }).success).toBe(false);
    expect(quoteRequestPartiesSchema.safeParse({ ...PARTIES, payerChangeable: 'always' }).success).toBe(false);
  });

  it('parties: a stored payer that is no longer a candidate is of kind stored (T034)', () => {
    for (const kind of ['linked', 'root', 'self', 'stored']) {
      expect(quoteRequestPartiesSchema.safeParse({ ...PARTIES, payer: { ...PARTIES.payer, kind } }).success, kind).toBe(true);
    }
    expect(quoteRequestPartiesSchema.safeParse({ ...PARTIES, payer: { ...PARTIES.payer, kind: 'other' } }).success).toBe(false);
  });

  it('the History names the parties a change replaced and set (T036)', () => {
    const entry = {
      id: ID(30),
      eventIds: [ID(30)],
      kind: 'parties_changed',
      occurredAt: '2026-12-02T10:00:00.000Z',
      actor: { kind: 'system' },
      revisionNumber: 1,
      note: null,
      reason: null,
      changes: null,
      relatedQuoteRequestId: null,
      orderId: null,
      parties: [
        { party: 'contact', before: { id: ID(12), name: 'Anna Nowak' }, after: { id: ID(13), name: null } },
        { party: 'payer', before: null, after: { id: ID(20), name: 'Head office' } },
      ],
    };
    expect(quoteRequestHistoryEntrySchema.parse(entry).parties).toHaveLength(2);
    const { parties: _parties, ...withoutParties } = entry;
    expect(quoteRequestHistoryEntrySchema.parse(withoutParties)).not.toHaveProperty('parties');
    expect(quoteRequestHistoryEntrySchema.safeParse({ ...entry, parties: [{ party: 'region', before: null, after: null }] }).success).toBe(false);
  });

  it('the admin list row names the payer and the contact', () => {
    const row = quoteRequestSummarySchema.parse({
      id: ID(10),
      businessId: 'Q-1',
      organizationId: ID(11),
      customerAccountId: ID(12),
      status: 'Pending',
      awaitingCustomerRevisionAcceptance: false,
      lineCount: 0,
      totalAtCustomerPrice: null,
      totalAtAgreedPrice: null,
      currency: 'EUR',
      submittedAt: null,
      expiresAt: null,
      createdAt: AT,
      updatedAt: AT,
      version: 1,
      payerOrganizationId: null,
      payerName: null,
      contactDisplayName: 'Anna Nowak',
    });
    expect(row).toMatchObject({ payerOrganizationId: null, payerName: null, contactDisplayName: 'Anna Nowak' });
  });

  it('two events and two history entries: parties changed and parties filled', () => {
    expect(rfqEventTypeSchema.parse('parties-changed')).toBe('parties-changed');
    expect(rfqEventTypeSchema.parse('parties-filled')).toBe('parties-filled');
    expect(quoteRequestHistoryEntryKindSchema.parse('parties_changed')).toBe('parties_changed');
    expect(quoteRequestHistoryEntryKindSchema.parse('parties_filled')).toBe('parties_filled');
  });

  it('the read-port record carries the payer, when it was fixed, and the currency (required)', () => {
    const record = {
      payerOrganizationId: null,
      payerFixedAt: null,
      currency: 'PLN',
    } satisfies Pick<QuoteRequestRecord, 'payerOrganizationId' | 'payerFixedAt' | 'currency'>;
    expect(record.currency).toBe('PLN');
  });

  it('declares the five minted error codes', () => {
    for (const code of [
      'RFQ_PAYER_REQUIRED',
      'RFQ_PAYER_NOT_CANDIDATE',
      'RFQ_PARTY_CHANGE_NOT_ALLOWED',
      'RFQ_CHANNEL_MISMATCH',
      'ORDER_CURRENCY_MISMATCH',
    ]) {
      expect((ERROR_CODES as Record<string, string>)[code]).toBe(code);
    }
  });
});

describe('209 — in-process quote events for quote-led CRM (contracts/events-and-ports.md §1, §1a, §2)', () => {
  const UUID_1 = '0b8f5f0e-2a0e-4f55-8a53-0f3f7cbe0a01';
  const UUID_2 = '6a3b1e9d-0c1f-4a8e-9a2d-4b7f0c5d2e02';
  const envelope = { eventId: 'evt-1', occurredAt: '2026-12-08T12:00:00.000Z' };

  const shared = {
    ...envelope,
    rfqId: UUID_1,
    organizationId: UUID_2,
    sharedByAdminUserId: UUID_1,
    sharedAt: '2026-12-08T12:00:00.000Z',
    expiresAt: null,
    currentRevisionNumber: 1,
  };
  const partiesChanged = {
    ...envelope,
    rfqId: UUID_1,
    organizationId: UUID_2,
    previousOrganizationId: UUID_2,
    changed: ['contact'],
  };
  const assigned = {
    ...envelope,
    rfqId: UUID_1,
    organizationId: UUID_2,
    assignedAdminUserId: UUID_1,
    previousAdminUserId: null,
  };
  const resubmitted = { ...envelope, rfqId: UUID_1, sourceRfqId: UUID_2, organizationId: UUID_2 };

  const events = [
    ['rfq.shared.v1', qr.RFQ_SHARED_EVENT, qr.RfqSharedEventV1Schema, shared],
    ['rfq.parties_changed.v1', qr.RFQ_PARTIES_CHANGED_EVENT, qr.RfqPartiesChangedEventV1Schema, partiesChanged],
    ['rfq.assigned.v1', qr.RFQ_ASSIGNED_EVENT, qr.RfqAssignedEventV1Schema, assigned],
    ['rfq.resubmitted.v1', qr.RFQ_RESUBMITTED_EVENT, qr.RfqResubmittedEventV1Schema, resubmitted],
  ] as const;

  it.each(events)('%s: the constant names it and its payload parses', (name, constant, schema, payload) => {
    expect(constant).toBe(name);
    expect(schema.parse(payload)).toEqual(payload);
  });

  it.each(events)('%s is strict and carries its envelope', (_name, _constant, schema, payload) => {
    expect(schema.safeParse({ ...payload, headerNote: 'leak' }).success).toBe(false);
    const { eventId: _dropped, ...withoutId } = payload;
    expect(schema.safeParse(withoutId).success).toBe(false);
  });

  it.each(events)('%s is not offered to webhooks (FR-052)', (name) => {
    expect(qr.QUOTE_REQUEST_WEBHOOK_EVENT_TYPES as readonly string[]).not.toContain(name);
    expect(Object.keys(qr.QUOTE_REQUEST_WEBHOOK_EVENT_SCHEMAS)).not.toContain(name);
  });

  it('rfq.shared.v1: a system share has no administrator; dates are ISO; the revision is at least 1', () => {
    const schema = qr.RfqSharedEventV1Schema;
    expect(schema.safeParse({ ...shared, sharedByAdminUserId: null, expiresAt: '2026-12-22T12:00:00.000Z' }).success).toBe(true);
    expect(schema.safeParse({ ...shared, sharedAt: 'today' }).success).toBe(false);
    expect(schema.safeParse({ ...shared, currentRevisionNumber: 0 }).success).toBe(false);
  });

  it('rfq.parties_changed.v1: names at least one of contact, branch, payer', () => {
    const schema = qr.RfqPartiesChangedEventV1Schema;
    expect(schema.safeParse({ ...partiesChanged, changed: ['contact', 'branch', 'payer'] }).success).toBe(true);
    expect(schema.safeParse({ ...partiesChanged, changed: [] }).success).toBe(false);
    expect(schema.safeParse({ ...partiesChanged, changed: ['owner'] }).success).toBe(false);
  });

  it('rfq.assigned.v1: either side may be nobody', () => {
    const schema = qr.RfqAssignedEventV1Schema;
    expect(schema.safeParse({ ...assigned, assignedAdminUserId: null, previousAdminUserId: UUID_2 }).success).toBe(true);
    expect(schema.safeParse({ ...assigned, assignedAdminUserId: 'someone' }).success).toBe(false);
  });

  it('rfq.resubmitted.v1: names the new request and the one submitted again from', () => {
    const schema = qr.RfqResubmittedEventV1Schema;
    const { sourceRfqId: _dropped, ...withoutSource } = resubmitted;
    expect(schema.safeParse(withoutSource).success).toBe(false);
  });

  it('the read-port record carries when it was shared and who cancelled it (optional on the type)', () => {
    const record = { sharedAt: null, canceledBy: 'customer' } satisfies Pick<QuoteRequestRecord, 'sharedAt' | 'canceledBy'>;
    const absent: Pick<QuoteRequestRecord, 'sharedAt' | 'canceledBy'> = {};
    expect(record.canceledBy).toBe('customer');
    expect(absent.sharedAt).toBeUndefined();
  });
});

describe('208 — the representative description and separators (contracts/quote-line-api.md §1–§4)', () => {
  const S1 = ID(70);
  const G = ID(50);
  const createBase = {
    organizationId: ID(1),
    customerAccountId: ID(2),
    items: [{ productId: ID(3), quantity: 1 }],
  };
  const paths = (result: { error?: { issues: { path: PropertyKey[] }[] } }) =>
    (result.error?.issues ?? []).map((issue) => issue.path.join('.'));

  it('admin create and patch lines carry an optional, nullable description of at most 2000 characters', () => {
    const created = adminCreateQuoteRequestSchema.parse({
      ...createBase,
      items: [{ productId: ID(3), quantity: 1, lineDescription: 'For the north wing' }],
    });
    expect(created.items[0]!.lineDescription).toBe('For the north wing');
    expect(
      adminCreateQuoteRequestSchema.parse({ ...createBase, items: [{ productId: ID(3), quantity: 1, lineDescription: null }] })
        .items[0]!.lineDescription,
    ).toBeNull();
    expect(adminCreateQuoteRequestSchema.parse(createBase).items[0]).not.toHaveProperty('lineDescription');
    expect(
      paths(adminCreateQuoteRequestSchema.safeParse({ ...createBase, items: [{ productId: ID(3), quantity: 1, lineDescription: 'x'.repeat(2001) }] })),
    ).toEqual(['items.0.lineDescription']);
    expect(adminPatchQuoteRequestSchema.parse({ items: [{ ...line(1), lineDescription: 'x'.repeat(2000) }] }).items![0]!.lineDescription).toHaveLength(2000);
    // Trimmed before the length check: trailing spaces do not count towards 2000.
    for (const schema of [adminPatchQuoteRequestSchema, adminCreateQuoteRequestSchema] as const) {
      const body = schema === adminPatchQuoteRequestSchema
        ? { items: [{ ...line(1), lineDescription: `${'x'.repeat(2000)}   \n` }] }
        : { ...createBase, items: [{ productId: ID(3), quantity: 1, lineDescription: `  ${'x'.repeat(2000)}   ` }] };
      expect(schema.parse(body).items![0]!.lineDescription).toBe('x'.repeat(2000));
    }
    expect(paths(adminPatchQuoteRequestSchema.safeParse({ items: [{ ...line(1), lineDescription: 'x'.repeat(2001) }] }))).toEqual([
      'items.0.lineDescription',
    ]);
    expect(adminPatchQuoteRequestSchema.parse({ items: [{ ...line(1), lineDescription: null }] }).items![0]!.lineDescription).toBeNull();
  });

  it('both admin wrappers carry strict separators: title trimmed 1–120, lineIndex ≥ 0, at most 100', () => {
    const parsed = adminPatchQuoteRequestSchema.parse({
      items: [line(1)],
      separators: [{ id: S1, title: '  Lighting  ', groupKey: null, lineIndex: 0 }, { title: 'Extras', groupKey: null, lineIndex: 1 }],
    });
    expect(parsed.separators).toEqual([
      { id: S1, title: 'Lighting', groupKey: null, lineIndex: 0 },
      { title: 'Extras', groupKey: null, lineIndex: 1 },
    ]);
    const bad = (separator: Record<string, unknown>) =>
      paths(adminPatchQuoteRequestSchema.safeParse({ items: [line(1)], separators: [separator] }));
    expect(bad({ title: '   ', groupKey: null, lineIndex: 0 })).toEqual(['separators.0.title']);
    expect(bad({ title: 'x'.repeat(121), groupKey: null, lineIndex: 0 })).toEqual(['separators.0.title']);
    expect(bad({ title: 'A', groupKey: null, lineIndex: -1 })).toEqual(['separators.0.lineIndex']);
    expect(bad({ title: 'A', groupKey: null, lineIndex: 0.5 })).toEqual(['separators.0.lineIndex']);
    expect(bad({ title: 'A', groupKey: null, lineIndex: 0, position: 3 })).toEqual(['separators.0']);
    expect(bad({ title: 'A', groupKey: null, lineIndex: 0, id: 'nope' })).toEqual(['separators.0.id']);
    const many = Array.from({ length: 101 }, () => ({ title: 'A', groupKey: null, lineIndex: 0 }));
    expect(paths(adminPatchQuoteRequestSchema.safeParse({ items: [line(1)], separators: many }))).toContain('separators');
    expect(
      adminCreateQuoteRequestSchema.parse({ ...createBase, separators: [{ title: 'A', groupKey: null, lineIndex: 1 }] }).separators,
    ).toHaveLength(1);
    expect(paths(adminCreateQuoteRequestSchema.safeParse({ ...createBase, separators: many }))).toContain('separators');
  });

  it('a separator groupKey must name a group of the body when the body carries groups', () => {
    expect(
      paths(
        adminPatchQuoteRequestSchema.safeParse({
          groups: [{ key: 'g1', id: G, name: 'A' }],
          items: [{ ...line(1), groupKey: 'g1' }],
          separators: [
            { title: 'ok', groupKey: 'g1', lineIndex: 0 },
            { title: 'bad', groupKey: 'nope', lineIndex: 0 },
          ],
        }),
      ),
    ).toEqual(['separators.1.groupKey']);
    // A create has no stored groups: a groupKey must name one of the body's.
    expect(
      paths(adminCreateQuoteRequestSchema.safeParse({ ...createBase, separators: [{ title: 'bad', groupKey: 'g', lineIndex: 0 }] })),
    ).toEqual(['separators.0.groupKey']);
    // A PATCH without groups names a stored group by its id; the service resolves it.
    expect(
      adminPatchQuoteRequestSchema.safeParse({ items: [line(1)], separators: [{ title: 'A', groupKey: G, lineIndex: 0 }] }).success,
    ).toBe(true);
  });

  it('separators travel with the lines, and a body with separators and no line is refused as today', () => {
    expect(paths(adminPatchQuoteRequestSchema.safeParse({ separators: [] }))).toEqual(['separators']);
    expect(
      adminPatchQuoteRequestSchema.safeParse({ items: [], separators: [{ title: 'A', groupKey: null, lineIndex: 0 }] }).success,
    ).toBe(false);
    expect(
      adminCreateQuoteRequestSchema.safeParse({ ...createBase, items: [], separators: [{ title: 'A', groupKey: null, lineIndex: 0 }] })
        .success,
    ).toBe(false);
  });

  it('customer schemas never carry them: create strips lineDescription, PATCH refuses separators and strips lineDescription', () => {
    const created = createQuoteRequestSchema.parse({ items: [{ ...line(1), lineDescription: 'mine' }], separators: [] });
    expect(created.items[0]).not.toHaveProperty('lineDescription');
    expect(created).not.toHaveProperty('separators');
    expect(
      patchQuoteRequestSchema.safeParse({ items: [line(1)], separators: [{ title: 'A', groupKey: null, lineIndex: 0 }] }).success,
    ).toBe(false);
    expect(patchQuoteRequestSchema.parse({ items: [{ ...line(1), lineDescription: 'x' }] }).items?.[0]).not.toHaveProperty(
      'lineDescription',
    );
  });

  it('replies: an item may carry lineDescription, the quote its separators; older replies parse without', () => {
    expect(quoteRequestItemSchema.parse(ITEM)).not.toHaveProperty('lineDescription');
    expect(quoteRequestItemSchema.parse({ ...ITEM, lineDescription: null }).lineDescription).toBeNull();
    expect(quoteRequestItemSchema.parse({ ...ITEM, lineDescription: 'For the north wing' }).lineDescription).toBe('For the north wing');
    expect(quoteRequestSchema.parse(QUOTE)).not.toHaveProperty('separators');
    const separators = [{ id: S1, title: 'Lighting', groupId: null, lineIndex: 0, ordinal: 0 }];
    expect(quoteRequestSchema.parse({ ...QUOTE, separators }).separators).toEqual(separators);
    expect(quoteRequestSchema.safeParse({ ...QUOTE, separators: [{ ...separators[0], ordinal: -1 }] }).success).toBe(false);
    expect(quoteRequestSeparatorSchema.parse({ id: S1, title: 'A', groupId: G, lineIndex: 2, ordinal: 1 }).groupId).toBe(G);
  });

  it('history gains the description and the four separator kinds', () => {
    const changes = [
      { kind: 'line_description', line: LINE_REF, before: null, after: 'For the north wing' },
      { kind: 'separator_added', separator: { id: S1, title: 'Lighting' } },
      { kind: 'separator_removed', separator: { id: S1, title: 'Lighting' } },
      { kind: 'separator_renamed', separatorId: S1, before: 'Lighting', after: 'Lamps' },
      { kind: 'separator_group', separator: { id: S1, title: 'Lighting' }, before: null, after: 'Ground floor' },
    ];
    for (const change of changes) expect(quoteRequestHistoryChangeSchema.parse(change)).toEqual(change);
    expect(quoteRequestHistoryChangeSchema.safeParse({ kind: 'separator_renamed', separatorId: 'x', before: 'a', after: 'b' }).success).toBe(
      false,
    );
  });

  it('the document data: each line a description, the document its separators (defaulted)', () => {
    const line = quoteRequestDocumentDataSchema.shape.lines.element;
    expect(line.shape.lineDescription.parse(undefined)).toBeNull();
    expect(line.shape.lineDescription.parse('Text')).toBe('Text');
    expect(quoteRequestDocumentDataSchema.shape.separators.parse(undefined)).toEqual([]);
    const separators = [{ id: S1, title: 'Lighting', groupId: null, lineIndex: 0, ordinal: 0 }];
    expect(quoteRequestDocumentDataSchema.shape.separators.parse(separators)).toEqual(separators);
  });
});

describe('219 — the base-document chain (contracts/admin-api.md §1–§5, events-and-ports.md §1, §4)', () => {
  const A = '0b8f5f0e-2a0e-4f55-8a53-0f3f7cbe0a01';
  const ORG = '6a3b1e9d-0c1f-4a8e-9a2d-4b7f0c5d2e02';
  const ACCOUNT = '7c4d2f0e-1d2a-4b9f-8a3e-5c8f1d6e3f03';
  const LINE = '8d5e3a1f-2e3b-4caf-9b4f-6d9a2e7f4a04';
  const PRODUCT = '9e6f4b2a-3f4c-4dbf-8c5a-7eab3f8a5b05';
  const CREATE = { organizationId: ORG, customerAccountId: ACCOUNT, items: [{ productId: PRODUCT, quantity: 2 }] };

  it('Superseded is a status, and it is not open', () => {
    expect(qr.rfqStatusSchema.parse('Superseded')).toBe('Superseded');
    expect(qr.OPEN_QUOTE_REQUEST_STATUSES).not.toContain('Superseded');
    expect([...qr.OPEN_QUOTE_REQUEST_STATUSES].sort()).toEqual(['Approved', 'Created from admin', 'Pending']);
    const status: qr.QuoteRequestStatus = 'Superseded';
    expect(qr.rfqStatusSchema.options).toContain(status);
  });

  it('a related quote is an id, a number and a status, and nothing else', () => {
    const related = { id: A, businessId: 'Q-2026-0001', status: 'Pending' };
    expect(qr.relatedQuoteSchema.parse(related)).toEqual(related);
    expect(qr.relatedQuoteSchema.safeParse({ ...related, status: 'Open' }).success).toBe(false);
    expect(qr.relatedQuoteSchema.safeParse({ ...related, organizationId: ORG }).success).toBe(false);
    expect(qr.relatedQuoteSchema.safeParse({ id: A, status: 'Pending' }).success).toBe(false);
  });

  it('the admin create takes a base, its choice and a base line per line', () => {
    const parsed = adminCreateQuoteRequestSchema.parse({
      ...CREATE,
      baseQuoteRequestId: A.toUpperCase(),
      baseQuoteOnShare: 'keep_open',
      items: [{ productId: PRODUCT, quantity: 2, baseLineId: LINE.toUpperCase() }],
    });
    expect(parsed.baseQuoteRequestId).toBe(A);
    expect(parsed.baseQuoteOnShare).toBe('keep_open');
    expect(parsed.items[0]!.baseLineId).toBe(LINE);
    for (const onShare of ['close', 'keep_open']) {
      expect(adminCreateQuoteRequestSchema.safeParse({ ...CREATE, baseQuoteRequestId: A, baseQuoteOnShare: onShare }).success).toBe(true);
    }
    expect(adminCreateQuoteRequestSchema.safeParse({ ...CREATE, baseQuoteRequestId: A }).success).toBe(true);
    expect(adminCreateQuoteRequestSchema.safeParse({ ...CREATE, baseQuoteRequestId: A, baseQuoteOnShare: 'open' }).success).toBe(false);
    expect(adminCreateQuoteRequestSchema.safeParse({ ...CREATE, baseQuoteRequestId: 'not-a-uuid' }).success).toBe(false);
    expect(
      adminCreateQuoteRequestSchema.safeParse({ ...CREATE, items: [{ productId: PRODUCT, quantity: 1, baseLineId: 'x' }] }).success,
    ).toBe(false);
  });

  it('a choice without a base is refused', () => {
    expect(adminCreateQuoteRequestSchema.safeParse({ ...CREATE, baseQuoteOnShare: 'close' }).success).toBe(false);
    expect(adminCreateQuoteRequestSchema.safeParse({ ...CREATE, baseQuoteOnShare: 'keep_open' }).success).toBe(false);
  });

  it('the share body takes the base status the confirmation showed, and stays strict', () => {
    expect(adminShareQuoteRequestSchema.parse({})).toEqual({});
    expect(adminShareQuoteRequestSchema.parse({ confirmedBaseQuoteStatus: 'Approved' })).toEqual({ confirmedBaseQuoteStatus: 'Approved' });
    expect(adminShareQuoteRequestSchema.safeParse({ confirmedBaseQuoteStatus: 'Accepted' }).success).toBe(false);
    expect(adminShareQuoteRequestSchema.safeParse({ confirmedBaseQuoteStatus: 'Pending', notify: false }).success).toBe(false);
  });

  it('the choice body is strict and names one of two values', () => {
    expect(qr.adminSetBaseQuoteChoiceSchema.parse({ onShare: 'close' })).toEqual({ onShare: 'close' });
    expect(qr.adminSetBaseQuoteChoiceSchema.parse({ onShare: 'keep_open' })).toEqual({ onShare: 'keep_open' });
    expect(qr.adminSetBaseQuoteChoiceSchema.safeParse({}).success).toBe(false);
    expect(qr.adminSetBaseQuoteChoiceSchema.safeParse({ onShare: null }).success).toBe(false);
    expect(qr.adminSetBaseQuoteChoiceSchema.safeParse({ onShare: 'close', baseQuoteRequestId: A }).success).toBe(false);
    expect(qr.BASE_QUOTE_ON_SHARE_VALUES).toEqual(['close', 'keep_open']);
  });

  const DRAFT_LINE = {
    baseLineId: LINE,
    productId: PRODUCT,
    productName: 'Bolt M8',
    variantId: null,
    variantLabel: null,
    packagingUnitName: 'Box',
    packagingUnitBaseQuantity: 10,
    quantity: 3,
    agreedUnitPrice: 12.5,
    lineNote: 'North wing',
    lineDescription: null,
    groupKey: 'g1',
  };
  const DRAFT = {
    baseQuote: { id: A, businessId: 'Q-2026-0001', status: 'Approved' },
    organizationId: ORG,
    customerAccountId: null,
    payerOrganizationId: null,
    salesChannelId: null,
    currency: 'PLN',
    headerNote: null,
    customFieldValues: { colour: 'red' },
    groups: [{ key: 'g1', name: 'Ground floor' }],
    lines: [DRAFT_LINE],
    separators: [{ title: 'Lighting', groupKey: 'g1', lineIndex: 0 }],
    leftOutLines: [{ productName: 'Gone', variantLabel: null }],
    baseQuoteOnShareDefault: 'close',
  };

  it('the derivation draft carries the prefill, and a closed base offers no choice', () => {
    expect(qr.adminQuoteRequestDerivationDraftSchema.parse(DRAFT)).toEqual(DRAFT);
    expect(qr.adminQuoteRequestDerivationDraftSchema.parse({ ...DRAFT, baseQuoteOnShareDefault: null }).baseQuoteOnShareDefault).toBeNull();
    expect(qr.adminQuoteRequestDerivationDraftSchema.safeParse({ ...DRAFT, baseQuoteOnShareDefault: 'open' }).success).toBe(false);
    expect(qr.adminQuoteRequestDerivationDraftSchema.safeParse({ ...DRAFT, lines: [{ ...DRAFT_LINE, agreedUnitPrice: null }] }).success).toBe(true);
  });

  it('the derivation draft never carries a proposed price or a validity, not even as null', () => {
    const line = qr.adminQuoteRequestDerivationDraftSchema.shape.lines.element;
    expect(Object.keys(line.shape)).not.toContain('desiredUnitPrice');
    expect(qr.adminQuoteRequestDerivationDraftSchema.safeParse({ ...DRAFT, lines: [{ ...DRAFT_LINE, desiredUnitPrice: null }] }).success).toBe(
      false,
    );
    expect(qr.adminQuoteRequestDerivationDraftSchema.safeParse({ ...DRAFT, expiresAt: null }).success).toBe(false);
    expect(qr.adminQuoteRequestDerivationDraftSchema.safeParse({ ...DRAFT, expiresInDays: 30 }).success).toBe(false);
  });

  it('rfq.created_by_admin.v1 names the base when there is one', () => {
    const withoutBase = { rfqId: A, organizationId: ORG, adminUserId: null, origin: null } satisfies qr.RfqCreatedByAdminEventPayload;
    const withBase = { ...withoutBase, baseQuoteRequestId: LINE } satisfies qr.RfqCreatedByAdminEventPayload;
    expectTypeOf<qr.RfqCreatedByAdminEventPayload['baseQuoteRequestId']>().toEqualTypeOf<string | undefined>();
    expect(withoutBase).not.toHaveProperty('baseQuoteRequestId');
    expect(withBase.baseQuoteRequestId).toBe(LINE);
  });
});

describe('219 — the chain on the quote replies (admin-api.md §5, customer-api.md §1; T011)', () => {
  const REPLY = {
    id: ID(10),
    businessId: 'Q-1',
    organizationId: ID(11),
    customerAccountId: ID(12),
    status: 'Superseded',
    awaitingCustomerRevisionAcceptance: false,
    currentRevisionNumber: 1,
    lastCustomerSeenRevisionNumber: 1,
    headerNote: null,
    cancellationReason: null,
    items: [],
    events: [],
    comparisonAgainstLastSeen: null,
    submittedAt: null,
    approvedAt: null,
    canceledAt: null,
    completedAt: null,
    expiredAt: null,
    expiresAt: null,
    convertedOrderId: null,
    createdAt: AT,
    updatedAt: AT,
    version: 2,
  };
  const RELATED = { id: ID(13), businessId: 'Q-2', status: 'Pending' };

  it('a reply written before the feature still parses', () => {
    const parsed = quoteRequestSchema.parse(REPLY);
    expect(parsed).not.toHaveProperty('baseQuote');
    expect(parsed).not.toHaveProperty('derivedQuotes');
  });

  it('the customer reply: the base and the derived quotes, nothing else', () => {
    const parsed = quoteRequestSchema.parse({ ...REPLY, baseQuote: RELATED, derivedQuotes: [RELATED] });
    expect(parsed.baseQuote).toEqual(RELATED);
    expect(parsed.derivedQuotes).toEqual([RELATED]);
    expect(quoteRequestSchema.safeParse({ ...REPLY, baseQuote: { ...RELATED, organizationId: ID(11) } }).success).toBe(false);
  });

  it('the admin reply: the two out-of-reach flags, the choice and the closing moment', () => {
    const parsed = quoteRequestSchema.parse({
      ...REPLY,
      baseQuote: null,
      baseQuoteOutOfReach: true,
      derivedQuotes: [],
      derivedQuotesOutOfReach: true,
      baseQuoteOnShare: null,
      supersededAt: AT,
    });
    expect(parsed).toMatchObject({ baseQuoteOutOfReach: true, derivedQuotesOutOfReach: true, baseQuoteOnShare: null, supersededAt: AT });
    expect(quoteRequestSchema.safeParse({ ...REPLY, derivedQuotesOutOfReach: 2 }).success).toBe(false);
    expect(quoteRequestSchema.safeParse({ ...REPLY, baseQuoteOnShare: 'open' }).success).toBe(false);
  });
});

describe('208 — the line catalogue (contracts/quote-line-api.md §3, R-7)', () => {
  const P = '0E8A3B2C-1111-4222-8333-ABCDEFABCDEF';
  const V = '0E8A3B2C-4444-4222-8333-ABCDEFABCDEF';
  const C = '0e8a3b2c-5555-4222-8333-abcdefabcdef';

  it('caps a batch at 200 lines', () => {
    expect(qr.QUOTE_LINE_CATALOG_LINES_MAX).toBe(200);
  });

  it('the POST body: 1–200 lines, ids lower-cased, an optional channel, strict', () => {
    const schema = qr.quoteLineCatalogRequestSchema;
    const parsed = schema.parse({ salesChannelId: C, lines: [{ productId: P, variantId: V }, { productId: P, variantId: null }] });
    expect(parsed).toEqual({
      salesChannelId: C,
      lines: [
        { productId: P.toLowerCase(), variantId: V.toLowerCase() },
        { productId: P.toLowerCase(), variantId: null },
      ],
    });
    expect(schema.parse({ lines: [{ productId: P, variantId: null }] }).salesChannelId).toBeUndefined();
    expect(schema.safeParse({ lines: [] }).success).toBe(false);
    const line = { productId: P, variantId: null };
    expect(schema.safeParse({ lines: Array.from({ length: 200 }, () => line) }).success).toBe(true);
    expect(schema.safeParse({ lines: Array.from({ length: 201 }, () => line) }).success).toBe(false);
    expect(schema.safeParse({ lines: [line], extra: 1 }).success).toBe(false);
    expect(schema.safeParse({ lines: [{ ...line, quantity: 1 }] }).success).toBe(false);
    expect(schema.safeParse({ lines: [{ productId: 'nope', variantId: null }] }).success).toBe(false);
    // `variantId` is named on every line: `null` for a product without a variant.
    expect(schema.safeParse({ lines: [{ productId: P }] }).success).toBe(false);
  });

  it('the entry key: `${productId}:${variantId ?? "-"}`', () => {
    expect(qr.quoteLineCatalogKey(P.toLowerCase(), null)).toBe(`${P.toLowerCase()}:-`);
    expect(qr.quoteLineCatalogKey(P.toLowerCase(), V.toLowerCase())).toBe(`${P.toLowerCase()}:${V.toLowerCase()}`);
  });

  it('the reply: columns, kind (nullable) and entries keyed by line', () => {
    const reply = {
      columns: [{ key: 'color', label: 'Colour' }],
      kind: { key: 'kind', label: 'Kind', options: [{ value: 'lamp', label: 'Lamp' }] },
      entries: {
        [`${C}:-`]: { exists: true, sku: 'SKU-1', thumbnailUrl: '/a.jpg', values: { color: 'Red', size: null }, kindValue: 'lamp' },
        [`${P.toLowerCase()}:-`]: { exists: false, sku: null, thumbnailUrl: null, values: {}, kindValue: null },
      },
    };
    expect(qr.quoteLineCatalogSchema.parse(reply)).toEqual(reply);
    expect(qr.quoteLineCatalogSchema.parse({ ...reply, kind: null }).kind).toBeNull();
    expect(qr.quoteLineCatalogSchema.safeParse({ ...reply, kind: undefined }).success).toBe(false);
    expect(qr.quoteLineCatalogEntrySchema.safeParse({ exists: true, sku: null, thumbnailUrl: null, values: {} }).success).toBe(false);
  });

  it('the neutral entry is one shared value and parses', () => {
    expect(qr.QUOTE_LINE_CATALOG_NEUTRAL_ENTRY).toEqual({ exists: false, sku: null, thumbnailUrl: null, values: {}, kindValue: null });
    expect(Object.isFrozen(qr.QUOTE_LINE_CATALOG_NEUTRAL_ENTRY)).toBe(true);
    expect(qr.quoteLineCatalogEntrySchema.parse(qr.QUOTE_LINE_CATALOG_NEUTRAL_ENTRY)).toEqual(qr.QUOTE_LINE_CATALOG_NEUTRAL_ENTRY);
  });
});

describe('208 — accessory suggestions (contracts/quote-line-api.md §4, R-10)', () => {
  const P = '0E8A3B2C-1111-4222-8333-ABCDEFABCDEF';
  const A = '0e8a3b2c-6666-4222-8333-abcdefabcdef';

  it('caps a request at 200 product ids', () => {
    expect(qr.QUOTE_ACCESSORY_SUGGESTIONS_PRODUCTS_MAX).toBe(200);
  });

  it('the body: 1–200 product ids, lower-cased, strict', () => {
    const schema = qr.quoteAccessorySuggestionsRequestSchema;
    expect(schema.parse({ productIds: [P] })).toEqual({ productIds: [P.toLowerCase()] });
    expect(schema.safeParse({ productIds: [] }).success).toBe(false);
    expect(schema.safeParse({ productIds: Array.from({ length: 200 }, () => P) }).success).toBe(true);
    expect(schema.safeParse({ productIds: Array.from({ length: 201 }, () => P) }).success).toBe(false);
    expect(schema.safeParse({ productIds: ['nope'] }).success).toBe(false);
    expect(schema.safeParse({ productIds: [P], extra: 1 }).success).toBe(false);
    expect(schema.safeParse({}).success).toBe(false);
  });

  it('the reply: each suggestion names the product and who suggested it', () => {
    const reply = {
      suggestions: [{ product: { id: A, sku: 'ACC-1', name: 'Cable', slug: 'cable' }, suggestedBy: [P.toLowerCase()] }],
    };
    expect(qr.quoteAccessorySuggestionsSchema.parse(reply)).toEqual(reply);
    expect(qr.quoteAccessorySuggestionsSchema.parse({ suggestions: [] })).toEqual({ suggestions: [] });
    expect(
      qr.quoteAccessorySuggestionsSchema.safeParse({ suggestions: [{ product: { id: A, sku: 'x', name: 'y' }, suggestedBy: [] }] }).success,
    ).toBe(false);
  });
});
