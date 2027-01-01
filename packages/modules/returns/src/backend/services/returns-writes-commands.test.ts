/**
 * Issue #2474 — every `returns` write that recorded its audit-log entry by hand
 * is a Command (Constitution XIII).
 *
 * The workflow configuration (a status's create, update and removal, the
 * transition set, a reason's and a return delivery method's create, update and
 * removal), a case's status transition, the choice of a return delivery method,
 * a return shipment's create and receive, and a settlement run here through the
 * **real** `CommandBus`, with a recording audit port and an in-memory
 * EntityManager. The bus writes each Command's one entry, naming the actor it
 * resolves, in the write's own transaction; the services write none by hand,
 * and nothing is written outside the Command's transaction.
 *
 * The action names, the objects and the recorded state are the ones written by
 * hand before. A settlement records two entries, as it did: `return.settled`,
 * and the `return.status_changed` of the case entering `resolved`, which runs
 * as the settlement's child Command on the same transaction.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { ReturnRefundSettledEventV1Schema } from '@endora-commerce/contracts';
import type { EntityManager } from '@mikro-orm/postgresql';
import { CommandBus } from '@endora-commerce/platform/commands';
import type { RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { ReturnCase } from '../entities/return-case.entity.js';
import { ReturnDeliveryMethod } from '../entities/return-delivery-method.entity.js';
import { ReturnReason } from '../entities/return-reason.entity.js';
import { ReturnShipment } from '../entities/return-shipment.entity.js';
import { ReturnStatus } from '../entities/return-status.entity.js';
import { ReturnStatusTransition } from '../entities/return-status-transition.entity.js';
import { DEFAULT_RETURN_STATUSES, computeDefaultTransitions } from '../domain/return-status-graph.js';
import { ReturnDeliveryMethodService } from './return-delivery-method-service.js';
import { ReturnReasonService } from './return-reason-service.js';
import { ReturnSettlementService } from './return-settlement-service.js';
import { ReturnShipmentService } from './return-shipment-service.js';
import { ReturnStatusGraphService } from './return-status-graph-service.js';
import { ReturnTransitionService } from './return-transition-service.js';

const ADMIN_USER = randomUUID();
const CUSTOMER = randomUUID();

type Row = Record<string, unknown>;

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (key === '$or') return (value as Row[]).some((branch) => matches(row, branch));
    return (row[key] ?? null) === (value ?? null);
  });
}

const ENTITIES = [ReturnStatus, ReturnStatusTransition, ReturnReason, ReturnDeliveryMethod, ReturnCase, ReturnShipment];

/**
 * Two views of the tables: the Command's transactional `em` (what the bus
 * forks) and the services' own `emFactory()`. Every write made through the
 * second is counted, so a write outside the Command's transaction shows.
 */
function memoryEms(stored: Map<unknown, Row[]>) {
  const tables = new Map<unknown, Row[]>(ENTITIES.map((entity) => [entity, [...(stored.get(entity) ?? [])]]));
  const writesOutside: string[] = [];
  const table = (entity: unknown): Row[] => tables.get(entity) ?? [];
  const tableOf = (row: Row): Row[] => table(row.constructor);
  const reads = {
    findOne: async (entity: unknown, where: Row): Promise<Row | null> =>
      table(entity).find((row) => matches(row, where)) ?? null,
    findOneOrFail: async (entity: unknown, where: Row): Promise<Row> => {
      const row = table(entity).find((r) => matches(r, where));
      if (!row) throw new Error('not found');
      return row;
    },
    find: async (entity: unknown, where: Row) => table(entity).filter((row) => matches(row, where)),
    count: async (entity: unknown, where: Row) => table(entity).filter((row) => matches(row, where)).length,
  };
  const write = {
    create: (entity: new () => object, data: Row) => Object.assign(new entity(), data) as Row,
    persist(row: Row) {
      const rows = tableOf(row);
      if (!rows.includes(row)) rows.push(row);
      return this;
    },
    remove(target: Row | Row[]) {
      for (const row of Array.isArray(target) ? target : [target]) {
        const rows = tableOf(row);
        const at = rows.indexOf(row);
        if (at >= 0) rows.splice(at, 1);
      }
      return this;
    },
    nativeUpdate: async (entity: unknown, where: Row, data: Row) => {
      const rows = table(entity).filter((row) => matches(row, where));
      rows.forEach((row) => Object.assign(row, data));
      return rows.length;
    },
    flush: async () => undefined,
  };
  const tx = {
    // The workflow lock (#2903).
    execute: async () => [],
    ...reads,
    ...write,
    fork() {
      return this;
    },
    transactional: async <T>(fn: (em: unknown) => Promise<T>): Promise<T> => fn(tx),
  };
  const outside = {
    ...reads,
    create: (entity: new () => object, data: Row) => write.create(entity, data),
    persist(row: Row) {
      writesOutside.push('persist');
      write.persist.call(this, row);
      return this;
    },
    remove(target: Row | Row[]) {
      writesOutside.push('remove');
      write.remove.call(this, target);
      return this;
    },
    // A flush outside the Command writes whatever the services changed on the rows they read.
    flush: async () => {
      writesOutside.push('flush');
    },
  };
  return { tables, table, tx, outside, writesOutside };
}

