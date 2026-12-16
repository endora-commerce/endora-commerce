/**
 * Issue #2474 — an API key write is a Command (Constitution XIII).
 *
 * `POST /api/v1/admin/api-keys` and `DELETE /api/v1/admin/api-keys/:id` run
 * `api_key.create` and `api_key.revoke` through the **real** `CommandBus` here,
 * with a recording audit port and an in-memory EntityManager. The bus writes the
 * one entry, naming the operator, in the write's own transaction; the service
 * writes none by hand.
 *
 * An `ApiKey` is `@GlobalEntity` — platform configuration — so its entry may
 * carry values (`specs/conventions/audit-state.md` §5): the name, the scopes,
 * the binding's ids and the expiry, exactly as before. The bearer token, its
 * hash and its last four characters are never part of it.
 *
 * Authentication stays off the Command Bus: it runs on every request that
 * presents a key, and the only write it makes is the last-used stamp.
 */
import { createHash, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { CommandBus } from '@endora-commerce/platform/commands';
import type { RecordAuditInput } from '@endora-commerce/platform/kernel';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { ApiKey } from '../entities/api-key.entity.js';
import { ApiKeyService, type ApiKeyBindingPorts } from './api-key-service.js';

const ADMIN_USER = randomUUID();
const ORGANIZATION = randomUUID();
const CHANNEL = randomUUID();
const ACCOUNT = randomUUID();

type Row = Record<string, unknown>;

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, value]) => row[key] === value);
}

/**
 * Two views of one store: the Command's transactional `em` (what the bus forks)
 * and the service's own `emFactory()`. Every write made through the second is
 * counted, so a write outside the Command's transaction shows.
 */
