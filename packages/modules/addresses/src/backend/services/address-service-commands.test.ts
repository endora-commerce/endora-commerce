/**
 * Issue #2474 — an Organization address write is a Command (Constitution XIII).
 *
 * `createAddress`, `updateAddress` and `deleteAddress` run `address.create`,
 * `address.update` and `address.delete` through the **real** `CommandBus` here,
 * with a recording audit port and an in-memory EntityManager. The bus writes the
 * one entry, naming the actor it resolves from the ambient context, in the
 * write's own transaction; the service writes none by hand.
 *
 * The callers are people — a buyer on `/api/v1/organizations/mine/addresses`,
 * an administrator's inline address on an order, an API key's — and one job:
 * `customers`' address book retirement creates addresses in the system scope its
 * worker enters, and its entry names no actor, as it did before.
 *
 * An `Address` is `@OrgScoped`, so the recorded state stays names only
 * (`specs/conventions/audit-state.md`): the kind and the names of the fields that
 * changed, never a value and never the Organization.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { CommandBus } from '@endora-commerce/platform/commands';
import type { RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScope, withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import { Address } from '../entities/address.entity.js';
import { ADDRESS_AUDIT_KEYS } from './address-audit-state.js';
import { AddressService } from './address-service.js';

const ADMIN_USER = randomUUID();
const ORG = randomUUID();
const SENTINELS = [ORG, 'C2474-NAME', 'C2474-STREET', 'C2474-CITY', 'C2474-POSTAL', '+48247424742'];

type Row = Record<string, unknown>;

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, value]) => (row[key] ?? null) === value);
}

function stored(over: Partial<Address> = {}): Address {
  return Object.assign(new Address(), {
    id: randomUUID(),
    organizationId: ORG,
    kind: 'delivery',
    recipientName: 'C2474-NAME',
    street: 'C2474-STREET',
    city: 'C2474-CITY',
    postalCode: 'C2474-POSTAL',
    country: 'PL',
    phone: '+48247424742',
    isDefault: false,
    deletedAt: null,
    ...over,
  });
}

/**
 * Two views of one store: the Command's transactional `em` (what the bus forks)
 * and the service's own `emFactory()`. Every write made through the second is
 * counted, so a write outside the Command's transaction shows.
 */
function memoryEms(rows: Address[]) {
  const table = rows as unknown as Row[];
  const writesOutside: string[] = [];
  const writesOnTx: string[] = [];
  const findOne = async (_entity: unknown, where: Row) => table.find((row) => matches(row, where)) ?? null;
  const find = async (_entity: unknown, where: Row) => table.filter((row) => matches(row, where));
  const nativeUpdate = (log: string[]) => async (_entity: unknown, where: Row, data: Row) => {
    log.push('nativeUpdate');
    const hit = table.filter((row) => matches(row, where));
    for (const row of hit) Object.assign(row, data);
    return hit.length;
  };
  const tx = {
    findOne,
    find,
    nativeUpdate: nativeUpdate(writesOnTx),
    create: (_entity: unknown, data: Row) => Object.assign(new Address(), data),
    persist(row: Row) {
      writesOnTx.push('persist');
      if (!table.includes(row)) table.push(row);
      return this;
    },
    flush: async () => {
      writesOnTx.push('flush');
    },
    fork() {
      return this;
    },
    transactional: async <T>(fn: (em: unknown) => Promise<T>): Promise<T> => fn(tx),
  };
  const outside = {
    findOne,
    find,
    nativeUpdate: nativeUpdate(writesOutside),
    create: (_entity: unknown, data: Row) => {
      writesOutside.push('create');
      return Object.assign(new Address(), data);
    },
    persist(row: Row) {
      writesOutside.push('persist');
      if (!table.includes(row)) table.push(row);
      return this;
    },
    flush: async () => {
      writesOutside.push('flush');
    },
    // Today's hand-written path opens its own transaction on the service's em;
    // what it does there is still a write outside the Command's.
    transactional: async <T>(fn: (em: unknown) => Promise<T>): Promise<T> => fn(outside),
  };
  return { table, tx, outside, writesOutside, writesOnTx };
}

function harness(rows: Address[] = []) {
  const ems = memoryEms(rows);
  const entries: RecordAuditInput[] = [];
  const handWritten: RecordAuditInput[] = [];
  const runs: string[] = [];
  const busAudit = {
    recordWithin: (_em: unknown, input: RecordAuditInput) => {
      entries.push(structuredClone(input));
      return input as never;
    },
    record: async () => {
      throw new Error('the Command Bus records on its own transaction');
    },
  };
  const events = { run: async <T>(fn: () => Promise<T>) => fn(), emit: () => undefined };
  const bus = new CommandBus({ em: ems.tx } as never, busAudit as never, events as never);
  // It answers both shapes, so a write that still records by hand is counted in
  // `handWritten` rather than failing on a missing method.
  const commandBus = {
    run: (command: Parameters<CommandBus['run']>[0]) => {
      runs.push(command.action);
      return bus.run(command);
    },
    recordWithin: (_em: unknown, input: RecordAuditInput) => {
      handWritten.push(structuredClone(input));
      return input as never;
    },
    record: async (input: RecordAuditInput) => {
      handWritten.push(structuredClone(input));
      return {} as never;
    },
  };
  const validator = { validateCountryCode: async () => undefined } as {
    validateCountryCode: (code: string, mode: string) => Promise<void>;
  };
  const service = new AddressService(
    () => ems.outside as unknown as EntityManager,
    validator as never,
    commandBus as never,
  );
  return { service, entries, handWritten, runs, validator, ...ems };
}

