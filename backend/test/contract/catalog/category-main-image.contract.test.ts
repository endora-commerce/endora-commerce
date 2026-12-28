import { Asset } from '../../helpers/package-entities.js';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

import { Category } from '../../helpers/package-entities.js';


/**
 * T086 — Contract test: PATCH category with mainImageAssetId.
 *
 * Verifies the admin can set / clear a Category's main image and that
 * deletion of the referenced asset is blocked by the registered descriptor.
 */

describe('category main image (T086)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer({ seed: 'us1-catalog' });
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const adminCookie = { b2b_session: 'stub-admin-session' };

  it('PATCH /admin/catalog/categories/:id with mainImageAssetId persists the link + blocks asset deletion', async () => {
    // Seed an asset.
    const em = h.em();
    const asset = em.create(Asset, {
      kind: 'image',
      filename: 'cat-banner.png',
      mimeType: 'image/png',
      sizeBytes: '0',
      storageUrl: 'https://example.com/banner.png',
      storageLocator: 'https://example.com/banner.png',
      storageBackend: 'legacy',
      visibility: 'public',
    });
    await em.persist(asset).flush();

    // Pick a category from the seed.
    const category = await em.findOneOrFail(Category, { deletedAt: null });
    const r = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/catalog/categories/${category.id}`,
      headers: { 'content-type': 'application/json' },
      cookies: adminCookie,
      payload: JSON.stringify({ mainImageAssetId: asset.id }),
    });
    expect(r.statusCode).toBe(200);
    const data = (r.json() as { data: { mainImageAssetId: string } }).data;
    expect(data.mainImageAssetId).toBe(asset.id);

    // The image was the only change, so the entry has to show it.
    const entry = await h.em().fork().findOneOrFail(AuditLogEntry, { objectType: 'category', objectId: category.id, action: 'category.update' });
    expect(entry.stateBefore).toMatchObject({ mainImageAssetId: category.mainImageAssetId ?? null });
    expect(entry.stateAfter).toMatchObject({ mainImageAssetId: asset.id });

    // Try to soft-delete the asset → should be blocked by reference protection.
    const del = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/admin/assets/${asset.id}`,
      cookies: adminCookie,
    });
    expect(del.statusCode).toBe(409);
    expect(del.json()).toMatchObject({ error: { code: 'ASSET_REFERENCED' } });

    // Cleanup: clear the main image, then delete asset.
    await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/catalog/categories/${category.id}`,
      headers: { 'content-type': 'application/json' },
      cookies: adminCookie,
      payload: JSON.stringify({ mainImageAssetId: null }),
    });
    const fresh = h.em().fork({ clear: true });
    await fresh.remove(await fresh.findOneOrFail(Asset, { id: asset.id })).flush();
  });
});
