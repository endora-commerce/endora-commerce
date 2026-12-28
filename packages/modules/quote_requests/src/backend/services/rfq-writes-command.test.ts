import { describe, expect, it, vi } from 'vitest';
import type { Command } from '@endora-commerce/platform/commands';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { QuoteRequest } from '../entities/quote-request.entity.js';
import { QuoteRequestItem } from '../entities/quote-request-item.entity.js';
import { RfqAdminService } from './rfq-admin-service.js';
import { RfqService } from './rfq-service.js';

/**
 * Issue #2474 — the buyer's draft edit, their answer to an offer and their conversion, and the
 * operator's *Prepare customer basket*, each run as one Command on the Command Bus, which records
 * the write's one audit entry. The bus here is a spy that runs the Command's `run` on an
 * in-memory EntityManager and keeps what the bus would record; the entries themselves, against
 * Postgres, are `backend/test/integration/quote_requests/buyer-writes-command.test.ts`.
 *
 * Where the service still has work after the write (the draft edit's revision, the answer's
 * response), the spy stops it once the Command has run: what is asserted is the Command.
 */

const ORG = '00000000-0000-4000-8000-000000247401';
const CUSTOMER = '00000000-0000-4000-8000-000000247402';
const RFQ_ID = '00000000-0000-4000-8000-000000247403';
const CHANNEL = '00000000-0000-4000-8000-000000247404';
const PRODUCT = '00000000-0000-4000-8000-000000247405';
const ADMIN = '00000000-0000-4000-8000-000000247406';

const ctx = { customerAccountId: CUSTOMER, organizationId: ORG };

/** Thrown by the spy once a Command has run, so a service stops where its write ends. */
const STOP = new Error('stopped after the Command');

interface Ran {
  action: string;
  objectType: string;
  objectId: string;
  before: unknown;
  after: unknown;
}

function spyBus(em: unknown, options: { stopAfter: boolean }) {
  const ran: Ran[] = [];
  const run = vi.fn(async <T>(command: Command<T>): Promise<T> => {
    const outcome = await command.run({ em, actor: { actorAdminUserId: null, impersonatedCustomerAccountId: null, kind: 'customer' } } as never);
    ran.push({
      action: command.action,
      objectType: command.objectType,
      objectId: command.objectId,
      before: outcome.before ?? null,
      after: outcome.after ?? null,
    });
    if (options.stopAfter) throw STOP;
    return outcome.result;
  });
  return { run, ran };
}

function quote(overrides: Partial<QuoteRequest> = {}): QuoteRequest {
  return Object.assign(new QuoteRequest(), {
    id: RFQ_ID,
    organizationId: ORG,
    customerAccountId: CUSTOMER,
    salesChannelId: CHANNEL,
    currency: 'PLN',
    status: 'Pending',
    sharedWithCustomer: true,
    awaitingCustomerRevisionAcceptance: false,
    currentRevisionNumber: 2,
    lastCustomerSeenRevisionNumber: 2,
    version: 5,
    expiresAt: null,
    ...overrides,
  });
}

function pricedLine(): QuoteRequestItem {
  return Object.assign(new QuoteRequestItem(), {
    id: '00000000-0000-4000-8000-000000247407',
    quoteRequestId: RFQ_ID,
    productId: PRODUCT,
    variantId: null,
    quantity: 3,
    agreedUnitPrice: '12.0000',
    lineCurrency: 'PLN',
    groupId: null,
    position: 0,
    createdAt: new Date(1),
  });
}

/** One quote and its lines; the row lock reads back the version it was read at. */
function memoryEm(rfq: QuoteRequest, lines: QuoteRequestItem[] = []) {
  return {
    findOne: async (entity: unknown, where: { id?: string }) => (entity === QuoteRequest && where.id === rfq.id ? rfq : null),
    findOneOrFail: async (entity: unknown, where: { id?: string }) => {
      if (entity === QuoteRequest && where.id === rfq.id) return rfq;
      throw new Error('not found');
    },
    find: async (entity: unknown) => (entity === QuoteRequestItem ? lines : []),
    count: async () => 0,
    execute: async (sql: string) =>
      sql.includes('"version"')
        ? [{ version: rfq.version, status: rfq.status }]
        : sql.includes('"status"')
          ? [{ status: rfq.status }]
          : [{ awaiting: rfq.awaitingCustomerRevisionAcceptance }],
    flush: async () => undefined,
    persist() {
      return this;
    },
    remove() {
      return this;
    },
  };
}

function buyerService(em: unknown, commandBus: unknown, replaceItemsForCustomer = vi.fn()) {
  return new RfqService({
    emFactory: () => em,
    commandBus,
    events: { emit: vi.fn() },
    negotiationPolicy: {
      assertProposalsAllowed: async () => undefined,
      precheckProposalsAllowed: async () => undefined,
    },
    eventService: { append: vi.fn(async () => ({ id: '00000000-0000-4000-8000-000000247408' })) },
    notificationService: { record: vi.fn(async () => undefined) },
    catalogProducts: { findByIds: async (ids: readonly string[]) => [...new Set(ids)].map((id) => ({ id, archivedAt: null })) },
    carts: { replaceItemsForCustomer },
  } as never);
}

