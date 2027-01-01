import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { Country, LanguageCountry } from '../../helpers/package-entities.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';

/**
 * Issue #2474 — the writes the dictionary admin screen makes on this module's
 * own tables are Commands (Constitution XIII): a country's create, update,
 * default change and removal (`country.*`), a language ↔ country link's upsert
 * and removal (`language_country.*`), and a translation's upsert and removal
 * (`dictionary_translation.*`). Over HTTP each leaves exactly one audit-log
 * entry about what it wrote, naming the operator, with the request's IP
 * address and user agent (`specs/conventions/audit-state.md` §7), and a refused
 * write records nothing.
 *
 * Every country code here is this file's own; the original default country is
 * put back after each case, and entries are read only from the moment the case
 * started, so nothing shared is wiped.
 */
const ADMIN = { b2b_session: 'stub-admin-session' };
const USER_AGENT = 'dictionary-writes-command-test';
const CODES = ['XQ', 'XR'];

describe('dictionary writes run as Commands (#2474)', () => {
  let h: BackendServerHandle;
  let originalDefaultCode: string;
  let startedAt: Date;

  beforeAll(async () => {
    h = await setupBackendServer();
    const def = await h.em().fork().findOne(Country, { isDefault: true });
    if (!def) throw new Error('precondition: no default country seeded');
    originalDefaultCode = def.code;
  });

  beforeEach(() => {
    startedAt = new Date();
  });

  afterEach(async () => {
    const conn = h.em().getConnection();
    await conn.execute('delete from dictionary_translations where entry_type = ? and entry_code in (?)', [
      'country',
      CODES,
    ]);
    await conn.execute('delete from language_countries where country_code in (?)', [CODES]);
    await conn.execute('update countries set is_default = false where code in (?)', [CODES]);
    await conn.execute('update countries set is_default = true where code = ?', [originalDefaultCode]);
    await h.em().fork().nativeDelete(Country, { code: { $in: CODES } });
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  async function entries(objectType: string, objectId: string): Promise<AuditLogEntry[]> {
    return h.em().fork().find(
      AuditLogEntry,
      { objectType, objectId, actedAt: { $gte: startedAt } },
      { orderBy: { actedAt: 'asc' } },
    );
  }

  function call(method: 'POST' | 'PUT' | 'DELETE', url: string, payload?: Record<string, unknown>) {
    return h.app.inject({
      method,
      url,
      cookies: ADMIN,
      headers: { 'user-agent': USER_AGENT },
      ...(payload ? { payload } : {}),
    });
  }

  function createCountry(code: string, label: string) {
    return call('POST', '/api/v1/admin/dictionary/countries', {
      code,
      alpha3Code: `${code}X`,
      numericCode: code === 'XQ' ? '981' : '982',
      label,
      region: 'Europe',
      sortOrder: 999,
    });
  }

  function expectOperatorEntry(row: AuditLogEntry | undefined): void {
    expect(row?.actorAdminUserId).toBe(TEST_ADMIN_ID);
    expect(row?.ipAddress ?? null).not.toBeNull();
    expect(row?.userAgent ?? null).toBe(USER_AGENT);
  }

  it('a country create, update and delete each record one entry', async () => {
    expect((await createCountry('XQ', 'Probe Q')).statusCode).toBe(201);
    const updated = await call('PUT', '/api/v1/admin/dictionary/countries/XQ', {
      label: 'Probe Q2',
      isActive: false,
    });
    expect(updated.statusCode).toBe(200);
    const removed = await call('DELETE', '/api/v1/admin/dictionary/countries/XQ');
    expect(removed.statusCode).toBe(204);

    const rows = await entries('country', 'XQ');
    expect(rows.map((r) => [r.action, r.stateBefore ?? null, r.stateAfter ?? null])).toEqual([
      ['country.create', null, { label: 'Probe Q' }],
      ['country.update', null, { label: 'Probe Q2', isActive: false }],
      ['country.delete', { label: 'Probe Q2' }, null],
    ]);
    for (const row of rows) expectOperatorEntry(row);
    expect(await h.em().fork().count(Country, { code: 'XQ' })).toBe(0);
  });

  it('a new default records one `country.set_default` entry about it, and none about the country it replaced', async () => {
    expect((await createCountry('XR', 'Probe R')).statusCode).toBe(201);
    startedAt = new Date();

    const promoted = await call('POST', '/api/v1/admin/dictionary/countries/XR/default');
    expect(promoted.statusCode).toBe(200);
    expect(promoted.json().data.isDefault).toBe(true);

    const defaults = await h.em().fork().find(Country, { isDefault: true });
    expect(defaults.map((c) => c.code)).toEqual(['XR']);

    const rows = await entries('country', 'XR');
    expect(rows.map((r) => [r.action, r.stateBefore ?? null, r.stateAfter ?? null])).toEqual([
      ['country.set_default', null, { isDefault: true }],
    ]);
    expectOperatorEntry(rows[0]);
    expect(await entries('country', originalDefaultCode)).toEqual([]);
  });

  it('a primary link records one `language_country.upsert` entry about it, and none about the link it demoted', async () => {
    expect((await createCountry('XQ', 'Probe Q')).statusCode).toBe(201);
    expect(
      (await call('PUT', '/api/v1/admin/dictionary/languages/en-US/countries/XQ', { isPrimary: true })).statusCode,
    ).toBe(200);
    startedAt = new Date();

    const linked = await call('PUT', '/api/v1/admin/dictionary/languages/pl-PL/countries/XQ', { isPrimary: true });
    expect(linked.statusCode).toBe(200);
    const primaries = await h.em().fork().find(LanguageCountry, { countryCode: 'XQ', isPrimary: true });
    expect(primaries.map((l) => l.languageCode)).toEqual(['pl-PL']);

    const unlinked = await call('DELETE', '/api/v1/admin/dictionary/languages/pl-PL/countries/XQ');
    expect(unlinked.statusCode).toBe(204);

    const rows = await entries('language_country', 'pl-PL:XQ');
    expect(rows.map((r) => [r.action, r.stateBefore ?? null, r.stateAfter ?? null])).toEqual([
      ['language_country.upsert', null, { isPrimary: true }],
      ['language_country.delete', null, null],
    ]);
    for (const row of rows) expectOperatorEntry(row);
    expect(await entries('language_country', 'en-US:XQ')).toEqual([]);
  });

  it('a translation upsert and delete each record one entry', async () => {
    expect((await createCountry('XQ', 'Probe Q')).statusCode).toBe(201);
    startedAt = new Date();

    const set = await call('PUT', '/api/v1/admin/dictionary/translations/country/XQ/pl-PL', { label: 'Próbka' });
    expect(set.statusCode).toBe(200);
    const changed = await call('PUT', '/api/v1/admin/dictionary/translations/country/XQ/pl-PL', { label: 'Próbka 2' });
    expect(changed.statusCode).toBe(200);
    const removed = await call('DELETE', '/api/v1/admin/dictionary/translations/country/XQ/pl-PL');
    expect(removed.statusCode).toBe(204);

    const rows = await entries('dictionary_translation', 'country:XQ:pl-PL');
    expect(rows.map((r) => [r.action, r.stateBefore ?? null, r.stateAfter ?? null])).toEqual([
      ['dictionary_translation.upsert', null, { label: 'Próbka' }],
      ['dictionary_translation.upsert', null, { label: 'Próbka 2' }],
      ['dictionary_translation.delete', { label: 'Próbka 2' }, null],
    ]);
    for (const row of rows) expectOperatorEntry(row);
  });

  it('a refused write changes nothing and records nothing', async () => {
    const refusedRemove = await call('DELETE', `/api/v1/admin/dictionary/countries/${originalDefaultCode}`);
    expect(refusedRemove.statusCode).toBe(409);
    const refusedDeactivate = await call('PUT', `/api/v1/admin/dictionary/countries/${originalDefaultCode}`, {
      isActive: false,
    });
    expect(refusedDeactivate.statusCode).toBe(409);
    const refusedTranslation = await call('PUT', '/api/v1/admin/dictionary/translations/country/XQ/pl-PL', {
      label: 'Brak',
    });
    expect(refusedTranslation.statusCode).toBe(404);

    expect(await h.em().fork().count(Country, { code: originalDefaultCode, isDefault: true, isActive: true })).toBe(1);
    expect(await entries('country', originalDefaultCode)).toEqual([]);
    expect(await entries('dictionary_translation', 'country:XQ:pl-PL')).toEqual([]);
  });
});
