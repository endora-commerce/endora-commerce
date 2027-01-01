import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/208-quote-line-editing/` (`contracts/catalog.md` §3) — `GET /attributes/by-flag` answers, beside
 * `id`, `key`, `label`, `labelDefault` and `valueType`, two additive fields the admin picker's attribute
 * filter bar reads:
 *
 *  - `isVariantAxis` on every row (it groups the filters into *Product* and *Variant*);
 *  - `options: [{ value, label, labelDefault }]` on a `select`, `multiselect` or `enum` row, in the
 *    attribute's option order; other types carry no `options`.
 */
describe('GET /attributes/by-flag — isVariantAxis and options (spec 208)', () => {
  let h: BackendServerHandle;
  const admin = { b2b_session: 'stub-admin-session' };
  const k = `t208bf_${randomUUID().replace(/-/g, '').slice(0, 8)}`;

  beforeAll(async () => {
    h = await setupBackendServer();
    const create = async (key: string, valueType: string, axis: boolean, options: string[] = []) => {
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/catalog/attributes',
        cookies: admin,
        payload: {
          key,
          label: { 'en-US': `${key} label` },
          labelDefault: key,
          valueType,
          isSearchable: false,
          isFilterable: true,
          isVariantAxis: axis,
          ...(options.length > 0
            ? { options: options.map((value) => ({ value, labelDefault: value.toUpperCase(), label: { 'pl-PL': `${value}-pl` }, isDefault: false })) }
            : {}),
        },
      });
      expect(res.statusCode, res.body).toBe(201);
    };
    await create(`${k}_size`, 'select', true, ['s', 'm', 'l']);
    await create(`${k}_finish`, 'multiselect', false, ['oak', 'ash']);
    await create(`${k}_brand`, 'string', false);
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  type Row = {
    id: string;
    key: string;
    label: Record<string, string>;
    labelDefault: string;
    valueType: string;
    isVariantAxis: boolean;
    options?: Array<{ value: string; label: Record<string, string>; labelDefault: string }>;
  };
  const rows = async (): Promise<Row[]> => {
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/admin/catalog/attributes/by-flag?flag=isFilterable', cookies: admin });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: { items: Row[] } }).data.items.filter((r) => r.key.startsWith(k));
  };

  it('every row carries isVariantAxis', async () => {
    const byKey = new Map((await rows()).map((r) => [r.key, r]));
    expect(byKey.get(`${k}_size`)?.isVariantAxis).toBe(true);
    expect(byKey.get(`${k}_finish`)?.isVariantAxis).toBe(false);
    expect(byKey.get(`${k}_brand`)?.isVariantAxis).toBe(false);
  });

  it('a select or multiselect row carries its options in order; another type carries none', async () => {
    const byKey = new Map((await rows()).map((r) => [r.key, r]));
    expect(byKey.get(`${k}_size`)?.options).toEqual([
      { value: 's', label: { 'pl-PL': 's-pl' }, labelDefault: 'S' },
      { value: 'm', label: { 'pl-PL': 'm-pl' }, labelDefault: 'M' },
      { value: 'l', label: { 'pl-PL': 'l-pl' }, labelDefault: 'L' },
    ]);
    expect(byKey.get(`${k}_finish`)?.options?.map((o) => o.value)).toEqual(['oak', 'ash']);
    expect(byKey.get(`${k}_brand`)).not.toHaveProperty('options');
  });

  it('keeps the existing fields', async () => {
    const size = (await rows()).find((r) => r.key === `${k}_size`)!;
    // `adminAccess` is issue #1336's additive field (the bulk edit dialog offers only `edit`).
    expect(Object.keys(size).sort()).toEqual(['adminAccess', 'id', 'isVariantAxis', 'key', 'label', 'labelDefault', 'options', 'valueType']);
    expect(size.labelDefault).toBe(`${k}_size`);
  });
});
