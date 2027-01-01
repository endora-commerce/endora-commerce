import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES } from '@endora-commerce/contracts';
import type { EventBus } from '../../events/bus.js';
import type { AuditPort } from '../ports/audit.js';
import { ChannelBridgeRegistry } from './channel-bridge-registry.js';
import { ChannelMembershipGovernorRegistry, type GovernorWriteToken } from './membership-governors.js';
import { SalesChannelMembershipService, type MembershipMutationOptions } from './sales-channel-membership.service.js';

/**
 * Spec 202 R-11 — `addManyToChannel` / `removeManyFromChannel`: the set-based form of
 * `addToChannel` / `removeFromChannel` that a rule attach uses. Per entity the outcome is the
 * single call's — the same bridge rows, the same audit row (with the token's `source`), the same
 * event, in the order given — so every case runs both forms on the same starting rows and compares
 * them. The one deliberate difference: a FR-008 refusal is decided before anything is deleted, so a
 * refused batch writes nothing.
 */

const DEFAULT = 'ch-default';
const A = 'ch-a';
const B = 'ch-b';
const G = 'ch-governed';

type Rows = Map<string, Set<string>>;

/** A bridge in memory answering both the single-entity and the set-based statements. */
function fakeEm(rows: Rows, statements: string[], inTransaction = false): EntityManager {
  const setOf = (entityId: string): Set<string> => {
    let set = rows.get(entityId);
    if (!set) {
      set = new Set();
      rows.set(entityId, set);
    }
    return set;
  };
  const pairs = (params: string[]): Array<[string, string]> => {
    const out: Array<[string, string]> = [];
    for (let i = 0; i < params.length; i += 2) out.push([params[i]!, params[i + 1]!]);
    return out;
  };
  const connection = {
    async execute(sql: string, params: string[]): Promise<unknown> {
      statements.push(sql);
      if (sql.startsWith('select "id" from "sales_channels"')) return [{ id: DEFAULT }];
      // Set-based statements.
      if (sql.includes(' group by ')) {
        return params.filter((id) => setOf(id).size > 0).map((id) => ({ id, n: setOf(id).size }));
      }
      if (sql.startsWith('select "product_id" from') && sql.includes(' in (')) {
        const [channelId, ...ids] = params;
        return ids.filter((id) => setOf(id).has(channelId!)).map((id) => ({ product_id: id }));
      }
      if (sql.startsWith('delete from') && sql.includes(' in (')) {
        const [channelId, ...ids] = params;
        for (const id of ids) setOf(id).delete(channelId!);
        return [];
      }
      if (sql.startsWith('insert into') && sql.includes('), (')) {
        const added: Array<{ product_id: string }> = [];
        for (const [channelId, entityId] of pairs(params)) {
          if (!setOf(entityId).has(channelId)) added.push({ product_id: entityId });
          setOf(entityId).add(channelId);
        }
        return added;
      }
      // Single-entity statements.
      if (sql.startsWith('select count(*)')) return [{ count: String(setOf(params[0]!).size) }];
      if (sql.startsWith('select 1 as present')) return setOf(params[1]!).has(params[0]!) ? [{ present: 1 }] : [];
      if (sql.startsWith('insert into')) {
        const added: Array<{ product_id: string }> = [];
        for (const [channelId, entityId] of pairs(params)) {
          if (!setOf(entityId).has(channelId)) added.push({ product_id: entityId });
          setOf(entityId).add(channelId);
        }
        return added;
      }
      if (sql.startsWith('delete from') && sql.includes('"sales_channel_id" = ?')) {
        setOf(params[1]!).delete(params[0]!);
        return [];
      }
      throw new Error(`unexpected statement: ${sql}`);
    },
  };
  return {
    getConnection: () => connection,
    getTransactionContext: () => undefined,
    isInTransaction: () => inTransaction,
    // A transaction over the in-memory bridge: a throw restores the rows it started from.
    async transactional<T>(work: (tx: EntityManager) => Promise<T>): Promise<T> {
      const before = new Map([...rows.entries()].map(([k, v]) => [k, new Set(v)]));
      statements.push('begin');
      try {
        const result = await work(fakeEm(rows, statements, true));
        statements.push('commit');
        return result;
      } catch (error) {
        rows.clear();
        for (const [k, v] of before) rows.set(k, v);
        statements.push('rollback');
        throw error;
      }
    },
  } as unknown as EntityManager;
}