function defaultGraphRows(): Map<unknown, Row[]> {
  return new Map<unknown, Row[]>([
    [ReturnStatus, DEFAULT_RETURN_STATUSES.map((s) => Object.assign(new ReturnStatus(), { ...s, notifyCustomerOnEntry: false }) as unknown as Row)],
    [
      ReturnStatusTransition,
      computeDefaultTransitions().map((t) => Object.assign(new ReturnStatusTransition(), t) as unknown as Row),
    ],
  ]);
}

function storedCase(extra: Row = {}): Row {
  return Object.assign(new ReturnCase(), {
    id: randomUUID(),
    kind: 'complaint',
    statusCode: 'new',
    orderId: null,
    organizationId: randomUUID(),
    customerAccountId: CUSTOMER,
    salesChannelId: randomUUID(),
    currency: 'PLN',
    freeReturnEligible: true,
    resolutionType: null,
    authorizedAt: null,
    rmaNumber: null,
    ...extra,
  }) as unknown as Row;
}

function harness(extra: Array<[unknown, Row[]]> = []) {
  const stored = defaultGraphRows();
  for (const [entity, rows] of extra) stored.set(entity, rows);
  const ems = memoryEms(stored);
  const entries: RecordAuditInput[] = [];
  const handWritten: RecordAuditInput[] = [];
  const busPort = {
    recordWithin: (_em: unknown, input: RecordAuditInput) => {
      entries.push(structuredClone(input));
      return input as never;
    },
    record: async (input: RecordAuditInput) => {
      handWritten.push(structuredClone(input));
      return {} as never;
    },
  };
  // A writer that still records by hand reaches this port, not the bus's, so
  // its rows are counted in `handWritten` rather than as a Command's entry.
  const handPort = {
    recordWithin: (_em: unknown, input: RecordAuditInput) => {
      handWritten.push(structuredClone(input));
      return input as never;
    },
    record: async (input: RecordAuditInput) => {
      handWritten.push(structuredClone(input));
      return {} as never;
    },
  };
  const events = { run: async <T>(fn: () => Promise<T>) => fn(), emit: vi.fn() };
  const bus = new CommandBus({ em: ems.tx } as never, busPort as never, events as never);
  const run = bus.run.bind(bus);
  const em = () => ems.outside as unknown as EntityManager;

  // Each argument answers both the shape it has now and the shape it had in
  // that position before the Commands, so a service still built the old way
  // fails on what it records rather than on a missing method.
  const both = { ...handPort, run };
  const graph = new ReturnStatusGraphService(em, both as never);
  const transitions = new ReturnTransitionService(em, events as never, graph, both as never, {});
  const reasons = new ReturnReasonService(em, both as never);
  const methods = new ReturnDeliveryMethodService({
    emFactory: em,
    graphService: graph,
    resolveReturnCostSetting: async () => 'unstated',
    ...({ auditLog: handPort, commandBus: { run } } as object),
  } as never);
  const shipments = new ReturnShipmentService({
    emFactory: em,
    transitions,
    ...({ auditLog: handPort, commandBus: { run } } as object),
  } as never);
  const settlement = new ReturnSettlementService({
    emFactory: em,
    events,
    transitions,
    graphService: graph,
    ...({ auditLog: handPort, commandBus: { run } } as object),
  } as never);
  return { graph, transitions, reasons, methods, shipments, settlement, entries, handWritten, events, ...ems };
}

