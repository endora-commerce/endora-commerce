import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addressClassKey,
  channelUrlLanguages,
  urlRedirectBulkValidateResponseSchema,
  urlRedirectListResponseSchema,
  urlRedirectRuleSchema,
  urlRedirectValidateResponseSchema,
  type AddressClass,
  type UrlAddressSource,
} from '@endora-commerce/contracts';
import { AuditLogEntry, hashPassword, SalesChannel } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { AdminUser } from '../../helpers/package-entities.js';
import { STUB_CUSTOMER_PASSWORD } from '../../helpers/seed-organizations.js';

/**
 * `specs/213-url-redirects/` T019 — every rule route of `contracts/admin-api.md` §1 with its
 * `requireAdmin` literal (`url_redirects:read` / `url_redirects:write`), the refusal before any
 * validation, list filters and cursor, `validate` writing nothing, `check-url`, the
 * `confirmShadowing` and `flattenChains` round trips, the error-envelope codes, and `targetLabel`
 * absent for an entity hidden from the caller.
 */

/** `stub-settings-viewer-session` — given `url_redirects:read` and nothing else below. */
const READER_ID = '00000000-0000-4000-8000-0000000000d1';
const ADMIN = { b2b_session: 'stub-admin-session' };
const READER = { b2b_session: 'stub-settings-viewer-session' };
const BASE = '/api/v1/admin/url-redirects';

const TEST_ENTITY_TYPE = 'url_redirects_test_page';
const VISIBLE_ENTITY = randomUUID();
const HIDDEN_ENTITY = randomUUID();
/** An entity only some buyers may see: a rule targeting it can only answer in the lazy tier. */
const RESTRICTED_ENTITY = randomUUID();

