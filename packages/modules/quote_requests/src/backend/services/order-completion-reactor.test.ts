import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { OrderReadPort, OrderRecord } from '@endora-commerce/contracts';
import { createOrderCompletionReactor } from './order-completion-reactor.js';
import type { RfqEventService } from './rfq-event-service.js';

const ORG = '00000000-0000-4000-8000-0000000000aa';
const OTHER_ORG = '00000000-0000-4000-8000-0000000000ab';
const ORDER_ID = '00000000-0000-4000-8000-000000000001';
const QUOTE_ID = '00000000-0000-4000-8000-000000000002';
const OTHER_ORDER_ID = '00000000-0000-4000-8000-000000000003';

const order = (overrides: Partial<OrderRecord> = {}): OrderRecord =>
  ({ id: ORDER_ID, organizationId: ORG, sourceQuoteRequestId: QUOTE_ID, ...overrides }) as OrderRecord;

/**
 * The reactor against doubles: what it does with an order that is there, one
 * that is not there yet, and one that never arrives
 * (`specs/143-crm-sales-opportunities/`, FR-104).
 */
function rig(options: {
  reads: Array<OrderRecord | null>;
  quoteOrganizationId?: string;
  quoteStatus?: string;
  present?: () => boolean;
}) {
  const quote = {
    id: QUOTE_ID,
    organizationId: options.quoteOrganizationId ?? ORG,
    customerAccountId: 'customer',
    status: options.quoteStatus ?? 'Approved',
    completedAt: null as Date | null,
    convertedOrderId: null as string | null,
    version: 3,
  };
  const reads = [...options.reads];
  const findById = vi.fn(async () => (reads.length > 0 ? (reads.shift() ?? null) : null));
  const slept: number[] = [];
  /** What the composition's `defer` would have logged. */
  const logged: string[] = [];
  const append = vi.fn(async (_input: unknown, _within?: unknown) => ({ id: 'event' }));
  /** The EntityManager a transaction hands its callback; `transactions` counts them. */
  const statements: string[] = [];
  const tx = {
    findOne: async () => quote,
    flush: async () => undefined,
    // The row lock (`lockUnchangedRow`): the row as stored.
    execute: async (sql: string) => {
      statements.push(sql);
      return [{ version: quote.version, status: quote.status }];
    },
  };
  /** What the reactor logged as a warning. */
  const warnings: Array<{ context: Record<string, unknown>; message: string }> = [];
  let transactions = 0;
  const em = {
    findOne: async () => quote,
    flush: async () => undefined,
    transactional: async <T>(work: (inner: typeof tx) => Promise<T>): Promise<T> => {
      transactions += 1;
      return work(tx);
    },
  };
  const reactor = createOrderCompletionReactor({
    emFactory: () => em as unknown as EntityManager,
    orders: { findById } as unknown as OrderReadPort,
    eventService: { append } as unknown as RfqEventService,
    // As the composition's: off the chain, never rejecting, a failure logged.
    defer: (work) =>
      work().catch((error: unknown) => {
        logged.push(error instanceof Error ? error.message : String(error));
      }),
    stillPresent: options.present ?? (() => true),
    log: { warn: (context, message) => warnings.push({ context, message }) },
    sleep: async (milliseconds) => {
      slept.push(milliseconds);
    },
  });
  return { reactor, quote, findById, slept, logged, append, tx, statements, warnings, transactions: () => transactions };
}