function asAdmin<T>(fn: () => Promise<T>): Promise<T> {
  return withSystemScopeActingFor(ADMIN_USER, 'addresses command test', fn);
}

function expectNamesOnly(entries: readonly RecordAuditInput[], extra: readonly string[] = []): void {
  expectNoAuditValues(entries, [...SENTINELS, ...extra]);
  for (const entry of entries) {
    for (const state of [entry.stateBefore, entry.stateAfter]) {
      for (const key of Object.keys(state ?? {})) expect(ADDRESS_AUDIT_KEYS, `${entry.action}: ${key}`).toContain(key);
    }
  }
}

const NEW_ADDRESS = {
  kind: 'billing' as const,
  recipientName: 'C2474-NAME',
  street: 'C2474-STREET',
  city: 'C2474-CITY',
  postalCode: 'C2474-POSTAL',
  country: 'pl',
  phone: '+48247424742',
  isDefault: true,
};

describe('an Organization address write is a Command (#2474)', () => {
  it('a create records one `address.create` entry naming the operator, on the transaction, names only', async () => {
    const previousDefault = stored({ kind: 'billing', isDefault: true });
    const h = harness([previousDefault]);

    const address = await asAdmin(() => h.service.createAddress(ORG, NEW_ADDRESS));

    expect(h.runs).toEqual(['address.create']);
    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'address.create',
      objectType: 'address',
      objectId: address.id,
      actorAdminUserId: ADMIN_USER,
      stateBefore: null,
      stateAfter: {
        kind: 'billing',
        changedFields: ['city', 'country', 'isDefault', 'phone', 'postalCode', 'recipientName', 'street'],
      },
    });
    expectNamesOnly(h.entries);
    expect(h.writesOutside).toEqual([]);
    expect(h.writesOnTx).toContain('nativeUpdate');
    expect(previousDefault.isDefault).toBe(false);
    expect(address).toMatchObject({ organizationId: ORG, country: 'PL', isDefault: true });
    expect(h.table).toContain(address);
  });

  it('an update records one `address.update` entry naming the changed fields, on the transaction', async () => {
    const existing = stored();
    const h = harness([existing]);

    const updated = await asAdmin(() =>
      h.service.updateAddress(ORG, existing.id, { street: 'C2474-STREET-2', phone: '+48247424743', city: 'C2474-CITY' }),
    );

    expect(h.runs).toEqual(['address.update']);
    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'address.update',
      objectType: 'address',
      objectId: existing.id,
      actorAdminUserId: ADMIN_USER,
      stateBefore: null,
      stateAfter: { kind: 'delivery', changedFields: ['phone', 'street'] },
    });
    expectNamesOnly(h.entries, ['C2474-STREET-2', '+48247424743']);
    expect(h.writesOutside).toEqual([]);
    expect(updated).toMatchObject({ street: 'C2474-STREET-2', phone: '+48247424743' });
  });

  it('a delete records one `address.delete` entry with the kind, on the transaction', async () => {
    const existing = stored({ kind: 'billing' });
    const h = harness([existing]);

    await asAdmin(() => h.service.deleteAddress(ORG, existing.id));

    expect(h.runs).toEqual(['address.delete']);
    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'address.delete',
      objectType: 'address',
      objectId: existing.id,
      actorAdminUserId: ADMIN_USER,
      stateBefore: { kind: 'billing' },
      stateAfter: null,
    });
    expectNamesOnly(h.entries);
    expect(h.writesOutside).toEqual([]);
    expect(existing.deletedAt).toBeInstanceOf(Date);
  });

  it('a create in the system scope (the address book retirement job) records its entry with no actor', async () => {
    const h = harness();

    const address = await withSystemScope('addresses command test: the retirement job', () =>
      h.service.createAddress(ORG, { ...NEW_ADDRESS, isDefault: false }),
    );

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'address.create',
      objectId: address.id,
      actorAdminUserId: null,
      actorCustomerAccountId: null,
      impersonatedCustomerAccountId: null,
    });
    expectNamesOnly(h.entries);
  });

  it('an update or a delete of an address the Organization does not hold answers 404 and records nothing', async () => {
    const other = stored({ organizationId: randomUUID() });
    const h = harness([other]);

    await expect(asAdmin(() => h.service.updateAddress(ORG, other.id, { city: 'X' }))).rejects.toMatchObject({ statusCode: 404 });
    await expect(asAdmin(() => h.service.deleteAddress(ORG, randomUUID()))).rejects.toMatchObject({ statusCode: 404 });
    await expect(asAdmin(() => h.service.updateAddress(ORG, 'not-a-uuid', { city: 'X' }))).rejects.toMatchObject({ statusCode: 404 });
    await expect(asAdmin(() => h.service.deleteAddress(ORG, 'not-a-uuid'))).rejects.toMatchObject({ statusCode: 404 });

    expect(other).toMatchObject({ city: 'C2474-CITY', deletedAt: null });
    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
  });

  it('a write with no ambient tenant context is refused and writes nothing', async () => {
    const existing = stored();
    const h = harness([existing]);

    await expect(h.service.createAddress(ORG, NEW_ADDRESS)).rejects.toThrow();
    await expect(h.service.deleteAddress(ORG, existing.id)).rejects.toThrow();

    expect(h.table).toEqual([existing]);
    expect(existing.deletedAt).toBeNull();
    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
  });
});
