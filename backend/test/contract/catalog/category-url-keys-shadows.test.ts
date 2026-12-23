import { randomUUID } from 'node:crypto';
import { asFunction, type Resolver } from 'awilix';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ERROR_CODES,
  categoryUrlKeyShadowsRedirectDetailsSchema,
  categoryUrlKeysResponseSchema,
  channelUrlLanguages,
  storefrontPagePath,
  type ChannelUrlFacts,
  type UrlRedirectRuleReadPort,
} from '@endora-commerce/contracts';
import { AuditLogEntry, SalesChannel } from '@endora-commerce/platform/kernel';
import { withModuleOff } from '../../helpers/off-state.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Feature 214 (T065; ruling OQ-4a, research R-19, `contracts/admin-api.md` §3) — an admin key write
 * that makes a category live at the exact source of an enabled URL redirects rule is refused
 * `409 CATEGORY_URL_KEY_SHADOWS_REDIRECT`, naming each address and the rule's effect, and nothing is
 * written; the same request with `confirmRedirectShadows` saves, and its audit entry records what
 * was confirmed. A disabled rule, a rule on another channel and a rule targeting this category are
 * not reported. With `url_redirects` off the port is not resolved and the save asks nothing.
 *
 * A rule is compared as the request-time matcher compares it (url_redirects PR #2890): a language
 * rule with the logical path `/c/<key>`, a language-neutral rule with the browser path — `/en/c/<key>`
 * where the language sits under `/en`. So a language-neutral rule here sits at {@link browserPath},
 * and one at the bare `/c/<key>` does not shadow a key under a prefixed language.
 */
const ADMIN = { cookies: { b2b_session: 'stub-admin-session' } };
const URL = '/api/v1/admin/catalog/categories';
const RULES = '/api/v1/admin/url-redirects/rules';
const PORT = 'urlRedirectRuleReadPort';

describe('214 T065 — a category key over a URL redirects rule\'s source', () => {
  let h: BackendServerHandle;
  const stamp = randomUUID().replace(/-/g, '').slice(0, 8);
  const k = (base: string): string => `t214s-${stamp}-${base}`;
  const categories: string[] = [];
  const rules: string[] = [];
  /** The system-default channel and one of its languages; `other` is a second channel. */
  let channelId: string;
  let channelCode: string;
  let lang: string;
  let languages: string[];
  let other: string;
  /** The system-default channel's URL facts, as the port reads them. */
  let facts: ChannelUrlFacts;
  /** Where a category at `key` is served in `language` — what a language-neutral rule meets. */
  const browserPath = (key: string, language: string = lang): string =>
    storefrontPagePath({ path: `/c/${key}`, languageCode: language, channel: facts });

  async function createRule(body: Record<string, unknown>): Promise<string> {
    const res = await h.app.inject({
      method: 'POST',
      url: RULES,
      ...ADMIN,
      payload: { salesChannelId: channelId, languageCode: null, matchType: 'exact', target: { kind: 'path', path: '/elsewhere' }, ...body },
    });
    expect(res.statusCode, res.body).toBe(201);
    const id = (res.json() as { data: { id: string } }).data.id;
    rules.push(id);
    return id;
  }

  const create = async (payload: Record<string, unknown>) => {
    const res = await h.app.inject({ method: 'POST', url: URL, ...ADMIN, payload: { name: { 'en-US': 'Shadow' }, ...payload } });
    if (res.statusCode === 201) categories.push((res.json().data as { id: string }).id);
    return res;
  };
  const createdId = async (slug: string): Promise<string> => {
    const res = await create({ slug });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json().data as { id: string }).id;
  };
  const patch = (id: string, payload: Record<string, unknown>) => h.app.inject({ method: 'PATCH', url: `${URL}/${id}`, ...ADMIN, payload });
  const keysOf = async (id: string) =>
    categoryUrlKeysResponseSchema.parse((await h.app.inject({ method: 'GET', url: `${URL}/${id}/url-keys`, ...ADMIN })).json()).data;
  const updates = (id: string) =>
    h.em().fork().find(AuditLogEntry, { objectType: 'category', objectId: id, action: 'category.update' }, { orderBy: { actedAt: 'asc' } });
  const ownKey = (key: string) => ({ channelUrlKeys: [{ channelId, languageCode: lang, key }] });

  let always: string;
  let lazy: string;

  beforeAll(async () => {
    h = await setupBackendServer();
    const channel = await h.em().findOneOrFail(SalesChannel, { systemDefault: true });
    channelId = channel.id;
    channelCode = channel.code;
    lang = channel.defaultLanguage;
    languages = [...new Set([channel.defaultLanguage, ...((channel.languages as string[] | null) ?? [])])];
    facts = { languages, defaultLanguage: channel.defaultLanguage, prefixDefaultLanguage: channel.prefixDefaultLanguage };
    const second = (await h.em().find(SalesChannel, { id: { $ne: channelId } }, { orderBy: { code: 'asc' }, limit: 1 }))[0];
    expect(second, 'the test database seeds a second sales channel').toBeDefined();
    other = second!.id;
    always = await createRule({ source: `/c/${k('always')}`, languageCode: lang });
    lazy = await createRule({ source: browserPath(k('lazy')), applies: 'if_not_found', salesChannelId: null });
  }, 60_000);

  afterAll(async () => {
    if (!h) return;
    const connection = h.em().fork().getConnection();
    for (const id of rules) await connection.execute(`delete from "url_redirect_rules" where "id" = ?`, [id]);
    for (const id of categories) await connection.execute(`delete from "categories" where "id" = ?`, [id]);
    await teardownBackendServer(h);
  });

  it('PATCH with a Channel × language key at an enabled rule\'s source ⇒ 409 naming the address and the effect; nothing is written', async () => {
    const id = await createdId(k('cat-a'));
    const res = await patch(id, ownKey(k('always')));
    expect(res.statusCode, res.body).toBe(409);
    const error = res.json().error as { code: string; details: unknown };
    expect(error.code).toBe(ERROR_CODES.CATEGORY_URL_KEY_SHADOWS_REDIRECT);
    const details = categoryUrlKeyShadowsRedirectDetailsSchema.parse(error.details);
    expect(details.shadows).toEqual([
      // `channelCode` names the channel to the operator (review of PR #2834): one path can be shadowed on several.
      {
        channelId,
        channelCode,
        languageCode: lang,
        key: k('always'),
        path: expect.stringMatching(new RegExp(`/c/${k('always')}$`)),
        ruleId: always,
        applies: 'always',
      },
    ]);
    expect((await keysOf(id)).channelKeys).toEqual([]);
    expect(await updates(id)).toHaveLength(0);
  });

  it('the same request with confirmRedirectShadows saves, and the audit entry records what was confirmed', async () => {
    const id = await createdId(k('cat-b'));
    const source = k('confirmed');
    const rule = await createRule({ source: `/c/${source}`, languageCode: lang });
    expect((await patch(id, ownKey(source))).statusCode).toBe(409);
    // Confirming another key does not confirm this one.
    expect((await patch(id, { ...ownKey(source), confirmRedirectShadows: [k('unrelated')] })).statusCode).toBe(409);
    const res = await patch(id, { ...ownKey(source), confirmRedirectShadows: [source] });
    expect(res.statusCode, res.body).toBe(200);
    expect((await keysOf(id)).channelKeys).toEqual([expect.objectContaining({ channelId, key: source })]);
    const entries = await updates(id);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.stateAfter).toMatchObject({ confirmedRedirectShadows: [{ key: source, ruleIds: [rule] }] });
  });

  it('a Global key change reports a rule on all channels without a language at each language whose browser path it sits at', async () => {
    const id = await createdId(k('cat-c'));
    const res = await patch(id, { slug: k('lazy') });
    expect(res.statusCode, res.body).toBe(409);
    const { shadows } = categoryUrlKeyShadowsRedirectDetailsSchema.parse(res.json().error.details);
    const ours = shadows.filter((shadow) => shadow.channelId === channelId);
    // A language-neutral rule meets one browser path: the language it was placed under, not every language.
    const atRule = languages.filter((language) => browserPath(k('lazy'), language) === browserPath(k('lazy')));
    expect(ours.map((shadow) => shadow.languageCode).sort()).toEqual(atRule.sort());
    expect(new Set(ours.map((shadow) => shadow.path))).toEqual(new Set([browserPath(k('lazy'))]));
    expect(new Set(shadows.map((shadow) => `${shadow.ruleId} ${shadow.applies} ${shadow.key}`))).toEqual(new Set([`${lazy} if_not_found ${k('lazy')}`]));
    expect((await keysOf(id)).globalKey).toBe(k('cat-c'));
  });

  it('a language-neutral rule at the browser path /<prefix>/c/<key> ⇒ 409 naming that path for a key in the prefixed language', async () => {
    const url = channelUrlLanguages(facts).find((language) => language.languageCode === lang)!;
    expect(url.prefixed, `the test channel serves ${lang} under a prefix`).toBe(true);
    const key = k('browser');
    const path = `/${url.prefix}/c/${key}`;
    expect(browserPath(key)).toBe(path);
    const rule = await createRule({ source: path });
    const id = await createdId(k('cat-browser'));
    const res = await patch(id, ownKey(key));
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().error.code).toBe(ERROR_CODES.CATEGORY_URL_KEY_SHADOWS_REDIRECT);
    expect(categoryUrlKeyShadowsRedirectDetailsSchema.parse(res.json().error.details).shadows).toEqual([
      { channelId, channelCode, languageCode: lang, key, path, ruleId: rule, applies: 'always' },
    ]);
    expect((await keysOf(id)).channelKeys).toEqual([]);
  });

  it('a language-neutral rule at the bare /c/<key> does not shadow a key in a prefixed language: the storefront never serves it there', async () => {
    const url = channelUrlLanguages(facts).find((language) => language.languageCode === lang)!;
    expect(url.prefixed, `the test channel serves ${lang} under a prefix`).toBe(true);
    const key = k('bare');
    await createRule({ source: `/c/${key}` });
    const id = await createdId(k('cat-bare'));
    const res = await patch(id, ownKey(key));
    expect(res.statusCode, res.body).toBe(200);
    expect((await keysOf(id)).channelKeys).toEqual([expect.objectContaining({ channelId, languageCode: lang, key })]);
  });

  it('a disabled rule, a rule on another channel and a rule targeting this category are not reported', async () => {
    const id = await createdId(k('cat-d'));
    // Each at the browser path, where it would be reported were it not for the reason it names.
    const disabled = await createRule({ source: browserPath(k('disabled')) });
    await h.em().fork().getConnection().execute(`update "url_redirect_rules" set "enabled" = false where "id" = ?`, [disabled]);
    await createRule({ source: browserPath(k('elsewhere')), salesChannelId: other });
    // An entity target stored as type and id, as the port's own contract test sets one up. Written
    // in SQL because 213's rule validator does not resolve a category target until catalog's
    // `category` address source is wired (214 T052, = 213's T041b); once it is, create this rule
    // through the API with `target: { kind: 'entity', entityType: 'category', entityId: id }`.
    const self = await createRule({ source: browserPath(k('self')) });
    await h.em().fork().getConnection().execute(
      `update "url_redirect_rules" set "target_kind" = 'entity', "target_path" = null, "target_entity_type" = 'category', "target_entity_id" = ? where "id" = ?`,
      [id, self],
    );
    for (const key of [k('disabled'), k('elsewhere'), k('self')]) {
      const res = await patch(id, ownKey(key));
      expect(res.statusCode, `${key}: ${res.body}`).toBe(200);
    }
  });

  it('POST is checked the same way: 409 and no category, then 201 once confirmed', async () => {
    const source = k('new-home');
    const rule = await createRule({ source: browserPath(source) });
    const refused = await create({ slug: source });
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json().error.code).toBe(ERROR_CODES.CATEGORY_URL_KEY_SHADOWS_REDIRECT);
    const { shadows } = categoryUrlKeyShadowsRedirectDetailsSchema.parse(refused.json().error.details);
    expect(new Set(shadows.map((shadow) => shadow.ruleId))).toEqual(new Set([rule]));
    const counted = await h.em().fork().getConnection().execute<Array<{ n: number }>>(
      `select count(*)::int as "n" from "categories" where "slug" = ? and "deleted_at" is null`,
      [source],
    );
    expect(counted[0]?.n).toBe(0);
    const confirmed = await create({ slug: source, confirmRedirectShadows: [source] });
    expect(confirmed.statusCode, confirmed.body).toBe(201);
    const created = await h.em().fork().find(AuditLogEntry, {
      objectType: 'category',
      objectId: (confirmed.json().data as { id: string }).id,
      action: 'category.create',
    });
    expect(created[0]!.stateAfter).toMatchObject({ confirmedRedirectShadows: [{ key: source, ruleIds: [rule] }] });
  });

  it('answers the refusal in the admin\'s language', async () => {
    const id = await createdId(k('cat-pl'));
    const source = k('polish');
    await createRule({ source: `/c/${source}`, languageCode: lang });
    const setLanguage = (preferredLanguage: string) =>
      h.app.inject({ method: 'PATCH', url: '/api/v1/admin/me/preferred-language', ...ADMIN, payload: { preferredLanguage } });
    const before = (await h.app.inject({ method: 'GET', url: '/api/v1/admin/me', ...ADMIN })).json() as { data?: { preferredLanguage?: string | null } };
    expect((await setLanguage('pl')).statusCode).toBe(200);
    let res;
    try {
      res = await patch(id, ownKey(source));
    } finally {
      await setLanguage(before.data?.preferredLanguage ?? 'en');
    }
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().error.code).toBe(ERROR_CODES.CATEGORY_URL_KEY_SHADOWS_REDIRECT);
    expect(res.json().error.message).toMatch(/przekierowa/i);
  });

  it('off-state: with url_redirects deactivated the same PATCH saves with no question, and the port is never resolved', async () => {
    const id = await createdId(k('cat-off'));
    const source = k('off');
    await createRule({ source: browserPath(source) });
    const original = h.container.registrations[PORT] as Resolver<UrlRedirectRuleReadPort>;
    let resolved = 0;
    h.container.register({
      [PORT]: asFunction(() => {
        resolved += 1;
        return original.resolve(h.container);
      }),
    });
    try {
      const res = await withModuleOff('url_redirects', 'deactivated', () => patch(id, ownKey(source)));
      expect(res.statusCode, res.body).toBe(200);
      expect(resolved).toBe(0);
      // Positive control: switched on, the same wrapper is resolved by the next check.
      const control = k('off-control');
      await createRule({ source: browserPath(control) });
      const again = await patch(id, ownKey(control));
      expect(again.statusCode, again.body).toBe(409);
      expect(resolved).toBeGreaterThan(0);
    } finally {
      h.container.register(PORT, original);
    }
  });
});
