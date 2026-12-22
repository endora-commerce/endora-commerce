import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  ERROR_CODES,
  productLinkKindSchema,
  type CatalogProductLinkPort,
  type CatalogProductReadPort,
} from '@endora-commerce/contracts';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { ProductLink } from '../../helpers/package-entities.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_103_ID } from '../../helpers/seed-catalog.js';
import { roleWith, type TestRole } from '../../integration/product_visibility_rules/fixtures.js';

/**
 * T098 — Contract test for Product Links admin surface (feature 002 US4).
 *
 * Endpoints:
 *   GET    /api/v1/admin/catalog/products/:id/links?kind=...
 *   POST   /api/v1/admin/catalog/products/:id/links     (bulk)
 *   DELETE /api/v1/admin/catalog/products/:id/links/:linkId
 *   PUT    /api/v1/admin/catalog/products/:id/links/:kind/order
 *
 * Errors:
 *   - 400 SELF_LINK_NOT_ALLOWED when source = target
 *   - 409 LINK_ALREADY_EXISTS when (source, target, kind) already present
 *   - 404 TARGET_PRODUCT_NOT_FOUND when target product missing
 *   - 404 PRODUCT_NOT_FOUND when source missing
 *   - bulk insert is all-or-nothing (one bad entry rolls back the batch)
 *
 * Per Constitution Principle III: written FIRST, fails for the right
 * reason — routes don't exist yet.
 */

