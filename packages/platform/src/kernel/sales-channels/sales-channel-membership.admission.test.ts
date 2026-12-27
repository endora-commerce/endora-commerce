import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES } from '@endora-commerce/contracts';
import type { EventBus } from '../../events/bus.js';
import type { AuditPort } from '../ports/audit.js';
import { ChannelBridgeRegistry } from './channel-bridge-registry.js';
import { ChannelMembershipAdmissionRegistry, type MembershipAdmissionRequest } from './membership-admission.js';
import { SalesChannelMembershipService } from './sales-channel-membership.service.js';

/**
 * Issue #3268 — the admission check inside the kernel's single membership mutator: the owner of an
 * entity type names the entities that cannot join a channel. They are left off and reported, or the
 * call is refused; every write that adds a pair asks, in the transaction that adds it.
 */

const DEFAULT = 'ch-default';
const A = 'ch-a';
const B = 'ch-b';
const DETAILS = { key: 'bolt' };

/** The bridge as rows, with a transaction that restores them when its work throws. */
function database(initial: Record<string, string[]>) {
  let pairs = new Set(Object.entries(initial).flatMap(([entity, channels]) => channels.map((channel) => `${channel}|${entity}`)));
  const has = (channel: string, entity: string): boolean => pairs.has(`${channel}|${entity}`);
  const channelsOf = (entity: string): string[] => [...pairs].filter((p) => p.endsWith(`|${entity}`)).map((p) => p.split('|')[0]!).sort();
  const connection = {
    async execute(sql: string, params: string[]): Promise<unknown> {
      if (sql.startsWith('select "id" from "sales_channels"')) return [{ id: DEFAULT }];
      if (sql.startsWith('select count(*)')) return [{ count: String(channelsOf(params[0]!).length) }];
      if (sql.includes('group by')) return params.map((id) => ({ id, n: channelsOf(id).length })).filter((row) => row.n > 0);
      if (sql.startsWith('select 1 as present')) return has(params[0]!, params[1]!) ? [{ present: 1 }] : [];
      if (sql.startsWith('select "sales_channel_id"')) return channelsOf(params[0]!).map((id) => ({ sales_channel_id: id }));
      if (sql.startsWith('select ')) return params.slice(1).filter((id) => has(params[0]!, id)).map((id) => ({ entity_id: id }));
      if (sql.startsWith('insert into')) {
        const added: string[] = [];
        for (let i = 0; i < params.length; i += 2) {
          if (!has(params[i]!, params[i + 1]!)) added.push(params[i + 1]!);
          pairs.add(`${params[i]!}|${params[i + 1]!}`);
        }
        return added.map((id) => ({ entity_id: id }));
      }
      if (sql.startsWith('delete from')) {
        for (const id of params.slice(1)) pairs.delete(`${params[0]!}|${id}`);
        return [];
      }
      throw new Error(`unexpected statement: ${sql}`);
    },
  };
  const manager = (open: boolean): EntityManager =>
    ({
      getConnection: () => connection,
      getTransactionContext: () => undefined,
      isInTransaction: () => open,
      transactional: async <T>(work: (tx: EntityManager) => Promise<T>): Promise<T> => {
        const kept = new Set(pairs);
        try {
          return await work(manager(true));
        } catch (error) {
          pairs = kept;
          throw error;
        }
      },
    }) as unknown as EntityManager;
  return { em: () => manager(false), channelsOf };
}

