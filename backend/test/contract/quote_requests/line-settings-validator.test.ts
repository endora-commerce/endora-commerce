import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { Setting, SettingValue } from '@endora-commerce/platform/kernel';
import type { HttpError } from '@endora-commerce/platform/http';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';

/**
 * `specs/208-quote-line-editing/` T037 (FR-026, FR-029; Q-15, Q-17, N-03) — the write rule of
 * `quote_requests.line_attribute_columns` and `quote_requests.kind_attribute`: what a write newly
 * introduces must name a catalogue attribute (the kind: a single-select one), a stored key that has
 * become unavailable is accepted on re-save, and a channel-targeted write is refused.
 *
 * Both settings ship `hidden` until the quote line table that reads them lands (tasks T036 note):
 * the generic settings routes answer 404 for them, so the rule is driven through the settings
 * admin service — the write path that runs the registered validators — and the stored row is read
 * back directly.
 */
const COLUMNS = 'quote_requests.line_attribute_columns';
const KIND = 'quote_requests.kind_attribute';
const PREFIX = 't037_';
const admin = { b2b_session: 'stub-admin-session' };

describe('quote_requests line settings — write validation (T037)', () => {
  let h: BackendServerHandle;

  const ACTOR = { actorAdminUserId: null } as const;

  /** A write through the settings admin service, answered as the route would: status, code, paths. */
  const put = async (
    code: string,
    payload: { scope: 'all'; value: unknown } | { scope: 'subset'; salesChannelCodes: string[]; value: unknown },
  ): Promise<{ statusCode: number; code?: string; paths?: string[] }> => {
    const service = h.settings.adminService;
    try {
      if (payload.scope === 'all') await service.setValueForAllChannels(code, payload.value, null, ACTOR);
      else await service.setValueForSubset(code, payload.salesChannelCodes, payload.value, null, ACTOR);
      return { statusCode: 200 };
    } catch (error) {
      // Read by shape rather than `instanceof`: the service may throw a copy of the class loaded
      // from another build of the platform package.
      const refusal = error as Partial<HttpError>;
      if (typeof refusal.statusCode !== 'number' || typeof refusal.code !== 'string') throw error;
      const details = Array.isArray(refusal.details) ? refusal.details : [];
      return { statusCode: refusal.statusCode, code: refusal.code, paths: details.map((d) => d.path) };
    }
  };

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

  const readValue = async (code: string): Promise<unknown> => (await stored(code)).global;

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
      expect(res).toEqual({ statusCode: 400, code: ERROR_CODES.VALIDATION_FAILED, paths: ['value[1]'] });
      expect(await stored(COLUMNS)).toEqual({ global: null, rows: 0 });
    });

    it('stores two known keys, of any type, and reads them back in the chosen order', async () => {
      const value = [`${PREFIX}finish`, `${PREFIX}material`];
      const res = await put(COLUMNS, { scope: 'all', value });
      expect(res).toEqual({ statusCode: 200 });
      expect(await readValue(COLUMNS)).toEqual(value);
    });

    it('accepts re-saving a stored key whose attribute was deleted, and its removal (Q-15)', async () => {
      const doomed = `${PREFIX}doomed`;
      expect((await put(COLUMNS, { scope: 'all', value: [`${PREFIX}material`, doomed] })).statusCode).toBe(200);
      expect((await deleteAttribute(doomed)).statusCode).toBeLessThan(300);

      const resave = await put(COLUMNS, { scope: 'all', value: [doomed, `${PREFIX}material`] });
      expect(resave).toEqual({ statusCode: 200 });
      expect(await readValue(COLUMNS)).toEqual([doomed, `${PREFIX}material`]);

      const removed = await put(COLUMNS, { scope: 'all', value: [`${PREFIX}material`] });
      expect(removed).toEqual({ statusCode: 200 });
      expect(await readValue(COLUMNS)).toEqual([`${PREFIX}material`]);
    });
  });

  describe('kind', () => {
    it('refuses a multiselect attribute, and stores nothing', async () => {
      const res = await put(KIND, { scope: 'all', value: `${PREFIX}features` });
      expect(res).toEqual({ statusCode: 400, code: ERROR_CODES.VALIDATION_FAILED, paths: ['value'] });
      expect(await stored(KIND)).toEqual({ global: null, rows: 0 });
    });

    it.each(['kind_select', 'kind_enum'])('accepts the single-select attribute %s', async (key) => {
      const res = await put(KIND, { scope: 'all', value: `${PREFIX}${key}` });
      expect(res).toEqual({ statusCode: 200 });
      expect(await readValue(KIND)).toBe(`${PREFIX}${key}`);
    });

    it("accepts '' (no kind attribute)", async () => {
      const res = await put(KIND, { scope: 'all', value: '' });
      expect(res).toEqual({ statusCode: 200 });
    });
  });

  it.each([
    [COLUMNS, [`${PREFIX}material`]],
    [KIND, `${PREFIX}kind_select`],
  ] as const)('%s refuses a channel-targeted write and stores nothing (N-03)', async (code, value) => {
    const res = await put(code, { scope: 'subset', salesChannelCodes: ['pl_retail'], value });
    expect(res).toMatchObject({ statusCode: 400, code: ERROR_CODES.VALIDATION_FAILED });
    expect(await stored(code)).toEqual({ global: null, rows: 0 });
  });

  it('module off: the settings are not editable', async () => {
    await withModuleOff('quote_requests', 'deactivated', async () => {
      const res = await put(COLUMNS, { scope: 'all', value: [`${PREFIX}material`] });
      expect(res).toMatchObject({ statusCode: 400, code: ERROR_CODES.MODULE_SETTING_READ_ONLY });
    });
    expect(await stored(COLUMNS)).toEqual({ global: null, rows: 0 });
  });

  it.each([COLUMNS, KIND])(
    '%s is hidden: absent from the settings list, 404 on the generic GET, PUT and DELETE',
    async (code) => {
      const list = await h.app.inject({ method: 'GET', url: '/api/v1/admin/settings', cookies: admin });
      expect(list.statusCode, list.body).toBe(200);
      const groups = (list.json() as { groups: { settings: { code: string }[] }[] }).groups;
      expect(groups.flatMap((group) => group.settings.map((setting) => setting.code))).not.toContain(code);

      for (const request of [
        { method: 'GET' as const, url: `/api/v1/admin/settings/${code}` },
        { method: 'PUT' as const, url: `/api/v1/admin/settings/${code}/value`, payload: { scope: 'all', value: '' } },
        { method: 'DELETE' as const, url: `/api/v1/admin/settings/${code}/values` },
      ]) {
        const res = await h.app.inject({ ...request, cookies: admin });
        expect(res.statusCode, `${request.method} ${res.body}`).toBe(404);
        expect((res.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.SETTING_NOT_REGISTERED);
      }
      expect(await stored(code)).toEqual({ global: null, rows: 0 });
    },
  );
});
