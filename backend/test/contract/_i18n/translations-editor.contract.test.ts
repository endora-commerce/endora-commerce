import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  GetTranslationEntryResponseSchema,
  ListTranslationScopeChannelsResponseSchema,
  ListTranslationsResponseSchema,
  PutTranslationOverrideResponseSchema,
  TranslationSummaryResponseSchema,
} from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { AdminRole, AdminUser } from '../../helpers/package-entities.js';
import { ADMIN_COOKIES } from '../../helpers/test-actors.js';

/**
 * Spec 206 WP-3 — the editor API (`contracts/http-api.md` § *Admin — the
 * editor*), T030–T036, end to end through the composed server: the routes,
 * their permission gates, the Commands and their audit entries, and the
 * snapshot the next lookup reads.
 *
 * Keys come from `_i18n`'s own bundle, stored under `_i18n` (the client alias
 * `core` is the bundle route's, not the editor's):
 *   - `profile.changePassword` — a message, shipped in English and Polish;
 *   - `profile.error.save` — a short message, for the length warning;
 *   - `saveSession.action.count` — a plural group with every Polish form.
 */

const NS = '_i18n';
const MSG = 'profile.changePassword';
const SHORT = 'profile.error.save';
const GROUP = 'saveSession.action.count';
const BASE = '/api/v1/admin/i18n';

type Session = string | null;

