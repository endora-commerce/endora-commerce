import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  PRODUCT_HOOKABLE_ACTIONS as PRODUCT,
  defineModuleErrorCodes,
  toHookableActionDeclaration,
  type CatalogAttributeReadPort,
  type CatalogProductCommandPort,
} from '@endora-commerce/contracts';
import { CommandBus, CommandHookRefusal, type CommandHookEntry } from '@endora-commerce/platform/commands';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { sealedCommandHookRegistry } from '@endora-commerce/test-kit/command-hooks';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { scopedValuesFixture } from '../../helpers/scoped-values-fixture.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';
import {
  CatalogAdminService,
  type CatalogEventBus,
} from '../../../../packages/modules/catalog/dist/backend/services/catalog-admin.service.js';
import { NO_PRODUCT_HIDDEN } from '../../../../packages/modules/catalog/dist/backend/services/admin-product-visibility.js';
import { createCatalogProductCommandPort } from '../../../../packages/modules/catalog/dist/backend/services/catalog-command-ports.js';
import { ScopedValuesService } from '../../../../packages/modules/catalog/dist/backend/services/scoped-values.service.js';

/**
 * A hook's refusal of `catalog`'s four hookable actions on Postgres (issue #2025;
 * `specs/193-admin-form-extensions/` FR-112, `contracts/hookable-writers.md` §3).
 *
 * A hook module (`acme_pim`, registered here as a deployment's overlay would) holds a
 * `beforeCommit` and an `afterCommit` hook on `product.create`, `product.update`,
 * `product.scoped_values.save` and `product.scoped_values.import`. For each action the same write
 * runs twice:
 *
 *  - refused: the hook first reads the write on the Command's own transaction, so there is
 *    something to roll back; then nothing of it is left — the product, its scopes and its version
 *    are as they were, and there is no audit entry, no `command_outbox` row and no event;
 *  - let through: the write, one entry, one outbox row and its event are there, which is what makes
 *    their absence above mean something.
 */

const HOOK_MODULE = 'acme_pim';
const ACME = defineModuleErrorCodes(['ACME_PIM_REFUSED']);
const EVENTS = ['product.created.v1', 'product.updated.v1'] as const;

/** One of the four writes: what it does, and where the value it writes is read back. */
interface Write {
  readonly action: string;
  readonly event: (typeof EVENTS)[number];
  readonly changedFields: readonly string[];
  /** Writes `value` to the product. */
  run(productId: string, value: string): Promise<unknown>;
  /** The SQL that reads the written text back, on the Command's transaction and after it. */
  readonly read: string;
}

