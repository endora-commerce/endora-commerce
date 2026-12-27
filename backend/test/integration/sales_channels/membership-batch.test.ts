import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ERROR_CODES, SALES_CHANNEL_AUDIT_ACTIONS } from '@endora-commerce/contracts';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';
import { EventBus } from '@endora-commerce/platform/events';
import { AuditLogService, DefaultChannelReconciler } from '@endora-commerce/platform/composition';
import { AuditLogEntry, SalesChannel, type MembershipMutationOptions } from '@endora-commerce/platform/kernel';
import { HttpError } from '@endora-commerce/platform/http';
import { SalesChannelMembershipService } from '../../../src/kernel/sales-channels/sales-channel-membership.service.js';
import { Product } from '../../helpers/package-entities.js';

/**
 * Spec 202 R-11 [real DB] — the kernel's set-based membership writes (`addManyToChannel`,
 * `removeManyFromChannel`) against Postgres, where the floor's grouped count, the rebind and the
 * audit rows run as real statements: one audit row and one event per changed product, the
 * at-least-one-channel floor (FR-008) refused before anything is deleted, and the fallback
 * re-binding exactly the products it would orphan. The governed and token paths are the
 * website rule's ([PG] `product_visibility_rules/website-rule*.test.ts`).
 *
 * Two cases are not the unit test's to prove: a batch called with no transaction of the caller's
 * opens its own, so a failure part-way leaves no bridge row, no audit row and no event (read from
 * a manager outside the test transaction, against committed rows); and a batch larger than one
 * set-based statement (1 000 rows) answers exactly what one call per product answers — the bridge
 * rows, the audit rows, the events and the counts — on two equivalent fixtures.
 */