function seeded() {
  return vi.fn(async (_owner: unknown, seed: readonly unknown[]) => ({
    cart: { id: '00000000-0000-4000-8000-000000247409' },
    items: seed,
  }));
}

describe('the buyer’s writes run as Commands (#2474)', () => {
  it('a draft edit is quote_request.patch_draft, recording the new revision number', async () => {
    const rfq = quote();
    const em = memoryEm(rfq);
    const bus = spyBus(em, { stopAfter: true });
    await expect(buyerService(em, bus).patchDraft(RFQ_ID, ctx, { headerNote: 'edited' } as never, 5)).rejects.toBe(STOP);

    expect(bus.ran).toEqual([
      {
        action: 'quote_request.patch_draft',
        objectType: 'quote_request',
        objectId: RFQ_ID,
        before: null,
        after: { currentRevisionNumber: 3 },
      },
    ]);
    expect(rfq.headerNote).toBe('edited');
    expect(rfq.version).toBe(6);
  });

  it.each([
    ['accept', 'Approved'],
    ['reject', 'Canceled'],
  ] as const)('an answer to an offer (%s) is quote_request.respond_to_revision', async (decision, status) => {
    const rfq = quote({ awaitingCustomerRevisionAcceptance: true });
    const em = memoryEm(rfq, [pricedLine()]);
    const bus = spyBus(em, { stopAfter: true });
    const service = buyerService(em, bus);
    const answered = decision === 'accept' ? service.acceptRevision(RFQ_ID, ctx, 2) : service.rejectRevision(RFQ_ID, ctx, 2, 'too dear');
    await expect(answered).rejects.toBe(STOP);

    expect(bus.ran).toEqual([
      {
        action: 'quote_request.respond_to_revision',
        objectType: 'quote_request',
        objectId: RFQ_ID,
        before: null,
        after: { decision, status, revisionNumber: 2 },
      },
    ]);
    expect(rfq.status).toBe(status);
  });

  it('a conversion is quote_request.convert_to_order, recording the basket it seeded', async () => {
    const rfq = quote({ status: 'Approved' });
    const em = memoryEm(rfq, [pricedLine()]);
    const bus = spyBus(em, { stopAfter: false });
    const replaceItemsForCustomer = seeded();

    const result = await buyerService(em, bus, replaceItemsForCustomer).convertToOrder(RFQ_ID, ctx, CHANNEL);

    expect(result.cartId).toBe('00000000-0000-4000-8000-000000247409');
    expect(replaceItemsForCustomer).toHaveBeenCalledTimes(1);
    expect(bus.ran).toEqual([
      {
        action: 'quote_request.convert_to_order',
        objectType: 'quote_request',
        objectId: RFQ_ID,
        before: null,
        after: { cartId: '00000000-0000-4000-8000-000000247409', itemCount: 1, quoteLineCount: 1, consolidateLines: false },
      },
    ]);
  });

  it('a refused conversion runs no Command and seeds no basket', async () => {
    const rfq = quote({ status: 'Pending' });
    const em = memoryEm(rfq, [pricedLine()]);
    const bus = spyBus(em, { stopAfter: false });
    const replaceItemsForCustomer = seeded();

    await expect(buyerService(em, bus, replaceItemsForCustomer).convertToOrder(RFQ_ID, ctx, CHANNEL)).rejects.toMatchObject({
      statusCode: 409,
    });
    expect(bus.run).not.toHaveBeenCalled();
    expect(replaceItemsForCustomer).not.toHaveBeenCalled();
  });
});

describe('the operator’s Prepare customer basket runs as a Command (#2474)', () => {
  it('is quote_request.prepare_customer_basket, recording the basket and not the customer', async () => {
    const rfq = quote({ status: 'Approved' });
    const em = memoryEm(rfq, [pricedLine()]);
    const bus = spyBus(em, { stopAfter: false });
    const replaceItemsForCustomer = seeded();
    const admin = new RfqAdminService({
      emFactory: () => em,
      commandBus: bus,
      quoteVisibility: { current: async () => null, sees: async () => true },
      salesRepAssignment: { canSeeOrganization: async () => true },
      partyCandidates: { contactFacts: async () => ({ eligibility: 'eligible', relation: 'branch' }) },
      rfqService: buyerService(em, bus, replaceItemsForCustomer),
    } as never);

    const result = await withSystemScopeActingFor(ADMIN, 'quote_requests #2474 unit test', () =>
      admin.prepareCustomerBasket({ adminUserId: ADMIN, roleLabel: null } as never, RFQ_ID, CHANNEL),
    );

    expect(result).toEqual({ cartId: '00000000-0000-4000-8000-000000247409', customerAccountId: CUSTOMER, itemCount: 1 });
    expect(bus.ran).toEqual([
      {
        action: 'quote_request.prepare_customer_basket',
        objectType: 'quote_request',
        objectId: RFQ_ID,
        before: null,
        after: { cartId: '00000000-0000-4000-8000-000000247409', itemCount: 1, quoteLineCount: 1, consolidateLines: false },
      },
    ]);
  });
});
