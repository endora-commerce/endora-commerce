import Fastify, { type FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler } from '@fastify/type-provider-zod';
import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it, vi } from 'vitest';
import type { OrderItemRecord, OrderReadPort, OrderRecord } from '@endora-commerce/contracts';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { Invoice } from './entities/invoice.entity.js';
import { registerInvoicesAdminRoutes, type InvoiceEmailDispatcher, type InvoicesAdminDeps } from './routes.admin.js';
import { InvoiceService, type ReturnRefundsLookup } from './services/invoice-service.js';

/** One invoice and its lines, in memory: what an issuance writes and reads back. */
function memoryEm(): () => EntityManager {
  let invoice: Record<string, unknown> | null = null;
  const lines: Array<Record<string, unknown>> = [];
  const create = (entity: unknown, data: Record<string, unknown>): Record<string, unknown> => {
    if (entity === Invoice) {
      invoice = { id: '00000000-0000-4000-8000-275600000001', ...data };
      return invoice;
    }
    const line = { id: `line-${lines.length + 1}`, ...data };
    lines.push(line);
    return line;
  };
  const tx = { create, persist: () => ({ flush: async () => {} }), flush: async () => {}, nativeDelete: async () => 0 };
  const em = {
    create,
    findOne: async (entity: unknown, where: Record<string, unknown>) =>
      entity === Invoice && where['id'] !== undefined ? invoice : null,
    find: async (entity: unknown) => (entity === Invoice ? [] : lines),
    transactional: async <T>(cb: (t: unknown) => Promise<T>): Promise<T> => cb(tx),
  } as unknown as EntityManager;
  return () => em;
}

function runner(emFactory: () => EntityManager): Pick<CommandBus, 'run'> {
  return {
    run: <T>(command: Command<T>): Promise<T> =>
      emFactory().transactional(async (em) => {
        const outcome = await command.run({
          em,
          actor: { actorAdminUserId: null, impersonatedCustomerAccountId: null, kind: 'system' },
        });
        return outcome.result;
      }),
  };
}

const ORDER: OrderRecord = {
  id: 'ord-2756',
  businessId: 'ORD-2756',
  organizationId: 'org-1',
  placedByCustomerAccountId: 'cust-1',
  placedOnBehalfByAdminUserId: null,
  salesChannelId: 'ch-1',
  status: 'completed',
  paymentStatus: 'paid',
  deliveryAddress: {} as OrderRecord['deliveryAddress'],
  billingAddress: {
    recipientName: 'Buyer',
    companyName: 'Buyer sp. z o.o.',
    taxId: '1234567890',
    street: 'Main 1',
    postalCode: '00-001',
    city: 'Warsaw',
    country: 'PL',
  } as OrderRecord['billingAddress'],
  deliveryMethodId: 'dm-1',
  deliveryMethodSnapshot: {} as OrderRecord['deliveryMethodSnapshot'],
  paymentMethodId: 'pm-1',
  paymentMethodSnapshot: { code: 'transfer', name: 'Transfer', kind: 'bank_transfer' },
  sourceQuoteRequestId: null,
  subtotal: '30.00',
  taxTotal: '6.90',
  discountTotal: '0.00',
  deliveryTotal: '0.00',
  total: '36.90',
  currency: 'PLN',
  promotionCode: null,
  customerNote: null,
  placedAt: new Date('2026-12-01T10:00:00Z'),
  createdAt: new Date('2026-12-01T10:00:00Z'),
  updatedAt: new Date('2026-12-01T10:00:00Z'),
  customFieldValues: {},
};

const ITEM: OrderItemRecord = {
  id: 'oi-1',
  orderId: ORDER.id,
  productId: 'p-1',
  productSnapshot: { sku: 'SKU-1', name: 'Widget' },
  variantId: null,
  variantSnapshot: null,
  packagingUnitSnapshot: null,
  quantity: 3,
  unitPrice: '10.00',
  taxRate: '0.23',
  lineTotal: '36.90',
  createdAt: new Date('2026-12-01T10:00:00Z'),
};

const orders: OrderReadPort = {
  findById: async () => ORDER,
  findByIdForCustomer: async () => ORDER,
  findByIds: async () => [ORDER],
  listAll: async () => [ORDER],
  listItems: async () => [ITEM],
  listItemsForOrders: async () => [ITEM],
  findIdsByBusinessIdLike: async () => [ORDER.id],
  findIdsByBusinessId: async () => [ORDER.id],
  salesChannelIdsForCustomer: async () => [ORDER.salesChannelId],
  findStatusDefinition: async () => null,
  listStatusDefinitions: async () => [],
  isTerminal: async () => false,
  listPurchasesOfProductForCustomer: async () => [],
  listSentLines: async () => [],
};

