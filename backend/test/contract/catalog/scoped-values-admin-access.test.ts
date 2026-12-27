import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { scopedValuesResponseSchema } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { ADMIN, scopedValuesFixture, type ScopedValuesFixture } from '../../helpers/scoped-values-fixture.js';

/**
 * Issue #1336 on feature 175 (FR-007, FR-036, OD-8) — the product editor honours an attribute's
 * admin access level, so its one read says the level of every attribute it lists. The level is a
 * convenience of the admin panel and nothing else: the editor's save, like every other write path,
 * accepts a value for a `read` or a `hidden` attribute exactly as for an `edit` one.
 */
describe('#1336 — the scoped read carries admin access; the save still writes every level', () => {
  let h: BackendServerHandle;
  let fx: ScopedValuesFixture;
  let editable: string;
  let readOnly: string;
  let hidden: string;
  let productId: string;

  const setAccess = async (key: string, adminAccess: 'read' | 'hidden'): Promise<void> => {
    const res = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/catalog/attributes/${key}`,
      ...ADMIN,
      payload: { adminAccess },
    });
    expect(res.statusCode, res.body).toBe(200);
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = scopedValuesFixture(() => h);
    const channel = await fx.channel(['pl-PL']);
    editable = await fx.attribute({ key: 'aa_material', valueType: 'string', scopable: true });
    readOnly = await fx.attribute({ key: 'aa_erp_code', valueType: 'string', scopable: true });
    hidden = await fx.attribute({ key: 'aa_sync_token', valueType: 'string' });
    await setAccess(readOnly, 'read');
    await setAccess(hidden, 'hidden');
    productId = await fx.product({ channels: [channel], attributeValues: { [readOnly]: 'ERP-1', [hidden]: 'tok-1' } });
  });

  afterAll(async () => {
    if (h) {
      await fx.cleanup();
      await teardownBackendServer(h);
    }
  });

  it('answers each attribute with its level, validated by the response schema', async () => {
    const res = await fx.readRaw(productId);
    expect(res.statusCode, res.body).toBe(200);
    const data = scopedValuesResponseSchema.parse(res.json()).data;
    const level = (key: string) => data.attributes.find((attribute) => attribute.key === key)?.adminAccess;
    expect(level(editable)).toBe('edit');
    expect(level(readOnly)).toBe('read');
    expect(level(hidden)).toBe('hidden');
    // A hidden attribute is still answered in full: the panel, not the API, leaves it out.
    expect(data.attributes.find((attribute) => attribute.key === hidden)?.view.value).toBe('tok-1');
  });

  it('accepts a write to a read-only and to a hidden attribute, as for an editable one (FR-007)', async () => {
    const saved = await fx.save(productId, {}, { attributes: { [readOnly]: 'ERP-2', [hidden]: 'tok-2', [editable]: 'steel' } });
    const value = (key: string) => saved.attributes.find((attribute) => attribute.key === key)?.view.value;
    expect([value(readOnly), value(hidden), value(editable)]).toEqual(['ERP-2', 'tok-2', 'steel']);
    const [row] = await fx.sql<{ values: Record<string, unknown> }>(`select attribute_values as values from products where id = ?`, [productId]);
    expect(row!.values).toMatchObject({ [readOnly]: 'ERP-2', [hidden]: 'tok-2', [editable]: 'steel' });
  });
});
