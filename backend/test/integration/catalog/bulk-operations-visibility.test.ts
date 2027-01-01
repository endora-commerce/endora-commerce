import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { CommandBus } from '@endora-commerce/platform/commands';
import { EventBus } from '@endora-commerce/platform/events';
import { AuditLogService } from '@endora-commerce/platform/composition';
import {
  CatalogAdminService,
  type CatalogEventBus,
} from '../../../../packages/modules/catalog/dist/backend/services/catalog-admin.service.js';
import { CatalogBulkUpdateService } from '../../../../packages/modules/catalog/dist/backend/services/catalog-bulk-update.service.js';
import { BulkOperationService } from '../../../../packages/modules/catalog/dist/backend/services/bulk-operation.service.js';
import { createCatalogAdminProductVisibility } from '../../../../packages/modules/catalog/dist/backend/services/admin-product-visibility.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import {
  createSoftDeletedHiddenProduct,
  productFingerprint,
  setupCatalogVisibilityFixture,
  type CatalogVisibilityFixture,
} from '../../helpers/catalog-visibility-fixture.js';
import { ADMIN, scopePort } from '../product_visibility_rules/fixtures.js';

/**
 * Spec 202 T042 — bulk operations for a restricted administrator (FR-033; threat model TM-1,
 * TM-3 (2)).
 *
 *  - A bulk update names a hidden product exactly as it names a missing one: neither is written
 *    nor reported, and the selection is narrowed before it is applied or queued.
 *  - The bulk-operation list and detail show a restricted caller only operations whose selection
 *    holds no product hidden from them; undoing one that does answers as an unknown operation.
 *  - A queued operation resolves its requester's scope **at execution** and re-checks each
 *    product at its write: a product hidden from the requester by then is not written.
 *  - FR-088 — all of the above holds for a **soft-deleted** product the rules hide: the bulk write
 *    and the undo act on a deleted row.
 */
const BULK = '/api/v1/admin/catalog/products/bulk-update';
const OPS = '/api/v1/admin/catalog/bulk-operations';