describe('order completion reactor', () => {
  it('completes the request of an order it can read at once, without waiting', async () => {
    const r = rig({ reads: [order()] });
    await r.reactor.onOrderCreated({ orderId: ORDER_ID });
    expect(r.quote).toMatchObject({ status: 'Completed', convertedOrderId: ORDER_ID, version: 4 });
    expect(r.slept).toEqual([]);
    // The history entry, and no notification: the matrix has no row for a
    // completed request (`specs/179-rfq-and-customer-notifications/`, Q1) and
    // the reactor is not handed a notification service at all.
    expect(r.append).toHaveBeenCalledTimes(1);
  });

  it('writes the status and the history entry in one transaction (`specs/179-…` WP-04, R-6)', async () => {
    const r = rig({ reads: [order()] });
    await r.reactor.onOrderCreated({ orderId: ORDER_ID });
    expect(r.transactions()).toBe(1);
    // The entry is written on the transaction's EntityManager, not on one of its own.
    expect(r.append.mock.calls[0]![1]).toBe(r.tx);
  });

  it('takes the row lock before it writes (spec 219, research R-06)', async () => {
    const r = rig({ reads: [order()] });
    await r.reactor.onOrderCreated({ orderId: ORDER_ID });
    expect(r.statements.some((sql) => /for update/.test(sql))).toBe(true);
    expect(r.quote.status).toBe('Completed');
  });

  it('leaves a Superseded quote alone and logs the quote and the order (spec 219, FR-056, FR-057)', async () => {
    const r = rig({ reads: [order()], quoteStatus: 'Superseded' });
    await r.reactor.onOrderCreated({ orderId: ORDER_ID });
    expect(r.quote).toMatchObject({ status: 'Superseded', convertedOrderId: null, completedAt: null, version: 3 });
    expect(r.append).not.toHaveBeenCalled();
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]!.context).toMatchObject({ quoteRequestId: QUOTE_ID, orderId: ORDER_ID, organizationId: ORG });
  });

  it('looks again for an order whose commit was still in flight, and completes when it appears', async () => {
    const r = rig({ reads: [null, null, order()] });
    await r.reactor.onOrderCreated({ orderId: ORDER_ID });
    await r.reactor.idle();
    expect(r.quote).toMatchObject({ status: 'Completed', convertedOrderId: ORDER_ID });
    expect(r.slept).toEqual([10, 25]);
    expect(r.findById).toHaveBeenCalledTimes(3);
    expect(r.logged).toEqual([]);
  });

  it('gives up on an order that never commits — a bounded wait, nothing written, and it says so', async () => {
    const r = rig({ reads: [] });
    await r.reactor.onOrderCreated({ orderId: ORDER_ID });
    await r.reactor.idle();
    expect(r.quote.status).toBe('Approved');
    expect(r.slept).toEqual([10, 25, 75, 150, 250, 500, 1000]);
    expect(r.findById).toHaveBeenCalledTimes(8);
    expect(r.append).not.toHaveBeenCalled();
    // Not silently: a commit slower than the wait looks exactly like this, and
    // would leave an Order naming a request that stays `Approved`.
    expect(r.logged).toHaveLength(1);
    expect(r.logged[0]).toContain(ORDER_ID);
    expect(r.logged[0]).toContain('2010 ms');
  });

  it('stops looking once the module is switched off', async () => {
    let present = true;
    const r = rig({ reads: [null, null, order()], present: () => present });
    present = false;
    await r.reactor.onOrderCreated({ orderId: ORDER_ID });
    await r.reactor.idle();
    expect(r.quote.status).toBe('Approved');
    // The read the handler made itself, and none after.
    expect(r.findById).toHaveBeenCalledTimes(1);
    // Switched off is not a failure, so there is nothing to report.
    expect(r.logged).toEqual([]);
  });

  it('announced a second time, the same order completes nothing twice', async () => {
    const r = rig({ reads: [order(), order()] });
    await r.reactor.onOrderCreated({ orderId: ORDER_ID });
    await r.reactor.onOrderCreated({ orderId: ORDER_ID });
    expect(r.quote).toMatchObject({ status: 'Completed', convertedOrderId: ORDER_ID, version: 4 });
    expect(r.append).toHaveBeenCalledTimes(1);
  });

  it('leaves a completed request with the order that completed it, whatever a later order names', async () => {
    const r = rig({ reads: [order({ id: OTHER_ORDER_ID })], quoteStatus: 'Completed' });
    r.quote.convertedOrderId = ORDER_ID;
    await r.reactor.onOrderCreated({ orderId: OTHER_ORDER_ID });
    expect(r.quote).toMatchObject({ status: 'Completed', convertedOrderId: ORDER_ID, version: 3 });
    expect(r.append).not.toHaveBeenCalled();
  });

  it('does nothing for an order that names no request', async () => {
    const r = rig({ reads: [order({ sourceQuoteRequestId: null })] });
    await r.reactor.onOrderCreated({ orderId: ORDER_ID });
    expect(r.quote.status).toBe('Approved');
  });

  it('never completes a request of another Organization, whatever the order names', async () => {
    const r = rig({ reads: [order()], quoteOrganizationId: OTHER_ORG });
    await r.reactor.onOrderCreated({ orderId: ORDER_ID });
    expect(r.quote).toMatchObject({ status: 'Approved', convertedOrderId: null });
    expect(r.append).not.toHaveBeenCalled();
  });
});