const SELLER = {
  resolve: async () => ({
    name: 'Seller',
    taxId: '9876543210',
    addressLine1: 'Seller 1',
    addressLine2: '',
    postalCode: '00-002',
    city: 'Warsaw',
    country: 'PL',
  }),
};

/** `returns` as the invoice reads it, whose corrections after the invoice end in `error`. */
function returnsThatThrow(error: unknown): ReturnRefundsLookup {
  return {
    refundsFor: async () => [],
    returnedQuantitiesFor: async () => [],
    refundedChargesFor: async () => ({ delivery: '0.00', surcharge: '0.00' }),
    priceReductionsFor: async () => [],
    unfinishedSettlementFor: async () => null,
    issuePendingCorrections: async () => {
      throw error;
    },
  };
}

function invoiceService(returns: ReturnRefundsLookup): InvoiceService {
  const emFactory = memoryEm();
  return new InvoiceService(
    emFactory,
    orders,
    { next: async () => 'FV 1/2026' } as unknown as ConstructorParameters<typeof InvoiceService>[2],
    SELLER as unknown as ConstructorParameters<typeof InvoiceService>[3],
    runner(emFactory),
    undefined,
    undefined,
    undefined,
    undefined,
    returns,
  );
}

/**
 * The issuance in the system scope the request pipeline would establish: the
 * scope does not cross `app.inject` into the handler, so the one method the
 * route calls enters it itself.
 */
function systemScoped(service: InvoiceService): InvoiceService {
  const issueWithOutcome = service.issueWithOutcome.bind(service);
  service.issueWithOutcome = (...args) =>
    withSystemScope('invoices corrections-after-issue unit test', () => issueWithOutcome(...args));
  return service;
}

async function issueThroughRoute(returns: ReturnRefundsLookup) {
  const dispatch = vi.fn(async () => ({ sent: true }));
  const deps: InvoicesAdminDeps = {
    emFactory: (() => {
      throw new Error('the issue route must not touch the database in this test');
    }) as unknown as InvoicesAdminDeps['emFactory'],
    orderReadPort: orders,
    requireAdmin: () => async () => undefined,
    invoiceService: systemScoped(invoiceService(returns)),
    documents: { render: async () => { throw new Error('not rendered in this test'); } },
    proformaOnOrder: { missingFor: async () => [] },
    emailDispatcher: { dispatch, sendOnIssueEnabled: async () => true } as unknown as InvoiceEmailDispatcher,
    resolveAdminUserId: () => null,
    deferredInvoices: { find: async () => null },
    debitNotes: { list: async () => { throw new Error('unused'); }, get: async () => { throw new Error('unused'); }, issuedLabels: async () => null },
    debitNoteProse: {},
  };
  const app: FastifyInstance = Fastify();
  app.decorateRequest('responseLanguage', async () => 'en');
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await registerInvoicesAdminRoutes(app, deps);
  await app.ready();
  try {
    const res = await app.inject({ method: 'POST', url: `/api/v1/admin/orders/${ORDER.id}/invoices`, payload: { kind: 'invoice' } });
    return { res, dispatch };
  } finally {
    await app.close();
  }
}

/**
 * Review of #2756, point 1 — once the VAT invoice is committed, nothing that
 * follows it may answer as if it had not been issued: whatever the corrections
 * after it throw — a database error recording an outcome, a module switched
 * off in between — the issue answers 201 with the invoice, still sends its
 * e-mail, and names the failure in `corrections.failed`.
 */
describe('invoices — an error after the invoice is committed', () => {
  it.each([
    ['a database error recording an outcome', new Error('serialization failure'), 'INTERNAL'],
    ['a refusal', new HttpError(409, 'VERSION_CONFLICT', 'Changed meanwhile.'), 'VERSION_CONFLICT'],
    ['returns switched off in between', new ModuleDisabledError('returns'), 'MODULE_DISABLED'],
  ])('answers 201 with the invoice and its e-mail, and reports %s', async (_label, error, code) => {
    const { res, dispatch } = await issueThroughRoute(returnsThatThrow(error));

    expect(res.statusCode, res.body).toBe(201);
    const body = res.json() as { data: { number: string; status: string }; email: unknown; corrections: unknown };
    expect([body.data.number, body.data.status]).toEqual(['FV 1/2026', 'ready']);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(body.corrections).toEqual({ issued: [], failed: [{ returnCaseId: null, code }] });
  });

  it('issueWithOutcome resolves with the failure rather than rejecting', async () => {
    const outcome = await withSystemScope('invoices corrections-after-issue unit test', () =>
      invoiceService(returnsThatThrow(new Error('connection reset'))).issueWithOutcome(ORDER.id, 'invoice'),
    );
    expect(outcome.detail.number).toBe('FV 1/2026');
    expect(outcome.corrections).toEqual({ issued: [], failed: [{ returnCaseId: null, code: 'INTERNAL' }] });
  });
});