function asAdmin<T>(fn: () => Promise<T>): Promise<T> {
  return withSystemScopeActingFor(ADMIN_USER, 'returns command test', fn);
}

function recorded(h: ReturnType<typeof harness>) {
  return h.entries.map((e) => ({
    action: e.action,
    objectType: e.objectType,
    objectId: e.objectId,
    actorAdminUserId: e.actorAdminUserId ?? null,
    stateBefore: e.stateBefore ?? null,
    stateAfter: e.stateAfter ?? null,
  }));
}

function expectOnlyCommands(h: ReturnType<typeof harness>): void {
  expect(h.handWritten).toEqual([]);
  expect(h.writesOutside).toEqual([]);
}

describe('a return reason write is a Command (#2474)', () => {
  it('create, update and delete each record one entry naming the operator, on the transaction', async () => {
    const h = harness();
    const created = await asAdmin(() => h.reasons.create({ label: { en: 'S-LABEL' }, appliesTo: 'return' }));
    await asAdmin(() => h.reasons.update(created.id, { isActive: false, weight: 7 }));
    await asAdmin(() => h.reasons.remove(created.id));

    expectOnlyCommands(h);
    expect(recorded(h)).toEqual([
      {
        action: 'return_reason.create',
        objectType: 'return_reason',
        objectId: created.id,
        actorAdminUserId: ADMIN_USER,
        stateBefore: null,
        stateAfter: { appliesTo: 'return', isActive: true },
      },
      {
        action: 'return_reason.update',
        objectType: 'return_reason',
        objectId: created.id,
        actorAdminUserId: ADMIN_USER,
        stateBefore: null,
        stateAfter: { appliesTo: 'return', isActive: false, weight: 7 },
      },
      {
        action: 'return_reason.delete',
        objectType: 'return_reason',
        objectId: created.id,
        actorAdminUserId: ADMIN_USER,
        stateBefore: { appliesTo: 'return' },
        stateAfter: null,
      },
    ]);
    expect(h.table(ReturnReason)).toEqual([]);
  });

  it('records nothing for a reason that does not exist', async () => {
    const h = harness();
    await expect(asAdmin(() => h.reasons.update(randomUUID(), { isActive: false }))).rejects.toMatchObject({ statusCode: 404 });
    await expect(asAdmin(() => h.reasons.remove(randomUUID()))).rejects.toMatchObject({ statusCode: 404 });
    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
  });
});

