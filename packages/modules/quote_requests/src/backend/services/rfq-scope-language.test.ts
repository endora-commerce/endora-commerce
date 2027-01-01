import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';

const channelState: { current: { id: string; languages: string[]; defaultLanguage: string } | null } = {
  current: null,
};
vi.mock('@endora-commerce/platform/kernel', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@endora-commerce/platform/kernel')>()),
  currentSalesChannel: () => channelState.current,
}));

vi.mock('./line-order.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./line-order.js')>()),
  loadArrangedQuoteLines: async () => ({
    lines: [{ productId: '00000000-0000-4000-8000-0000000000a2', quantity: 1, variantId: null }],
    groups: [],
  }),
}));

const { RfqService } = await import('./rfq-service.js');

/**
 * Feature 163 (FR-018, T155 finding §1.5b) — the scope language L a buyer's
 * quote line is asked about is the request's language tag resolved against the
 * channel, exactly as the basket's (`basketScopeLanguage`): never the language
 * the response's messages are written in. Those two differ whenever the buyer
 * asks in a language the message bundles do not carry — `de-DE` against the
 * `en`/`pl` bundles answers its messages in Polish, and the line used to be
 * judged at `pl-PL` with them, so a product switched off in German was quoted
 * to a German buyer the basket refused.
 */

const B2C = '00000000-0000-4000-8000-0000000000d1';
const PRODUCT_ID = '00000000-0000-4000-8000-0000000000a2';
const ORG_ID = '00000000-0000-4000-8000-0000000000b1';
const CUSTOMER_ID = '00000000-0000-4000-8000-0000000000c1';
// A uuid: a malformed id names no request and is refused before any read (issue #753).
const RFQ_ID = '00000000-0000-4000-8000-0000000000e1';

const ctx = { customerAccountId: CUSTOMER_ID, organizationId: ORG_ID };

function serviceAskingAt(): { service: InstanceType<typeof RfqService>; filterAvailable: ReturnType<typeof vi.fn> } {
  // Nothing is available, so the write stops at the product 404 before any
  // collaborator past the availability question is reached.
  const filterAvailable = vi.fn(async () => new Set<string>());
  // The draft a buyer edits or resubmits: theirs, Pending, untouched by an operator.
  const em = {
    findOne: async () => ({
      id: RFQ_ID,
      status: 'Pending',
      organizationId: ORG_ID,
      customerAccountId: CUSTOMER_ID,
      awaitingCustomerRevisionAcceptance: false,
      sharedWithCustomer: true,
      version: 1,
      salesChannelId: B2C,
    }),
    count: async () => 0,
    find: async () => [],
  };
  const service = new RfqService({
    emFactory: () => em,
    negotiationPolicy: {
      assertProposalsAllowed: async () => undefined,
      precheckProposalsAllowed: async () => undefined,
    },
    catalogProducts: {
      findByIds: async (ids: readonly string[]) =>
        ids.map((id) => ({
          id,
          sku: 'SKU',
          slug: 'p',
          type: 'simple',
          status: 'active',
          name: { 'pl-PL': 'Produkt' },
          visibility: 'public',
          allowedOrganizationIds: [],
          archivedAt: null,
          deletedAt: null,
        })),
    },
    catalogAvailability: { filterAvailable },
  } as never);
  return { service, filterAvailable };
}

async function refusalOf(promise: Promise<unknown>): Promise<string | undefined> {
  const caught = (await promise.then(
    () => null,
    (error: unknown) => error,
  )) as { code?: string } | null;
  return caught?.code;
}

beforeEach(() => {
  channelState.current = { id: B2C, languages: ['pl-PL', 'de-DE'], defaultLanguage: 'pl-PL' };
});

