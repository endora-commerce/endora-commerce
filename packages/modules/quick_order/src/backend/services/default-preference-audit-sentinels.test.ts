/**
 * The audit-state rule for default ordering preferences (`specs/conventions/audit-state.md`
 * §5, D-288, issue #470). A `QuickOrderDefaultPreference` row is `@GlobalEntity`, but each
 * one is **about** a tenant-scoped record — an Organization or a customer account, named by
 * `scopeId` — so its writes follow the rule: the entry carries the scope (a code), the ids
 * of the chosen methods and addresses (opaque references) and the names of the fields that
 * changed, never the Organization or the account it belongs to (the tenant anchor). It is
 * recorded against the preference row by id.
 *
 * Issue #2474 — the write is the `quick_order.default_preference.update` Command, so it runs
 * through the **real** `CommandBus` here, with a recording audit port and an in-memory
 * EntityManager. The bus writes the one entry; the service writes none by hand.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { CommandBus } from '@endora-commerce/platform/commands';
import type { RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import { QuickOrderDefaultPreference } from '../entities/quick-order-default-preference.entity.js';
import { QUICK_ORDER_AUDIT_KEYS } from './default-preference-audit-state.js';
import { DefaultPreferenceService, type DefaultPreferenceCollaborators } from './default-preference-service.js';

const ORG = randomUUID();
const CUSTOMER = randomUUID();
const ADDRESS = randomUUID();
const PAYMENT = randomUUID();
const ADMIN_USER = randomUUID();

type Row = Record<string, unknown>;

/**
 * Two views of one table: the Command's transactional `em` (what the bus forks) and the
 * service's own `emFactory()` (reads only). Every write made through the second is counted,
 * so a write outside the Command's transaction shows.
 */
function memoryEms(stored: Row | null) {
  const rows: Row[] = stored ? [stored] : [];
  const writesOutside: string[] = [];
  const findOne = async (_entity: unknown, where: Row): Promise<Row | null> =>
    rows.find((row) => Object.entries(where).every(([key, value]) => row[key] === value)) ?? null;
  const tx = {
    findOne,
    create: (entity: new () => object, data: Row) => Object.assign(new entity(), data) as Row,
    persist(row: Row) {
      if (!rows.includes(row)) rows.push(row);
      return this;
    },
    flush: async () => undefined,
    fork() {
      return this;
    },
    transactional: async <T>(fn: (em: unknown) => Promise<T>): Promise<T> => fn(tx),
  };
  const outside = {
    findOne,
    create: (entity: new () => object, data: Row) => {
      writesOutside.push('create');
      return Object.assign(new entity(), data) as Row;
    },
    persist(row: Row) {
      writesOutside.push('persist');
      if (!rows.includes(row)) rows.push(row);
      return { flush: async () => undefined };
    },
    flush: async () => {
      writesOutside.push('flush');
    },
  };
  return { rows, tx, outside, writesOutside };
}

function harness(stored: Row | null) {
  const ems = memoryEms(stored);
  const entries: RecordAuditInput[] = [];
  const handWritten: RecordAuditInput[] = [];
  const auditPort = {
    recordWithin: (_em: unknown, input: RecordAuditInput) => {
      entries.push(structuredClone(input));
      return input as never;
    },
    record: async (input: RecordAuditInput) => {
      handWritten.push(structuredClone(input));
      return {} as never;
    },
  };
  const events = { run: async <T>(fn: () => Promise<T>) => fn(), emit: vi.fn() };
  const bus = new CommandBus({ em: ems.tx } as never, auditPort as never, events as never);
  // The service's second collaborator. It answers both shapes, so a write that still
  // records by hand is counted in `handWritten` rather than failing on a missing method.
  const commandBus = { run: bus.run.bind(bus), record: auditPort.record };
  const ports = {
    customerAccounts: { findById: async () => ({ id: CUSTOMER, organizationId: ORG }) },
    addresses: { findById: async () => ({ id: ADDRESS, organizationId: ORG, deletedAt: null }) },
  } as unknown as DefaultPreferenceCollaborators;
  const service = new DefaultPreferenceService(
    () => ems.outside as unknown as EntityManager,
    commandBus as never,
    ports,
  );
  return { service, entries, handWritten, ...ems };
}

function asAdmin<T>(fn: () => Promise<T>): Promise<T> {
  return withSystemScopeActingFor(ADMIN_USER, 'quick_order default preference test', fn);
}

function expectKeysAllowlisted(entries: readonly RecordAuditInput[]): void {
  for (const entry of entries) {
    for (const state of [entry.stateBefore, entry.stateAfter]) {
      for (const key of Object.keys(state ?? {})) expect(QUICK_ORDER_AUDIT_KEYS, `${entry.action}: ${key}`).toContain(key);
    }
  }
}