describe('a return delivery method write is a Command (#2474)', () => {
  it('create, update and delete each record one entry naming the operator, on the transaction', async () => {
    const h = harness();
    const deliveryMethodId = randomUUID();
    const created = await asAdmin(() => h.methods.create({ deliveryMethodId, returnCost: 12.5, currency: 'PLN' }));
    await asAdmin(() => h.methods.update(created.id, { isActive: false }));
    await asAdmin(() => h.methods.remove(created.id));

    expectOnlyCommands(h);
    expect(recorded(h)).toEqual([
      {
        action: 'return_delivery_method.create',
        objectType: 'return_delivery_method',
        objectId: created.id,
        actorAdminUserId: ADMIN_USER,
        stateBefore: null,
        stateAfter: { deliveryMethodId, returnCost: '12.50', currency: 'PLN' },
      },
      {
        action: 'return_delivery_method.update',
        objectType: 'return_delivery_method',
        objectId: created.id,
        actorAdminUserId: ADMIN_USER,
        stateBefore: null,
        stateAfter: { returnCost: '12.50', currency: 'PLN', isActive: false },
      },
      {
        action: 'return_delivery_method.delete',
        objectType: 'return_delivery_method',
        objectId: created.id,
        actorAdminUserId: ADMIN_USER,
        stateBefore: { deliveryMethodId },
        stateAfter: null,
      },
    ]);
    expect(h.table(ReturnDeliveryMethod)).toEqual([]);
  });

  it('choosing one for a case records one entry about the case, names only, on the transaction', async () => {
    const method = Object.assign(new ReturnDeliveryMethod(), {
      deliveryMethodId: randomUUID(),
      returnCost: '470470.47',
      currency: 'PLN',
      isActive: true,
    }) as unknown as Row;
    const rc = storedCase({ statusCode: 'authorized' });
    const h = harness([
      [ReturnDeliveryMethod, [method]],
      [ReturnCase, [rc]],
    ]);

    const chosen = await asAdmin(() => h.methods.selectForCase(rc.id as string, CUSTOMER, method.id as string));

    expect(chosen).toEqual({ appliedReturnCost: 470470.47, returnCostBearer: 'shop', currency: 'PLN' });
    expectOnlyCommands(h);
    expect(recorded(h)).toEqual([
      {
        action: 'return_case.select_delivery_method',
        objectType: 'return_case',
        objectId: rc.id,
        actorAdminUserId: ADMIN_USER,
        stateBefore: null,
        stateAfter: { returnDeliveryMethodId: method.id, returnCostBearer: 'shop' },
      },
    ]);
    expect(rc).toMatchObject({ returnDeliveryMethodId: method.id, appliedReturnCost: '470470.47', returnCostBearer: 'shop' });
  });

  it('keeps the bearer a case stated at filing when a method is chosen (#3896)', async () => {
    const method = Object.assign(new ReturnDeliveryMethod(), {
      deliveryMethodId: randomUUID(),
      returnCost: '12.00',
      currency: 'PLN',
      isActive: true,
    }) as unknown as Row;
    // Inside the free window, which alone would make it the shop's: the case told the customer otherwise.
    const rc = storedCase({ statusCode: 'authorized', kind: 'return', consumerWithdrawal: true, statedCostBearer: 'customer' });
    const h = harness([
      [ReturnDeliveryMethod, [method]],
      [ReturnCase, [rc]],
    ]);
    const chosen = await asAdmin(() => h.methods.selectForCase(rc.id as string, CUSTOMER, method.id as string));
    expect(chosen.returnCostBearer).toBe('customer');
    expect(rc).toMatchObject({ returnCostBearer: 'customer', statedCostBearer: 'customer' });
  });

  it('records nothing when the method is not offered', async () => {
    const rc = storedCase({ statusCode: 'authorized' });
    const h = harness([[ReturnCase, [rc]]]);
    await expect(asAdmin(() => h.methods.selectForCase(rc.id as string, CUSTOMER, randomUUID()))).rejects.toMatchObject({
      statusCode: 422,
    });
    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(rc['returnDeliveryMethodId'] ?? null).toBeNull();
  });
});