function harness(initial: Record<string, string[]> = {}, refused: readonly string[] = ['p1|ch-a']) {
  const db = database(initial);
  const audits: string[] = [];
  const events: string[] = [];
  const asked: Array<MembershipAdmissionRequest & { inTransaction: boolean }> = [];
  const prepared: Array<{ channelIds: readonly string[]; entityIds: readonly string[]; askedBefore: number }> = [];
  const present = new Set(['catalog']);
  const bridges = new ChannelBridgeRegistry();
  bridges.register({ entityType: 'product', table: 'sales_channel_products', entityIdColumn: 'entity_id' });
  bridges.register({ entityType: 'category', table: 'sales_channel_categories', entityIdColumn: 'entity_id' });
  const admission = new ChannelMembershipAdmissionRegistry({ isPresent: (id) => present.has(id) });
  admission.register({
    moduleId: 'catalog',
    entityTypes: ['product'],
    prepare: async (_em, { channelIds, entityIds }) => void prepared.push({ channelIds, entityIds, askedBefore: asked.length }),
    refusals: async (em, request) => {
      asked.push({ ...request, inTransaction: em.isInTransaction() });
      return request.entityIds
        .filter((id) => refused.includes(`${id}|${request.channelId}`))
        .map((entityId) => ({ entityId, code: ERROR_CODES.URL_KEY_TAKEN, message: 'taken', details: DETAILS }));
    },
  });
  admission.seal();
  const note = (entry: { stateAfter: { op: string; channelId: string; entityId: string } }) =>
    void audits.push(`${entry.stateAfter.op} ${entry.stateAfter.channelId} ${entry.stateAfter.entityId}`);
  const audit = { record: async (entry: never) => note(entry), recordWithin: (_em: unknown, entry: never) => note(entry) } as unknown as AuditPort;
  const eventBus = {
    emit: (_name: string, payload: { op: string; channelId: string; entityId: string }) => void events.push(`${payload.op} ${payload.channelId} ${payload.entityId}`),
  } as unknown as EventBus;
  const service = new SalesChannelMembershipService(db.em, eventBus, audit, bridges, undefined, undefined, admission);
  return { service, db, audits, events, asked, prepared, present, admission };
}

const refusal = { entityId: 'p1', code: ERROR_CODES.URL_KEY_TAKEN, message: 'taken', details: DETAILS };
const errorOf = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => error);

