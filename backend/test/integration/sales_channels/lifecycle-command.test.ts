import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SALES_CHANNEL_AUDIT_ACTIONS } from '@endora-commerce/contracts';
import type { EntityManager } from '@mikro-orm/postgresql';
import { EventBus } from '@endora-commerce/platform/events';
import { AuditLogService, DefaultChannelReconciler } from '@endora-commerce/platform/composition';
import { AuditLogEntry, SalesChannel, type AuditPort } from '@endora-commerce/platform/kernel';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';
import { testChannelBridges } from '../../helpers/channel-bridges.js';
import { dictionaryValidatorFor } from '../../helpers/dictionary-services.js';
import { transactionBoundCommandBus } from '../../helpers/sales-channels-service.js';
import { Product } from '../../helpers/package-entities.js';
import { SalesChannelAttributionRegistry } from '../../../../packages/modules/sales_channels/src/backend/services/sales-channel-attribution-registry.js';
import { SalesChannelsService } from '../../../../packages/modules/sales_channels/src/backend/services/sales-channels.service.js';

/**
 * Issue #2474 — a sales channel's deactivation, activation and deletion are
 * Commands (Constitution XIII), so each write and its one
 * `sales_channel.lifecycle.changed` entry commit together or not at all.
 *
 * The delete is the case that matters: it rebinds every entity the channel
 * would orphan to the system default, then removes the channel, whose
 * memberships go with it by cascade. When the entry cannot be written, none of
 * that may have happened — the channel, its memberships and the default's
 * memberships are as they were.
 */
describe('sales channel lifecycle writes are Commands (#2474)', () => {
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

  const productBridge = () => {
    const bridge = testChannelBridges().list().find((b) => b.entityType === 'product');
    if (bridge === undefined) throw new Error('no product bridge declared');
    return bridge;
  };

  function serviceWith(audit: AuditPort): SalesChannelsService {
    const eventBus = new EventBus();
    return new SalesChannelsService(
      () => db.em(),
      eventBus,
      dictionaryValidatorFor(() => db.em()),
      new SalesChannelAttributionRegistry(),
      testChannelBridges(),
      transactionBoundCommandBus(() => db.em(), audit, eventBus),
      undefined,
      undefined,
      undefined,
      // Spec 202 — the system default is not governed, so product orphans may be rebound onto it.
      { isGoverned: async () => null, admissionRefusals: async () => [] },
    );
  }

  /** An audit writer that refuses every entry, the way a failing insert would. */
  function failingAudit(): AuditPort {
    const refuse = (): never => {
      throw new Error('audit entry refused');
    };
    return { record: async () => refuse(), recordWithin: () => refuse() } as unknown as AuditPort;
  }

  async function seed(em: EntityManager, code: string): Promise<{ channel: SalesChannel; productId: string; defaultId: string }> {
    await new DefaultChannelReconciler(() => em).run();
    const def = await em.findOneOrFail(SalesChannel, { systemDefault: true });
    const channel = em.create(SalesChannel, {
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
    const product = em.create(Product, {
      sku: `${code.toUpperCase()}-SKU`,
      slug: `${code}-slug`,
      type: 'simple',
      status: 'inactive',
      name: code,
      description: 'fixture',
      visibility: 'public',
      attributeValues: {},
      allowedOrganizationIds: [],
    });
    await em.persist([channel, product]).flush();
    // The product's only membership is this channel, so deleting the channel would orphan it.
    const bridge = productBridge();
    await em.getConnection().execute(
      `insert into "${bridge.table}" ("sales_channel_id", "${bridge.entityIdColumn}") values (?, ?)`,
      [channel.id, product.id],
      'run',
      em.getTransactionContext(),
    );
    return { channel, productId: product.id, defaultId: def.id };
  }

  async function membershipsOf(em: EntityManager, productId: string): Promise<string[]> {
    const bridge = productBridge();
    const rows = await em.getConnection().execute<Array<{ sales_channel_id: string }>>(
      `select "sales_channel_id" from "${bridge.table}" where "${bridge.entityIdColumn}" = ? order by 1`,
      [productId],
      'all',
      em.getTransactionContext(),
    );
    return rows.map((r) => r.sales_channel_id);
  }

  it('a delete whose entry cannot be written leaves the channel, its memberships and the rebind undone', async () => {
    try {
      const em = db.em();
      const { channel, productId } = await seed(em, 'c2474-atomic');

      await expect(
        serviceWith(failingAudit()).delete('c2474-atomic', { fallbackToDefault: true }),
      ).rejects.toThrow();

      expect(await em.getConnection().execute(
        `select count(*)::int as n from "sales_channels" where "id" = ?`,
        [channel.id],
        'get',
        em.getTransactionContext(),
      )).toEqual({ n: 1 });
      expect(await membershipsOf(em, productId)).toEqual([channel.id]);
    } finally {
      await db.rollbackTx();
    }
  });

  it('a deactivation whose entry cannot be written leaves the channel active', async () => {
    try {
      const em = db.em();
      const { channel } = await seed(em, 'c2474-flag');

      await expect(serviceWith(failingAudit()).deactivate('c2474-flag')).rejects.toThrow();

      const row = await em.getConnection().execute<{ active: boolean; version: number }>(
        `select "active", "version" from "sales_channels" where "id" = ?`,
        [channel.id],
        'get',
        em.getTransactionContext(),
      );
      expect(row).toEqual({ active: true, version: 1 });
    } finally {
      await db.rollbackTx();
    }
  });

  it('deactivate, activate and a delete with rebind each record exactly one entry', async () => {
    try {
      const em = db.em();
      const { channel, productId, defaultId } = await seed(em, 'c2474-life');
      const svc = serviceWith(new AuditLogService(() => db.em()));

      await svc.deactivate('c2474-life');
      await svc.activate('c2474-life');
      await svc.delete('c2474-life', { fallbackToDefault: true });

      const rows = await em.find(
        AuditLogEntry,
        { action: SALES_CHANNEL_AUDIT_ACTIONS.LIFECYCLE_CHANGED, objectId: channel.id },
        { refresh: true },
      );
      // One transaction, so one `now()`: ordered by what was done, not by when.
      const states = rows
        .map((r) => ({ before: r.stateBefore ?? null, after: r.stateAfter }))
        .sort((a, b) => String(a.after?.['action']).localeCompare(String(b.after?.['action'])));
      expect(states).toEqual([
        { before: null, after: { action: 'activated', channelCode: 'c2474-life' } },
        { before: null, after: { action: 'deactivated', channelCode: 'c2474-life' } },
        { before: null, after: { action: 'deleted', channelCode: 'c2474-life', rebindCount: 1 } },
      ]);
      expect(await membershipsOf(em, productId)).toEqual([defaultId]);
    } finally {
      await db.rollbackTx();
    }
  });
});
