import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { Setting, SettingValue } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';

/**
 * `specs/208-quote-line-editing/` T037 (FR-026, FR-029; Q-15, Q-17, N-03) — the write rule of
 * `quote_requests.line_attribute_columns` and `quote_requests.kind_attribute`, through the generic
 * settings route (`PUT /api/v1/admin/settings/:code/value`): what a write newly introduces must
 * name a catalogue attribute (the kind: a single-select one), a stored key that has become
 * unavailable is accepted on re-save, and a channel-targeted write is refused.
 */
const COLUMNS = 'quote_requests.line_attribute_columns';
const KIND = 'quote_requests.kind_attribute';
const PREFIX = 't037_';
const admin = { b2b_session: 'stub-admin-session' };

describe('quote_requests line settings — write validation (T037)', () => {
  let h: BackendServerHandle;

  const put = (code: string, payload: Record<string, unknown>) =>
    h.app.inject({ method: 'PUT', url: `/api/v1/admin/settings/${code}/value`, cookies: admin, payload });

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
        ...(withOptions
          ? { options: [{ value: 'a', labelDefault: 'A', label: {}, isDefault: false }, { value: 'b', labelDefault: 'B', label: {}, isDefault: false }] }
          : {}),
      },
    });
    expect(res.statusCode, res.body).toBe(201);
  };

  const deleteAttribute = (key: string) =>
    h.app.inject({ method: 'DELETE', url: `/api/v1/admin/catalog/attributes/${key}`, cookies: admin });

  const stored = async (code: string): Promise<{ global: unknown; rows: number }> => {
    const em = h.em().fork();
    const setting = await em.findOneOrFail(Setting, { code });
    return { global: setting.globalValue ?? null, rows: await em.count(SettingValue, { setting }) };
  };

  const readValue = async (code: string): Promise<unknown> => {
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/settings/${code}`, cookies: admin });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { globalValue: unknown }).globalValue;
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    await createAttribute(`${PREFIX}material`, 'string', false);
    await createAttribute(`${PREFIX}finish`, 'number', false);
    await createAttribute(`${PREFIX}kind_select`, 'select', true);
    await createAttribute(`${PREFIX}kind_enum`, 'enum', true);
    await createAttribute(`${PREFIX}features`, 'multiselect', true);
    await createAttribute(`${PREFIX}doomed`, 'string', false);
  }, 60_000);

  afterAll(async () => {
    for (const key of ['material', 'finish', 'kind_select', 'kind_enum', 'features', 'doomed']) {
      await deleteAttribute(`${PREFIX}${key}`);
    }
    await teardownBackendServer(h);
  });

  beforeEach(async () => {
    const em = h.em().fork();
    for (const setting of await em.find(Setting, { code: { $in: [COLUMNS, KIND] } })) {
      for (const value of await em.find(SettingValue, { setting })) em.remove(value);
      setting.globalValue = null;
    }
    await em.flush();
  });

  describe('columns', () => {
    it('refuses an unknown key newly added, at its position, and stores nothing', async () => {
      const res = await put(COLUMNS, { scope: 'all', value: [`${PREFIX}material`, `${PREFIX}missing`] });
      expect(res.statusCode, res.body).toBe(400);
      const body = res.json() as { error: { code: string; details: { path: string }[] } };
      expect(body.error.code).toBe(ERROR_CODES.VALIDATION_FAILED);
      expect(body.error.details.map((d) => d.path)).toEqual(['value[1]']);
      expect(await stored(COLUMNS)).toEqual({ global: null, rows: 0 });
    });

    it('stores two known keys, of any type, and reads them back in the chosen order', async () => {
      const value = [`${PREFIX}finish`, `${PREFIX}material`];
      const res = await put(COLUMNS, { scope: 'all', value });
      expect(res.statusCode, res.body).toBe(200);
      expect(await readValue(COLUMNS)).toEqual(value);
    });

    it('accepts re-saving a stored key whose attribute was deleted, and its removal (Q-15)', async () => {
      const doomed = `${PREFIX}doomed`;
      expect((await put(COLUMNS, { scope: 'all', value: [`${PREFIX}material`, doomed] })).statusCode).toBe(200);
      expect((await deleteAttribute(doomed)).statusCode).toBeLessThan(300);

      const resave = await put(COLUMNS, { scope: 'all', value: [doomed, `${PREFIX}material`] });
      expect(resave.statusCode, resave.body).toBe(200);
      expect(await readValue(COLUMNS)).toEqual([doomed, `${PREFIX}material`]);

      const removed = await put(COLUMNS, { scope: 'all', value: [`${PREFIX}material`] });
      expect(removed.statusCode, removed.body).toBe(200);
      expect(await readValue(COLUMNS)).toEqual([`${PREFIX}material`]);
    });
  });

  describe('kind', () => {
    it('refuses a multiselect attribute, and stores nothing', async () => {
      const res = await put(KIND, { scope: 'all', value: `${PREFIX}features` });
      expect(res.statusCode, res.body).toBe(400);
      const body = res.json() as { error: { code: string; details: { path: string }[] } };
      expect(body.error.code).toBe(ERROR_CODES.VALIDATION_FAILED);
      expect(body.error.details.map((d) => d.path)).toEqual(['value']);
      expect(await stored(KIND)).toEqual({ global: null, rows: 0 });
    });

    it.each(['kind_select', 'kind_enum'])('accepts the single-select attribute %s', async (key) => {
      const res = await put(KIND, { scope: 'all', value: `${PREFIX}${key}` });
      expect(res.statusCode, res.body).toBe(200);
      expect(await readValue(KIND)).toBe(`${PREFIX}${key}`);
    });

    it("accepts '' (no kind attribute)", async () => {
      const res = await put(KIND, { scope: 'all', value: '' });
      expect(res.statusCode, res.body).toBe(200);
    });
  });

  it.each([
    [COLUMNS, [`${PREFIX}material`]],
    [KIND, `${PREFIX}kind_select`],
  ] as const)('%s refuses a channel-targeted write and stores nothing (N-03)', async (code, value) => {
    const res = await put(code, { scope: 'subset', salesChannelCodes: ['pl_retail'], value });
    expect(res.statusCode, res.body).toBe(400);
    expect((res.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.VALIDATION_FAILED);
    expect(await stored(code)).toEqual({ global: null, rows: 0 });
  });

  it('module off: the settings are not editable', async () => {
    await withModuleOff('quote_requests', 'deactivated', async () => {
      const res = await put(COLUMNS, { scope: 'all', value: [`${PREFIX}material`] });
      expect(res.statusCode, res.body).toBe(400);
      expect((res.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.MODULE_SETTING_READ_ONLY);
    });
    expect(await stored(COLUMNS)).toEqual({ global: null, rows: 0 });
  });
});