describe('163 — a buyer’s quote line is asked about at the request’s scope language', () => {
  it('asks at the request tag resolved against the channel, not at the message language', async () => {
    const { service, filterAvailable } = serviceAskingAt();
    const code = await refusalOf(
      service.createForCustomer(ctx, { items: [{ productId: PRODUCT_ID, quantity: 1 }] } as never, {
        language: 'pl',
        languageTag: 'de-DE',
        salesChannelId: B2C,
      }),
    );
    expect(code).toBe(ERROR_CODES.PRODUCT_NOT_FOUND);
    expect(filterAvailable).toHaveBeenCalledWith([PRODUCT_ID], expect.objectContaining({ channelId: B2C, languageCode: 'de-DE' }));
  });

  it('with no request tag asks at the channel’s default language, whatever the message language', async () => {
    channelState.current = { id: B2C, languages: ['pl-PL', 'de-DE'], defaultLanguage: 'de-DE' };
    const { service, filterAvailable } = serviceAskingAt();
    await refusalOf(
      service.createForCustomer(ctx, { items: [{ productId: PRODUCT_ID, quantity: 1 }] } as never, {
        language: 'pl',
        salesChannelId: B2C,
      }),
    );
    expect(filterAvailable).toHaveBeenCalledWith([PRODUCT_ID], expect.objectContaining({ languageCode: 'de-DE' }));
  });

  it('a draft edit asks at the request tag resolved against the channel (code review m5)', async () => {
    const { service, filterAvailable } = serviceAskingAt();
    const code = await refusalOf(
      service.patchDraft(RFQ_ID, ctx, { items: [{ productId: PRODUCT_ID, quantity: 2 }] } as never, null, {
        language: 'pl',
        languageTag: 'de-DE',
        salesChannelId: B2C,
      }),
    );
    expect(code).toBe(ERROR_CODES.PRODUCT_NOT_FOUND);
    expect(filterAvailable).toHaveBeenCalledWith([PRODUCT_ID], expect.objectContaining({ channelId: B2C, languageCode: 'de-DE' }));
  });

  it('a resubmit asks at the request tag resolved against the channel (code review m5)', async () => {
    const { service, filterAvailable } = serviceAskingAt();
    const code = await refusalOf(
      service.resubmit(RFQ_ID, ctx, {} as never, { language: 'pl', languageTag: 'de-DE', salesChannelId: B2C }),
    );
    expect(code).toBe(ERROR_CODES.PRODUCT_NOT_FOUND);
    expect(filterAvailable).toHaveBeenCalledWith([PRODUCT_ID], expect.objectContaining({ channelId: B2C, languageCode: 'de-DE' }));
  });
});

/**
 * `specs/202-product-visibility-rules/` T093c (FR-091; contracts/ports.md §6) — the operator's
 * clone of an order to a quote request admits a product the website rule alone leaves out of the
 * channel. That is the explicit option `CreateForCustomerOptions.admitRuleExcluded`, reaching only
 * the create path's availability read; it is **never** derived from `minimums: 'warn'`, which the
 * admin quick-order build also passes and which must keep today's answer.
 */
describe('202 — admitRuleExcluded on createForCustomer is explicit', () => {
  const asked = (filterAvailable: ReturnType<typeof vi.fn>) => filterAvailable.mock.calls[0]?.[1] as Record<string, unknown>;

  it("minimums 'warn' alone does not admit a rule-excluded product", async () => {
    const { service, filterAvailable } = serviceAskingAt();
    const code = await refusalOf(service.createForCustomer(ctx, { items: [{ productId: PRODUCT_ID, quantity: 1 }] } as never, { minimums: 'warn' }));
    expect(code).toBe(ERROR_CODES.PRODUCT_NOT_FOUND);
    expect(asked(filterAvailable)).not.toHaveProperty('admitRuleExcluded');
  });

  it('the explicit option reaches the create path’s availability read', async () => {
    const { service, filterAvailable } = serviceAskingAt();
    await refusalOf(
      service.createForCustomer(ctx, { items: [{ productId: PRODUCT_ID, quantity: 1 }] } as never, { minimums: 'warn', admitRuleExcluded: true }),
    );
    expect(asked(filterAvailable)).toEqual(expect.objectContaining({ channelId: B2C, admitRuleExcluded: true }));
  });

  it('a buyer’s create, draft edit and resubmit never ask with it', async () => {
    for (const run of [
      (s: InstanceType<typeof RfqService>) =>
        s.createForCustomer(ctx, { items: [{ productId: PRODUCT_ID, quantity: 1 }] } as never, { languageTag: 'de-DE', salesChannelId: B2C }),
      (s: InstanceType<typeof RfqService>) =>
        s.patchDraft(RFQ_ID, ctx, { items: [{ productId: PRODUCT_ID, quantity: 2 }] } as never, null, { languageTag: 'de-DE', salesChannelId: B2C }),
    ]) {
      const { service, filterAvailable } = serviceAskingAt();
      await refusalOf(run(service));
      expect(asked(filterAvailable)).not.toHaveProperty('admitRuleExcluded');
    }
  });
});