describe('a status graph write is a Command (#2474)', () => {
  it('create, update, the transition set and delete each record one entry, on the transaction', async () => {
    const h = harness();
    await asAdmin(() => h.graph.createStatus({ code: 'inspected', name: { en: 'Inspected' }, defaultName: 'Inspected' }));
    await asAdmin(() => h.graph.updateStatus('inspected', { weight: 55, notifyCustomerOnEntry: true }));
    await asAdmin(() =>
      h.graph.replaceTransitions([
        { fromStatusCode: 'new', toStatusCode: 'inspected' },
        { fromStatusCode: 'inspected', toStatusCode: 'authorized' },
      ]),
    );
    await asAdmin(() => h.graph.replaceTransitions([{ fromStatusCode: 'new', toStatusCode: 'authorized' }]));
    await asAdmin(() => h.graph.deleteStatus('inspected'));

    expectOnlyCommands(h);
    expect(recorded(h)).toEqual([
      {
        action: 'return_status.create',
        objectType: 'return_status',
        objectId: 'inspected',
        actorAdminUserId: ADMIN_USER,
        stateBefore: null,
        stateAfter: { code: 'inspected', defaultName: 'Inspected', notifyCustomerOnEntry: false },
      },
      {
        action: 'return_status.update',
        objectType: 'return_status',
        objectId: 'inspected',
        actorAdminUserId: ADMIN_USER,
        stateBefore: { notifyCustomerOnEntry: false },
        stateAfter: { defaultName: 'Inspected', weight: 55, color: '#64748b', isTerminal: false, notifyCustomerOnEntry: true },
      },
      {
        action: 'return_status.replace_transitions',
        objectType: 'return_status',
        objectId: 'graph',
        actorAdminUserId: ADMIN_USER,
        stateBefore: null,
        stateAfter: { count: 2 },
      },
      {
        action: 'return_status.replace_transitions',
        objectType: 'return_status',
        objectId: 'graph',
        actorAdminUserId: ADMIN_USER,
        stateBefore: null,
        stateAfter: { count: 1 },
      },
      {
        action: 'return_status.delete',
        objectType: 'return_status',
        objectId: 'inspected',
        actorAdminUserId: ADMIN_USER,
        stateBefore: { code: 'inspected', defaultName: 'Inspected' },
        stateAfter: null,
      },
    ]);
    expect(h.table(ReturnStatus).map((s) => s['code'])).not.toContain('inspected');
    expect(h.table(ReturnStatusTransition).map((t) => [t['fromStatusCode'], t['toStatusCode']])).toEqual([['new', 'authorized']]);
    // The cache is dropped after every write: the graph read next is the stored one.
    expect((await h.graph.loadGraph()).has('inspected')).toBe(false);
  });

  it('records nothing for a refused write', async () => {
    const h = harness();
    await expect(asAdmin(() => h.graph.createStatus({ code: 'new', name: { en: 'New' }, defaultName: 'New' }))).rejects.toMatchObject({
      statusCode: 409,
    });
    await expect(asAdmin(() => h.graph.deleteStatus('new'))).rejects.toMatchObject({ statusCode: 409 });
    await expect(
      asAdmin(() => h.graph.replaceTransitions([{ fromStatusCode: 'closed', toStatusCode: 'new' }])),
    ).rejects.toMatchObject({ statusCode: 422 });
    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
  });
});