const PLATFORM_ADMIN = { kind: 'platform_admin' } as const;

describe('default ordering preference audit state names no tenant (#470)', () => {
  it('an Organization-scoped first write names the fields it set, never the Organization', async () => {
    const h = harness(null);

    await asAdmin(() =>
      h.service.upsert(PLATFORM_ADMIN, { scope: 'organization', scopeId: ORG, defaultBillingAddressId: ADDRESS }, {}),
    );

    expectNoAuditValues(h.entries, [ORG]);
    expectKeysAllowlisted(h.entries);
    expect(h.entries.map((e) => e.action)).toEqual(['quick_order.default_preference.update']);
    expect(h.entries[0]?.stateBefore).toBeNull();
    expect(h.entries[0]?.stateAfter).toEqual({
      scope: 'organization',
      defaultPaymentMethodId: null,
      defaultDeliveryMethodId: null,
      defaultBillingAddressId: ADDRESS,
      defaultShippingAddressId: null,
      changedFields: ['defaultBillingAddressId'],
    });
  });

  it('a customer-scoped change names what changed, never the customer account', async () => {
    const h = harness({
      id: randomUUID(),
      scope: 'customer',
      scopeId: CUSTOMER,
      defaultPaymentMethodId: null,
      defaultDeliveryMethodId: null,
      defaultBillingAddressId: ADDRESS,
      defaultShippingAddressId: null,
    });

    await asAdmin(() =>
      h.service.upsert(
        PLATFORM_ADMIN,
        { scope: 'customer', scopeId: CUSTOMER, defaultPaymentMethodId: PAYMENT, defaultBillingAddressId: ADDRESS },
        {},
      ),
    );

    expectNoAuditValues(h.entries, [CUSTOMER, ORG]);
    expectKeysAllowlisted(h.entries);
    expect(h.entries[0]?.stateBefore).toMatchObject({ scope: 'customer', defaultPaymentMethodId: null });
    expect(h.entries[0]?.stateAfter).toMatchObject({
      scope: 'customer',
      defaultPaymentMethodId: PAYMENT,
      changedFields: ['defaultPaymentMethodId'],
    });
  });
});

describe('a default preference write is the quick_order.default_preference.update Command (#2474)', () => {
  it('a first write records exactly one entry, through the bus, naming the operator and the new row', async () => {
    const h = harness(null);

    await asAdmin(() =>
      h.service.upsert(PLATFORM_ADMIN, { scope: 'organization', scopeId: ORG, defaultPaymentMethodId: PAYMENT }, {}),
    );

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.rows).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'quick_order.default_preference.update',
      objectType: 'QuickOrderDefaultPreference',
      objectId: h.rows[0]!.id,
      actorAdminUserId: ADMIN_USER,
      impersonatedCustomerAccountId: null,
      stateBefore: null,
    });
  });

  it('an update records exactly one entry against the existing row', async () => {
    const id = randomUUID();
    const h = harness({
      id,
      scope: 'organization',
      scopeId: ORG,
      defaultPaymentMethodId: null,
      defaultDeliveryMethodId: null,
      defaultBillingAddressId: null,
      defaultShippingAddressId: null,
    });

    const result = await asAdmin(() =>
      h.service.upsert(PLATFORM_ADMIN, { scope: 'organization', scopeId: ORG, defaultPaymentMethodId: PAYMENT }, {}),
    );

    expect(result.defaultPaymentMethodId).toBe(PAYMENT);
    expect(h.handWritten).toEqual([]);
    expect(h.entries.map((entry) => [entry.action, entry.objectId])).toEqual([
      ['quick_order.default_preference.update', id],
    ]);
    expect(h.entries[0]?.stateAfter).toMatchObject({ changedFields: ['defaultPaymentMethodId'] });
  });

  it('writes the row on the Command\'s transactional EntityManager, never on its own', async () => {
    const h = harness(null);

    await asAdmin(() =>
      h.service.upsert(PLATFORM_ADMIN, { scope: 'organization', scopeId: ORG, defaultPaymentMethodId: PAYMENT }, {}),
    );

    expect(h.writesOutside).toEqual([]);
    expect(h.rows[0]).toBeInstanceOf(QuickOrderDefaultPreference);
    expect(h.rows[0]).toMatchObject({ scope: 'organization', scopeId: ORG, defaultPaymentMethodId: PAYMENT });
  });

  it('a refused write runs no Command and records nothing', async () => {
    const h = harness(null);
    const otherCustomer = randomUUID();

    await expect(
      asAdmin(() =>
        h.service.upsert(
          { kind: 'customer', customerAccountId: CUSTOMER },
          { scope: 'customer', scopeId: otherCustomer, defaultPaymentMethodId: PAYMENT },
          {},
        ),
      ),
    ).rejects.toMatchObject({ statusCode: 403 });

    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.rows).toEqual([]);
  });
});