describe('membership admission checks (issue #3268)', () => {
  it('leaves a refused entity off by default and reports it: no row, no audit entry, no event', async () => {
    const h = harness({ p1: [DEFAULT] });
    expect(await h.service.addToChannel(A, 'product', 'p1')).toEqual({ changed: false, admissionRefusals: [refusal] });
    expect(h.db.channelsOf('p1')).toEqual([DEFAULT]);
    expect([h.audits, h.events]).toEqual([[], []]);
  });

  it('refuses the call with the code and details of the check on request', async () => {
    const h = harness({ p1: [DEFAULT] });
    expect(await errorOf(h.service.addToChannel(A, 'product', 'p1', { onAdmissionRefused: 'refuse', actorAdminUserId: 'admin' }))).toMatchObject({
      statusCode: 409,
      code: ERROR_CODES.URL_KEY_TAKEN,
      details: DETAILS,
    });
    expect(h.db.channelsOf('p1')).toEqual([DEFAULT]);
    expect(h.asked).toEqual([{ entityType: 'product', channelId: A, entityIds: ['p1'], actorAdminUserId: 'admin', inTransaction: true }]);
  });

  it('adds the others of a batch, asks once and only about those that would join', async () => {
    const h = harness({ p3: [A] });
    expect(await h.service.addManyToChannel(A, 'product', ['p1', 'P2', 'p3'])).toEqual({ changedIds: ['p2'], admissionRefusals: [refusal] });
    expect(h.asked.map((request) => request.entityIds)).toEqual([['p1', 'p2']]);
    expect([h.audits, h.events]).toEqual([['add ch-a p2'], ['add ch-a p2']]);
  });

  it('keeps the outcome of an admitted single entity: added once, audited and announced', async () => {
    const h = harness();
    expect(await h.service.addToChannel(A, 'product', 'p2')).toEqual({ changed: true });
    expect(await h.service.addToChannel(A, 'product', 'p2')).toEqual({ changed: false });
    expect([h.audits, h.events]).toEqual([['add ch-a p2'], ['add ch-a p2']]);
  });

  it('leaves a new entity on no channel when the default channel refuses it', async () => {
    const h = harness({}, [`p1|${DEFAULT}`]);
    expect(await h.service.bindToDefaultIfEmpty('product', 'p1')).toEqual({ changed: false, admissionRefusals: [refusal] });
    expect(await h.service.bindToDefaultIfEmpty('product', 'p2')).toEqual({ changed: true });
  });

  it('prepares the check once, before it is asked, when a transaction adds several channels', async () => {
    const h = harness({ p2: ['ch-z'], src: ['ch-c', 'ch-b'] });
    await h.service.replaceChannelsForEntity('product', 'P2', ['ch-c', 'ch-b']);
    expect(h.prepared).toEqual([{ channelIds: ['ch-b', 'ch-c'], entityIds: ['p2'], askedBefore: 0 }]);
    // One channel needs no order, and without a transaction each channel has one of its own.
    await h.service.addToChannel('ch-d', 'product', 'p2');
    await h.service.copyMemberships('product', 'src', 'p3');
    expect(h.prepared).toHaveLength(1);
    await h.db.em().transactional((em) => h.service.copyMemberships('product', 'src', 'p4', { em }));
    expect(h.prepared.slice(1)).toEqual([{ channelIds: ['ch-b', 'ch-c'], entityIds: ['p4'], askedBefore: expect.any(Number) }]);
    h.present.delete('catalog');
    await h.service.replaceChannelsForEntity('product', 'p5', ['ch-c', 'ch-b']);
    expect(h.prepared).toHaveLength(2);
  });

  it('copies the memberships that are admitted and reports the rest', async () => {
    const h = harness({ source: [A, B] });
    expect(await h.service.copyMemberships('product', 'source', 'p1')).toEqual({ copied: 1, admissionRefusals: [refusal] });
    expect(h.db.channelsOf('p1')).toEqual([B]);
  });

  it('refuses a removal whose fallback the default channel refuses, and removes nothing', async () => {
    for (const remove of ['one', 'many'] as const) {
      const h = harness({ p1: [A], p2: [A] }, [`p1|${DEFAULT}`]);
      const call =
        remove === 'one'
          ? h.service.removeFromChannel(A, 'product', 'p1', { fallbackToDefault: true })
          : h.service.removeManyFromChannel(A, 'product', ['p2', 'p1'], { fallbackToDefault: true });
      expect(await errorOf(call)).toMatchObject({ statusCode: 409, code: ERROR_CODES.URL_KEY_TAKEN });
      expect([h.db.channelsOf('p1'), h.db.channelsOf('p2')]).toEqual([[A], [A]]);
      expect([h.audits, h.events]).toEqual([[], []]);
    }
  });

  it('moves an admitted entity to the default channel as before', async () => {
    const h = harness({ p2: [A] });
    expect(await h.service.removeFromChannel(A, 'product', 'p2', { fallbackToDefault: true })).toEqual({ changed: true, fallbackAppliedToDefault: true });
    expect(h.db.channelsOf('p2')).toEqual([DEFAULT]);
  });

  it('replaces a whole set or nothing', async () => {
    const h = harness({ p1: [DEFAULT] });
    expect(await errorOf(h.service.replaceChannelsForEntity('product', 'p1', [B, A]))).toMatchObject({ code: ERROR_CODES.URL_KEY_TAKEN });
    expect(h.db.channelsOf('p1')).toEqual([DEFAULT]);
    expect((await h.service.replaceChannelsForEntity('product', 'p2', [B, A])).changed).toBe(true);
  });

  it('asks nothing for another type or while the module of the check is off', async () => {
    const h = harness();
    expect(await h.service.addToChannel(B, 'category', 'p1')).toEqual({ changed: true });
    h.present.clear();
    expect(await h.service.addToChannel(A, 'product', 'p1')).toEqual({ changed: true });
    expect(h.asked).toEqual([]);
  });

  it('takes one check per module, during boot only', () => {
    const registry = new ChannelMembershipAdmissionRegistry();
    const check = { moduleId: 'catalog', entityTypes: ['product'] as const, refusals: async () => [] };
    registry.register(check);
    expect(() => registry.register(check)).toThrow(/already registered/);
    registry.seal();
    expect(() => registry.register({ ...check, moduleId: 'other' })).toThrow(/sealed/);
  });
});