interface Harness {
  service: SalesChannelMembershipService;
  rows: Rows;
  audits: Array<Record<string, unknown>>;
  events: string[];
  statements: string[];
  token: GovernorWriteToken;
}

function harness(
  initial: Record<string, string[]>,
  governed: readonly string[] = [G],
  /** Make the n-th audit entry (1-based) throw, as a failing audit write would. */
  failAuditAt?: number,
): Harness {
  const rows: Rows = new Map(Object.entries(initial).map(([k, v]) => [k, new Set(v)]));
  const audits: Array<Record<string, unknown>> = [];
  const events: string[] = [];
  const statements: string[] = [];
  const bridges = new ChannelBridgeRegistry();
  bridges.register({ entityType: 'product', table: 'sales_channel_products', entityIdColumn: 'product_id' });
  const registry = new ChannelMembershipGovernorRegistry({ isPresent: () => true });
  const token = registry.register({
    moduleId: 'product_visibility_rules',
    entityTypes: ['product'],
    governs: async (_em, channelId) => (governed.includes(channelId) ? { ruleLabel: 'Rule' } : null),
  });
  registry.seal();
  let written = 0;
  const push = (entry: { stateAfter: Record<string, unknown> }): void => {
    written += 1;
    if (written === failAuditAt) throw new Error('audit write failed');
    audits.push(entry.stateAfter);
  };
  // Enlisted (a batch's own transaction), the entry goes through `recordWithin`; Postgres rolls it
  // back with the batch — the [PG] membership-batch test proves that half.
  const audit = {
    record: async (entry: { stateAfter: Record<string, unknown> }) => push(entry),
    recordWithin: (_em: EntityManager, entry: { stateAfter: Record<string, unknown> }) => push(entry),
  } as unknown as AuditPort;
  const eventBus = {
    emit: (_name: string, p: { channelId: string; entityId: string; op: string }) => void events.push(`${p.op}:${p.channelId}:${p.entityId}`),
  } as unknown as EventBus;
  const service = new SalesChannelMembershipService(() => fakeEm(rows, statements), eventBus, audit, bridges, undefined, registry);
  return { service, rows, audits, events, statements, token };
}

const snapshot = (rows: Rows): Record<string, string[]> =>
  Object.fromEntries(
    [...rows.entries()]
      .filter(([, v]) => v.size > 0)
      .map(([k, v]): [string, string[]] => [k, [...v].sort()])
      .sort(([a], [b]) => a.localeCompare(b)),
  );

/** Run the single call per entity and the batch on the same rows; both answers and both trails. */
async function both(
  initial: Record<string, string[]>,
  op: 'add' | 'remove',
  channelId: string,
  ids: string[],
  options: (h: Harness) => MembershipMutationOptions = () => ({}),
) {
  const single = harness(initial);
  const changed: string[] = [];
  const fallback: string[] = [];
  for (const id of ids) {
    const r =
      op === 'add'
        ? await single.service.addToChannel(channelId, 'product', id, options(single))
        : await single.service.removeFromChannel(channelId, 'product', id, options(single));
    if (r.changed && !changed.includes(id)) changed.push(id);
    if (r.fallbackAppliedToDefault) fallback.push(id);
  }
  const batch = harness(initial);
  const result =
    op === 'add'
      ? await batch.service.addManyToChannel(channelId, 'product', ids, options(batch))
      : await batch.service.removeManyFromChannel(channelId, 'product', ids, options(batch));
  return { single, batch, result, changed, fallback };
}