describe('the translations editor API (spec 206 WP-3)', () => {
  let h: BackendServerHandle;
  const stamp = Date.now();
  const NO_ROLE = `stub-tr-none-${stamp}`;
  const READER = `stub-tr-reader-${stamp}`;
  const WRITER = `stub-tr-writer-${stamp}`;
  /** Holds translations:read alone and reads the admin in Polish (issue #2480). */
  const POLISH_READER = `stub-tr-reader-pl-${stamp}`;
  let liveChannel = '';
  let inactiveChannel = '';

  async function call(
    method: 'GET' | 'PUT' | 'DELETE' | 'POST',
    url: string,
    session: Session,
    payload?: unknown,
  ): Promise<{ status: number; body: Record<string, any> }> {
    const res = await h.app.inject({
      method,
      url,
      ...(payload === undefined ? {} : { payload: payload as object }),
      ...(session === null ? {} : { cookies: { b2b_session: session } }),
    });
    return { status: res.statusCode, body: res.body === '' ? {} : (res.json() as Record<string, any>) };
  }

  const identity = (key: string, language: string, salesChannelId: string | null = null) => ({
    surface: 'platform',
    namespace: NS,
    key,
    language,
    salesChannelId,
  });

  async function rowOf(key: string, language: string, salesChannelId: string | null = null) {
    const rows = (await h.em().execute(
      `select "id", "forms", "status", "revision", "base_hash", "base_forms_at_save" from "translation_overrides" ` +
        `where "surface" = 'platform' and "namespace" = ? and "key" = ? and "language" = ? ` +
        `and "sales_channel_id" is not distinct from ?`,
      [NS, key, language, salesChannelId],
    )) as Array<{
      id: string;
      forms: Record<string, string>;
      status: string;
      revision: number;
      base_hash: string;
      base_forms_at_save: Record<string, string> | null;
    }>;
    return rows[0] ?? null;
  }

  async function auditOf(objectId: string) {
    return (await h.em().execute(
      `select "action", "object_type", "state_before", "state_after" from "audit_log_entries" ` +
        `where "object_id" = ? order by "acted_at"`,
      [objectId],
    )) as Array<{
      action: string;
      object_type: string;
      state_before: Record<string, any> | null;
      state_after: Record<string, any> | null;
    }>;
  }

  /** A module that was never installed here: its overrides outlived it. */
  const GONE_MODULE = `tr_gone_module_${Date.now()}`;

  async function clear(): Promise<void> {
    await h.em().execute(`delete from "translation_overrides" where "namespace" in (?, ?)`, [NS, GONE_MODULE]);
  }

  /** An override row as a removed key, a deleted channel or an uninstalled module leaves it. */
  async function orphan(namespace: string, key: string, language: string, salesChannelId: string | null): Promise<string> {
    const id = randomUUID();
    await h.em().execute(
      `insert into "translation_overrides" ("id", "surface", "namespace", "key", "language", "sales_channel_id", "shape", ` +
        `"forms", "base_hash", "base_forms_at_save", "status", "revision", "created_at", "updated_at") ` +
        `values (?, 'platform', ?, ?, ?, ?, 'message', ?::jsonb, ?, null, 'orphaned', 1, now(), now())`,
      [id, namespace, key, language, salesChannelId, JSON.stringify({ other: `Sierota ${key}` }), 'e'.repeat(64)],
    );
    return id;
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em();
    async function admin(label: string, permissions: readonly string[] | null, preferredLanguage?: string): Promise<string> {
      let adminRoleId: string | undefined;
      if (permissions !== null) {
        const role = em.create(AdminRole, { code: `tr_${label}_${stamp}`, name: `tr ${label}`, permissions: [...permissions] });
        await em.persist(role).flush();
        adminRoleId = role.id;
      }
      const account = em.create(AdminUser, {
        email: `tr-${label}-${stamp}@audit.local`,
        passwordHash: 'x'.repeat(60),
        firstName: 'Tr',
        lastName: label,
        ...(adminRoleId === undefined ? {} : { adminRoleId }),
        ...(preferredLanguage === undefined ? {} : { preferredLanguage }),
      });
      await em.persist(account).flush();
      return account.id;
    }
    ADMIN_COOKIES[NO_ROLE] = { adminUserId: await admin('none', ['orders:read']) };
    ADMIN_COOKIES[READER] = { adminUserId: await admin('reader', ['translations:read']) };
    ADMIN_COOKIES[WRITER] = { adminUserId: await admin('writer', ['translations:read', 'translations:write']) };
    ADMIN_COOKIES[POLISH_READER] = { adminUserId: await admin('reader_pl', ['translations:read'], 'pl') };

    const channel = (code: string, active: boolean) =>
      em.create(SalesChannel, {
        code,
        name: { en: code },
        defaultLanguage: 'en',
        languages: ['en'],
        defaultCurrency: 'PLN',
        currencies: ['PLN'],
        active,
      });
    const live = channel(`tr_live_${stamp}`, true);
    const off = channel(`tr_off_${stamp}`, false);
    await em.persist([live, off]).flush();
    liveChannel = live.id;
    inactiveChannel = off.id;
    await h.salesChannels.cache.invalidateAll();
    await clear();
  });

  afterAll(async () => {
    if (h) {
      await clear();
      await h.em().execute(`delete from "sales_channels" where "id" in (?, ?)`, [liveChannel, inactiveChannel]);
      await teardownBackendServer(h);
    }
  });

  describe('permissions (T034, FR-060)', () => {
    it('refuses every route without translations:read / translations:write, before reading the body', async () => {
      for (const url of [`${BASE}/translations`, `${BASE}/translations/summary`, `${BASE}/translations/entry?surface=platform&namespace=${NS}&key=${MSG}`]) {
        expect((await call('GET', url, NO_ROLE)).status, url).toBe(403);
      }
      // A body that would be refused as malformed is still answered 403 first.
      const malformed = { nonsense: true };
      expect((await call('PUT', `${BASE}/translations/override`, READER, malformed)).status).toBe(403);
      expect((await call('DELETE', `${BASE}/translations/override`, READER, malformed)).status).toBe(403);
      expect((await call('POST', `${BASE}/translations/override/review`, READER, malformed)).status).toBe(403);
      expect((await call('DELETE', `${BASE}/translations/orphan`, READER, malformed)).status).toBe(403);
      expect((await call('PUT', `${BASE}/translations/override`, WRITER, malformed)).status).toBe(400);
    });

    it('serves the reads with translations:read alone', async () => {
      expect((await call('GET', `${BASE}/translations?languages=pl`, READER)).status).toBe(200);
      expect((await call('GET', `${BASE}/translations/summary`, READER)).status).toBe(200);
    });

    it('lists both codes in the permission catalogue with a label in English and Polish', async () => {
      const res = await call('GET', '/api/v1/admin/permissions', 'stub-admin-session');
      expect(res.status).toBe(200);
      const text = JSON.stringify(res.body);
      expect(text).toContain('translations:read');
      expect(text).toContain('translations:write');
    });
  });

  describe('the scope picker’s channels (FR-022, US2)', () => {
    const url = `${BASE}/translations/channels`;

    it('serves every channel, active and inactive, to a role holding translations:read alone', async () => {
      const res = await call('GET', url, READER);
      expect(res.status).toBe(200);
      const body = ListTranslationScopeChannelsResponseSchema.parse(res.body);
      const live = body.data.find((channel) => channel.id === liveChannel);
      const off = body.data.find((channel) => channel.id === inactiveChannel);
      expect(live).toEqual({ id: liveChannel, code: `tr_live_${stamp}`, name: { en: `tr_live_${stamp}` }, active: true });
      expect(off).toEqual({ id: inactiveChannel, code: `tr_off_${stamp}`, name: { en: `tr_off_${stamp}` }, active: false });
      // Nothing beyond what the picker shows: no languages, currencies, theme or access settings.
      for (const channel of res.body['data'] as Array<Record<string, unknown>>) {
        expect(Object.keys(channel).sort()).toEqual(['active', 'code', 'id', 'name']);
      }
    });

    it('serves the same list to a role holding translations:read and translations:write', async () => {
      const res = await call('GET', url, WRITER);
      expect(res.status).toBe(200);
      expect((res.body['data'] as Array<{ id: string }>).map((channel) => channel.id)).toEqual(
        expect.arrayContaining([liveChannel, inactiveChannel]),
      );
    });

    it('refuses a role without translations:read', async () => {
      expect((await call('GET', url, NO_ROLE)).status).toBe(403);
    });
  });

  describe('the list, entry and summary (T030, T035)', () => {
    it('lists a plural group as one row and searches its key', async () => {
      const res = await call('GET', `${BASE}/translations?languages=pl&namespace=${NS}&q=${GROUP}`, READER);
      expect(res.status).toBe(200);
      const page = ListTranslationsResponseSchema.parse(res.body).data;
      expect(page.items.map((row) => row.key)).toEqual([GROUP]);
      expect(page.items[0]!.shape).toBe('plural');
      expect(page.items[0]!.perLanguage['pl']!.inheritedFrom).toEqual({ layer: 'default', language: 'pl' });
    });

    it('answers an entry with the required Polish forms and English first in the reference', async () => {
      const res = await call('GET', `${BASE}/translations/entry?surface=platform&namespace=${NS}&key=${GROUP}`, READER);
      expect(res.status).toBe(200);
      const entry = GetTranslationEntryResponseSchema.parse(res.body).data;
      expect(entry.perLanguage['pl']!.requiredCategories).toEqual(['one', 'few', 'many', 'other']);
      expect(entry.reference[0]!.language).toBe('en');
    });

    it('answers 404 for an unknown key, and 404 for an unknown channel scope', async () => {
      expect((await call('GET', `${BASE}/translations/entry?surface=platform&namespace=${NS}&key=no.such.key`, READER)).status).toBe(404);
      expect((await call('GET', `${BASE}/translations?scope=${randomUUID()}`, READER)).status).toBe(404);
    });

    it('summarises completeness and status counts per translation language', async () => {
      const res = await call('GET', `${BASE}/translations/summary`, READER);
      const summary = TranslationSummaryResponseSchema.parse(res.body).data;
      const languages = summary.languages.map((entry) => entry.language);
      expect(languages).toEqual(expect.arrayContaining(['en', 'pl']));
      const en = summary.languages.find((entry) => entry.language === 'en')!;
      expect(en.completeness.overall).toBe(1);
      expect(Object.keys(en.statusCounts).sort()).toEqual(['base_changed', 'current', 'incompatible', 'orphaned']);
    });

    // Issue #2480 — the module filter names its modules for a role holding
    // translations:read alone, which may not read the module list.
    it('names every module it lists, in the reader’s language, to a role holding translations:read alone', async () => {
      const res = await call('GET', `${BASE}/translations/summary`, POLISH_READER);
      expect(res.status).toBe(200);
      const data = (res.body as { data: { languages: Array<{ completeness: { byModule: Record<string, number> } }>; moduleNames?: Record<string, string> } }).data;
      const listed = new Set(data.languages.flatMap((entry) => Object.keys(entry.completeness.byModule)));
      listed.delete('storefront');
      expect(data.moduleNames).toBeDefined();
      for (const id of listed) expect(data.moduleNames![id], id).toEqual(expect.any(String));
      expect(data.moduleNames!['_i18n']).toBe('Tłumaczenia panelu');
      expect(data.moduleNames!['addresses']).toBe('Adresy');
      expect(data.moduleNames!['carts']).toBe('Koszyki');

      const english = await call('GET', `${BASE}/translations/summary`, READER);
      expect(english.body.data.moduleNames['carts']).toBe('Carts');
    });
  });

  describe('set and revert at the instance (T031, T032, T033)', () => {
    it('saves an override, serves it in the next bundle, and records one audit entry with the texts', async () => {
      await clear();
      const res = await call('PUT', `${BASE}/translations/override`, WRITER, {
        ...identity(MSG, 'pl'),
        forms: { other: 'Ustaw nowe hasło' },
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const saved = PutTranslationOverrideResponseSchema.parse(res.body).data;
      expect(saved.warnings).toEqual([]);
      expect(saved.row.perLanguage['pl']!.override).toEqual({ forms: { other: 'Ustaw nowe hasło' }, status: 'current', revision: 1 });
      expect(saved.row.perLanguage['pl']!.effective).toEqual({ other: 'Ustaw nowe hasło' });

      const row = (await rowOf(MSG, 'pl'))!;
      expect(row.base_forms_at_save).toEqual({ other: 'Zmień hasło' });

      const bundle = await call('GET', `${BASE}/bundles?language=pl`, WRITER);
      expect(bundle.body.data.bundles.core[MSG]).toBe('Ustaw nowe hasło');

      const audit = await auditOf(row.id);
      expect(audit).toHaveLength(1);
      expect(audit[0]!.action).toBe('i18n.translation_override.set');
      expect(audit[0]!.object_type).toBe('translation_override');
      expect(audit[0]!.state_before).toBeNull();
      expect(audit[0]!.state_after).toMatchObject({
        namespace: NS,
        key: MSG,
        language: 'pl',
        salesChannelId: null,
        forms: { other: 'Ustaw nowe hasło' },
        revision: 1,
      });
      expect(audit[0]!.state_after!.changedFields).toEqual(expect.arrayContaining(['forms']));
    });

    it('updates at the revision opened, and refuses a stale or missing revision with 409', async () => {
      const update = await call('PUT', `${BASE}/translations/override`, WRITER, {
        ...identity(MSG, 'pl'),
        forms: { other: 'Zmień swoje hasło' },
        revision: 1,
      });
      expect(update.status).toBe(200);
      const row = (await rowOf(MSG, 'pl'))!;
      expect(row.revision).toBe(2);
      const audit = await auditOf(row.id);
      expect(audit.at(-1)!.state_before).toMatchObject({ forms: { other: 'Ustaw nowe hasło' }, revision: 1 });
      expect(audit.at(-1)!.state_after).toMatchObject({ forms: { other: 'Zmień swoje hasło' }, revision: 2 });

      const stale = await call('PUT', `${BASE}/translations/override`, WRITER, {
        ...identity(MSG, 'pl'),
        forms: { other: 'x' },
        revision: 1,
      });
      expect([stale.status, stale.body.error?.code]).toEqual([409, 'VERSION_CONFLICT']);
      const missing = await call('PUT', `${BASE}/translations/override`, WRITER, { ...identity(MSG, 'pl'), forms: { other: 'x' } });
      expect([missing.status, missing.body.error?.code]).toEqual([409, 'VERSION_CONFLICT']);
    });

    it('reverts the instance override with one .reverted Command', async () => {
      const before = (await rowOf(MSG, 'pl'))!;
      const res = await call('DELETE', `${BASE}/translations/override`, WRITER, { ...identity(MSG, 'pl'), revision: before.revision });
      expect(res.status).toBe(204);
      expect(await rowOf(MSG, 'pl')).toBeNull();
      const audit = await auditOf(before.id);
      expect(audit.at(-1)!.action).toBe('i18n.translation_override.reverted');
      expect(audit.at(-1)!.state_before).toMatchObject({ forms: { other: 'Zmień swoje hasło' } });
      expect(audit.at(-1)!.state_after).toBeNull();
      const bundle = await call('GET', `${BASE}/bundles?language=pl`, WRITER);
      expect(bundle.body.data.bundles.core[MSG]).toBe('Zmień hasło');
    });
  });

  describe('validation (T032, FR-030–FR-035, FR-037)', () => {
    it('refuses an unknown placeholder with 422 and its finding, and writes nothing', async () => {
      await clear();
      const res = await call('PUT', `${BASE}/translations/override`, WRITER, {
        ...identity(MSG, 'pl'),
        forms: { other: 'Zmień {secret}' },
      });
      expect([res.status, res.body.error?.code]).toEqual([422, 'TRANSLATION_OVERRIDE_INVALID']);
      expect(res.body.error.details.findings).toEqual(
        expect.arrayContaining([expect.objectContaining({ code: 'PLACEHOLDER_UNKNOWN', placeholder: 'secret', severity: 'error' })]),
      );
      expect(await rowOf(MSG, 'pl')).toBeNull();
    });

    it('refuses a plural group missing a required Polish form', async () => {
      const res = await call('PUT', `${BASE}/translations/override`, WRITER, {
        ...identity(GROUP, 'pl'),
        forms: { one: 'Zapisz {count} zmianę', other: 'Zapisz {count} zmiany' },
      });
      expect(res.status).toBe(422);
      expect(res.body.error.details.findings).toEqual(
        expect.arrayContaining([expect.objectContaining({ code: 'PLURAL_FORM_MISSING' })]),
      );
    });

    it('saves with warnings on 200', async () => {
      const res = await call('PUT', `${BASE}/translations/override`, WRITER, {
        ...identity(SHORT, 'pl'),
        forms: { other: 'Nie udało się zapisać zmian, spróbuj ponownie za chwilę.' },
      });
      expect(res.status).toBe(200);
      expect(res.body.data.warnings).toEqual(
        expect.arrayContaining([expect.objectContaining({ code: 'LONGER_THAN_DEFAULT', severity: 'warning' })]),
      );
    });

    it('answers 422 TRANSLATION_LANGUAGE_DISABLED for a language that is not enabled, 404 for an unknown key', async () => {
      const disabled = await call('PUT', `${BASE}/translations/override`, WRITER, { ...identity(MSG, 'de'), forms: { other: 'Passwort ändern' } });
      expect([disabled.status, disabled.body.error?.code]).toEqual([422, 'TRANSLATION_LANGUAGE_DISABLED']);
      const unknown = await call('PUT', `${BASE}/translations/override`, WRITER, { ...identity('no.such.key', 'pl'), forms: { other: 'x' } });
      expect([unknown.status, unknown.body.error?.code]).toEqual([404, 'NOT_FOUND']);
    });
  });

  describe('a channel override (T031, FR-022, FR-023)', () => {
    it('refuses an unknown or inactive channel with 404', async () => {
      for (const channel of [randomUUID(), inactiveChannel]) {
        const res = await call('PUT', `${BASE}/translations/override`, WRITER, { ...identity(MSG, 'pl', channel), forms: { other: 'x' } });
        expect(res.status, channel).toBe(404);
      }
    });

    it('inherits the instance override, and Reset to inherited leaves the instance row untouched', async () => {
      await clear();
      expect(
        (await call('PUT', `${BASE}/translations/override`, WRITER, { ...identity(MSG, 'pl'), forms: { other: 'Hasło: zmień' } })).status,
      ).toBe(200);
      const inherited = await call('GET', `${BASE}/translations?languages=pl&namespace=${NS}&q=${MSG}&scope=${liveChannel}`, READER);
      const row = inherited.body.data.items.find((item: { key: string }) => item.key === MSG);
      expect(row.perLanguage.pl).toEqual({ effective: { other: 'Hasło: zmień' }, inheritedFrom: { layer: 'instance', language: 'pl' } });

      const set = await call('PUT', `${BASE}/translations/override`, WRITER, {
        ...identity(MSG, 'pl', liveChannel),
        forms: { other: 'Hasło kanału' },
      });
      expect(set.status).toBe(200);
      const channelRow = (await rowOf(MSG, 'pl', liveChannel))!;
      // Saved over the instance override it inherited.
      expect(channelRow.base_forms_at_save).toEqual({ other: 'Hasło: zmień' });
      const instanceBefore = (await rowOf(MSG, 'pl'))!;

      const reset = await call('DELETE', `${BASE}/translations/override`, WRITER, {
        ...identity(MSG, 'pl', liveChannel),
        revision: channelRow.revision,
      });
      expect(reset.status).toBe(204);
      expect(await rowOf(MSG, 'pl', liveChannel)).toBeNull();
      expect(await rowOf(MSG, 'pl')).toEqual(instanceBefore);
      const audit = await auditOf(channelRow.id);
      expect(audit.map((entry) => entry.action)).toEqual([
        'i18n.translation_override.set',
        'i18n.translation_override.reset',
      ]);
      expect(audit[0]!.state_after).toMatchObject({ salesChannelId: liveChannel });
    });
  });

  describe('review and orphans (T036, FR-044)', () => {
    it('reviews a base_changed override: current again, the base re-recorded', async () => {
      await clear();
      await call('PUT', `${BASE}/translations/override`, WRITER, { ...identity(MSG, 'pl'), forms: { other: 'Hasło' } });
      const saved = (await rowOf(MSG, 'pl'))!;
      // What a bundle change leaves behind: another base, status base_changed.
      await h.em().execute(
        `update "translation_overrides" set "status" = 'base_changed', "base_hash" = ?, "base_forms_at_save" = ?::jsonb where "id" = ?`,
        ['f'.repeat(64), JSON.stringify({ other: 'Stare hasło' }), saved.id],
      );
      const entry = await call('GET', `${BASE}/translations/entry?surface=platform&namespace=${NS}&key=${MSG}`, READER);
      expect(entry.body.data.perLanguage.pl.previousBase).toEqual({ other: 'Stare hasło' });

      const res = await call('POST', `${BASE}/translations/override/review`, WRITER, { ...identity(MSG, 'pl'), revision: saved.revision });
      expect(res.status).toBe(204);
      const reviewed = (await rowOf(MSG, 'pl'))!;
      expect(reviewed.status).toBe('current');
      expect(reviewed.base_hash).toBe(saved.base_hash);
      expect(reviewed.base_forms_at_save).toEqual({ other: 'Zmień hasło' });
      expect(reviewed.revision).toBe(saved.revision + 1);
      expect((await auditOf(saved.id)).at(-1)!.action).toBe('i18n.translation_override.reviewed');

      const again = await call('POST', `${BASE}/translations/override/review`, WRITER, { ...identity(MSG, 'pl'), revision: reviewed.revision });
      expect(again.status).toBe(409);
    });

    it('deletes an orphaned override, and refuses one that is not orphaned', async () => {
      const kept = (await rowOf(MSG, 'pl'))!;
      const refused = await call('DELETE', `${BASE}/translations/orphan`, WRITER, identity(MSG, 'pl'));
      expect(refused.status).toBe(409);
      expect(await rowOf(MSG, 'pl')).not.toBeNull();

      await h.em().execute(`update "translation_overrides" set "status" = 'orphaned' where "id" = ?`, [kept.id]);
      const res = await call('DELETE', `${BASE}/translations/orphan`, WRITER, identity(MSG, 'pl'));
      expect(res.status).toBe(204);
      expect(await rowOf(MSG, 'pl')).toBeNull();
      expect((await auditOf(kept.id)).at(-1)!.action).toBe('i18n.translation_override.deleted');
    });
  });
  /**
   * Review of #2448 — an orphaned override has no key in the catalogue (the key
   * or its module is gone) or no live scope (its channel is gone), yet the
   * summary counts it, and only the editor can delete it. Each kind is listed
   * under `filter=status:orphaned`, opens as an entry, and can be deleted.
   */
  describe('orphaned overrides are listed, open and can be deleted (FR-044)', () => {
    async function orphanRows(session: Session = READER, scope = 'instance') {
      const res = await call('GET', `${BASE}/translations?languages=pl&filter=status:orphaned&scope=${scope}&pageSize=100`, session);
      expect(res.status).toBe(200);
      expect(ListTranslationsResponseSchema.safeParse(res.body).success).toBe(true);
      return res.body.data.items as Array<Record<string, any>>;
    }

    it('a removed key: listed with its stored text and no default, opens, and is deleted', async () => {
      await clear();
      const id = await orphan(NS, 'removed.long.ago', 'pl', null);
      const row = (await orphanRows()).find((item) => item.namespace === NS && item.key === 'removed.long.ago');
      expect(row).toBeDefined();
      expect(row!.perLanguage.pl.override).toMatchObject({ forms: { other: 'Sierota removed.long.ago' }, status: 'orphaned', revision: 1 });
      expect(row!.perLanguage.pl.effective).toBeNull();

      const entry = await call('GET', `${BASE}/translations/entry?surface=platform&namespace=${NS}&key=removed.long.ago`, READER);
      expect(entry.status).toBe(200);
      expect(GetTranslationEntryResponseSchema.safeParse(entry.body).success).toBe(true);
      expect(entry.body.data.perLanguage.pl.override.status).toBe('orphaned');
      expect(entry.body.data.reference).toEqual([]);

      const res = await call('DELETE', `${BASE}/translations/orphan`, WRITER, identity('removed.long.ago', 'pl'));
      expect(res.status).toBe(204);
      expect((await auditOf(id)).at(-1)!.action).toBe('i18n.translation_override.deleted');
    });

    it("a deleted channel: listed at the instance scope with its channel, opens at that channel's scope, and is deleted", async () => {
      await clear();
      const gone = randomUUID();
      await orphan(NS, MSG, 'pl', gone);
      const row = (await orphanRows()).find(
        (item) => item.key === MSG && item.perLanguage.pl.override?.salesChannelId === gone,
      );
      expect(row).toBeDefined();
      expect(row!.perLanguage.pl.override.status).toBe('orphaned');

      const entry = await call('GET', `${BASE}/translations/entry?surface=platform&namespace=${NS}&key=${MSG}&scope=${gone}`, READER);
      expect(entry.status).toBe(200);
      expect(entry.body.data.perLanguage.pl.override.status).toBe('orphaned');
      // The channel's own list serves it too.
      expect((await orphanRows(READER, gone)).some((item) => item.key === MSG)).toBe(true);

      const res = await call('DELETE', `${BASE}/translations/orphan`, WRITER, identity(MSG, 'pl', gone));
      expect(res.status).toBe(204);
    });

    it('an uninstalled module: listed, counted in the summary, opens, and is deleted', async () => {
      await clear();
      await orphan(GONE_MODULE, 'detail.title', 'pl', null);
      const row = (await orphanRows()).find((item) => item.namespace === GONE_MODULE);
      expect(row).toBeDefined();
      expect(row!.key).toBe('detail.title');

      const summary = await call('GET', `${BASE}/translations/summary`, READER);
      const pl = (summary.body.data.languages as Array<Record<string, any>>).find((entry) => entry.language === 'pl')!;
      expect(pl.statusCounts.orphaned).toBeGreaterThanOrEqual(1);

      const entry = await call('GET', `${BASE}/translations/entry?surface=platform&namespace=${GONE_MODULE}&key=detail.title`, READER);
      expect(entry.status).toBe(200);

      const res = await call('DELETE', `${BASE}/translations/orphan`, WRITER, {
        ...identity('detail.title', 'pl'),
        namespace: GONE_MODULE,
      });
      expect(res.status).toBe(204);
    });

    it('a channel scope with no channel and no orphan is still 404', async () => {
      const res = await call('GET', `${BASE}/translations?languages=pl&scope=${randomUUID()}`, READER);
      expect(res.status).toBe(404);
    });
  });

  describe('review of #2448 — consistency of the answers', () => {
    it('answers 409 when DELETE or review names an override that is gone, as PUT does for a stale revision', async () => {
      await clear();
      const removed = await call('DELETE', `${BASE}/translations/override`, WRITER, { ...identity(MSG, 'pl'), revision: 1 });
      expect(removed.status).toBe(409);
      expect(removed.body.error.code).toBe('VERSION_CONFLICT');
      const reviewed = await call('POST', `${BASE}/translations/override/review`, WRITER, { ...identity(MSG, 'pl'), revision: 1 });
      expect(reviewed.status).toBe(409);
      const orphanGone = await call('DELETE', `${BASE}/translations/orphan`, WRITER, identity(MSG, 'pl'));
      expect(orphanGone.status).toBe(409);
    });

    it('refuses a disabled language in missingIn as it does in languages[]', async () => {
      const inList = await call('GET', `${BASE}/translations?languages=xx`, READER);
      expect(inList.status).toBe(422);
      expect(inList.body.error.code).toBe('TRANSLATION_LANGUAGE_DISABLED');
      const inFilter = await call('GET', `${BASE}/translations?filter=missingIn:xx`, READER);
      expect(inFilter.status).toBe(422);
      expect(inFilter.body.error.code).toBe('TRANSLATION_LANGUAGE_DISABLED');
    });

    it('lists the storefront surface as empty until its catalogue exists', async () => {
      const res = await call('GET', `${BASE}/translations?surface=storefront`, READER);
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ items: [], total: 0 });
    });
  });
});