describe('membership batch writes against Postgres (spec 202 R-11)', () => {
  let db: TestDb;

  beforeAll(async () => {
    db = await setupTestDb();
  });

  afterAll(async () => {
    await db.close();
  });

  beforeEach(async () => {
    await db.beginTx();
  });

  async function fixture(
    label: string,
    count = 4,
    em = db.em(),
  ): Promise<{ def: SalesChannel; a: SalesChannel; b: SalesChannel; products: string[] }> {
    await new DefaultChannelReconciler(() => em).run();
    const def = await em.findOneOrFail(SalesChannel, { systemDefault: true });
    const channel = (code: string) =>
      em.create(SalesChannel, {
        code,
        name: { en: code },
        defaultLanguage: 'en',
        defaultCurrency: 'EUR',
        languages: ['en'],
        currencies: ['EUR'],
        active: true,
        systemDefault: false,
        version: 1,
      });
    const a = channel(`mb-${label}-a`);
    const b = channel(`mb-${label}-b`);
    const products = Array.from({ length: count }, (_, i) => i + 1).map((n) =>
      em.create(Product, {
        sku: `MB-${label}-${n}`,
        slug: `mb-${label}-${n}`,
        type: 'simple',
        status: 'active',
        name: `MB ${label} ${n}`,
        description: 'fixture',
        visibility: 'public',
        attributeValues: {},
        allowedOrganizationIds: [],
      }),
    );
    await em.persist([a, b, ...products]).flush();
    return { def, a, b, products: products.map((p) => p.id) };
  }

  function service(): { svc: SalesChannelMembershipService; events: string[] } {
    const eventBus = new EventBus();
    const events: string[] = [];
    eventBus.on('sales_channels.membership_changed', (payload) => {
      const p = payload as unknown as { channelId: string; entityId: string; op: string };
      events.push(`${p.op}:${p.channelId}:${p.entityId}`);
    });
    return { svc: new SalesChannelMembershipService(() => db.em(), eventBus, new AuditLogService(() => db.em())), events };
  }

  const channelsOf = async (svc: SalesChannelMembershipService, id: string) =>
    (await svc.listChannelsForEntity('product', id)).map((c) => c.id).sort();

  const auditOps = async (channelId: string, ids: readonly string[]) => {
    const rows = await db.em().find(AuditLogEntry, {
      action: SALES_CHANNEL_AUDIT_ACTIONS.MEMBERSHIP_CHANGED,
      objectId: { $in: ids.map((id) => `${channelId}:product:${id}`) },
    });
    return rows.map((r) => r.stateAfter as { entityId: string; op: string; fallbackAppliedToDefault?: boolean }).sort((x, y) => x.entityId.localeCompare(y.entityId));
  };

  it('addManyToChannel inserts the missing pairs, one audit row and one event each', async () => {
    try {
      const { a, products } = await fixture('add');
      const { svc, events } = service();
      await svc.addToChannel(a.id, 'product', products[0]!);
      events.length = 0;
      const result = await svc.addManyToChannel(a.id, 'product', [...products, products[1]!]);
      expect(result).toEqual({ changedIds: products.slice(1) });
      for (const id of products) expect(await channelsOf(svc, id)).toContain(a.id);
      const ops = await auditOps(a.id, products.slice(1));
      expect(ops.map((o) => o.op)).toEqual(['add', 'add', 'add']);
      expect(events).toEqual(products.slice(1).map((id) => `add:${a.id}:${id}`));
    } finally {
      await db.rollbackTx();
    }
  });

  it('removeManyFromChannel refuses a batch that would orphan a product and writes nothing', async () => {
    try {
      const { a, b, products } = await fixture('refuse');
      const { svc, events } = service();
      const [kept, orphan] = products;
      await svc.addManyToChannel(a.id, 'product', [kept!, orphan!]);
      await svc.addToChannel(b.id, 'product', kept!);
      events.length = 0;
      const error = await svc.removeManyFromChannel(a.id, 'product', [kept!, orphan!]).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(HttpError);
      expect((error as HttpError).code).toBe(ERROR_CODES.ENTITY_WOULD_HAVE_ZERO_CHANNELS);
      expect(await channelsOf(svc, kept!)).toEqual([a.id, b.id].sort());
      expect(await channelsOf(svc, orphan!)).toEqual([a.id]);
      expect((await auditOps(a.id, [kept!, orphan!])).filter((o) => o.op === 'remove')).toEqual([]);
      expect(events).toEqual([]);
    } finally {
      await db.rollbackTx();
    }
  });

  it('removeManyFromChannel with fallbackToDefault re-binds exactly the orphans, one audit row each', async () => {
    try {
      const { def, a, b, products } = await fixture('fallback');
      const { svc, events } = service();
      const [kept, orphan, stranger] = products;
      await svc.addManyToChannel(a.id, 'product', [kept!, orphan!]);
      await svc.addToChannel(b.id, 'product', kept!);
      events.length = 0;
      const result = await svc.removeManyFromChannel(a.id, 'product', [kept!, orphan!, stranger!], { fallbackToDefault: true });
      expect(result).toEqual({ changedIds: [kept!, orphan!], fallbackAppliedToDefaultIds: [orphan!] });
      expect(await channelsOf(svc, kept!)).toEqual([b.id]);
      expect(await channelsOf(svc, orphan!)).toEqual([def.id]);
      expect(await channelsOf(svc, stranger!)).toEqual([]);
      const removes = (await auditOps(a.id, [kept!, orphan!])).filter((o) => o.op === 'remove');
      expect(removes).toHaveLength(2);
      expect(removes.find((o) => o.entityId === orphan)?.fallbackAppliedToDefault).toBe(true);
      expect(removes.find((o) => o.entityId === kept)?.fallbackAppliedToDefault).toBeUndefined();
      expect(events).toEqual([`remove:${a.id}:${kept}`, `remove:${a.id}:${orphan}`, `add:${def.id}:${orphan}`]);
    } finally {
      await db.rollbackTx();
    }
  });

  it('without a caller transaction a batch opens its own: a failed audit write leaves no row, no audit row and no event', async () => {
    // Committed rows, read and written outside the test transaction: the batch's own transaction is
    // the only one there is.
    const em = db.orm.em.fork();
    const label = `own-${Date.now()}`;
    const { a, products } = await fixture(label, 3, em);
    try {
      let writes = 0;
      class FailingAudit extends AuditLogService {
        private fail(): void {
          writes += 1;
          if (writes === 2) throw new Error('audit write failed');
        }
        override record(input: Parameters<AuditLogService['record']>[0]) {
          this.fail();
          return super.record(input);
        }
        override recordWithin(tx: Parameters<AuditLogService['recordWithin']>[0], input: Parameters<AuditLogService['recordWithin']>[1]) {
          this.fail();
          return super.recordWithin(tx, input);
        }
      }
      const eventBus = new EventBus();
      const events: string[] = [];
      eventBus.on('sales_channels.membership_changed', (payload) => void events.push((payload as unknown as { entityId: string }).entityId));
      const svc = new SalesChannelMembershipService(() => db.orm.em.fork(), eventBus, new FailingAudit(() => db.orm.em.fork()));

      await expect(svc.addManyToChannel(a.id, 'product', products)).rejects.toThrow('audit write failed');

      expect(await svc.filterEntityIdsInChannel(a.id, 'product', products)).toEqual([]);
      const audits = await db.orm.em.fork().find(AuditLogEntry, { objectId: { $in: products.map((id) => `${a.id}:product:${id}`) } });
      expect(audits).toEqual([]);
      expect(events).toEqual([]);
    } finally {
      const cleanup = db.orm.em.fork();
      await cleanup.nativeDelete(Product, { id: { $in: products } });
      await cleanup.nativeDelete(SalesChannel, { code: { $like: `mb-${label}-%` } });
      await db.rollbackTx();
    }
  });

  describe('a batch larger than one statement answers what one call per product answers', () => {
    const N = 1_210;
    /**
     * Products on channel B as well — they keep a channel; every other one is orphaned by the
     * removal, 1 008 of them, so the re-binding insert crosses the boundary too.
     */
    const keeps = (i: number) => i % 6 === 0;

    interface Trail {
      add: { changed: number };
      remove: { changed: number; fallback: number };
      rows: string[];
      audits: string[];
      events: string[];
    }

    /** One side: its own fixture, both phases, and everything it left behind named by index and role. */
    async function side(label: string, batch: boolean): Promise<Trail> {
      const { def, a, b, products } = await fixture(label, N + 1);
      const stranger = products.pop()!; // never a member of A: a no-op in the removal
      const index = new Map([...products, stranger].map((id, i) => [id, i]));
      const role = new Map([
        [def.id, 'default'],
        [a.id, 'A'],
        [b.id, 'B'],
      ]);
      const eventBus = new EventBus();
      const events: string[] = [];
      eventBus.on('sales_channels.membership_changed', (payload) => {
        const p = payload as unknown as { channelId: string; entityId: string; op: string };
        events.push(`${p.op}:${role.get(p.channelId)}:${index.get(p.entityId)}`);
      });
      const svc = new SalesChannelMembershipService(() => db.em(), eventBus, new AuditLogService(() => db.em()));

      // Already members before the add: counted, audited and announced by neither form.
      for (const id of products.slice(0, 5)) await svc.addToChannel(a.id, 'product', id);
      await svc.addManyToChannel(b.id, 'product', products.filter((_, i) => keeps(i)));
      events.length = 0;

      const each = async (
        ids: string[],
        one: (id: string) => Promise<{ changed: boolean; fallbackAppliedToDefault?: boolean }>,
      ): Promise<{ changed: number; fallback: number }> => {
        let changed = 0;
        let fallback = 0;
        for (const id of ids) {
          const r = await one(id);
          if (r.changed) changed += 1;
          if (r.fallbackAppliedToDefault) fallback += 1;
        }
        return { changed, fallback };
      };

      // The add crosses the statement boundary (1 210 ids, one duplicate).
      const addIds = [...products, products[700]!];
      const add = batch
        ? { changed: (await svc.addManyToChannel(a.id, 'product', addIds)).changedIds.length }
        : { changed: (await each(addIds, (id) => svc.addToChannel(a.id, 'product', id))).changed };

      // The removal: orphans on both sides of the boundary, one duplicate, one non-member.
      const options: MembershipMutationOptions = { fallbackToDefault: true };
      const removeIds = [...products, products[1_100]!, stranger];
      let remove: { changed: number; fallback: number };
      if (batch) {
        const r = await svc.removeManyFromChannel(a.id, 'product', removeIds, options);
        remove = { changed: r.changedIds.length, fallback: r.fallbackAppliedToDefaultIds?.length ?? 0 };
      } else {
        remove = await each(removeIds, (id) => svc.removeFromChannel(a.id, 'product', id, options));
      }

      const rows: string[] = [];
      for (const [i, id] of [...products, stranger].entries()) {
        const channels = (await svc.listChannelIdsForEntity('product', id)).map((c) => role.get(c) ?? c).sort();
        rows.push(`${i}:${channels.join(',')}`);
      }
      const entries = await db.em().find(AuditLogEntry, {
        action: SALES_CHANNEL_AUDIT_ACTIONS.MEMBERSHIP_CHANGED,
        objectId: { $in: [...products, stranger].map((id) => `${a.id}:product:${id}`) },
      });
      const audits = entries
        .map((e) => e.stateAfter as { entityId: string; op: string; fallbackAppliedToDefault?: boolean })
        .map((s) => `${index.get(s.entityId)}:${s.op}:${s.fallbackAppliedToDefault === true}`)
        .sort();
      return { add, remove, rows, audits, events };
    }

    it('addManyToChannel and removeManyFromChannel with fallbackToDefault, across the 1 000-row boundary', async () => {
      try {
        const single = await side('eq-single', false);
        const batch = await side('eq-batch', true);
        expect(batch.add).toEqual({ changed: N - 5 });
        expect(batch.remove).toEqual({ changed: N, fallback: Array.from({ length: N }, (_, i) => i).filter((i) => !keeps(i)).length });
        expect(batch.add).toEqual(single.add);
        expect(batch.remove).toEqual(single.remove);
        expect(batch.rows).toEqual(single.rows);
        expect(batch.audits).toEqual(single.audits);
        expect(batch.events).toEqual(single.events);
        // Orphans on both sides of the boundary were re-bound to the default.
        expect(batch.rows[998]).toBe('998:default');
        expect(batch.rows[1_000]).toBe('1000:default');
        expect(batch.rows[1_002]).toBe('1002:B');
        expect(batch.rows[N]).toBe(`${N}:`);
      } finally {
        await db.rollbackTx();
      }
    }, 300_000);
  });
});