describe('url_redirects rules API (213 T019)', () => {
  let h: BackendServerHandle;
  let channelId: string;
  let language: string;
  const tag = randomUUID().slice(0, 8);
  const live = new Set<string>();

  beforeAll(async () => {
    h = await setupBackendServer();
    const channel = await h.em().findOneOrFail(SalesChannel, { systemDefault: true });
    channelId = channel.id;
    language = channel.defaultLanguage;

    const role = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/admin-roles/url_redirects_reader',
      cookies: ADMIN,
      payload: { code: 'url_redirects_reader', name: 'URL redirects reader', permissions: ['url_redirects:read'] },
    });
    expect(role.statusCode, role.body).toBe(200);
    const roleId = (role.json() as { data: { id: string } }).data.id;
    const em = h.em();
    const reader = await em.findOne(AdminUser, { id: READER_ID });
    if (reader === null) {
      em.create(AdminUser, {
        id: READER_ID,
        email: 'url-redirects-reader@example.com',
        passwordHash: await hashPassword(STUB_CUSTOMER_PASSWORD),
        firstName: 'Redirects',
        lastName: 'Reader',
        adminRoleId: roleId,
        status: 'active',
      });
    } else {
      reader.adminRoleId = roleId;
    }
    await em.flush();

    // A fake address source: one entity every administrator may see, one nobody may, and a set
    // of live addresses the tests fill in.
    const source: UrlAddressSource = {
      entityType: TEST_ENTITY_TYPE,
      changeEvents: [],
      tracksMoves: false,
      compileAddresses: async (_channel, ids) =>
        new Map(
          ids.map((id) => [
            id,
            { visibility: id === RESTRICTED_ENTITY ? ('restricted' as const) : ('public' as const), paths: new Map([[language, `/page-${id.slice(0, 8)}`]]) },
          ]),
        ),
      visibleAddress: async () => null,
      classifyPaths: async (_channel, items) =>
        new Map<string, AddressClass>(
          items.filter((i) => live.has(i.logicalPath)).map((i) => [addressClassKey(i.languageCode, i.logicalPath), 'live']),
        ),
      resolveKeys: async () => new Map(),
      visibleToAdmin: async (ids) => new Set(ids.filter((id) => id !== HIDDEN_ENTITY)),
      missing: async () => new Set(),
      formerAddresses: async () => ({ items: [], next: null }),
    };
    h.container.resolve<{ register(s: UrlAddressSource, m: string): void }>('urlAddressSourceRegistry').register(source, 'catalog');
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const create = (payload: Record<string, unknown>, cookies = ADMIN) =>
    h.app.inject({ method: 'POST', url: `${BASE}/rules`, cookies, payload });

  const body = (source: string, target: Record<string, unknown> = { kind: 'path', path: `/new-${tag}` }, extra: Record<string, unknown> = {}) => ({
    salesChannelId: channelId,
    languageCode: null,
    matchType: 'exact',
    source,
    target,
    ...extra,
  });

  it('refuses an anonymous caller with 401 and a reader with 403 before reading the body', async () => {
    const anonymous = await h.app.inject({ method: 'POST', url: `${BASE}/rules`, payload: { junk: true } });
    expect(anonymous.statusCode).toBe(401);
    for (const [method, url] of [
      ['POST', `${BASE}/rules`],
      ['PATCH', `${BASE}/rules/${randomUUID()}`],
      ['DELETE', `${BASE}/rules/${randomUUID()}`],
      ['POST', `${BASE}/rules/bulk`],
    ] as const) {
      const res = await h.app.inject({ method, url, cookies: READER, payload: { junk: true } });
      expect(res.statusCode, `${method} ${url}`).toBe(403);
    }
    for (const [method, url] of [
      ['GET', `${BASE}/rules`],
      ['GET', `${BASE}/rules/${randomUUID()}`],
      ['POST', `${BASE}/rules/validate`],
      ['POST', `${BASE}/rules/bulk/validate`],
      ['POST', `${BASE}/rules/check-url`],
    ] as const) {
      const res = await h.app.inject(method === 'GET' ? { method, url } : { method, url, payload: { junk: true } });
      expect(res.statusCode, `${method} ${url}`).toBe(401);
    }
  });

  it('creates a rule with 301 when no status is sent, normalised, audited once', async () => {
    const res = await create(body(`/Old-${tag}/`));
    expect(res.statusCode, res.body).toBe(201);
    const rule = urlRedirectRuleSchema.parse(res.json().data);
    expect(rule).toMatchObject({
      statusCode: 301,
      source: `/Old-${tag}`, // normalised with its case kept (owner ruling OD-2)
      sourceDisplay: `/Old-${tag}/`,
      origin: 'manual',
      version: 1,
      tier: 'none',
      health: 'not_compiled',
    });
    const audits = await h.em().find(AuditLogEntry, { action: 'url_redirect.create', objectId: rule.id });
    expect(audits).toHaveLength(1);

    const duplicate = await create(body(`/Old-${tag}`));
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json().error).toMatchObject({ code: 'URL_REDIRECT_SOURCE_TAKEN', details: { ruleId: rule.id } });
    // Another spelling of the same address is a case variant on this case-insensitive channel (OD-2).
    const variant = await create(body(`/old-${tag}`));
    expect(variant.statusCode).toBe(422);
    expect(variant.json().error).toMatchObject({ code: 'URL_REDIRECT_SOURCE_CASE_VARIANT', details: { ruleId: rule.id } });
  });

  it('answers the §5 codes in the error envelope', async () => {
    const regex = await create(body('^/shop/(.*)\\.html$'));
    expect(regex.statusCode).toBe(422);
    expect(regex.json().error.code).toBe('URL_REDIRECT_SOURCE_REGEX_NOT_SUPPORTED');

    const protectedSource = await create(body('/api/v1/x'));
    expect(protectedSource.statusCode).toBe(422);
    expect(protectedSource.json().error).toMatchObject({ code: 'URL_REDIRECT_SOURCE_PROTECTED', details: { segment: 'api' } });

    const gone = await create(body(`/gone-${tag}`, { kind: 'path', path: '/x' }, { statusCode: 410 }));
    expect(gone.statusCode).toBe(422);
    expect(gone.json().error.code).toBe('URL_REDIRECT_TARGET_INVALID');

    const offsite = await create(body(`/off-${tag}`, { kind: 'url', url: 'https://evil.example/x' }));
    expect(offsite.statusCode).toBe(422);
    expect(offsite.json().error.code).toBe('URL_REDIRECT_TARGET_OFFSITE');

    const pattern = await create(body('/*/x', undefined, { matchType: 'pattern' }));
    expect(pattern.statusCode).toBe(422);
    expect(pattern.json().error.code).toBe('URL_REDIRECT_PATTERN_INVALID');

    const entity = await create(body(`/ent-${tag}`, { kind: 'entity', entityType: 'nothing_registered', entityId: randomUUID() }));
    expect(entity.statusCode).toBe(422);
    expect(entity.json().error.code).toBe('URL_REDIRECT_TARGET_ENTITY_NOT_FOUND');
  });

  it('answers 400 VALIDATION_FAILED naming notFoundEntryId for an entry that does not exist or is on another channel (T137, review N7)', async () => {
    const foreign = randomUUID();
    await h
      .em()
      .getConnection()
      .execute(
        `insert into url_redirect_not_found_paths (id, sales_channel_id, path, hits, first_seen_at, last_seen_at) values (?, ?, ?, 1, now(), now())`,
        [foreign, randomUUID(), `/foreign-${tag}`],
      );
    for (const notFoundEntryId of [randomUUID(), foreign]) {
      const res = await create(body(`/nf-entry-${tag}`, undefined, { notFoundEntryId }));
      expect(res.statusCode, res.body).toBe(400);
      expect(res.json().error).toMatchObject({ code: 'VALIDATION_FAILED', details: { field: 'notFoundEntryId', notFoundEntryId } });
    }
    await h.em().getConnection().execute(`delete from url_redirect_not_found_paths where id = ?`, [foreign]);
  });

  it('reads, updates with the version check, and deletes a rule', async () => {
    const created = urlRedirectRuleSchema.parse((await create(body(`/edit-${tag}`))).json().data);
    const read = await h.app.inject({ method: 'GET', url: `${BASE}/rules/${created.id}`, cookies: READER });
    expect(read.statusCode).toBe(200);
    expect(read.json().data.resolvedTarget).toEqual([{ languageCode: null, location: `/new-${tag}` }]);

    expect((await h.app.inject({ method: 'GET', url: `${BASE}/rules/${randomUUID()}`, cookies: ADMIN })).json().error.code).toBe(
      'URL_REDIRECT_RULE_NOT_FOUND',
    );
    expect((await h.app.inject({ method: 'GET', url: `${BASE}/rules/not-a-uuid`, cookies: ADMIN })).statusCode).toBe(404);

    const stale = await h.app.inject({
      method: 'PATCH',
      url: `${BASE}/rules/${created.id}`,
      cookies: ADMIN,
      payload: { ...body(`/edit-${tag}`, { kind: 'path', path: '/elsewhere' }), expectedVersion: 7 },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe('URL_REDIRECT_VERSION_CONFLICT');

    const updated = await h.app.inject({
      method: 'PATCH',
      url: `${BASE}/rules/${created.id}`,
      cookies: ADMIN,
      payload: { ...body(`/edit-${tag}`, { kind: 'path', path: '/elsewhere' }, { statusCode: 302 }), expectedVersion: 1 },
    });
    expect(updated.statusCode, updated.body).toBe(200);
    expect(updated.json().data).toMatchObject({ version: 2, statusCode: 302, target: { kind: 'path', path: '/elsewhere' } });

    const deleted = await h.app.inject({ method: 'DELETE', url: `${BASE}/rules/${created.id}`, cookies: ADMIN });
    expect(deleted.statusCode).toBe(204);
    expect((await h.app.inject({ method: 'GET', url: `${BASE}/rules/${created.id}`, cookies: ADMIN })).statusCode).toBe(404);
    expect(await h.em().count(AuditLogEntry, { objectId: created.id, action: { $like: 'url_redirect.%' } })).toBe(3);
  });

  it('lists with filters and a cursor, and bulk-disables', async () => {
    const ids: string[] = [];
    for (const n of [1, 2, 3]) {
      ids.push(urlRedirectRuleSchema.parse((await create(body(`/list-${tag}-${n}`))).json().data).id);
    }
    const first = await h.app.inject({ method: 'GET', url: `${BASE}/rules?q=list-${tag}&limit=2&sort=source&order=asc`, cookies: READER });
    expect(first.statusCode, first.body).toBe(200);
    const page1 = urlRedirectListResponseSchema.parse(first.json());
    expect(page1.data.map((r) => r.sourceDisplay)).toEqual([`/list-${tag}-1`, `/list-${tag}-2`]);
    expect(page1.nextCursor).not.toBeNull();
    const second = await h.app.inject({
      method: 'GET',
      url: `${BASE}/rules?q=list-${tag}&limit=2&sort=source&order=asc&cursor=${encodeURIComponent(page1.nextCursor as string)}`,
      cookies: READER,
    });
    const page2 = urlRedirectListResponseSchema.parse(second.json());
    expect(page2.data.map((r) => r.sourceDisplay)).toEqual([`/list-${tag}-3`]);
    expect(page2.nextCursor).toBeNull();

    const bulk = await h.app.inject({ method: 'POST', url: `${BASE}/rules/bulk`, cookies: ADMIN, payload: { ids: ids.slice(0, 2), action: 'disable' } });
    expect(bulk.statusCode).toBe(200);
    expect(bulk.json().data).toEqual({ affected: 2, operationId: null });
    const disabled = urlRedirectListResponseSchema.parse(
      (await h.app.inject({ method: 'GET', url: `${BASE}/rules?q=list-${tag}&enabled=false`, cookies: READER })).json(),
    );
    expect(disabled.data.map((r) => r.id).sort()).toEqual(ids.slice(0, 2).sort());
    expect(disabled.data.every((r) => r.health === 'disabled')).toBe(true);
    const exact = urlRedirectListResponseSchema.parse(
      (await h.app.inject({ method: 'GET', url: `${BASE}/rules?q=list-${tag}&matchType=prefix`, cookies: READER })).json(),
    );
    expect(exact.data).toEqual([]);
  });

  it('validates without writing', async () => {
    const before = await h.em().count(AuditLogEntry, { action: { $like: 'url_redirect.%' } });
    const res = await h.app.inject({ method: 'POST', url: `${BASE}/rules/validate`, cookies: READER, payload: body('/a$') });
    expect(res.statusCode, res.body).toBe(200);
    const answer = urlRedirectValidateResponseSchema.parse(res.json().data);
    expect(answer.refusals.map((r) => r.code)).toEqual(['URL_REDIRECT_SOURCE_REGEX_NOT_SUPPORTED']);
    const ok = urlRedirectValidateResponseSchema.parse(
      (await h.app.inject({ method: 'POST', url: `${BASE}/rules/validate`, cookies: READER, payload: body(`/Valid-${tag}`) })).json().data,
    );
    expect(ok).toMatchObject({ refusals: [], normalizedSource: `/Valid-${tag}` });
    expect(await h.em().count(AuditLogEntry, { action: { $like: 'url_redirect.%' } })).toBe(before);
    const listed = urlRedirectListResponseSchema.parse(
      (await h.app.inject({ method: 'GET', url: `${BASE}/rules?q=valid-${tag}`, cookies: READER })).json(),
    );
    expect(listed.data).toEqual([]);
  });

  describe('a lazy rule behind the language redirect (213 T153, ruling 2 on #2750)', () => {
    const CODE = 'LAZY_RULE_BEHIND_LANGUAGE_REDIRECT';
    const restricted = { kind: 'entity', entityType: TEST_ENTITY_TYPE, entityId: RESTRICTED_ENTITY };
    let prefixedSource: (source: string) => string;

    beforeAll(async () => {
      // The default channel prefixes its default language: an unprefixed address is sent on to it first.
      const channel = await h.em().findOneOrFail(SalesChannel, { id: channelId });
      expect(channel.prefixDefaultLanguage).toBe(true);
      const own = channelUrlLanguages(channel).find((l) => l.isDefault);
      prefixedSource = (source) => `/${own?.prefix}${source}`;
    });

    const validate = async (payload: Record<string, unknown>) => {
      const res = await h.app.inject({ method: 'POST', url: `${BASE}/rules/validate`, cookies: READER, payload });
      expect(res.statusCode, res.body).toBe(200);
      return urlRedirectValidateResponseSchema.parse(res.json().data);
    };

    it('warns at validate time, naming the prefixed source and the language, and not for a language rule or a public rule', async () => {
      const source = `/lazy-lang-${tag}`;
      const answer = await validate(body(source, restricted));
      expect(answer.refusals).toEqual([]);
      expect(answer.warnings).toEqual([
        { code: CODE, details: { salesChannelId: channelId, prefixedSource: prefixedSource(source), languageCode: language } },
      ]);
      expect((await validate(body(source, restricted, { languageCode: language }))).warnings.map((w) => w.code)).not.toContain(CODE);
      expect((await validate(body(prefixedSource(source), restricted))).warnings.map((w) => w.code)).not.toContain(CODE);
      expect((await validate(body(source))).warnings.map((w) => w.code)).not.toContain(CODE);
    });

    it('saves the rule on create and on update: a warning, never a refusal, and validate warns for the stored rule too', async () => {
      const source = `/lazy-save-${tag}`;
      const created = await create(body(source, restricted));
      expect(created.statusCode, created.body).toBe(201);
      const rule = urlRedirectRuleSchema.parse(created.json().data);
      const warned = await validate({ ...body(source, restricted), id: rule.id });
      expect(warned.warnings.map((w) => w.code)).toEqual([CODE]);

      const updated = await h.app.inject({
        method: 'PATCH',
        url: `${BASE}/rules/${rule.id}`,
        cookies: ADMIN,
        payload: { ...body(source, restricted, { statusCode: 302 }), expectedVersion: rule.version },
      });
      expect(updated.statusCode, updated.body).toBe(200);
      expect(updated.json().data).toMatchObject({ version: rule.version + 1, statusCode: 302, languageCode: null });
    });
  });

  it('refuses a chain and a loop, and flattens a chain on request', async () => {
    await create(body(`/chain-b-${tag}`, { kind: 'path', path: `/chain-c-${tag}` }));
    const chain = await create(body(`/chain-a-${tag}`, { kind: 'path', path: `/chain-b-${tag}` }));
    expect(chain.statusCode).toBe(409);
    expect(chain.json().error.code).toBe('URL_REDIRECT_CHAIN');
    const flattened = await create(body(`/chain-a-${tag}`, { kind: 'path', path: `/chain-b-${tag}` }, { flattenChains: true }));
    expect(flattened.statusCode, flattened.body).toBe(201);
    expect(flattened.json().data.target).toEqual({ kind: 'path', path: `/chain-c-${tag}` });

    const loop = await create(body(`/chain-c-${tag}`, { kind: 'path', path: `/chain-b-${tag}` }, { flattenChains: true }));
    expect(loop.statusCode).toBe(409);
    expect(loop.json().error.code).toBe('URL_REDIRECT_LOOP');
  });

  it('warns in the form about a target with no page, not about one the chain or loop check answers, and saves the rule (issue #3131)', async () => {
    const warned = async (payload: Record<string, unknown>) => {
      const res = await h.app.inject({ method: 'POST', url: `${BASE}/rules/validate`, cookies: READER, payload });
      expect(res.statusCode, res.body).toBe(200);
      const answer = urlRedirectValidateResponseSchema.parse(res.json().data);
      return { refusals: answer.refusals.map((r) => r.code), warnings: answer.warnings.map((w) => w.code) };
    };
    const to = (path: string) => ({ kind: 'path', path });
    live.add(`/there-${tag}`);
    expect(await warned(body(`/no-page-${tag}`, to(`/nowhere-${tag}`)))).toEqual({ refusals: [], warnings: ['TARGET_NOT_A_PAGE'] });
    for (const path of [`/there-${tag}`, '/catalog', '/']) {
      expect(await warned(body(`/no-page-${tag}`, to(path))), path).toEqual({ refusals: [], warnings: [] });
    }
    const saved = await create(body(`/no-page-${tag}`, to(`/nowhere-${tag}`)));
    expect(saved.statusCode, saved.body).toBe(201);
    expect(await warned(body(`/before-${tag}`, to(`/no-page-${tag}`)))).toEqual({ refusals: ['URL_REDIRECT_CHAIN'], warnings: [] });
    expect(await warned(body(`/nowhere-${tag}`, to(`/no-page-${tag}`)))).toEqual({ refusals: ['URL_REDIRECT_LOOP'], warnings: [] });
  });

  it('says why a language rule\'s target with the language prefix leads nowhere, once (issue #3263)', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: `${BASE}/rules/validate`,
      cookies: READER,
      payload: body(`/prefixed-${tag}`, { kind: 'path', path: `/en/nowhere-${tag}` }, { languageCode: 'en-US' }),
    });
    expect(res.statusCode, res.body).toBe(200);
    const answer = urlRedirectValidateResponseSchema.parse(res.json().data);
    expect(answer.warnings.map((w) => w.code)).toEqual(['TARGET_REPEATS_LANGUAGE_PREFIX']);
  });

  it('refuses an "always" rule over a live page until confirmed', async () => {
    // A language rule: its source is the logical path the source classifies (the default channel
    // prefixes its default language, so a raw path is not any language's address).
    live.add(`/live-${tag}`);
    const refused = await create(body(`/live-${tag}`, undefined, { languageCode: language }));
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.code).toBe('URL_REDIRECT_SHADOWS_LIVE_PAGE');
    const confirmed = await create(body(`/live-${tag}`, undefined, { languageCode: language, confirmShadowing: true }));
    expect(confirmed.statusCode, confirmed.body).toBe(201);
  });

  it('labels an entity target only for a caller who may see the entity', async () => {
    const visible = await create(body(`/ent-v-${tag}`, { kind: 'entity', entityType: TEST_ENTITY_TYPE, entityId: VISIBLE_ENTITY }));
    expect(visible.statusCode, visible.body).toBe(201);
    // The entity's name, never its address (T156); the address is in `resolvedTarget`.
    expect(visible.json().data.targetLabel).not.toBe(`/page-${VISIBLE_ENTITY.slice(0, 8)}`);
    const hidden = await create(body(`/ent-h-${tag}`, { kind: 'entity', entityType: TEST_ENTITY_TYPE, entityId: HIDDEN_ENTITY }));
    expect(hidden.statusCode).toBe(201);
    expect(hidden.json().data).not.toHaveProperty('targetLabel');
    const listed = urlRedirectListResponseSchema.parse(
      (await h.app.inject({ method: 'GET', url: `${BASE}/rules?targetEntityId=${HIDDEN_ENTITY}`, cookies: READER })).json(),
    );
    expect(listed.data).toHaveLength(1);
    expect(listed.data[0]).not.toHaveProperty('targetLabel');
  });

  it('warns before a removal that leaves a keep-the-rest prefix into an exact rule, and never blocks it (review of #2726, nit on N2; T140)', async () => {
    const p = `${tag}-n2left`;
    const created: Record<'y' | 'c' | 'k', string> = { y: '', c: '', k: '' };
    // Y exact /mid → /new and C exact /old → /new first; K keep-the-rest /old → /mid is then no chain, C answering /old.
    for (const [key, source, target, extra] of [
      ['y', `/kmid-${p}`, `/knew-${p}`, {}],
      ['c', `/kold-${p}`, `/knew-${p}`, {}],
      ['k', `/kold-${p}`, `/kmid-${p}`, { matchType: 'prefix' }],
    ] as const) {
      const keepRest = key === 'k';
      const res = await create(body(source, { kind: 'path', path: target, ...(keepRest ? { keepRemainder: true } : {}) }, extra));
      expect(res.statusCode, res.body).toBe(201);
      created[key] = (res.json() as { data: { id: string } }).data.id;
    }
    const res = await h.app.inject({
      method: 'POST',
      url: `${BASE}/rules/validate`,
      cookies: ADMIN,
      payload: { ...body(`/kold-${p}`, { kind: 'path', path: `/knew-${p}` }, { enabled: false }), id: created.c },
    });
    expect(res.statusCode, res.body).toBe(200);
    const data = (res.json() as { data: { refusals: unknown[]; warnings: Array<{ code: string; details?: Record<string, unknown> }> } }).data;
    expect(data.refusals).toEqual([]);
    expect(data.warnings).toContainEqual({ code: 'KEEP_REMAINDER_CHAIN_LEFT', details: { ruleId: created.k, chain: [created.k, created.y], source: `/kold-${p}` } });

    // A disable and a delete say the same before they run (T140), to an administrator who may only read.
    const check = async (payload: object) =>
      h.app.inject({ method: 'POST', url: `${BASE}/rules/bulk/validate`, cookies: READER, payload });
    for (const action of ['disable', 'delete']) {
      const answer = await check({ ids: [created.c], action });
      expect(answer.statusCode, answer.body).toBe(200);
      expect(urlRedirectBulkValidateResponseSchema.parse(answer.json().data).warnings).toEqual([
        { code: 'KEEP_REMAINDER_CHAIN_LEFT', details: { ruleId: created.k, chain: [created.k, created.y], source: `/kold-${p}` } },
      ]);
    }
    // Removed together with the rule it would leave, or unknown: nothing is left behind.
    expect((await check({ ids: [created.c, created.k], action: 'delete' })).json().data).toEqual({ warnings: [] });
    expect((await check({ ids: [randomUUID()], action: 'delete' })).json().data).toEqual({ warnings: [] });
    expect((await check({ ids: [created.c], action: 'enable' })).statusCode).toBe(400);
    // The check wrote nothing, and the delete it warned about still runs.
    expect((await h.app.inject({ method: 'GET', url: `${BASE}/rules/${created.c}`, cookies: ADMIN })).json().data.enabled).toBe(true);
    expect((await h.app.inject({ method: 'DELETE', url: `${BASE}/rules/${created.c}`, cookies: ADMIN })).statusCode).toBe(204);
  });

  describe('a write that exposes a loop (review N1, research R-12 amendment N1)', () => {
    /**
     * X exact /a → /b, Y prefix /b → /a, C exact /b → /c, all in force — seeded straight into the
     * store: created off (no graph edge), then switched on underneath the API.
     */
    const seed = async (label: string) => {
      const p = `${tag}-${label}`;
      const ids: Record<'x' | 'y' | 'c', string> = { x: '', y: '', c: '' };
      for (const [key, source, target, matchType] of [
        // Written with a trailing slash: stored as `/xa-…`, displayed as written.
        ['x', `/xa-${p}/`, `/xb-${p}`, 'exact'],
        ['y', `/xb-${p}`, `/xa-${p}`, 'prefix'],
        ['c', `/xb-${p}`, `/xc-${p}`, 'exact'],
      ] as const) {
        const res = await create(body(source, { kind: 'path', path: target }, { matchType, enabled: false }));
        expect(res.statusCode, res.body).toBe(201);
        ids[key] = (res.json() as { data: { id: string } }).data.id;
      }
      await h.em().getConnection().execute('update url_redirect_rules set enabled = true where id in (?, ?, ?)', [ids.x, ids.y, ids.c]);
      return { ...ids, p };
    };

    it('refuses each of the five routes with 409 URL_REDIRECT_LOOP naming the cycle, and writes nothing', async () => {
      const { x, y, c, p } = await seed('five');
      const auditsBefore = await h.em().count(AuditLogEntry, { action: { $like: 'url_redirect.%' } });
      const patch = (payload: Record<string, unknown>) =>
        h.app.inject({ method: 'PATCH', url: `${BASE}/rules/${c}`, cookies: ADMIN, payload: { ...payload, expectedVersion: 1 } });
      const attempts = [
        await patch(body(`/xz-${p}`, { kind: 'path', path: `/xc-${p}` })),
        await patch(body(`/xb-${p}`, { kind: 'path', path: `/xc-${p}` }, { enabled: false })),
        await h.app.inject({ method: 'POST', url: `${BASE}/rules/bulk`, cookies: ADMIN, payload: { ids: [c], action: 'disable' } }),
        await h.app.inject({ method: 'POST', url: `${BASE}/rules/bulk`, cookies: ADMIN, payload: { ids: [c], action: 'delete' } }),
        await h.app.inject({ method: 'DELETE', url: `${BASE}/rules/${c}`, cookies: ADMIN }),
      ];
      for (const res of attempts) {
        expect(res.statusCode, res.body).toBe(409);
        type Source = { source: string; languageCode: string | null };
        const error = (res.json() as { error: { code: string; details: { ruleIds: string[]; sources: Source[]; sourceList: string } } }).error;
        expect(error.code).toBe('URL_REDIRECT_LOOP');
        expect([...error.details.ruleIds].sort()).toEqual([x, y].sort());
        // As the operator wrote them, with their language (review of #2726, nit).
        expect([...error.details.sources].sort((a, b) => a.source.localeCompare(b.source))).toEqual([
          { source: `/xa-${p}/`, languageCode: null },
          { source: `/xb-${p}`, languageCode: null },
        ]);
        expect(error.details.sourceList).toContain(`/xa-${p}/`);
      }
      const stored = await h.app.inject({ method: 'GET', url: `${BASE}/rules/${c}`, cookies: ADMIN });
      expect((stored.json() as { data: unknown }).data).toMatchObject({ enabled: true, version: 1, sourceDisplay: `/xb-${p}` });
      expect(await h.em().count(AuditLogEntry, { action: { $like: 'url_redirect.%' } })).toBe(auditsBefore);
    });

    it('refuses a DELETE that leaves a narrower rule C was answering for in a loop (review of #2726 delta, D1)', async () => {
      const p = `${tag}-d1`;
      // C channel prefix /b → /c answers /b/x ahead of G, an all-channels exact /b/x → /a/x;
      // P pattern /a/* → /b/$1. Without C, /a/x → P → /b/x → G → /a/x.
      const ids: Record<'c' | 'g' | 'p', string> = { c: '', g: '', p: '' };
      for (const [key, source, target, extra] of [
        ['c', `/db-${p}`, `/dc-${p}`, { matchType: 'prefix' }],
        ['g', `/db-${p}/x`, `/da-${p}/x`, { salesChannelId: null }],
        ['p', `/da-${p}/*`, `/db-${p}/$1`, { matchType: 'pattern' }],
      ] as const) {
        const res = await create(body(source, { kind: 'path', path: target }, { ...extra, enabled: false }));
        expect(res.statusCode, res.body).toBe(201);
        ids[key] = (res.json() as { data: { id: string } }).data.id;
      }
      await h.em().getConnection().execute('update url_redirect_rules set enabled = true where id in (?, ?, ?)', [ids.c, ids.g, ids.p]);
      try {
        const res = await h.app.inject({ method: 'DELETE', url: `${BASE}/rules/${ids.c}`, cookies: ADMIN });
        expect(res.statusCode, res.body).toBe(409);
        const error = (res.json() as { error: { code: string; details: { ruleIds: string[] } } }).error;
        expect(error.code).toBe('URL_REDIRECT_LOOP');
        expect([...error.details.ruleIds].sort()).toEqual([ids.g, ids.p].sort());
        expect((await h.app.inject({ method: 'GET', url: `${BASE}/rules/${ids.c}`, cookies: ADMIN })).statusCode).toBe(200);
      } finally {
        // G is all-channels: leave no loop behind for the other tests.
        await h.em().getConnection().execute('delete from url_redirect_rules where id in (?, ?, ?)', [ids.c, ids.g, ids.p]);
      }
    });

    it('says so when the loop a DELETE leads into was already in force (review of #2726 delta, D3)', async () => {
      const p = `${tag}-d3`;
      // L1 /l1 → /l2 and L2 /l2 → /l1 loop already; C exact /b → /c answers /b ahead of Y prefix /b → /l1.
      const ids: Record<'l1' | 'l2' | 'c' | 'y', string> = { l1: '', l2: '', c: '', y: '' };
      for (const [key, source, target, matchType] of [
        ['l1', `/el1-${p}`, `/el2-${p}`, 'exact'],
        ['l2', `/el2-${p}`, `/el1-${p}`, 'exact'],
        ['c', `/eb-${p}`, `/ec-${p}`, 'exact'],
        ['y', `/eb-${p}`, `/el1-${p}`, 'prefix'],
      ] as const) {
        const res = await create(body(source, { kind: 'path', path: target }, { matchType, enabled: false }));
        expect(res.statusCode, res.body).toBe(201);
        ids[key] = (res.json() as { data: { id: string } }).data.id;
      }
      const all = [ids.l1, ids.l2, ids.c, ids.y];
      await h.em().getConnection().execute('update url_redirect_rules set enabled = true where id in (?, ?, ?, ?)', all);
      try {
        const res = await h.app.inject({ method: 'DELETE', url: `${BASE}/rules/${ids.c}`, cookies: ADMIN });
        expect(res.statusCode, res.body).toBe(409);
        const error = (res.json() as { error: { code: string; message: string; details: Record<string, unknown> } }).error;
        expect(error.code).toBe('URL_REDIRECT_LOOP');
        expect(error.details).toMatchObject({ preexisting: true, code: 'preexisting' });
        expect([...(error.details['ruleIds'] as string[])].sort()).toEqual([ids.l1, ids.l2].sort());
        expect(error.message).toContain('already');
        expect(error.message).toContain(`/el1-${p}`);
      } finally {
        await h.em().getConnection().execute('delete from url_redirect_rules where id in (?, ?, ?, ?)', all);
      }
    });

    it.each(['x', 'y'] as const)('lets a bulk delete of C with the cycle’s own rule %s through', async (other) => {
      const ids = await seed(`with-${other}`);
      const res = await h.app.inject({ method: 'POST', url: `${BASE}/rules/bulk`, cookies: ADMIN, payload: { ids: [ids.c, ids[other]], action: 'delete' } });
      expect(res.statusCode, res.body).toBe(200);
      expect((res.json() as { data: unknown }).data).toMatchObject({ affected: 2, operationId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
      expect((await h.app.inject({ method: 'GET', url: `${BASE}/rules/${ids.c}`, cookies: ADMIN })).statusCode).toBe(404);
    });
  });

  it('refuses a keep-the-rest prefix followed by an exact rule, also with flattenChains (review N2)', async () => {
    const exact = await create(body(`/n2-mid-${tag}`, { kind: 'path', path: `/n2-new-${tag}` }));
    expect(exact.statusCode, exact.body).toBe(201);
    for (const flattenChains of [false, true]) {
      const res = await create(
        body(`/n2-old-${tag}`, { kind: 'path', path: `/n2-mid-${tag}`, keepRemainder: true }, { matchType: 'prefix', flattenChains }),
      );
      expect(res.statusCode, res.body).toBe(409);
      expect((res.json() as { error: unknown }).error).toMatchObject({ code: 'URL_REDIRECT_CHAIN', details: { code: 'keep_remainder', unflattenable: 'keep_remainder' } });
    }
    const listed = urlRedirectListResponseSchema.parse(
      (await h.app.inject({ method: 'GET', url: `${BASE}/rules?q=n2-`, cookies: READER })).json(),
    );
    expect(listed.data.filter((r) => r.sourceDisplay.includes(tag)).map((r) => r.sourceDisplay)).toEqual([`/n2-mid-${tag}`]);
    expect(listed.data.find((r) => r.sourceDisplay === `/n2-mid-${tag}`)?.target).toEqual({ kind: 'path', path: `/n2-new-${tag}` });
  });

  it('checks an address against the channel', async () => {
    await create(body(`/check-${tag}`, { kind: 'path', path: `/checked-${tag}` }));
    const res = await h.app.inject({
      method: 'POST',
      url: `${BASE}/rules/check-url`,
      cookies: READER,
      payload: { channelId, url: `https://shop.example/Check-${tag}/?utm_source=x&sid=1` },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().data).toMatchObject({
      decision: { kind: 'redirect', status: 301, location: `/checked-${tag}?utm_source=x` },
      rule: { sourceDisplay: `/check-${tag}` },
      live: false,
      formerKey: null,
    });
    const none = await h.app.inject({ method: 'POST', url: `${BASE}/rules/check-url`, cookies: READER, payload: { channelId, url: `/nothing-${tag}` } });
    expect(none.json().data).toMatchObject({ rule: null, decision: null });
  });
});
