import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ERROR_CODES,
  categorySlugTakenDetailsSchema,
  categoryUrlKeyTakenDetailsSchema,
  categoryUrlKeysResponseSchema,
} from '@endora-commerce/contracts';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { seedProductScopesAdmins } from '../../helpers/product-scopes-admins.js';

/**
 * Feature 214 (T018; `contracts/admin-api.md` §2, §3, §4) — the category URL keys on the admin API:
 * `GET …/categories/:id/url-keys` (`catalog:read`), and `channelUrlKeys` on `POST` / `PATCH`
 * (`catalog:write`) through the one key writer — the refusals and their details, one audit entry
 * per request, no entry for a key-only patch that changes nothing, and the sentence in the
 * request's language.
 */
const ADMIN = { cookies: { b2b_session: 'stub-admin-session' } };
const READER = { cookies: { b2b_session: 'stub-product-scopes-reader-session' } };
const URL = '/api/v1/admin/catalog/categories';

describe('214 T018 — category URL keys on the admin API', () => {
  let h: BackendServerHandle;
  const stamp = randomUUID().replace(/-/g, '').slice(0, 8);
  const k = (base: string): string => `t214a-${stamp}-${base}`;
  const categories: string[] = [];
  const channels: string[] = [];
  let web: string;
  let b2b: string;

  async function channel(code: string, languages: string[], defaultLanguage: string): Promise<string> {
    const id = randomUUID();
    await h.em().fork().getConnection().execute(
      `insert into "sales_channels" ("id", "code", "name", "default_language", "languages", "default_currency", "prefix_default_language", "created_at", "updated_at")
       values (?, ?, '{"en-US":"T214"}'::jsonb, ?, ?::jsonb, 'PLN', true, now(), now())`,
      [id, code, defaultLanguage, JSON.stringify(languages)],
    );
    channels.push(id);
    return id;
  }

  async function create(slug: string, extra: Record<string, unknown> = {}, name = slug) {
    const res = await h.app.inject({ method: 'POST', url: URL, ...ADMIN, payload: { name: { 'en-US': name, 'pl-PL': `${name} PL` }, slug, ...extra } });
    if (res.statusCode === 201) categories.push((res.json().data as { id: string }).id);
    return res;
  }

  async function createdId(slug: string, extra: Record<string, unknown> = {}, name = slug): Promise<string> {
    const res = await create(slug, extra, name);
    expect(res.statusCode, res.body).toBe(201);
    return (res.json().data as { id: string }).id;
  }

  const read = (id: string, who = ADMIN) => h.app.inject({ method: 'GET', url: `${URL}/${id}/url-keys`, ...who });
  const patch = (id: string, payload: Record<string, unknown>) => h.app.inject({ method: 'PATCH', url: `${URL}/${id}`, ...ADMIN, payload });

  const auditCount = async (id: string, action: string): Promise<number> =>
    h.em().fork().count(AuditLogEntry, { objectType: 'category', objectId: id, action });

  beforeAll(async () => {
    h = await setupBackendServer();
    await seedProductScopesAdmins(h);
    web = await channel(`t214a-${stamp}-web`, ['pl-PL', 'en-US'], 'pl-PL');
    b2b = await channel(`t214a-${stamp}-b2b`, ['en-US'], 'en-US');
  });

  afterAll(async () => {
    if (!h) return;
    const connection = h.em().fork().getConnection();
    for (const id of categories) await connection.execute(`delete from "categories" where "id" = ?`, [id]);
    for (const id of channels) await connection.execute(`delete from "sales_channels" where "id" = ?`, [id]);
    await teardownBackendServer(h);
  });

  it('POST with channelUrlKeys writes the keys; GET answers every channel × language with source and prefixed path (catalog:read)', async () => {
    const id = await createdId(k('drills'), {
      channelUrlKeys: [
        { channelId: web, languageCode: 'en-US', key: k('drills-en') },
        { channelId: b2b, key: k('drills-b2b') },
      ],
    });
    const res = await read(id, READER);
    expect(res.statusCode, res.body).toBe(200);
    const body = categoryUrlKeysResponseSchema.parse(res.json());
    expect(body.data.globalKey).toBe(k('drills'));
    const ours = body.data.effective.filter((row) => row.channelId === web || row.channelId === b2b);
    expect(ours).toEqual([
      { channelId: b2b, channelCode: `t214a-${stamp}-b2b`, languageCode: 'en-US', key: k('drills-b2b'), source: 'channel', path: `/en/c/${k('drills-b2b')}` },
      { channelId: web, channelCode: `t214a-${stamp}-web`, languageCode: 'pl-PL', key: k('drills'), source: 'global', path: `/pl/c/${k('drills')}` },
      { channelId: web, channelCode: `t214a-${stamp}-web`, languageCode: 'en-US', key: k('drills-en'), source: 'channel_language', path: `/en/c/${k('drills-en')}` },
    ]);
    expect(body.data.upgradeRenames).toEqual([]);
    expect(await auditCount(id, 'category.create')).toBe(1);
  });

  it('GET is 404 NOT_FOUND for an unknown, malformed or deleted id', async () => {
    const gone = await createdId(k('gone'));
    expect((await h.app.inject({ method: 'DELETE', url: `${URL}/${gone}`, ...ADMIN })).statusCode).toBe(204);
    for (const id of [randomUUID(), 'not-a-uuid', gone]) {
      const res = await read(id);
      expect([res.statusCode, res.json().error.code], id).toEqual([404, ERROR_CODES.NOT_FOUND]);
    }
  });

  it('GET lists the upgrade record rows, with the legacy redirect\'s paths', async () => {
    const id = await createdId(k('renamed'));
    const renameId = randomUUID();
    await h.em().fork().getConnection().execute(
      `insert into "category_upgrade_slug_renames" ("id", "category_id", "old_slug", "new_slug", "reason", "tie", "legacy_redirect", "renamed_at")
       values (?, ?, ?, ?, 'grammar', false, true, now())`,
      [renameId, id, `T214A_${stamp}_Renamed`, k('renamed')],
    );
    const body = categoryUrlKeysResponseSchema.parse((await read(id)).json());
    expect(body.data.upgradeRenames).toHaveLength(1);
    expect(body.data.upgradeRenames[0]).toMatchObject({ id: renameId, oldSlug: `T214A_${stamp}_Renamed`, newSlug: k('renamed'), reason: 'grammar', tie: false, legacyRedirect: true });
    expect(body.data.upgradeRenames[0]!.legacyRedirectPaths).toEqual(
      expect.arrayContaining([{ channelId: web, languageCode: 'pl-PL', path: `/pl/c/${k('renamed')}` }]),
    );
    expect(body.data.upgradeRenames[0]!.tieWith).toBeNull();
  });

  // Ruling Q1 (2026-12-21; US3 scenario 4) — a tie names the other category, while it exists.
  it('GET names the other category of a tie, and only its id once that category is deleted', async () => {
    const renamed = await createdId(k('tie-renamed'));
    const other = await createdId(k('tie-kept'), {}, 'Kept holder');
    const renameId = randomUUID();
    await h.em().fork().getConnection().execute(
      `insert into "category_upgrade_slug_renames" ("id", "category_id", "old_slug", "new_slug", "reason", "tie", "tie_category_id", "legacy_redirect", "renamed_at")
       values (?, ?, ?, ?, 'duplicate', true, ?, false, now())`,
      [renameId, renamed, k('tie-kept'), k('tie-renamed'), other],
    );
    const live = categoryUrlKeysResponseSchema.parse((await read(renamed, READER)).json());
    expect(live.data.upgradeRenames).toHaveLength(1);
    expect(live.data.upgradeRenames[0]).toMatchObject({ id: renameId, tie: true, legacyRedirect: false });
    expect(live.data.upgradeRenames[0]!.tieWith).toEqual({
      categoryId: other,
      category: { name: { 'en-US': 'Kept holder', 'pl-PL': 'Kept holder PL' }, slug: k('tie-kept') },
    });

    expect((await h.app.inject({ method: 'DELETE', url: `${URL}/${other}`, ...ADMIN })).statusCode).toBe(204);
    const gone = categoryUrlKeysResponseSchema.parse((await read(renamed, READER)).json());
    expect(gone.data.upgradeRenames[0]!.tieWith).toEqual({ categoryId: other, category: null });

    // Removed outright (the record has no foreign key): the same.
    await h.em().fork().getConnection().execute(`delete from "categories" where "id" = ?`, [other]);
    const removed = categoryUrlKeysResponseSchema.parse((await read(renamed, READER)).json());
    expect(removed.data.upgradeRenames[0]!.tieWith).toEqual({ categoryId: other, category: null });
  });

  it('GET answers tieWith null for a tie recorded without the other category', async () => {
    const id = await createdId(k('tie-unknown'));
    await h.em().fork().getConnection().execute(
      `insert into "category_upgrade_slug_renames" ("id", "category_id", "old_slug", "new_slug", "reason", "tie", "legacy_redirect", "renamed_at")
       values (?, ?, ?, ?, 'duplicate', true, false, now())`,
      [randomUUID(), id, k('tie-unknown-old'), k('tie-unknown')],
    );
    const body = categoryUrlKeysResponseSchema.parse((await read(id)).json());
    expect(body.data.upgradeRenames[0]).toMatchObject({ tie: true, tieWith: null });
  });

  it('an orphan row of a language the channel dropped reads applies: false', async () => {
    const orphanChannel = await channel(`t214a-${stamp}-orph`, ['pl-PL', 'en-US'], 'pl-PL');
    const id = await createdId(k('orphan'), { channelUrlKeys: [{ channelId: orphanChannel, languageCode: 'en-US', key: k('orphan-en') }] });
    await h.em().fork().getConnection().execute(`update "sales_channels" set "languages" = '["pl-PL"]'::jsonb where "id" = ?`, [orphanChannel]);
    const body = categoryUrlKeysResponseSchema.parse((await read(id)).json());
    expect(body.data.channelKeys).toEqual([{ channelId: orphanChannel, languageCode: 'en-US', key: k('orphan-en'), applies: false }]);
  });

  it('409 CATEGORY_URL_KEY_TAKEN names the holder in the admin\'s language; nothing is written', async () => {
    const holder = await createdId(k('holder'), { channelUrlKeys: [{ channelId: web, key: k('shared') }] }, 'Holder');
    const id = await createdId(k('mine'));
    // An admin is answered in their stored preferred language (kernel `request-language.ts`).
    const setLanguage = (preferredLanguage: string) =>
      h.app.inject({ method: 'PATCH', url: '/api/v1/admin/me/preferred-language', ...ADMIN, payload: { preferredLanguage } });
    const before = (await h.app.inject({ method: 'GET', url: '/api/v1/admin/me', ...ADMIN })).json() as { data?: { preferredLanguage?: string | null } };
    expect((await setLanguage('pl')).statusCode).toBe(200);
    let res;
    try {
      res = await patch(id, { channelUrlKeys: [{ channelId: web, languageCode: 'en-US', key: k('shared') }] });
    } finally {
      await setLanguage(before.data?.preferredLanguage ?? 'en');
    }
    expect(res.statusCode, res.body).toBe(409);
    const error = res.json().error as { code: string; message: string; details: unknown };
    expect(error.code).toBe(ERROR_CODES.CATEGORY_URL_KEY_TAKEN);
    expect(categoryUrlKeyTakenDetailsSchema.parse(error.details)).toEqual({
      conflicts: [{ channelId: web, languageCode: 'en-US', key: k('shared'), heldByCategoryId: holder, heldByCategoryName: 'Holder PL' }],
    });
    expect(error.message).toMatch(/kategori/i);
    expect(categoryUrlKeysResponseSchema.parse((await read(id)).json()).data.channelKeys).toEqual([]);
    expect(await auditCount(id, 'category.update')).toBe(0);
  });

  it('409 CATEGORY_SLUG_TAKEN on POST and PATCH for a Global key another category holds as its Global key or key row', async () => {
    const holder = await createdId(k('saws'), { channelUrlKeys: [{ channelId: b2b, key: k('saws-pro') }] }, 'Saws');
    const post = await create(k('saws'));
    expect([post.statusCode, post.json().error.code]).toEqual([409, ERROR_CODES.CATEGORY_SLUG_TAKEN]);
    expect(categorySlugTakenDetailsSchema.parse(post.json().error.details)).toEqual({
      slug: k('saws'),
      conflicts: [{ channelId: null, languageCode: null, key: k('saws'), heldByCategoryId: holder, heldByCategoryName: 'Saws' }],
    });
    const id = await createdId(k('other'));
    const res = await patch(id, { slug: k('saws-pro') });
    expect([res.statusCode, res.json().error.code]).toEqual([409, ERROR_CODES.CATEGORY_SLUG_TAKEN]);
    expect(categorySlugTakenDetailsSchema.parse(res.json().error.details).conflicts[0]).toMatchObject({ key: k('saws-pro'), heldByCategoryId: holder });
  });

  it('422 SCOPE_INVALID for an unknown channel or a language it does not offer; VALIDATION_FAILED for a null key or a bad key', async () => {
    const id = await createdId(k('scopes'));
    const unknown = await patch(id, { channelUrlKeys: [{ channelId: randomUUID(), key: k('x') }] });
    expect([unknown.statusCode, unknown.json().error.code, unknown.json().error.details.reason]).toEqual([422, ERROR_CODES.SCOPE_INVALID, 'unknown_channel']);
    const language = await patch(id, { channelUrlKeys: [{ channelId: b2b, languageCode: 'pl-PL', key: k('x') }] });
    expect([language.statusCode, language.json().error.code, language.json().error.details.reason]).toEqual([
      422,
      ERROR_CODES.SCOPE_INVALID,
      'language_not_offered',
    ]);
    // The request schema refuses these before the route runs: the routes' existing 400 for a body
    // outside the schema (the writer's own refusal of the same key, on the port, is 422).
    for (const key of [null, 'Not Kebab']) {
      const res = await patch(id, { channelUrlKeys: [{ channelId: web, key }] });
      expect([res.statusCode, res.json().error.code], String(key)).toEqual([400, ERROR_CODES.VALIDATION_FAILED]);
    }
  });

  it('PATCH writes keys in one audited Command with slug and urlKeys before/after; a key-only patch that changes nothing records nothing', async () => {
    const id = await createdId(k('audited'));
    const res = await patch(id, { slug: k('audited-2'), channelUrlKeys: [{ channelId: web, languageCode: 'en-US', key: k('audited-en') }] });
    expect(res.statusCode, res.body).toBe(200);
    const entries = await h.em().fork().find(AuditLogEntry, { objectType: 'category', objectId: id, action: 'category.update' });
    expect(entries).toHaveLength(1);
    expect(entries[0]!.stateBefore).toMatchObject({ slug: k('audited'), urlKeys: [] });
    expect(entries[0]!.stateAfter).toMatchObject({
      slug: k('audited-2'),
      urlKeys: [{ channelId: web, languageCode: 'en-US', key: k('audited-en') }],
      changedFields: ['slug', 'urlKeys'],
    });

    const again = await patch(id, { channelUrlKeys: [{ channelId: web, languageCode: 'en-US', key: k('audited-en') }] });
    expect(again.statusCode, again.body).toBe(200);
    expect(await auditCount(id, 'category.update')).toBe(1);

    const inherit = await patch(id, { channelUrlKeys: [{ channelId: web, languageCode: 'en-US', key: { inherit: true } }] });
    expect(inherit.statusCode, inherit.body).toBe(200);
    expect(categoryUrlKeysResponseSchema.parse((await read(id)).json()).data.channelKeys).toEqual([]);
    expect(await auditCount(id, 'category.update')).toBe(2);
  });

  it('DELETE releases the key rows: another category may take them', async () => {
    const gone = await createdId(k('release'), { channelUrlKeys: [{ channelId: web, key: k('release-web') }] });
    expect((await h.app.inject({ method: 'DELETE', url: `${URL}/${gone}`, ...ADMIN })).statusCode).toBe(204);
    const entry = await h.em().fork().findOne(AuditLogEntry, { objectType: 'category', objectId: gone, action: 'category.delete' });
    expect(entry?.stateBefore).toMatchObject({ urlKeys: [{ channelId: web, languageCode: null, key: k('release-web') }] });
    await createdId(k('release'), { channelUrlKeys: [{ channelId: web, key: k('release-web') }] });
  });

  it('a catalog:read admin is refused the writes 403', async () => {
    const id = await createdId(k('reader'));
    const res = await h.app.inject({ method: 'PATCH', url: `${URL}/${id}`, ...READER, payload: { channelUrlKeys: [{ channelId: web, key: k('r') }] } });
    expect(res.statusCode).toBe(403);
  });
});
