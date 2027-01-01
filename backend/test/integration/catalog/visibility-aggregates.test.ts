import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { Product, ProductValueOverride } from '../../helpers/package-entities.js';
import {
  setupCatalogVisibilityFixture,
  type CatalogVisibilityFixture,
} from '../../helpers/catalog-visibility-fixture.js';
import { ADMIN, flagsOf, settleFlags } from '../product_visibility_rules/fixtures.js';
import { withModuleOff } from '../../helpers/off-state.js';

/**
 * Spec 202 T047 — FR-031, threat model TM-6: no catalog admin answer counts a product hidden from
 * a restricted caller. An attribute set's `productCount` (list and detail), an attribute's usage
 * and its scope-change preview are counted over visible products only; the platform
 * administrator's counts are unchanged; so is an attachment type's `usageCount` (list and update
 * answer). The attribute set, attribute, attribute option and attachment type deletes still refuse
 * while any product uses them, and give a restricted caller that refusal without a count.
 *
 * The category tree carries no product count on an admin route (`catalogCategoryReadPort`'s
 * `countLiveProductsByCategory` is a system read), so there is none to narrow here.
 */
const C = '/api/v1/admin/catalog';

describe('catalog admin aggregates — counted over visible products (spec 202, T047)', () => {
  let h: BackendServerHandle;
  let fx: CatalogVisibilityFixture;
  let setId: string;
  let hiddenId: string;
  let shownId: string;
  const attributeKey = `vis_agg_${randomUUID().slice(0, 6)}`;

  const get = async (url: string, cookies: Record<string, string>) => {
    const res = await h.app.inject({ method: 'GET', url, cookies });
    return { status: res.statusCode, body: res.body ? res.json() : null, raw: res.body };
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = await setupCatalogVisibilityFixture(h);
    const created = await h.app.inject({
      method: 'POST',
      url: `${C}/attribute-sets`,
      cookies: ADMIN,
      payload: { code: `vis_agg_${randomUUID().slice(0, 6)}`, name: { 'en-US': 'Visibility aggregates' } },
    });
    expect(created.statusCode, created.body).toBe(201);
    setId = created.json().data.id;
    const attribute = await h.app.inject({
      method: 'POST',
      url: `${C}/attributes`,
      cookies: ADMIN,
      payload: {
        key: attributeKey,
        label: { 'en-US': 'Visibility aggregate' },
        labelDefault: 'Visibility aggregate',
        type: 'input',
        isSearchable: false,
        isFilterable: false,
        isVariantAxis: false,
        scopable: true,
      },
    });
    expect(attribute.statusCode, attribute.body).toBe(201);

    // Two products of the set, both holding the attribute and a channel override of it: one priced
    // (visible to the restricted role), one not.
    const em = h.em();
    const stamp = randomUUID().slice(0, 8);
    const make = (sku: string) =>
      em.create(Product, {
        sku: `${sku}-${stamp}`,
        slug: `${sku.toLowerCase()}-${stamp}`,
        type: 'simple',
        status: 'active',
        name: `${sku} ${stamp}`,
        description: sku,
        visibility: 'public',
        attributeSetId: setId,
        attributeValues: { [attributeKey]: 'x' },
      });
    const shown = make('AGV');
    const hidden = make('AGH');
    await em.persist([shown, hidden]).flush();
    hiddenId = hidden.id;
    shownId = shown.id;
    for (const product of [shown, hidden]) {
      em.create(ProductValueOverride, {
        productId: product.id,
        attributeKey,
        channelId: fx.f.channels.CH1.id,
        value: { v: 'y' },
      });
    }
    await em.flush();
    await fx.f.setBase({ id: shown.id }, { product: [{ minQuantity: 1, maxQuantity: null, amount: '3' }], variants: {} });
    await flagsOf(h).requestRebuild(['PLN']);
    await settleFlags(h);
  }, 5 * 60_000);

  afterAll(async () => {
    await fx?.teardown();
    await teardownBackendServer(h);
  });

  it('an attribute set\'s productCount — list and detail', async () => {
    const countIn = async (cookies: Record<string, string>) => {
      const list = await get(`${C}/attribute-sets`, cookies);
      expect(list.status, list.raw).toBe(200);
      const row = list.body.data.find((s: { id: string }) => s.id === setId);
      const detail = await get(`${C}/attribute-sets/${setId}`, cookies);
      expect(detail.status, detail.raw).toBe(200);
      return { list: row.productCount as number, detail: detail.body.data.productCount as number };
    };
    expect(await countIn(ADMIN)).toEqual({ list: 2, detail: 2 });
    expect(await countIn(fx.restricted.cookies)).toEqual({ list: 1, detail: 1 });
    expect(await countIn(fx.noCategory.cookies)).toEqual({ list: 0, detail: 0 });
  });

  it('the set\'s "still in use" refusal gives a restricted caller no count; the platform administrator keeps it', async () => {
    const del = (cookies: Record<string, string>) => h.app.inject({ method: 'DELETE', url: `${C}/attribute-sets/${setId}`, cookies });
    const admin = await del(ADMIN);
    expect(admin.statusCode, admin.body).toBe(409);
    expect(admin.json().error.code).toBe('ATTRIBUTE_SET_IN_USE');
    expect(admin.json().error.details).toEqual([{ path: 'productCount', issue: '2' }]);
    for (const role of [fx.restricted, fx.noCategory]) {
      const res = await del(role.cookies);
      // Still refused while any product — a hidden one included — uses the set.
      expect(res.statusCode, res.body).toBe(409);
      const error = res.json().error;
      expect(error.code).toBe('ATTRIBUTE_SET_IN_USE');
      expect(error.details ?? null).toBeNull();
      expect(String(error.message)).not.toMatch(/\d/);
    }
    expect((await get(`${C}/attribute-sets/${setId}`, ADMIN)).status).toBe(200);
  });

  it.each(['deactivated', 'platform-unavailable'] as const)(
    'while %s: the restricted caller\'s set delete refusal carries the count, as before (FR-073)',
    async (axis) => {
      await withModuleOff('product_visibility_rules', axis, async () => {
        const res = await h.app.inject({ method: 'DELETE', url: `${C}/attribute-sets/${setId}`, cookies: fx.restricted.cookies });
        expect(res.statusCode, res.body).toBe(409);
        expect(res.json().error.details).toEqual([{ path: 'productCount', issue: '2' }]);
      });
    },
  );

  it('an attribute\'s usage counts visible products only', async () => {
    const admin = await get(`${C}/attributes/${attributeKey}/usage`, ADMIN);
    const restricted = await get(`${C}/attributes/${attributeKey}/usage`, fx.restricted.cookies);
    const none = await get(`${C}/attributes/${attributeKey}/usage`, fx.noCategory.cookies);
    expect(admin.status, admin.raw).toBe(200);
    expect(admin.body.data.productValueCount).toBe(2);
    expect(restricted.body.data.productValueCount).toBe(1);
    expect(none.body.data.productValueCount).toBe(0);
  });

  it('the attribute delete refusal gives a restricted caller no product count; the platform administrator keeps it', async () => {
    const del = (cookies: Record<string, string>) =>
      h.app.inject({ method: 'DELETE', url: `${C}/attributes/${attributeKey}`, cookies });
    const admin = await del(ADMIN);
    expect(admin.statusCode, admin.body).toBe(409);
    expect(admin.json().error.code).toBe('ATTRIBUTE_IN_USE');
    expect(admin.json().error.details).toMatchObject({ code: 'products', attributeKey, productCount: 2 });
    for (const role of [fx.restricted, fx.noCategory]) {
      const res = await del(role.cookies);
      // Still refused while any product — a hidden one included — uses the attribute.
      expect(res.statusCode, res.body).toBe(409);
      const error = res.json().error;
      expect(error.code).toBe('ATTRIBUTE_IN_USE');
      expect(error.details).toEqual({ code: 'products_uncounted', attributeKey });
      expect(String(error.message).split(attributeKey).join('')).not.toMatch(/\d/);
    }
    expect((await get(`${C}/attributes/${attributeKey}/usage`, ADMIN)).status).toBe(200);
  });

  it.each(['deactivated', 'platform-unavailable'] as const)(
    'while %s: the restricted caller\'s delete refusal carries the count, as before (FR-073)',
    async (axis) => {
      await withModuleOff('product_visibility_rules', axis, async () => {
        const res = await h.app.inject({ method: 'DELETE', url: `${C}/attributes/${attributeKey}`, cookies: fx.restricted.cookies });
        expect(res.statusCode, res.body).toBe(409);
        expect(res.json().error.details).toMatchObject({ code: 'products', attributeKey, productCount: 2 });
      });
    },
  );

  describe('an attachment type used by a visible and a hidden product', () => {
    const T = `${C}/attachment-types`;
    let typeId: string;
    let typeCode: string;

    beforeAll(async () => {
      typeCode = `vis_att_${randomUUID().slice(0, 6)}`;
      const created = await h.app.inject({ method: 'POST', url: T, cookies: ADMIN, payload: { code: typeCode, name: { 'en-US': 'Visibility' } } });
      expect(created.statusCode, created.body).toBe(201);
      typeId = created.json().data.id;
      const conn = h.em().getConnection();
      const assetId = randomUUID();
      await conn.execute(
        `insert into assets (id, kind, filename, mime_type, size_bytes, storage_url, created_at, updated_at)
         values (?, 'pdf', 'vis.pdf', 'application/pdf', 1024, 'https://cdn.test/vis.pdf', now(), now())`,
        [assetId],
      );
      for (const productId of [shownId, hiddenId]) {
        await conn.execute(
          `insert into product_attachments (id, product_id, asset_id, attachment_type_id, name, position, hidden, created_at, updated_at)
           values (?, ?, ?, ?, 'Sheet', 0, false, now(), now())`,
          [randomUUID(), productId, assetId, typeId],
        );
      }
    });

    const usageIn = async (cookies: Record<string, string>) => {
      const list = await get(T, cookies);
      expect(list.status, list.raw).toBe(200);
      const patched = await h.app.inject({ method: 'PATCH', url: `${T}/${typeId}`, cookies, payload: { position: 3 } });
      expect(patched.statusCode, patched.body).toBe(200);
      return {
        list: (list.body.data as Array<{ id: string; usageCount: number }>).find((t) => t.id === typeId)!.usageCount,
        patch: patched.json().data.usageCount as number,
      };
    };

    it('usageCount counts visible products\' attachments only, in the list and the update answer', async () => {
      expect(await usageIn(ADMIN)).toEqual({ list: 2, patch: 2 });
      expect(await usageIn(fx.restricted.cookies)).toEqual({ list: 1, patch: 1 });
      expect(await usageIn(fx.noCategory.cookies)).toEqual({ list: 0, patch: 0 });
    });

    it('the "still in use" refusal gives a restricted caller no count; the platform administrator keeps it', async () => {
      const del = (cookies: Record<string, string>) => h.app.inject({ method: 'DELETE', url: `${T}/${typeId}`, cookies });
      const admin = await del(ADMIN);
      expect(admin.statusCode, admin.body).toBe(409);
      expect(admin.json().error.code).toBe('ATTACHMENT_TYPE_IN_USE');
      expect(admin.json().error.details).toEqual([{ path: 'usageCount', issue: '2' }]);
      for (const role of [fx.restricted, fx.noCategory]) {
        const res = await del(role.cookies);
        expect(res.statusCode, res.body).toBe(409);
        const error = res.json().error;
        expect(error.code).toBe('ATTACHMENT_TYPE_IN_USE');
        expect(error.details ?? null).toBeNull();
        expect(String(error.message).split(typeCode).join('')).not.toMatch(/\d/);
      }
      expect((await get(T, ADMIN)).body.data.some((t: { id: string }) => t.id === typeId)).toBe(true);
    });

    it.each(['deactivated', 'platform-unavailable'] as const)(
      'while %s: the restricted caller\'s counts and refusal are the platform administrator\'s (FR-073)',
      async (axis) => {
        await withModuleOff('product_visibility_rules', axis, async () => {
          expect(await usageIn(fx.restricted.cookies)).toEqual({ list: 2, patch: 2 });
          const res = await h.app.inject({ method: 'DELETE', url: `${T}/${typeId}`, cookies: fx.restricted.cookies });
          expect(res.statusCode, res.body).toBe(409);
          expect(res.json().error.details).toEqual([{ path: 'usageCount', issue: '2' }]);
        });
      },
    );
  });

  describe('an attribute option still carried by a hidden product', () => {
    let optionUrl: string;
    let optionKey: string;
    const VALUE = 'matte';

    beforeAll(async () => {
      optionKey = `vis_opt_${randomUUID().slice(0, 6)}`;
      const created = await h.app.inject({
        method: 'POST',
        url: `${C}/attributes`,
        cookies: ADMIN,
        payload: {
          key: optionKey,
          label: { 'en-US': 'Visibility option' },
          labelDefault: 'Visibility option',
          type: 'select',
          isSearchable: false,
          isFilterable: false,
          isVariantAxis: false,
          options: [{ value: VALUE, labelDefault: 'Matte' }],
        },
      });
      expect(created.statusCode, created.body).toBe(201);
      const attributeId = created.json().data.id as string;
      const options = await get(`${C}/attributes/${attributeId}/options`, ADMIN);
      const option = (options.body.data.items as Array<{ id: string; value: string }>).find((o) => o.value === VALUE)!;
      optionUrl = `${C}/attributes/${attributeId}/options/${option.id}`;
      // Only the product hidden from the restricted role carries it.
      await h
        .em()
        .getConnection()
        .execute(`update "products" set "attribute_values" = "attribute_values" || jsonb_build_object(?::text, ?::text) where "id" = ?`, [
          optionKey,
          VALUE,
          hiddenId,
        ]);
    });

    it('the option delete refusal gives a restricted caller no product count; the platform administrator keeps it', async () => {
      const del = (cookies: Record<string, string>) => h.app.inject({ method: 'DELETE', url: optionUrl, cookies });
      const admin = await del(ADMIN);
      expect(admin.statusCode, admin.body).toBe(409);
      expect(admin.json().error.code).toBe('ATTRIBUTE_OPTION_IN_USE');
      expect(admin.json().error.details).toEqual({ code: 'products', attributeKey: optionKey, value: VALUE, productCount: 1 });
      for (const role of [fx.restricted, fx.noCategory]) {
        const res = await del(role.cookies);
        // Still refused: a product — here a hidden one — carries the option.
        expect(res.statusCode, res.body).toBe(409);
        const error = res.json().error;
        expect(error.code).toBe('ATTRIBUTE_OPTION_IN_USE');
        expect(error.details).toEqual({ attributeKey: optionKey, value: VALUE });
        expect(String(error.message).split(optionKey).join('')).not.toMatch(/\d/);
      }
    });

    it.each(['deactivated', 'platform-unavailable'] as const)(
      'while %s: the restricted caller\'s option delete refusal carries the count, as before (FR-073)',
      async (axis) => {
        await withModuleOff('product_visibility_rules', axis, async () => {
          const res = await h.app.inject({ method: 'DELETE', url: optionUrl, cookies: fx.restricted.cookies });
          expect(res.statusCode, res.body).toBe(409);
          expect(res.json().error.details).toEqual({ code: 'products', attributeKey: optionKey, value: VALUE, productCount: 1 });
        });
      },
    );
  });

  it('an attribute\'s scope-change preview counts visible products\' overrides only', async () => {
    const url = `${C}/attributes/${attributeKey}/scope-change-preview?scopable=false`;
    const admin = await get(url, ADMIN);
    const restricted = await get(url, fx.restricted.cookies);
    const none = await get(url, fx.noCategory.cookies);
    expect(admin.status, admin.raw).toBe(200);
    expect(admin.body.data.orphanedOverrides).toBe(2);
    expect(restricted.body.data.orphanedOverrides).toBe(1);
    expect(none.body.data).toEqual({ orphanedOverrides: 0, byChannel: [] });
  });
});