describe('catalog bulk operations — narrowed by the visibility category (spec 202, T042)', () => {
  let h: BackendServerHandle;
  let fx: CatalogVisibilityFixture;
  let opWithHidden: string;
  let opClean: string;
  let opWithDeletedHidden: string;
  let opWithUpperHidden: string;
  let deletedHidden: { id: string; variantId: string };

  const randoms = (n: number) => Array.from({ length: n }, () => randomUUID());
  const inject = async (method: 'GET' | 'POST', url: string, cookies: Record<string, string>, payload?: unknown) => {
    const res = await h.app.inject({ method, url, cookies, ...(payload !== undefined ? { payload: payload as never } : {}) });
    return { status: res.statusCode, body: res.body ? res.json() : null, raw: res.body };
  };
  /** Queue an operation as the platform administrator (51 ids: above the inline threshold). */
  const queue = async (ids: string[]): Promise<string> => {
    const res = await inject('POST', BULK, ADMIN, { productIds: ids, fields: { status: 'active' } });
    expect(res.status, res.raw).toBe(202);
    return res.body.data.bulkOperationId as string;
  };
  /** The envelope with the asked id masked: a route echoing the id it was given tells nothing. */
  const masked = (raw: string, id: string) => raw.split(id).join('<id>').replace(/"requestId":"[^"]+"/, '');

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = await setupCatalogVisibilityFixture(h);
    opWithHidden = await queue([fx.hidden.id, fx.visible.id, ...randoms(49)]);
    opClean = await queue([fx.visible.id, ...randoms(50)]);
    deletedHidden = await createSoftDeletedHiddenProduct(h);
    opWithDeletedHidden = await queue([deletedHidden.id, fx.visible.id, ...randoms(49)]);
    // The database reads a UUID in either case: an upper-case id names the same product.
    opWithUpperHidden = await queue([fx.hidden.id.toUpperCase(), fx.visible.id, ...randoms(49)]);
  }, 5 * 60_000);

  afterAll(async () => {
    await fx?.teardown();
    await teardownBackendServer(h);
  });

  it('inline: a hidden id is treated as a missing one — not written, not reported', async () => {
    const before = await productFingerprint(h, fx.hidden.id);
    const asHidden = await inject('POST', BULK, fx.restricted.cookies, {
      productIds: [fx.visible.id, fx.hidden.id],
      fields: { visibility: 'public' },
    });
    const asMissing = await inject('POST', BULK, fx.restricted.cookies, {
      productIds: [fx.visible.id, randomUUID()],
      fields: { visibility: 'public' },
    });
    expect(asHidden.status, asHidden.raw).toBe(200);
    expect(asHidden.body.data.results.map((r: { productId: string }) => r.productId)).toEqual([fx.visible.id]);
    expect(asHidden.body.data.summary).toEqual(asMissing.body.data.summary);
    expect(asHidden.raw).not.toContain(fx.hidden.id);
    expect(await productFingerprint(h, fx.hidden.id)).toEqual(before);
  });

  it('inline: a visible id in upper case is applied, not dropped as missing', async () => {
    const res = await inject('POST', BULK, fx.restricted.cookies, {
      productIds: [fx.visible.id.toUpperCase()],
      fields: { visibility: 'public' },
    });
    expect(res.status, res.raw).toBe(200);
    expect(res.body.data.summary.total, res.raw).toBe(1);
    expect(res.body.data.results.map((r: { status: string }) => r.status), res.raw).toEqual(['succeeded']);
  });

  it('the list shows a restricted caller only operations whose selection holds no hidden product', async () => {
    const restricted = await inject('GET', `${OPS}?limit=100`, fx.restricted.cookies);
    expect(restricted.status, restricted.raw).toBe(200);
    const ids = restricted.body.data.map((op: { id: string }) => op.id);
    expect(ids).toContain(opClean);
    expect(ids).not.toContain(opWithHidden);
    expect(ids).not.toContain(opWithDeletedHidden);
    expect(ids).not.toContain(opWithUpperHidden);
    expect(restricted.raw).not.toContain(fx.hidden.id);
    expect(restricted.raw).not.toContain(deletedHidden.id);
    const admin = await inject('GET', `${OPS}?limit=100`, ADMIN);
    expect(admin.body.data.map((op: { id: string }) => op.id)).toEqual(expect.arrayContaining([opClean, opWithHidden]));
    expect(restricted.body.pagination.total).toBeLessThan(admin.body.pagination.total);
    // The visible product is hidden from a role with no category: neither operation is shown.
    const none = await inject('GET', `${OPS}?limit=100`, fx.noCategory.cookies);
    expect(none.body.data.map((op: { id: string }) => op.id)).not.toContain(opClean);
  });

  it('a stored selection id that is not UUID-shaped names no product: the list and the detail still answer', async () => {
    // The restricted list joins the selection to `products` uuid to uuid (one primary-key lookup per
    // id); an element the cast would refuse must join nothing rather than fail the whole statement.
    const op = await queue([fx.visible.id, ...randoms(50)]);
    await h
      .em()
      .getConnection()
      .execute(
        `update "catalog_bulk_operations" set "payload" = jsonb_set("payload", '{productIds}', ("payload"->'productIds') || '["not-a-uuid"]'::jsonb) where "id" = ?`,
        [op],
      );
    const list = await inject('GET', `${OPS}?limit=100`, fx.restricted.cookies);
    expect(list.status, list.raw).toBe(200);
    expect(list.body.data.map((o: { id: string }) => o.id)).toContain(op);
    const detail = await inject('GET', `${OPS}/${op}`, fx.restricted.cookies);
    expect(detail.status, detail.raw).toBe(200);
  });

  it.each(['hidden', 'soft-deleted hidden', 'upper-case hidden'] as const)('the detail of an operation touching a %s product answers as an unknown operation', async (which) => {
    const op = which === 'hidden' ? opWithHidden : which === 'upper-case hidden' ? opWithUpperHidden : opWithDeletedHidden;
    const unknown = randomUUID();
    const hidden = await inject('GET', `${OPS}/${op}`, fx.restricted.cookies);
    const absent = await inject('GET', `${OPS}/${unknown}`, fx.restricted.cookies);
    expect(hidden.status).toBe(404);
    expect(masked(hidden.raw, op)).toEqual(masked(absent.raw, unknown));
    expect((await inject('GET', `${OPS}/${opClean}`, fx.restricted.cookies)).status).toBe(200);
    expect((await inject('GET', `${OPS}/${op}`, ADMIN)).status).toBe(200);
  });

  it.each(['hidden', 'soft-deleted hidden', 'upper-case hidden'] as const)('undo of an operation touching a %s product answers as an unknown operation and changes nothing', async (which) => {
    const op = which === 'hidden' ? opWithHidden : which === 'upper-case hidden' ? opWithUpperHidden : opWithDeletedHidden;
    const row = async () =>
      (
        await h
          .em()
          .getConnection()
          .execute<Array<{ row: unknown }>>(`select row_to_json(o) as "row" from "catalog_bulk_operations" o where o."id" = ?`, [
            op,
          ])
      )[0]?.row;
    const before = await row();
    const unknown = randomUUID();
    const hidden = await inject('POST', `${OPS}/${op}/undo`, fx.restricted.cookies);
    const absent = await inject('POST', `${OPS}/${unknown}/undo`, fx.restricted.cookies);
    expect(hidden.status).toBe(404);
    expect(masked(hidden.raw, op)).toEqual(masked(absent.raw, unknown));
    expect(await row()).toEqual(before);
  });

  /** The worker's services, wired as the composition wires them, with the rules present. */
  const workerOps = (): BulkOperationService => {
    const em = (): EntityManager => h.orm.em.fork();
    const events = new EventBus();
    const audit = new AuditLogService(em);
    const commandBus = new CommandBus(h.orm, audit, events);
    const visibility = createCatalogAdminProductVisibility({ isPresent: () => true, port: () => scopePort(h) });
    const catalogAdmin = new CatalogAdminService(
      em,
      events as CatalogEventBus,
      audit,
      undefined,
      commandBus,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      visibility,
    );
    const bulkUpdate = new CatalogBulkUpdateService(em, catalogAdmin, undefined, audit);
    return new BulkOperationService(em, bulkUpdate, { events: events as CatalogEventBus, visibility }, commandBus);
  };

  it.each(['hidden', 'soft-deleted hidden'] as const)('TM-3 (2): the worker resolves the requester\'s scope at execution and re-checks each product at its write (%s)', async (which) => {
    const target = which === 'hidden' ? fx.hidden.id : deletedHidden.id;
    const ops = workerOps();
    // Queued before the product left the requester's category — the payload still names it.
    const op = await ops.create({
      requestedByAdminUserId: fx.restricted.adminUserId,
      // A category added: a write `product.update`'s run applies to any row, deleted or not.
      payload: { productIds: [fx.visible.id, target], fields: { categories: { mode: 'add', categoryIds: [fx.f.categories.bolts] } } },
    });
    const before = await productFingerprint(h, target);
    await ops.processById(op.id);
    const done = await ops.get({ kind: 'system' }, op.id);
    expect(done?.status, JSON.stringify(done)).toBe('completed');
    // Skipped as a missing product is, never failed against the row it found.
    expect({ succeeded: done?.succeeded, skipped: done?.skipped, failed: done?.failed }, JSON.stringify(done)).toEqual({ succeeded: 1, skipped: 1, failed: 0 });
    expect(await productFingerprint(h, target)).toEqual(before);
  });

  describe('a product id is stored, audited and undone in its canonical (lower-case) spelling', () => {
    const auditedIds = async (productId: string, action: string): Promise<string[]> =>
      (
        await h
          .em()
          .getConnection()
          .execute<Array<{ objectId: string }>>(
            `select "object_id" as "objectId" from "audit_log_entries" where lower("object_id") = ? and "action" = ?`,
            [productId, action],
          )
      ).map((r) => r.objectId);

    it('an operation queued with an upper-case id stores it lower-case and is undoable', async () => {
      const before = await productFingerprint(h, fx.visible.id);
      const res = await inject('POST', BULK, ADMIN, {
        productIds: [fx.visible.id.toUpperCase(), ...randoms(50)],
        fields: { visibility: 'logged_in_only' },
      });
      expect(res.status, res.raw).toBe(202);
      const op = res.body.data.bulkOperationId as string;
      const [stored] = await h
        .em()
        .getConnection()
        .execute<Array<{ payload: { productIds: string[] } }>>(`select "payload" from "catalog_bulk_operations" where "id" = ?`, [op]);
      expect(stored!.payload.productIds[0]).toBe(fx.visible.id);
      const ops = workerOps();
      await ops.processById(op);
      const done = await ops.get({ kind: 'system' }, op);
      expect({ status: done?.status, succeeded: done?.succeeded }, JSON.stringify(done)).toEqual({ status: 'completed', succeeded: 1 });
      const undo = await inject('POST', `${OPS}/${op}/undo`, ADMIN);
      expect(undo.status, undo.raw).toBe(200);
      expect(undo.body.data.reverted, undo.raw).toBe(1);
      const visibilityOf = (fp: Record<string, unknown>) => (fp['products'] as { visibility: string }).visibility;
      expect(visibilityOf(await productFingerprint(h, fx.visible.id))).toBe(visibilityOf(before));
    });

    it('an inline archive named in upper case is audited under the lower-case id, and a mixed-case duplicate runs once', async () => {
      const upper = fx.visible.id.toUpperCase();
      const archive = await inject('POST', BULK, ADMIN, { productIds: [upper, fx.visible.id], fields: { archived: true } });
      expect(archive.status, archive.raw).toBe(200);
      expect(archive.body.data.summary.total, archive.raw).toBe(1);
      expect(archive.body.data.results.map((r: { productId: string }) => r.productId), archive.raw).toEqual([fx.visible.id]);
      const restore = await inject('POST', BULK, ADMIN, { productIds: [upper], fields: { archived: false } });
      expect(restore.status, restore.raw).toBe(200);
      expect(await auditedIds(fx.visible.id, 'product.archive')).toEqual([fx.visible.id]);
    });
  });
});
