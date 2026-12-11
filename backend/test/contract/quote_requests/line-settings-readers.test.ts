import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SalesChannel, Setting, SettingValue } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * `specs/208-quote-line-editing/` (data-model §1.5; N-03) — the readers `quote_requests` hands its
 * routes for the two line settings read the **platform-wide** value: the manifest defaults before
 * any write, the all-channels value after one, and never a per-channel row, which the validator
 * refuses to write and a seeded one must not change. Reached through the module's own container
 * registration, which is what its plugin options call.
 */
interface LineSettingsReaders {
  lineAttributeColumns(): Promise<string[]>;
  kindAttribute(): Promise<string>;
}
const COLUMNS = 'quote_requests.line_attribute_columns';
const KIND = 'quote_requests.kind_attribute';
const PREFIX = 'trd_';
const admin = { b2b_session: 'stub-admin-session' };

describe('quote_requests line settings — readers', () => {
  let h: BackendServerHandle;
  let readers: LineSettingsReaders;

  const createAttribute = async (key: string, valueType: string, withOptions: boolean): Promise<void> => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/catalog/attributes',
      cookies: admin,
      payload: {
        key,
        label: { 'en-US': key },
        labelDefault: key,
        valueType,
        isSearchable: false,
        isFilterable: false,
        isVariantAxis: false,
        ...(withOptions ? { options: [{ value: 'a', labelDefault: 'A', label: {}, isDefault: false }] } : {}),
      },
    });
    expect(res.statusCode, res.body).toBe(201);
  };

  const clear = async (): Promise<void> => {
    const em = h.em().fork();
    for (const setting of await em.find(Setting, { code: { $in: [COLUMNS, KIND] } })) {
      for (const value of await em.find(SettingValue, { setting })) em.remove(value);
      setting.globalValue = null;
    }
    await em.flush();
    await h.settings.cache.invalidate(COLUMNS);
    await h.settings.cache.invalidate(KIND);
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    readers = h.container.resolve<LineSettingsReaders>('quoteLineSettingsReaders');
    await createAttribute(`${PREFIX}width`, 'string', false);
    await createAttribute(`${PREFIX}height`, 'number', false);
    await createAttribute(`${PREFIX}kind`, 'select', true);
  }, 60_000);

  afterAll(async () => {
    await clear();
    for (const key of ['width', 'height', 'kind']) {
      await h.app.inject({ method: 'DELETE', url: `/api/v1/admin/catalog/attributes/${PREFIX}${key}`, cookies: admin });
    }
    await teardownBackendServer(h);
  });

  beforeEach(clear);

  it('returns no columns and no kind attribute before any write', async () => {
    expect(await readers.lineAttributeColumns()).toEqual([]);
    expect(await readers.kindAttribute()).toBe('');
  });

  it('returns the all-channels value after a write: the stored order and the kind key', async () => {
    const columns = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/admin/settings/${COLUMNS}/value`,
      cookies: admin,
      payload: { scope: 'all', value: [`${PREFIX}height`, `${PREFIX}width`] },
    });
    expect(columns.statusCode, columns.body).toBe(200);
    const kind = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/admin/settings/${KIND}/value`,
      cookies: admin,
      payload: { scope: 'all', value: `${PREFIX}kind` },
    });
    expect(kind.statusCode, kind.body).toBe(200);

    expect(await readers.lineAttributeColumns()).toEqual([`${PREFIX}height`, `${PREFIX}width`]);
    expect(await readers.kindAttribute()).toBe(`${PREFIX}kind`);
  });

  it('ignores a per-channel row seeded directly (N-03)', async () => {
    const em = h.em().fork();
    const channels = await em.find(SalesChannel, {});
    expect(channels.length).toBeGreaterThan(0);
    for (const code of [COLUMNS, KIND]) {
      const setting = await em.findOneOrFail(Setting, { code });
      for (const channel of channels) {
        em.create(SettingValue, {
          setting,
          salesChannel: channel,
          value: code === COLUMNS ? [`${PREFIX}width`] : `${PREFIX}kind`,
        });
      }
    }
    await em.flush();
    await h.settings.cache.invalidate(COLUMNS);
    await h.settings.cache.invalidate(KIND);

    expect(await readers.lineAttributeColumns()).toEqual([]);
    expect(await readers.kindAttribute()).toBe('');
  });
});