describe('a status transition is a Command (#2474)', () => {
  it('records one `return.status_changed` entry naming the operator, on the transaction', async () => {
    const rc = storedCase();
    const h = harness([[ReturnCase, [rc]]]);

    await asAdmin(() => h.transitions.apply(rc.id as string, 'authorized', { kind: 'admin', adminUserId: ADMIN_USER }, { reason: 'S-REASON' }));

    expectOnlyCommands(h);
    expect(recorded(h)).toEqual([
      {
        action: 'return.status_changed',
        objectType: 'return_case',
        objectId: rc.id,
        actorAdminUserId: ADMIN_USER,
        stateBefore: { statusCode: 'new' },
        stateAfter: { statusCode: 'authorized', hasReason: true },
      },
    ]);
    expect(rc).toMatchObject({ statusCode: 'authorized', authorizedByAdminUserId: ADMIN_USER });
    // The after-event is dispatched once the write has committed.
    expect(h.events.emit.mock.calls.map(([name]) => name)).toContain('return.status.from_new_to_authorized.after');
  });

  it('records nothing for a transition the graph refuses', async () => {
    const rc = storedCase();
    const h = harness([[ReturnCase, [rc]]]);
    await expect(
      asAdmin(() => h.transitions.apply(rc.id as string, 'resolved', { kind: 'admin', adminUserId: ADMIN_USER })),
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(rc['statusCode']).toBe('new');
  });

  it('records nothing for a transition to the status the case is already in', async () => {
    const rc = storedCase();
    const h = harness([[ReturnCase, [rc]]]);
    await asAdmin(() => h.transitions.apply(rc.id as string, 'new', { kind: 'admin', adminUserId: ADMIN_USER }));
    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
  });
});

describe('a return shipment write is a Command (#2474)', () => {
  it('create and receive each record one entry, and receiving moves the case as its own Command', async () => {
    const rc = storedCase({ statusCode: 'authorized' });
    const h = harness([[ReturnCase, [rc]]]);

    const shipment = await asAdmin(() => h.shipments.create(rc.id as string, { direction: 'inbound', externalReference: 'S-REF' }));
    await asAdmin(() => h.shipments.receive(rc.id as string, shipment.id, ADMIN_USER));

    expectOnlyCommands(h);
    expect(recorded(h)).toEqual([
      {
        action: 'return_shipment.create',
        objectType: 'return_shipment',
        objectId: shipment.id,
        actorAdminUserId: ADMIN_USER,
        stateBefore: null,
        stateAfter: { returnCaseId: rc.id, direction: 'inbound' },
      },
      {
        action: 'return_shipment.receive',
        objectType: 'return_shipment',
        objectId: shipment.id,
        actorAdminUserId: ADMIN_USER,
        stateBefore: { status: 'pending' },
        stateAfter: { status: 'received' },
      },
      {
        action: 'return.status_changed',
        objectType: 'return_case',
        objectId: rc.id,
        actorAdminUserId: ADMIN_USER,
        stateBefore: { statusCode: 'authorized' },
        stateAfter: { statusCode: 'received', hasReason: false },
      },
    ]);
    expect(h.table(ReturnShipment)).toEqual([expect.objectContaining({ id: shipment.id, status: 'received' })]);
    expect(rc['statusCode']).toBe('received');
    expect(rc['returnProofAt']).toEqual(new Date(shipment.createdAt));
    expect(rc['goodsReceivedAt']).toBeInstanceOf(Date);
  });

  it('records nothing for a shipment of a case it cannot find', async () => {
    const h = harness();
    await expect(asAdmin(() => h.shipments.create(randomUUID(), { direction: 'inbound' }))).rejects.toMatchObject({ statusCode: 404 });
    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
  });
});

describe('a settlement is a Command (#2474)', () => {
  it('records `return.settled` and the case entering `resolved`, both on one transaction', async () => {
    const rc = storedCase({ statusCode: 'received', authorizedAt: new Date() });
    const h = harness([[ReturnCase, [rc]]]);

    await asAdmin(() => h.settlement.settle(rc.id as string, ADMIN_USER, { resolutionType: 'repair', lines: [] }));

    expectOnlyCommands(h);
    expect(recorded(h)).toEqual([
      {
        action: 'return.status_changed',
        objectType: 'return_case',
        objectId: rc.id,
        actorAdminUserId: ADMIN_USER,
        stateBefore: { statusCode: 'received' },
        stateAfter: { statusCode: 'resolved', hasReason: false },
      },
      {
        action: 'return.settled',
        objectType: 'return_case',
        objectId: rc.id,
        actorAdminUserId: ADMIN_USER,
        stateBefore: null,
        stateAfter: {
          resolutionType: 'repair',
          currency: 'PLN',
          offPlatform: true,
          hasNote: false,
          correctiveInvoice: 'not_requested',
        },
      },
    ]);
    expect(rc).toMatchObject({ statusCode: 'resolved', resolutionType: 'repair' });
    expect(h.events.emit.mock.calls.map(([name]) => name)).toContain('return.refund.settled.v1');
  });

  it('announces the settlement with the case\'s order id, null for a case without a platform order (215 T035a)', async () => {
    const rc = storedCase({ statusCode: 'received', authorizedAt: new Date() });
    const h = harness([[ReturnCase, [rc]]]);

    await asAdmin(() => h.settlement.settle(rc.id as string, ADMIN_USER, { resolutionType: 'repair', lines: [] }));

    const settled = h.events.emit.mock.calls.filter(([name]) => name === 'return.refund.settled.v1').map(([, payload]) => payload);
    expect(settled).toHaveLength(1);
    expect(ReturnRefundSettledEventV1Schema.parse(settled[0])).toEqual(settled[0]);
    expect(settled[0]).toMatchObject({ returnCaseId: rc.id, orderId: null, refundId: null, resolutionType: 'repair', amount: 0 });
  });
});