describe('a hook refuses a catalog product write (issue #2025)', () => {
  let h: BackendServerHandle;
  let service: CatalogAdminService;
  let scoped: ScopedValuesService;
  let port: CatalogProductCommandPort;
  let channelId: string;
  const fixture = scopedValuesFixture(() => h);
  const emitted: Array<{ name: string; productId: string }> = [];
  const seen: Array<{ action: string; objectId: string; value: string | null }> = [];
  let refuse = false;
  /** The SQL the hook reads the write with, on the Command's transaction. */
  let probe = '';

  const committed = <T>(sql: string, params: unknown[]): Promise<T[]> => h.em().getConnection().execute<T[]>(sql, params);
  const asAdmin = <T>(fn: () => Promise<T>): Promise<T> =>
    withSystemScopeActingFor(TEST_ADMIN_ID, 'catalog integration test: a hook refuses a product write', fn);

  beforeAll(async () => {
    h = await setupBackendServer();
    const refs = Object.values(PRODUCT);
    const before = refs.map(
      (ref): CommandHookEntry => ({
        id: `check-${ref.action.replace(/[._]+/g, '-')}`,
        on: ref,
        phase: 'beforeCommit',
        handler: async (ctx) => {
          const [row] = await ctx.em.execute<Array<{ value: string | null }>>(probe, [ctx.objectId]);
          seen.push({ action: ctx.action, objectId: ctx.objectId, value: row?.value ?? null });
          if (refuse) throw new CommandHookRefusal(409, ACME.ACME_PIM_REFUSED, 'The PIM refuses this write.');
        },
      }),
    );
    const after = refs.map(
      (ref): CommandHookEntry => ({
        id: `sync-${ref.action.replace(/[._]+/g, '-')}`,
        on: ref,
        phase: 'afterCommit',
        handler: async () => undefined,
      }),
    );
    const hooks = sealedCommandHookRegistry({
      hookableActions: refs.map((ref) => ({ moduleId: 'catalog', ...toHookableActionDeclaration(ref) })),
      moduleDependencies: { [HOOK_MODULE]: ['catalog'] },
      hooks: [{ moduleId: HOOK_MODULE, entries: [...before, ...after] }],
    });
    const bus = new CommandBus(h.orm, h.auditLogService, h.eventBus, { hooks });
    const membership = h.salesChannels.membershipService;
    const attributes = h.container.cradle['catalogAttributeReadPort'] as CatalogAttributeReadPort & {
      listAll(): ReturnType<ConstructorParameters<typeof ScopedValuesService>[1]['listAttributes']>;
    };
    const listAttributes = () => attributes.listAll();
    service = new CatalogAdminService(h.em, h.eventBus as unknown as CatalogEventBus, h.auditLogService, membership, bus);
    scoped = new ScopedValuesService(h.em, { membership, listAttributes }, bus);
    port = createCatalogProductCommandPort({
      admin: () => service,
      commandBus: () => bus,
      importDeps: () => ({
        membership,
        listAttributes,
        urlKeys: () => {
          throw new Error('these writes hold no URL key');
        },
      }),
    });
    for (const name of EVENTS) {
      h.eventBus.on(name, (payload) => {
        emitted.push({ name, productId: (payload as unknown as { productId: string }).productId });
      });
    }
    channelId = await fixture.channel(['en-US']);
  }, 5 * 60_000);

  afterAll(async () => {
    if (!h) return;
    await fixture.cleanup();
    await teardownBackendServer(h);
  });

  beforeEach(() => {
    refuse = false;
    seen.length = 0;
    emitted.length = 0;
  });

  const NAME = `select "name" as "value" from "products" where "id" = ?`;
  const CHANNEL_NAME = `select "value"->>'v' as "value" from "product_value_overrides" where "product_id" = ? and "attribute_key" = 'name'`;

  /** Everything the four writes touch of one product: its row (its version too), scopes and channels. */
  async function stateOf(productId: string): Promise<unknown> {
    const [row] = await committed<Record<string, unknown>>(
      `select (select to_jsonb(p) from "products" p where p."id" = x."id") as "product",
              (select jsonb_agg(to_jsonb(o)) from "product_value_overrides" o where o."product_id" = x."id") as "values",
              (select jsonb_agg(to_jsonb(c)) from "product_channel_scopes" c where c."product_id" = x."id") as "channels",
              (select jsonb_agg(to_jsonb(l)) from "product_channel_language_scopes" l where l."product_id" = x."id") as "languages",
              (select jsonb_agg(m."sales_channel_id" order by m."sales_channel_id") from "sales_channel_products" m where m."product_id" = x."id") as "members"
         from (select ?::uuid as "id") x`,
      [productId],
    );
    return row;
  }
  const entriesOf = async (objectId: string): Promise<string[]> =>
    (await committed<{ action: string }>(`select "action" from "audit_log_entries" where "object_id" = ? order by "acted_at"`, [objectId])).map(
      (row) => row.action,
    );
  const outboxOf = (objectId: string) =>
    committed<{ action: string; data: unknown }>(`select "action", "data" from "command_outbox" where "object_id" = ? order by "sequence"`, [
      objectId,
    ]);

  const newProduct = (sku: string, name: string): Parameters<CatalogProductCommandPort['create']>[0] => ({
    sku,
    type: 'simple',
    name,
    description: null,
    categoryIds: [],
    attributeValues: {},
    visibility: 'public',
  });

  describe('product.create', () => {
    it('refused: no product, no entry, no outbox row, no event, and the SKU stays free', async () => {
      const sku = `S2025-${randomUUID().slice(0, 8)}`;
      probe = NAME;
      refuse = true;
      await expect(asAdmin(() => port.create(newProduct(sku, 'Refused')))).rejects.toMatchObject({ code: 'ACME_PIM_REFUSED' });

      expect(seen).toEqual([{ action: 'product.create', objectId: expect.any(String), value: 'Refused' }]);
      const { objectId } = seen[0]!;
      expect(await stateOf(objectId)).toEqual({ product: null, values: null, channels: null, languages: null, members: null });
      expect(await committed(`select "id" from "products" where "sku" = ?`, [sku])).toEqual([]);
      expect(await entriesOf(objectId)).toEqual([]);
      expect(await outboxOf(objectId)).toEqual([]);
      expect(emitted).toEqual([]);

      // The same write, let through.
      refuse = false;
      const created = await asAdmin(() => port.create(newProduct(sku, 'Kept')));
      expect(await committed(`select "name" from "products" where "sku" = ?`, [sku])).toEqual([{ name: 'Kept' }]);
      expect(await entriesOf(created.id)).toEqual(['product.create']);
      expect(await outboxOf(created.id)).toEqual([{ action: 'product.create', data: { productId: created.id, changedFields: [] } }]);
      expect(emitted.map((event) => event.name)).toContain('product.created.v1');
    });
  });

  const writes: readonly Write[] = [
    {
      action: PRODUCT.update.action,
      event: 'product.updated.v1',
      changedFields: ['name'],
      run: (id, value) => port.update(id, { name: value }),
      read: NAME,
    },
    {
      action: PRODUCT.scopedValuesSave.action,
      event: 'product.updated.v1',
      changedFields: ['name'],
      run: async (id, value) => {
        const { version } = await scoped.read(id, { channelId });
        return scoped.save(id, { scope: { channelId }, version, changes: { name: value } }, NO_PRODUCT_HIDDEN);
      },
      read: CHANNEL_NAME,
    },
    {
      action: PRODUCT.scopedValuesImport.action,
      event: 'product.updated.v1',
      changedFields: ['name'],
      run: (id, value) =>
        port.applyScopedValues(id, { cells: [{ scope: { level: 'channel', channelId }, field: 'name', op: { op: 'set', value } }] }),
      read: CHANNEL_NAME,
    },
  ];

  describe.each(writes)('$action', (write) => {
    it('refused: the product, its scopes and version as before, no entry, no outbox row, no event', async () => {
      const id = await fixture.product({ channels: [channelId] });
      const before = await stateOf(id);
      const entries = await entriesOf(id);
      emitted.length = 0;
      probe = write.read;
      refuse = true;
      await expect(asAdmin(() => write.run(id, 'Refused'))).rejects.toMatchObject({ code: 'ACME_PIM_REFUSED' });

      expect(seen).toEqual([{ action: write.action, objectId: id, value: 'Refused' }]);
      expect(await stateOf(id)).toEqual(before);
      expect(await entriesOf(id)).toEqual(entries);
      expect(await outboxOf(id)).toEqual([]);
      expect(emitted).toEqual([]);

      // The same write, let through.
      refuse = false;
      await asAdmin(() => write.run(id, 'Kept'));
      expect(await committed(write.read, [id])).toEqual([{ value: 'Kept' }]);
      expect(await entriesOf(id)).toEqual([...entries, write.action]);
      expect(await outboxOf(id)).toEqual([{ action: write.action, data: { productId: id, changedFields: write.changedFields } }]);
      expect(emitted).toEqual([{ name: write.event, productId: id }]);
    });
  });

  it('product.update that changes nothing: its beforeCommit hook runs, and may refuse; no entry and no outbox row', async () => {
    const id = await fixture.product({ name: 'Same' });
    const entries = await entriesOf(id);
    probe = NAME;
    await asAdmin(() => port.update(id, { name: 'Same' }));
    expect(seen).toEqual([{ action: 'product.update', objectId: id, value: 'Same' }]);
    expect(await entriesOf(id)).toEqual(entries);
    expect(await outboxOf(id)).toEqual([]);

    refuse = true;
    await expect(asAdmin(() => port.update(id, { name: 'Same' }))).rejects.toMatchObject({ code: 'ACME_PIM_REFUSED' });
  });
});
