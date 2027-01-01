import type { EntityManager } from '@mikro-orm/postgresql';
import type { Command, CommandContext } from '@endora-commerce/platform/commands';
import { parseOutboundAllowList, type OutboundResolver } from '@endora-commerce/platform/http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDeliveryProcessor, type DeliveryRecordInput } from './webhook-delivery-worker.js';
import type { WebhookJobData } from './webhook-queue.js';
import { WebhookService } from './webhook-service.js';

/**
 * A webhook's target URL must be a public address: refused when it is saved,
 * and refused again — before anything is sent — when a delivery is attempted,
 * because a name can resolve elsewhere later. A refused delivery is recorded
 * with a neutral reason and is not retried.
 */

function table(entries: Record<string, string[]>): OutboundResolver {
  return async (hostname) => {
    const addresses = entries[hostname];
    if (!addresses) throw Object.assign(new Error(`ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' });
    return addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
  };
}

const NOTHING_ALLOWED = parseOutboundAllowList(undefined);
const INSIDE = table({ 'hooks.partner.example': ['10.0.0.8'] });
const OUTSIDE = table({ 'hooks.partner.example': ['93.184.216.34'] });

interface StoredWebhook {
  id: string;
  name: string;
  url: string;
  eventTypes: string[];
  status: 'active' | 'paused';
  organizationId: string | null;
}

function harness(resolve: OutboundResolver, stored: StoredWebhook[] = []) {
  const persisted: unknown[] = [];
  const em = {
    create: (_entity: unknown, data: Record<string, unknown>) => ({ id: 'aaaaaaaa-bbbb-4ccc-8ddd-000000000001', ...data }),
    persist: (row: unknown) => persisted.push(row),
    flush: async () => undefined,
    findOne: async (_entity: unknown, where: { id: string }) => stored.find((row) => row.id === where.id) ?? null,
  };
  // The writes are Commands (issue #2474); this bus runs each on the same
  // in-memory EntityManager, which is all a destination refusal needs.
  const commandBus = {
    run: async <T>(command: Command<T>): Promise<T> =>
      (await command.run({ em: em as unknown as EntityManager } as CommandContext)).result,
  };
  const service = new WebhookService(() => em as unknown as EntityManager, commandBus, undefined, {
    resolve,
    allowList: NOTHING_ALLOWED,
  });
  return { service, persisted };
}

async function refusalOf(promise: Promise<unknown>): Promise<{ statusCode?: number; code?: string; details?: unknown }> {
  return promise.then(
    () => {
      throw new Error('expected a refusal');
    },
    (error: unknown) => error as { statusCode?: number; code?: string; details?: unknown },
  );
}

describe('saving a webhook', () => {
  const input = { name: 'Partner', url: 'https://hooks.partner.example/in', eventTypes: ['order.created.v1'] };

  it('refuses a target URL that resolves to a non-public address, and stores nothing', async () => {
    const { service, persisted } = harness(INSIDE);
    const error = await refusalOf(service.create(input));
    expect(error.statusCode).toBe(422);
    expect(error.code).toBe('OUTBOUND_DESTINATION_NOT_ALLOWED');
    expect(error.details).toMatchObject({ field: 'url', reason: 'address' });
    expect(persisted).toHaveLength(0);
  });

  it('refuses the cloud metadata endpoint by literal', async () => {
    const { service } = harness(table({}));
    const error = await refusalOf(service.create({ ...input, url: 'http://169.254.169.254/latest/meta-data/' }));
    expect(error.code).toBe('OUTBOUND_DESTINATION_NOT_ALLOWED');
  });

  it('accepts a target URL that resolves to public addresses', async () => {
    const { service, persisted } = harness(OUTSIDE);
    await expect(service.create(input)).resolves.toMatchObject({ url: input.url });
    expect(persisted).toHaveLength(1);
  });

  it('refuses moving a webhook to a non-public target, and keeps an unchanged one editable', async () => {
    const id = 'aaaaaaaa-bbbb-4ccc-8ddd-000000000002';
    const row: StoredWebhook = {
      id,
      name: 'Old',
      url: 'https://legacy.partner.example/in',
      eventTypes: ['order.created.v1'],
      status: 'active',
      organizationId: null,
    };
    const { service } = harness(table({ 'hooks.partner.example': ['10.0.0.8'], 'legacy.partner.example': ['10.0.0.9'] }), [row]);
    const error = await refusalOf(service.update(id, { url: 'https://hooks.partner.example/in' }));
    expect(error.code).toBe('OUTBOUND_DESTINATION_NOT_ALLOWED');
    expect(row.url).toBe('https://legacy.partner.example/in');
    // A rename that sends the stored URL back unchanged is not judged again.
    await expect(service.update(id, { name: 'Renamed', url: row.url })).resolves.toMatchObject({ name: 'Renamed' });
  });
});

describe('delivering a webhook', () => {
  afterEach(() => vi.unstubAllGlobals());

  const job = (url: string): { data: WebhookJobData; attemptsMade: number; opts: { attempts: number } } => ({
    data: {
      webhookId: 'wh',
      eventId: 'evt',
      eventType: 'order.created.v1',
      payload: { a: 1 },
      url,
      secret: 's',
    },
    attemptsMade: 0,
    opts: { attempts: 8 },
  });

  it('refuses a target resolving to a non-public address before sending, records a neutral reason and stops retrying', async () => {
    const fetchSpy = vi.fn(async () => new Response('', { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
    const records: DeliveryRecordInput[] = [];
    const processor = createDeliveryProcessor({
      destination: { resolve: INSIDE, allowList: NOTHING_ALLOWED },
      recordDelivery: async (input) => {
        records.push(input);
      },
    });
    const error = await processor(job('https://hooks.partner.example/in') as never).then(
      () => undefined,
      (caught: unknown) => caught as Error,
    );
    expect(error?.name).toBe('UnrecoverableError');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ status: 'dead_lettered', lastError: 'destination not allowed' });
    expect(records[0]?.lastError).not.toContain('10.0.0.8');
  });
});
