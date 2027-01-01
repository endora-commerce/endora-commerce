/**
 * Issue #2474 — a webhook subscription write is a Command (Constitution XIII).
 *
 * `POST`, `PATCH` and `DELETE /api/v1/admin/webhooks` run `webhook.create`,
 * `webhook.update` and `webhook.delete` through the **real** `CommandBus` here,
 * with a recording audit port and an in-memory EntityManager. The bus writes
 * the one entry, naming the operator, in the write's own transaction; the
 * service writes none by hand.
 *
 * A `Webhook` is `@GlobalEntity` — admin-managed platform configuration — so
 * its entry may carry values (`specs/conventions/audit-state.md` §5): the
 * name, the target URL, the status and the bound organization's id, exactly as
 * before. The signing secret is never part of it.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { CommandBus } from '@endora-commerce/platform/commands';
import { parseOutboundAllowList, type OutboundResolver } from '@endora-commerce/platform/http';
import type { RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { Webhook } from '../entities/webhook.entity.js';
import { WebhookService } from './webhook-service.js';
import { createDeliveryProcessor } from './webhook-delivery-worker.js';

const ADMIN_USER = randomUUID();
const ORGANIZATION = randomUUID();
const EVENT = 'order.created.v1';

type Row = Record<string, unknown>;

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, value]) => row[key] === value);
}

/** Resolves from a table: `public.example` is a public address, `inside.example` is not. */
const RESOLVE: OutboundResolver = async (hostname) => {
  const table: Record<string, string> = { 'public.example': '93.184.216.34', 'inside.example': '10.0.0.8' };
  const address = table[hostname];
  if (address === undefined) throw Object.assign(new Error(`ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' });
  return [{ address, family: 4 }];
};

/**
 * Two views of one table: the Command's transactional `em` (what the bus
 * forks) and the service's own `emFactory()`. Every write made through the
 * second is counted, so a write outside the Command's transaction shows.
 */
function memoryEms(stored: Row[]) {
  const rows: Row[] = [...stored];
  const writesOutside: string[] = [];
  // How many Command transactions were opened, and whether one is open now.
  const transactions = { opened: 0, open: false };
  const findOne = async (_entity: unknown, where: Row): Promise<Row | null> =>
    rows.find((row) => matches(row, where)) ?? null;
  const find = async (_entity: unknown, where: Row) => rows.filter((row) => matches(row, where));
  const tx = {
    findOne,
    find,
    create: (entity: new () => object, data: Row) => Object.assign(new entity(), data) as Row,
    persist(row: Row) {
      if (!rows.includes(row)) rows.push(row);
      return this;
    },
    remove(row: Row) {
      const at = rows.indexOf(row);
      if (at >= 0) rows.splice(at, 1);
      return this;
    },
    flush: async () => undefined,
    fork() {
      return this;
    },
    transactional: async <T>(fn: (em: unknown) => Promise<T>): Promise<T> => {
      transactions.opened += 1;
      transactions.open = true;
      try {
        return await fn(tx);
      } finally {
        transactions.open = false;
      }
    },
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
      if (!rows.includes(row)) rows.push(row);
      return this;
    },
    remove(row: Row) {
      writesOutside.push('remove');
      const at = rows.indexOf(row);
      if (at >= 0) rows.splice(at, 1);
      return this;
    },
    flush: async () => {
      writesOutside.push('flush');
    },
  };
  return { rows, tx, outside, writesOutside, transactions };
}

function storedWebhook(name: string, extra: Row = {}): Row {
  return Object.assign(new Webhook(), {
    id: randomUUID(),
    name,
    url: 'https://public.example/in',
    secret: 'f'.repeat(64),
    eventTypes: [EVENT],
    status: 'active',
    organizationId: null,
    ...extra,
  }) as unknown as Row;
}

function harness(stored: Row[] = []) {
  const ems = memoryEms(stored);
  // Every target-URL lookup, and whether a Command transaction was open when it ran.
  const lookups: Array<{ hostname: string; inTransaction: boolean }> = [];
  const resolve: OutboundResolver = async (hostname) => {
    lookups.push({ hostname, inTransaction: ems.transactions.open });
    return RESOLVE(hostname);
  };
  const entries: RecordAuditInput[] = [];
  const handWritten: RecordAuditInput[] = [];
  const busAudit = {
    recordWithin: (_em: unknown, input: RecordAuditInput) => {
      entries.push(structuredClone(input));
      return input as never;
    },
    record: async () => {
      throw new Error('the Command Bus records on its own transaction');
    },
  };
  const events = { run: async <T>(fn: () => Promise<T>) => fn(), emit: vi.fn() };
  const bus = new CommandBus({ em: ems.tx } as never, busAudit as never, events as never);
  // It answers both shapes, so a write that still records by hand is counted in
  // `handWritten` rather than failing on a missing method.
  const commandBus = {
    run: bus.run.bind(bus),
    recordWithin: (_em: unknown, input: RecordAuditInput) => {
      handWritten.push(structuredClone(input));
      return input as never;
    },
    record: async (input: RecordAuditInput) => {
      handWritten.push(structuredClone(input));
      return {} as never;
    },
  };
  const service = new WebhookService(
    () => ems.outside as unknown as EntityManager,
    commandBus as never,
    () => [EVENT],
    { resolve, allowList: parseOutboundAllowList(undefined) },
  );
  return { service, entries, handWritten, lookups, ...ems };
}

function asAdmin<T>(fn: () => Promise<T>): Promise<T> {
  return withSystemScopeActingFor(ADMIN_USER, 'webhooks command test', fn);
}

describe('a webhook subscription write is a Command (#2474)', () => {
  it('a create records one `webhook.create` entry naming the operator, on the transaction, without the secret', async () => {
    const h = harness();

    const webhook = await asAdmin(() =>
      h.service.create({
        name: 'Partner',
        url: 'https://public.example/in',
        eventTypes: [EVENT],
        organizationId: ORGANIZATION,
        createdByAdminUserId: ADMIN_USER,
      }),
    );

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'webhook.create',
      objectType: 'webhook',
      objectId: webhook.id,
      actorAdminUserId: ADMIN_USER,
      stateBefore: null,
      stateAfter: { name: 'Partner', url: 'https://public.example/in', organizationId: ORGANIZATION },
    });
    expect(Object.keys(h.entries[0]!.stateAfter ?? {}).sort()).toEqual(['name', 'organizationId', 'url']);
    expect(webhook.secret).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(h.entries)).not.toContain(webhook.secret);
    expect(h.writesOutside).toEqual([]);
    expect(h.rows.map((r) => r['id'])).toEqual([webhook.id]);
    expect(webhook).toMatchObject({ name: 'Partner', createdByAdminUserId: ADMIN_USER, status: 'active' });
  });

  it('a create refused for an event type nothing delivers writes nothing and records nothing', async () => {
    const h = harness();

    await expect(
      asAdmin(() =>
        h.service.create({ name: 'Partner', url: 'https://public.example/in', eventTypes: ['nothing.v1'] }),
      ),
    ).rejects.toMatchObject({ statusCode: 422 });

    expect(h.rows).toEqual([]);
    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
  });

  it('a change records one `webhook.update` entry naming the operator, on the transaction', async () => {
    const existing = storedWebhook('Old');
    const h = harness([existing]);

    const webhook = await asAdmin(() =>
      h.service.update(existing['id'] as string, { name: 'New', status: 'paused', organizationId: ORGANIZATION }),
    );

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'webhook.update',
      objectType: 'webhook',
      objectId: existing['id'],
      actorAdminUserId: ADMIN_USER,
      stateBefore: null,
      stateAfter: { name: 'New', status: 'paused', organizationId: ORGANIZATION },
    });
    expect(Object.keys(h.entries[0]!.stateAfter ?? {}).sort()).toEqual(['name', 'organizationId', 'status']);
    expect(JSON.stringify(h.entries)).not.toContain(existing['secret'] as string);
    expect(h.writesOutside).toEqual([]);
    expect(webhook).toMatchObject({ name: 'New', status: 'paused', organizationId: ORGANIZATION });
  });

  it('a change to a non-public target is refused, leaves the webhook unchanged and records nothing', async () => {
    const existing = storedWebhook('Old');
    const h = harness([existing]);

    await expect(
      asAdmin(() => h.service.update(existing['id'] as string, { name: 'New', url: 'https://inside.example/in' })),
    ).rejects.toMatchObject({ statusCode: 422, code: 'OUTBOUND_DESTINATION_NOT_ALLOWED' });

    expect(existing).toMatchObject({ name: 'Old', url: 'https://public.example/in' });
    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
  });

  it('a change to a webhook that does not exist answers 404 and records nothing', async () => {
    const h = harness([storedWebhook('Old')]);

    await expect(asAdmin(() => h.service.update(randomUUID(), { name: 'New' }))).rejects.toMatchObject({
      statusCode: 404,
    });
    await expect(asAdmin(() => h.service.update('not-a-uuid', { name: 'New' }))).rejects.toMatchObject({
      statusCode: 404,
    });

    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
  });

  it('a removal records one `webhook.delete` entry naming the operator, on the transaction', async () => {
    const existing = storedWebhook('Gone');
    const h = harness([existing]);

    await asAdmin(() => h.service.remove(existing['id'] as string));

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'webhook.delete',
      objectType: 'webhook',
      objectId: existing['id'],
      actorAdminUserId: ADMIN_USER,
      stateBefore: { name: 'Gone' },
      stateAfter: null,
    });
    expect(h.rows).toEqual([]);
    expect(h.writesOutside).toEqual([]);
  });

  it('removing a webhook that does not exist answers 404, writes nothing and records nothing', async () => {
    const h = harness([storedWebhook('Kept')]);

    await expect(asAdmin(() => h.service.remove(randomUUID()))).rejects.toMatchObject({ statusCode: 404 });
    await expect(asAdmin(() => h.service.remove('not-a-uuid'))).rejects.toMatchObject({ statusCode: 404 });

    expect(h.rows).toHaveLength(1);
    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
  });
  it('a create looks the target URL up before the Command opens its transaction', async () => {
    const h = harness();

    await asAdmin(() => h.service.create({ name: 'Partner', url: 'https://public.example/in', eventTypes: [EVENT] }));

    expect(h.lookups).toEqual([{ hostname: 'public.example', inTransaction: false }]);
    expect(h.transactions.opened).toBe(1);
  });

  it('a change of target URL is looked up before the Command opens its transaction', async () => {
    const existing = storedWebhook('Old', { url: 'https://other.public.example/in' });
    const h = harness([existing]);

    await asAdmin(() => h.service.update(existing['id'] as string, { url: 'https://public.example/in' }));

    expect(h.lookups).toEqual([{ hostname: 'public.example', inTransaction: false }]);
    expect(h.transactions.opened).toBe(1);
    expect(existing['url']).toBe('https://public.example/in');
  });

  it('a change to a non-public target never opens the Command', async () => {
    const existing = storedWebhook('Old');
    const h = harness([existing]);

    await expect(
      asAdmin(() => h.service.update(existing['id'] as string, { url: 'https://inside.example/in' })),
    ).rejects.toMatchObject({ statusCode: 422, code: 'OUTBOUND_DESTINATION_NOT_ALLOWED' });

    expect(h.transactions.opened).toBe(0);
    expect(h.entries).toEqual([]);
  });

  it('a change that sends the stored URL back is not looked up again', async () => {
    const existing = storedWebhook('Old');
    const h = harness([existing]);

    await asAdmin(() =>
      h.service.update(existing['id'] as string, { name: 'New', url: 'https://public.example/in' }),
    );

    expect(h.lookups).toEqual([]);
    expect(existing['name']).toBe('New');
  });

  it('a change to an unknown webhook answers 404 before any lookup, whatever the URL', async () => {
    const h = harness([storedWebhook('Old')]);

    await expect(
      asAdmin(() => h.service.update(randomUUID(), { url: 'https://inside.example/in' })),
    ).rejects.toMatchObject({ statusCode: 404 });

    expect(h.lookups).toEqual([]);
    expect(h.transactions.opened).toBe(0);
  });
});

describe('a webhook entry records the target URL without its query string or fragment (#2564)', () => {
  const WITH_QUERY = 'https://public.example:8443/in/orders?token=S2564-QUERY&mode=x#S2564-FRAGMENT';
  const RECORDED = 'https://public.example:8443/in/orders';

  it('a create whose URL carries a query and a fragment records scheme, host, port and path only', async () => {
    const h = harness();

    const webhook = await asAdmin(() =>
      h.service.create({ name: 'Partner', url: WITH_QUERY, eventTypes: [EVENT] }),
    );

    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({ action: 'webhook.create', stateAfter: { url: RECORDED } });
    expect(JSON.stringify(h.entries)).not.toContain('S2564-QUERY');
    expect(JSON.stringify(h.entries)).not.toContain('S2564-FRAGMENT');
    // The subscription itself keeps the full URL.
    expect(webhook.url).toBe(WITH_QUERY);
    expect(h.rows[0]?.['url']).toBe(WITH_QUERY);
  });

  it('a create whose URL carries only a fragment records it without the fragment', async () => {
    const h = harness();

    await asAdmin(() =>
      h.service.create({ name: 'Partner', url: 'https://public.example/in#S2564-FRAGMENT', eventTypes: [EVENT] }),
    );

    expect(h.entries[0]?.stateAfter).toMatchObject({ url: 'https://public.example/in' });
  });

  it('a create whose URL carries no query string records it unchanged', async () => {
    const h = harness();

    await asAdmin(() =>
      h.service.create({ name: 'Partner', url: 'https://public.example:8443/in/orders', eventTypes: [EVENT] }),
    );

    expect(h.entries[0]?.stateAfter).toMatchObject({ url: 'https://public.example:8443/in/orders' });
  });

  it('a change to a URL with a query string records no part of the query and stores the full URL', async () => {
    const existing = storedWebhook('Old');
    const h = harness([existing]);

    await asAdmin(() => h.service.update(existing['id'] as string, { url: WITH_QUERY }));

    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({ action: 'webhook.update' });
    expect(JSON.stringify(h.entries)).not.toContain('S2564-QUERY');
    expect(JSON.stringify(h.entries)).not.toContain('S2564-FRAGMENT');
    // `webhook.update` names the name, the status and the bound organization; it records no URL.
    expect(Object.keys(h.entries[0]!.stateAfter ?? {}).sort()).toEqual(['name', 'organizationId', 'status']);
    expect(existing['url']).toBe(WITH_QUERY);
  });

  it('delivery still finds and posts to the full URL, query string included', async () => {
    const h = harness();
    await asAdmin(() => h.service.create({ name: 'Partner', url: WITH_QUERY, eventTypes: [EVENT] }));

    const receivers = await h.service.findActiveByEventType(EVENT, null);
    expect(receivers.map((r) => r.url)).toEqual([WITH_QUERY]);

    const posted: string[] = [];
    const fakeFetch: typeof fetch = async (input) => {
      posted.push(String(input));
      return new Response('', { status: 200 });
    };
    const processor = createDeliveryProcessor({ fetchFn: fakeFetch });
    const receiver = receivers[0]!;
    await processor({
      data: { ...receiver, eventId: 'evt_2564', eventType: EVENT, payload: {} },
      attemptsMade: 0,
    } as never);

    expect(posted).toEqual([WITH_QUERY]);
  });
});