describe('SalesChannelMembershipService batch writes (spec 202 R-11)', () => {
  it('addManyToChannel: the rows, audit rows and events of one addToChannel per entity', async () => {
    const { single, batch, result, changed } = await both({ p1: [A], p2: [B], p3: [] }, 'add', A, ['p1', 'p2', 'p3', 'p2', 'p4']);
    expect(result).toEqual({ changedIds: ['p2', 'p3', 'p4'] });
    expect(result.changedIds).toEqual(changed);
    expect(snapshot(batch.rows)).toEqual(snapshot(single.rows));
    expect(batch.audits).toEqual(single.audits);
    expect(batch.events).toEqual(single.events);
    // One insert for the lot, not one per entity.
    expect(batch.statements.filter((s) => s.startsWith('insert into'))).toHaveLength(1);
  });

  it('addManyToChannel on a governed channel: skipped without the token, written with it (source recorded)', async () => {
    const skipped = await both({ p1: [A] }, 'add', G, ['p1', 'p2']);
    expect(skipped.result).toEqual({ changedIds: [], skippedGovernedChannelIds: [G] });
    expect(skipped.batch.events).toEqual([]);
    expect(snapshot(skipped.batch.rows)).toEqual(snapshot(skipped.single.rows));

    const token = await both({ p1: [A] }, 'add', G, ['p1', 'p2'], (h) => ({ governorToken: h.token, source: 'website_rule:r1' }));
    expect(token.result.changedIds).toEqual(['p1', 'p2']);
    expect(token.batch.audits).toEqual(token.single.audits);
    expect(token.batch.audits[0]).toMatchObject({ op: 'add', source: 'website_rule:r1' });
    expect(token.batch.events).toEqual(token.single.events);
  });

  it('a manual batch on a governed channel is refused with 409 and writes nothing', async () => {
    const h = harness({ p1: [A] });
    await expect(h.service.addManyToChannel(G, 'product', ['p1'], { onGoverned: 'refuse' })).rejects.toMatchObject({
      statusCode: 409,
      code: ERROR_CODES.CHANNEL_MEMBERSHIP_GOVERNED,
    });
    expect(snapshot(h.rows)).toEqual({ p1: [A] });
    expect(h.events).toEqual([]);
  });

  it('removeManyFromChannel: non-members are no-ops, members keep their other channels', async () => {
    const { single, batch, result, changed } = await both({ p1: [A, B], p2: [B], p3: [A, DEFAULT] }, 'remove', A, ['p1', 'p2', 'p3', 'p9']);
    expect(result).toEqual({ changedIds: ['p1', 'p3'] });
    expect(result.changedIds).toEqual(changed);
    expect(snapshot(batch.rows)).toEqual(snapshot(single.rows));
    expect(batch.audits).toEqual(single.audits);
    expect(batch.events).toEqual(single.events);
  });

  it('FR-008: a batch that would leave an entity on no channel is refused before anything is deleted', async () => {
    const h = harness({ p1: [A, B], p2: [A] });
    const error = await h.service.removeManyFromChannel(A, 'product', ['p1', 'p2']).catch((e: unknown) => e);
    expect(error).toMatchObject({ statusCode: 422, code: ERROR_CODES.ENTITY_WOULD_HAVE_ZERO_CHANNELS });
    expect((error as { details: unknown }).details).toEqual([{ path: 'entityId', issue: 'p2' }]);
    // Unlike one call per entity, p1 keeps channel A too: nothing was written.
    expect(snapshot(h.rows)).toEqual({ p1: [A, B], p2: [A] });
    expect(h.audits).toEqual([]);
    expect(h.events).toEqual([]);
  });

  it('FR-008 fallback: the orphans are re-bound to the default, as one removeFromChannel each', async () => {
    const { single, batch, result, fallback } = await both({ p1: [A, B], p2: [A] }, 'remove', A, ['p1', 'p2'], () => ({ fallbackToDefault: true }));
    expect(result).toEqual({ changedIds: ['p1', 'p2'], fallbackAppliedToDefaultIds: ['p2'] });
    expect(fallback).toEqual(['p2']);
    expect(snapshot(batch.rows)).toEqual({ p1: [B], p2: [DEFAULT] });
    expect(batch.events).toEqual([`remove:${A}:p1`, `remove:${A}:p2`, `add:${DEFAULT}:p2`]);
    expect(snapshot(batch.rows)).toEqual(snapshot(single.rows));
    expect(batch.audits).toEqual(single.audits);
    expect(batch.events).toEqual(single.events);
  });

  it('the governing token is exempt from the floor (R-10): a rule removes a product from its only channel', async () => {
    const { single, batch, result } = await both({ p1: [G], p2: [G, A] }, 'remove', G, ['p1', 'p2'], (h) => ({ governorToken: h.token, source: 'website_rule:r1' }));
    expect(result).toEqual({ changedIds: ['p1', 'p2'] });
    expect(snapshot(batch.rows)).toEqual({ p2: [A] });
    expect(snapshot(batch.rows)).toEqual(snapshot(single.rows));
    expect(batch.audits).toEqual(single.audits);
    expect(batch.audits.every((a) => a['source'] === 'website_rule:r1')).toBe(true);
    expect(batch.events).toEqual(single.events);
  });

  it('a fallback onto a governed default is no fallback: refused with 422, nothing written', async () => {
    const h = harness({ p1: [A] }, [G, DEFAULT]);
    await expect(h.service.removeManyFromChannel(A, 'product', ['p1'], { fallbackToDefault: true })).rejects.toMatchObject({
      statusCode: 422,
      code: ERROR_CODES.ENTITY_WOULD_HAVE_ZERO_CHANNELS,
    });
    expect(snapshot(h.rows)).toEqual({ p1: [A] });
  });

  it('an empty batch touches nothing, not even the governor', async () => {
    const h = harness({});
    expect(await h.service.addManyToChannel(G, 'product', [])).toEqual({ changedIds: [] });
    expect(await h.service.removeManyFromChannel(G, 'product', [])).toEqual({ changedIds: [] });
    expect(h.statements).toEqual([]);
  });

  it('without a caller transaction a batch opens its own: a failed audit write rolls the rows back and announces nothing', async () => {
    const h = harness({ p1: [A], p2: [A], p3: [A, B] }, [G], 2);
    await expect(h.service.addManyToChannel(B, 'product', ['p1', 'p2', 'p3'])).rejects.toThrow('audit write failed');
    expect(snapshot(h.rows)).toEqual({ p1: [A], p2: [A], p3: [A, B] });
    expect(h.events).toEqual([]);
    expect(h.statements[0]).toBe('begin');
    expect(h.statements.at(-1)).toBe('rollback');

    const r = harness({ p1: [A], p2: [A, B] }, [G], 2);
    await expect(r.service.removeManyFromChannel(A, 'product', ['p1', 'p2'], { fallbackToDefault: true })).rejects.toThrow('audit write failed');
    expect(snapshot(r.rows)).toEqual({ p1: [A], p2: [A, B] });
    expect(r.events).toEqual([]);
  });

  it('without a caller transaction the events follow the commit', async () => {
    const h = harness({ p1: [A] });
    const result = await h.service.addManyToChannel(B, 'product', ['p1', 'p2']);
    expect(result).toEqual({ changedIds: ['p1', 'p2'] });
    expect(h.statements[0]).toBe('begin');
    expect(h.statements.at(-1)).toBe('commit');
    expect(h.events).toEqual([`add:${B}:p1`, `add:${B}:p2`]);
  });

  it('case-variant ids are one entity: lower-cased and counted once, one row, audit row and event', async () => {
    const upper = 'AAAAAAAA-0000-4000-8000-000000000001';
    const lower = upper.toLowerCase();
    const h = harness({});
    const added = await h.service.addManyToChannel(A, 'product', [upper, lower]);
    expect(added).toEqual({ changedIds: [lower] });
    expect(snapshot(h.rows)).toEqual({ [lower]: [A] });
    expect(h.audits.map((a) => a['entityId'])).toEqual([lower]);
    expect(h.events).toEqual([`add:${A}:${lower}`]);
    const insert = h.statements.find((s) => s.startsWith('insert into'))!;
    expect(insert.match(/\(\?, \?\)/g)).toHaveLength(1);

    const removed = await h.service.removeManyFromChannel(A, 'product', [lower, upper], { fallbackToDefault: true });
    expect(removed).toEqual({ changedIds: [lower], fallbackAppliedToDefaultIds: [lower] });
    expect(snapshot(h.rows)).toEqual({ [lower]: [DEFAULT] });
    expect(h.events).toEqual([`add:${A}:${lower}`, `remove:${A}:${lower}`, `add:${DEFAULT}:${lower}`]);
  });
});