function memoryEms(stored: { keys?: Row[]; channels?: Row[] }) {
  const keys: Row[] = [...(stored.keys ?? [])];
  const channels: Row[] = [...(stored.channels ?? [])];
  const tableOf = (entity: unknown): Row[] => (entity === SalesChannel ? channels : keys);
  const writesOutside: string[] = [];
  const findOne = async (entity: unknown, where: Row): Promise<Row | null> =>
    tableOf(entity).find((row) => matches(row, where)) ?? null;
  const find = async (entity: unknown, where: Row) => tableOf(entity).filter((row) => matches(row, where));
  const tx = {
    findOne,
    find,
    create: (entity: new () => object, data: Row) => Object.assign(new entity(), data) as Row,
    persist(row: Row) {
      if (!keys.includes(row)) keys.push(row);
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
    find,
    create: (entity: new () => object, data: Row) => {
      writesOutside.push('create');
      return Object.assign(new entity(), data) as Row;
    },
    persist(row: Row) {
      writesOutside.push('persist');
      if (!keys.includes(row)) keys.push(row);
      return this;
    },
    flush: async () => {
      writesOutside.push('flush');
    },
  };
  return { keys, tx, outside, writesOutside };
}

function storedKey(name: string, extra: Row = {}): Row {
  return Object.assign(new ApiKey(), {
    id: randomUUID(),
    name,
    keyHash: 'e'.repeat(64),
    lastFour: 'eeee',
    scopes: ['catalog:read'],
    status: 'active',
    revokedAt: null,
    ...extra,
  }) as unknown as Row;
}

const BINDING_PORTS = {
  organizations: {
    findById: async (id: string) => (id === ORGANIZATION ? { id, deletedAt: null } : null),
  },
  customerAccounts: {
    findById: async (id: string) =>
      id === ACCOUNT
        ? { id, organizationId: ORGANIZATION, blockedAt: null, deletedAt: null, anonymizedAt: null }
        : null,
  },
} as unknown as ApiKeyBindingPorts;

function harness(stored: { keys?: Row[]; channels?: Row[] } = {}) {
  const ems = memoryEms(stored);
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
  const service = new ApiKeyService(
    () => ems.outside as unknown as EntityManager,
    BINDING_PORTS,
    commandBus as never,
    // Spec 202 — an unrestricted issuer: the Command is what this file measures.
    { isRestricted: async () => false },
    { warn: () => undefined },
  );
  return { service, entries, handWritten, runs, ...ems };
}

function asAdmin<T>(fn: () => Promise<T>): Promise<T> {
  return withSystemScopeActingFor(ADMIN_USER, 'api keys command test', fn);
}

function keyMaterial(token: string, row: Row): string[] {
  return [token, createHash('sha256').update(token, 'utf8').digest('hex'), row['keyHash'] as string];
}

describe('an API key write is a Command (#2474)', () => {
  it('an unbound create records one `api_key.create` entry naming the operator, on the transaction, without key material', async () => {
    const h = harness();

    const { apiKey, bearerToken } = await asAdmin(() =>
      h.service.create({
        name: 'PIM sync',
        scopes: ['catalog:read'],
        createdByAdminUserId: ADMIN_USER,
        grantorPermissions: async () => ['*'],
      }),
    );

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'api_key.create',
      objectType: 'api_key',
      objectId: apiKey.id,
      actorAdminUserId: ADMIN_USER,
      stateBefore: null,
    });
    expect(h.entries[0]!.stateAfter).toEqual({
      name: 'PIM sync',
      scopes: ['catalog:read'],
      binding: null,
      expiresAt: null,
    });
    expect(bearerToken).toMatch(/^sk_live_[A-Za-z0-9_-]{43}$/);
    for (const secret of keyMaterial(bearerToken, apiKey as unknown as Row)) {
      expect(JSON.stringify(h.entries)).not.toContain(secret);
    }
    expect(JSON.stringify(h.entries)).not.toContain(bearerToken.slice(8, 20));
    expect(h.writesOutside).toEqual([]);
    expect(h.keys.map((r) => r['id'])).toEqual([apiKey.id]);
    expect(apiKey).toMatchObject({
      name: 'PIM sync',
      createdByAdminUserId: ADMIN_USER,
      lastFour: bearerToken.slice(-4),
      keyHash: createHash('sha256').update(bearerToken, 'utf8').digest('hex'),
    });
  });

  it('a bound create with an expiry records the binding ids and the expiry, as before', async () => {
    const h = harness({ channels: [{ id: CHANNEL }] });
    const expiresAt = new Date(Date.now() + 86_400_000);

    const { apiKey, bearerToken } = await asAdmin(() =>
      h.service.create({
        name: 'Distributor A',
        scopes: ['orders:read'],
        binding: { organizationId: ORGANIZATION, salesChannelId: CHANNEL, customerAccountId: ACCOUNT },
        expiresAt,
        createdByAdminUserId: ADMIN_USER,
        grantorPermissions: async () => ['*'],
      }),
    );

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'api_key.create',
      objectId: apiKey.id,
      actorAdminUserId: ADMIN_USER,
      stateBefore: null,
    });
    expect(h.entries[0]!.stateAfter).toEqual({
      name: 'Distributor A',
      scopes: ['orders:read'],
      binding: { organizationId: ORGANIZATION, salesChannelId: CHANNEL, customerAccountId: ACCOUNT },
      expiresAt: expiresAt.toISOString(),
    });
    for (const secret of keyMaterial(bearerToken, apiKey as unknown as Row)) {
      expect(JSON.stringify(h.entries)).not.toContain(secret);
    }
    expect(h.writesOutside).toEqual([]);
  });

  it('a create refused for a scope the operator does not hold writes nothing and records nothing', async () => {
    const h = harness();

    await expect(
      asAdmin(() =>
        h.service.create({ name: 'PIM', scopes: ['catalog:write'], createdByAdminUserId: ADMIN_USER, grantorPermissions: async () => ['catalog:read'] }),
      ),
    ).rejects.toMatchObject({ statusCode: 403, code: 'API_KEY_SCOPE_NOT_HELD' });

    expect(h.keys).toEqual([]);
    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
  });

  it('a create refused by the binding rules writes nothing and records nothing', async () => {
    const h = harness();

    await expect(
      asAdmin(() =>
        h.service.create({
          name: 'Expired',
          scopes: ['catalog:read'],
          expiresAt: new Date(Date.now() - 1_000),
          createdByAdminUserId: ADMIN_USER,
          grantorPermissions: async () => ['*'],
        }),
      ),
    ).rejects.toMatchObject({ statusCode: 422, code: 'VALIDATION_FAILED' });

    expect(h.keys).toEqual([]);
    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
  });

  it('a revoke records one `api_key.revoke` entry naming the operator, on the transaction', async () => {
    const existing = storedKey('ERP nightly');
    const h = harness({ keys: [existing] });

    await asAdmin(() => h.service.revoke(existing['id'] as string));

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'api_key.revoke',
      objectType: 'api_key',
      objectId: existing['id'],
      actorAdminUserId: ADMIN_USER,
      stateBefore: { name: 'ERP nightly' },
      stateAfter: null,
    });
    expect(JSON.stringify(h.entries)).not.toContain(existing['keyHash'] as string);
    expect(existing['status']).toBe('revoked');
    expect(existing['revokedAt']).toBeInstanceOf(Date);
    expect(h.writesOutside).toEqual([]);
  });

  it('revoking a key that does not exist answers 404, writes nothing and records nothing', async () => {
    const h = harness({ keys: [storedKey('Kept')] });

    await expect(asAdmin(() => h.service.revoke(randomUUID()))).rejects.toMatchObject({ statusCode: 404 });
    await expect(asAdmin(() => h.service.revoke('not-a-uuid'))).rejects.toMatchObject({ statusCode: 404 });

    expect(h.keys[0]).toMatchObject({ status: 'active', revokedAt: null });
    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
  });

  it('authentication runs no Command and records nothing', async () => {
    const token = 'sk_live_authentication-stays-off-the-bus';
    const existing = storedKey('Reader', {
      keyHash: createHash('sha256').update(token, 'utf8').digest('hex'),
      lastUsedAt: null,
    });
    const h = harness({ keys: [existing] });

    await expect(h.service.authenticate(token)).resolves.toMatchObject({ apiKeyId: existing['id'] });

    expect(existing['lastUsedAt']).toBeInstanceOf(Date);
    expect(h.runs).toEqual([]);
    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
  });
});