describe('Admin Product Links contract (T098)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const adminCookie = { b2b_session: 'stub-admin-session' };

  async function createProduct(suffix: string): Promise<string> {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/catalog/products',
      payload: {
        sku: `LINK-${suffix}`,
        type: 'simple',
        name: `Link product ${suffix}`,
        description: '',
        categoryIds: [],
        attributeValues: {},
        visibility: 'public',
      },
      cookies: adminCookie,
    });
    expect(res.statusCode).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  }

  it('POST creates links in bulk; GET filters by kind', async () => {
    const source = await createProduct('SRC-A');
    const t1 = await createProduct('TGT-A1');
    const t2 = await createProduct('TGT-A2');
    const t3 = await createProduct('TGT-A3');

    const create = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/catalog/products/${source}/links`,
      payload: {
        links: [
          { targetProductId: t1, kind: 'related' },
          { targetProductId: t2, kind: 'up_sell' },
          { targetProductId: t3, kind: 'cross_sell' },
        ],
      },
      cookies: adminCookie,
    });
    expect(create.statusCode).toBe(201);
    const body = create.json() as { data: Array<{ id: string; kind: string }> };
    expect(body.data.length).toBe(3);

    const filtered = await h.app.inject({
      method: 'GET',
      url: `/api/v1/admin/catalog/products/${source}/links?kind=related`,
      cookies: adminCookie,
    });
    expect(filtered.statusCode).toBe(200);
    const filteredBody = filtered.json() as {
      data: Array<{ kind: string; targetProductId: string }>;
    };
    expect(filteredBody.data.length).toBe(1);
    expect(filteredBody.data[0]?.kind).toBe('related');
    expect(filteredBody.data[0]?.targetProductId).toBe(t1);
  });

  it('POST rejects 400 SELF_LINK_NOT_ALLOWED when source = target', async () => {
    const source = await createProduct('SELF');
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/catalog/products/${source}/links`,
      payload: {
        links: [{ targetProductId: source, kind: 'related' }],
      },
      cookies: adminCookie,
    });
    expect(res.statusCode).toBe(400);
    expect((res.json() as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.SELF_LINK_NOT_ALLOWED,
    );
  });

  it('POST rejects 409 LINK_ALREADY_EXISTS on duplicate (source, target, kind)', async () => {
    const source = await createProduct('DUP-S');
    const target = await createProduct('DUP-T');

    const first = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/catalog/products/${source}/links`,
      payload: { links: [{ targetProductId: target, kind: 'related' }] },
      cookies: adminCookie,
    });
    expect(first.statusCode).toBe(201);

    const second = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/catalog/products/${source}/links`,
      payload: { links: [{ targetProductId: target, kind: 'related' }] },
      cookies: adminCookie,
    });
    expect(second.statusCode).toBe(409);
    expect((second.json() as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.LINK_ALREADY_EXISTS,
    );
  });

  it('POST rejects 404 TARGET_PRODUCT_NOT_FOUND when any target is missing', async () => {
    const source = await createProduct('MISSING-S');
    const real = await createProduct('REAL-T');
    const fake = '00000000-0000-4000-8000-00000000ffff';

    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/catalog/products/${source}/links`,
      payload: {
        links: [
          { targetProductId: real, kind: 'related' },
          { targetProductId: fake, kind: 'related' },
        ],
      },
      cookies: adminCookie,
    });
    expect(res.statusCode).toBe(404);
    expect((res.json() as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.TARGET_PRODUCT_NOT_FOUND,
    );

    // All-or-nothing: the `real` link must NOT be persisted because the
    // batch failed validation as a unit.
    const list = await h.app.inject({
      method: 'GET',
      url: `/api/v1/admin/catalog/products/${source}/links`,
      cookies: adminCookie,
    });
    expect(list.statusCode).toBe(200);
    expect((list.json() as { data: unknown[] }).data.length).toBe(0);
  });

  it('DELETE removes a link', async () => {
    const source = await createProduct('DEL-S');
    const target = await createProduct('DEL-T');
    const create = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/catalog/products/${source}/links`,
      payload: { links: [{ targetProductId: target, kind: 'up_sell' }] },
      cookies: adminCookie,
    });
    expect(create.statusCode).toBe(201);
    const linkId = (create.json() as { data: Array<{ id: string }> }).data[0]!.id;

    const del = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/admin/catalog/products/${source}/links/${linkId}`,
      cookies: adminCookie,
    });
    expect(del.statusCode).toBe(204);

    const list = await h.app.inject({
      method: 'GET',
      url: `/api/v1/admin/catalog/products/${source}/links`,
      cookies: adminCookie,
    });
    expect((list.json() as { data: unknown[] }).data.length).toBe(0);
  });

  it('PUT order updates positions per (source, kind)', async () => {
    const source = await createProduct('REO-S');
    const t1 = await createProduct('REO-T1');
    const t2 = await createProduct('REO-T2');

    const create = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/catalog/products/${source}/links`,
      payload: {
        links: [
          { targetProductId: t1, kind: 'related' },
          { targetProductId: t2, kind: 'related' },
        ],
      },
      cookies: adminCookie,
    });
    expect(create.statusCode).toBe(201);
    const ids = (create.json() as { data: Array<{ id: string; targetProductId: string }> }).data;
    const id1 = ids.find((l) => l.targetProductId === t1)!.id;
    const id2 = ids.find((l) => l.targetProductId === t2)!.id;

    const reorder = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/admin/catalog/products/${source}/links/related/order`,
      payload: { linkIds: [id2, id1] },
      cookies: adminCookie,
    });
    expect(reorder.statusCode).toBe(200);

    const list = await h.app.inject({
      method: 'GET',
      url: `/api/v1/admin/catalog/products/${source}/links?kind=related`,
      cookies: adminCookie,
    });
    const listBody = list.json() as {
      data: Array<{ id: string; position: number }>;
    };
    const sorted = [...listBody.data].sort((a, b) => a.position - b.position);
    expect(sorted[0]?.id).toBe(id2);
    expect(sorted[1]?.id).toBe(id1);
  });

  // --- spec 208 T029 (R-5, FR-033–035): the admin-only `accessory` kind ----------------------

  describe('accessory links (spec 208 T029)', () => {
    let readOnly: TestRole;

    beforeAll(async () => {
      readOnly = await roleWith(h, ['catalog:read'], 'plk');
    });

    type LinkRow = { id: string; kind: string; targetProductId: string; position: number };
    const listAdmin = async (source: string, kind?: string) => {
      const res = await h.app.inject({
        method: 'GET',
        url: `/api/v1/admin/catalog/products/${source}/links${kind ? `?kind=${kind}` : ''}`,
        cookies: adminCookie,
      });
      expect(res.statusCode, res.body).toBe(200);
      return (res.json() as { data: LinkRow[] }).data;
    };
    const createLinks = async (source: string, links: Array<{ targetProductId: string; kind: string }>) =>
      h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/catalog/products/${source}/links`,
        payload: { links },
        cookies: adminCookie,
      });

    it('the admin creates, lists, reorders and deletes accessory links', async () => {
      const source = await createProduct('ACC-S');
      const t1 = await createProduct('ACC-T1');
      const t2 = await createProduct('ACC-T2');
      const created = await createLinks(source, [
        { targetProductId: t1, kind: 'accessory' },
        { targetProductId: t2, kind: 'accessory' },
      ]);
      expect(created.statusCode, created.body).toBe(201);
      const rows = (created.json() as { data: LinkRow[] }).data;
      expect(rows.map((r) => r.kind)).toEqual(['accessory', 'accessory']);

      const listed = await listAdmin(source, 'accessory');
      expect(listed.map((r) => r.targetProductId)).toEqual([t1, t2]);
      expect((await listAdmin(source)).map((r) => r.kind)).toEqual(['accessory', 'accessory']);

      const id1 = rows.find((r) => r.targetProductId === t1)!.id;
      const id2 = rows.find((r) => r.targetProductId === t2)!.id;
      const reorder = await h.app.inject({
        method: 'PUT',
        url: `/api/v1/admin/catalog/products/${source}/links/accessory/order`,
        payload: { linkIds: [id2, id1] },
        cookies: adminCookie,
      });
      expect(reorder.statusCode, reorder.body).toBe(200);
      expect((await listAdmin(source, 'accessory')).map((r) => r.id)).toEqual([id2, id1]);

      const del = await h.app.inject({
        method: 'DELETE',
        url: `/api/v1/admin/catalog/products/${source}/links/${id1}`,
        cookies: adminCookie,
      });
      expect(del.statusCode).toBe(204);
      expect((await listAdmin(source)).map((r) => r.id)).toEqual([id2]);
    });

    it('creating an accessory link writes one audit entry carrying the kind; catalog:read alone gets 403', async () => {
      const source = await createProduct('ACC-AUD-S');
      const target = await createProduct('ACC-AUD-T');
      const created = await createLinks(source, [{ targetProductId: target, kind: 'accessory' }]);
      expect(created.statusCode, created.body).toBe(201);
      const linkId = (created.json() as { data: LinkRow[] }).data[0]!.id;
      const entries = await h.em().fork().find(AuditLogEntry, { action: 'product_link.bulk_create', objectId: source });
      expect(entries).toHaveLength(1);
      expect(entries[0]!.stateAfter).toMatchObject({ sourceProductId: source, count: 1, kinds: ['accessory'] });
      // The Command's entry is the only one: the route records none of its own about the link (issue #2474).
      expect(await h.em().fork().find(AuditLogEntry, { objectId: linkId })).toHaveLength(0);

      const refused = await h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/catalog/products/${source}/links`,
        payload: { links: [{ targetProductId: await createProduct('ACC-AUD-T2'), kind: 'accessory' }] },
        cookies: readOnly.cookies,
      });
      expect(refused.statusCode).toBe(403);
    });

    it('the same target may be both cross_sell and accessory', async () => {
      const source = await createProduct('ACC-BOTH-S');
      const target = await createProduct('ACC-BOTH-T');
      const created = await createLinks(source, [
        { targetProductId: target, kind: 'cross_sell' },
        { targetProductId: target, kind: 'accessory' },
      ]);
      expect(created.statusCode, created.body).toBe(201);
      expect((await listAdmin(source)).map((r) => r.kind).sort()).toEqual(['accessory', 'cross_sell']);
      expect((await listAdmin(source, 'cross_sell')).map((r) => r.targetProductId)).toEqual([target]);
    });

    it('product duplication copies accessory links', async () => {
      const source = await createProduct('ACC-DUP-S');
      const target = await createProduct('ACC-DUP-T');
      expect((await createLinks(source, [{ targetProductId: target, kind: 'accessory' }])).statusCode).toBe(201);
      const dup = await h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/catalog/products/${source}/duplicate`,
        payload: {},
        cookies: adminCookie,
      });
      expect(dup.statusCode, dup.body).toBe(201);
      const copyId = (dup.json() as { data: { id: string } }).data.id;
      const copied = await listAdmin(copyId);
      expect(copied.map((r) => [r.kind, r.targetProductId])).toEqual([['accessory', target]]);
    });

    it('listAccessoryLinksBySourceIds returns accessory links only, by position', async () => {
      const a = await createProduct('ACC-PORT-A');
      const b = await createProduct('ACC-PORT-B');
      const t1 = await createProduct('ACC-PORT-T1');
      const t2 = await createProduct('ACC-PORT-T2');
      expect(
        (
          await createLinks(a, [
            { targetProductId: t2, kind: 'accessory' },
            { targetProductId: t1, kind: 'accessory' },
            { targetProductId: t1, kind: 'related' },
          ])
        ).statusCode,
      ).toBe(201);
      expect((await createLinks(b, [{ targetProductId: t1, kind: 'accessory' }])).statusCode).toBe(201);
      const port = h.container.resolve<CatalogProductReadPort>('catalogProductReadPort');
      const rows = await port.listAccessoryLinksBySourceIds([a, b]);
      expect(rows.filter((r) => r.sourceProductId === a).map((r) => [r.targetProductId, r.position])).toEqual([
        [t2, 0],
        [t1, 1],
      ]);
      expect(rows.filter((r) => r.sourceProductId === b).map((r) => r.targetProductId)).toEqual([t1]);
      expect(Object.keys(rows[0]!).sort()).toEqual(['id', 'position', 'sourceProductId', 'targetProductId']);
      expect(await port.listAccessoryLinksBySourceIds([])).toEqual([]);
    });

    /**
     * FR-035 canary (S3). One accessory link is seeded beside a `related` link to the same target, so
     * every reader below that answers the related link proves the target is visible to it, and the
     * accessory's absence is the kind filter and nothing else.
     *
     * The non-admin readers of `product_links`, from a grep of `listForStorefront` and
     * `listLinksBySourceIds` callers at build time: the public `/links` route and the PDP detail (both
     * `ProductLinkService.listForStorefront`), the API-key external detail (the PDP detail decorated),
     * the cart up-sell strip (`listLinksBySourceIds(…, 'up_sell')`), and the published ports
     * `catalogProductReadPort.listLinksBySourceIds` and `productLinkService.listForAdmin`. No search
     * document or product feed reads links.
     */
    // Review fix round 1 (finding 2) — the published port answers for an accessory link as for one that
    // does not exist; the admin route still removes it.
    it('the productLinkService port removeLink refuses an accessory link as not found; the admin route removes it', async () => {
      const source = await createProduct('ACC-PORT-S');
      const target = await createProduct('ACC-PORT-T');
      const created = await createLinks(source, [
        { targetProductId: target, kind: 'accessory' },
        { targetProductId: target, kind: 'related' },
      ]);
      expect(created.statusCode, created.body).toBe(201);
      const rows = (created.json() as { data: LinkRow[] }).data;
      const accessoryId = rows.find((r) => r.kind === 'accessory')!.id;
      const relatedId = rows.find((r) => r.kind === 'related')!.id;
      const port = h.container.resolve<CatalogProductLinkPort>('productLinkService');

      const missing = await port.removeLink(source, '00000000-0000-4000-8000-00000000dead').then(() => null, (e: unknown) => e);
      const accessory = await port.removeLink(source, accessoryId).then(() => null, (e: unknown) => e);
      const shape = (e: unknown) => ({
        statusCode: (e as { statusCode?: number }).statusCode,
        code: (e as { code?: string }).code,
        message: String((e as Error).message).replace(/"[0-9a-f-]{36}"/, '"<id>"'),
      });
      expect(shape(missing)).toMatchObject({ statusCode: 404, code: ERROR_CODES.PRODUCT_LINK_NOT_FOUND });
      expect(shape(accessory)).toEqual(shape(missing));
      expect((await listAdmin(source, 'accessory')).map((r) => r.id)).toEqual([accessoryId]);

      await port.removeLink(source, relatedId);
      expect((await listAdmin(source, 'related')).map((r) => r.id)).toEqual([]);

      const del = await h.app.inject({
        method: 'DELETE',
        url: `/api/v1/admin/catalog/products/${source}/links/${accessoryId}`,
        cookies: adminCookie,
      });
      expect(del.statusCode, del.body).toBe(204);
      expect(await listAdmin(source)).toEqual([]);
    });

    // Upstream review of the PR (should-fix 3) — the published port writes the public kinds only. A
    // caller that casts past `ProductLinkKind` is refused before anything is written, the whole batch
    // with it, rather than having the accessory row written and only left out of the answer.
    it('the productLinkService port bulkCreate refuses a non-public kind with 400 VALIDATION_FAILED and writes nothing', async () => {
      const source = await createProduct('ACC-PORT-BC-S');
      const target = await createProduct('ACC-PORT-BC-T');
      const port = h.container.resolve<CatalogProductLinkPort>('productLinkService');
      const inputs = [
        { targetProductId: target, kind: 'related' },
        { targetProductId: target, kind: 'accessory' },
      ] as unknown as Parameters<CatalogProductLinkPort['bulkCreate']>[1];

      const error = await port.bulkCreate(source, inputs).then(() => null, (e: unknown) => e);
      expect(error).toMatchObject({
        statusCode: 400,
        code: ERROR_CODES.VALIDATION_FAILED,
        details: [{ path: 'links[1].kind' }],
      });
      expect(await listAdmin(source)).toEqual([]);

      // The positive control: a public kind is still written through the port.
      const written = await port.bulkCreate(source, [{ targetProductId: target, kind: 'related' }]);
      expect(written.map((r) => r.kind)).toEqual(['related']);
    });

    describe('FR-035 accessory never leaves admin', () => {
      const SOURCE = SEED_PRODUCT_101_ID;
      const TARGET = SEED_PRODUCT_103_ID;
      let apiToken: string;

      beforeAll(async () => {
        const em = h.em().fork();
        await em.nativeDelete(ProductLink, { sourceProductId: SOURCE, targetProductId: TARGET, kind: { $in: ['related', 'accessory'] } });
        await em.persist([
          em.create(ProductLink, { sourceProductId: SOURCE, targetProductId: TARGET, kind: 'related' }),
          em.create(ProductLink, { sourceProductId: SOURCE, targetProductId: TARGET, kind: 'accessory' }),
        ]).flush();
        const key = await h.app.inject({
          method: 'POST',
          url: '/api/v1/admin/api-keys',
          payload: { name: 'FR-035 canary reader', scopes: ['catalog:read'] },
          cookies: adminCookie,
        });
        expect(key.statusCode, key.body).toBe(201);
        apiToken = (key.json() as { data: { bearerToken: string } }).data.bearerToken;
      });

      afterAll(async () => {
        await h.em().fork().nativeDelete(ProductLink, {
          sourceProductId: SOURCE,
          targetProductId: TARGET,
          kind: { $in: ['related', 'accessory'] },
        });
      });

      const kindsIn = (links: Record<string, Array<{ kind?: string; product: { id: string } }>>) =>
        Object.entries(links).flatMap(([group, rows]) => rows.map((r) => `${group}:${r.kind ?? '-'}:${r.product.id}`));

      it('the admin route lists both kinds (the positive control)', async () => {
        const kinds = (await listAdmin(SOURCE)).filter((r) => r.targetProductId === TARGET).map((r) => r.kind);
        expect(kinds.sort()).toEqual(['accessory', 'related']);
      });

      it('public /links without kind returns the related link and no accessory; ?kind=accessory → 400', async () => {
        const res = await h.app.inject({ method: 'GET', url: `/api/v1/catalog/products/${SOURCE}/links` });
        expect(res.statusCode, res.body).toBe(200);
        const rows = (res.json() as { data: Array<{ kind: string; product: { id: string } }> }).data;
        expect(rows.filter((r) => r.product.id === TARGET).map((r) => r.kind)).toEqual(['related']);
        expect(rows.some((r) => (r.kind as string) === 'accessory')).toBe(false);

        const refused = await h.app.inject({ method: 'GET', url: `/api/v1/catalog/products/${SOURCE}/links?kind=accessory` });
        expect(refused.statusCode).toBe(400);
      });

      it('the public product detail links carry no accessory', async () => {
        const res = await h.app.inject({ method: 'GET', url: '/api/v1/catalog/products/example-simple-product' });
        expect(res.statusCode, res.body).toBe(200);
        const links = (res.json() as { data: { links: Record<string, Array<{ kind?: string; product: { id: string } }>> } }).data.links;
        const entries = kindsIn(links).filter((e) => e.endsWith(TARGET));
        expect(entries).toEqual(['related:related:' + TARGET]);
        expect(Object.keys(links).sort()).toEqual(['crossSell', 'related', 'upSell']);
      });

      it('the API-key external detail carries no accessory', async () => {
        const res = await h.app.inject({
          method: 'GET',
          url: '/api/v1/external/catalog/products/example-simple-product',
          headers: { authorization: `Bearer ${apiToken}` },
        });
        expect(res.statusCode, res.body).toBe(200);
        const links = (res.json() as { data: { links?: Record<string, Array<{ kind?: string; product: { id: string } }>> } }).data.links;
        expect(links).toBeDefined();
        expect(kindsIn(links!).filter((e) => e.endsWith(TARGET))).toEqual(['related:related:' + TARGET]);
        expect(JSON.stringify(links)).not.toContain('accessory');
      });

      it('catalogProductReadPort.listLinksBySourceIds returns no accessory, with or without a kind', async () => {
        const port = h.container.resolve<CatalogProductReadPort>('catalogProductReadPort');
        const all = (await port.listLinksBySourceIds([SOURCE])).filter((r) => r.targetProductId === TARGET);
        expect(all.map((r) => r.kind)).toEqual(['related']);
        expect((await port.listLinksBySourceIds([SOURCE], 'related')).some((r) => r.targetProductId === TARGET)).toBe(true);
      });

      it('the productLinkService port listForAdmin returns no accessory', async () => {
        const port = h.container.resolve<CatalogProductLinkPort>('productLinkService');
        const rows = (await port.listForAdmin(SOURCE)).filter((r) => r.targetProductId === TARGET);
        expect(rows.map((r) => r.kind)).toEqual(['related']);
      });

      it('productLinkKindSchema still has exactly three members', () => {
        expect(productLinkKindSchema.options).toEqual(['related', 'up_sell', 'cross_sell']);
      });
    });
  });
});
