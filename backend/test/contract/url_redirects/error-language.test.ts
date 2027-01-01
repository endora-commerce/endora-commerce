import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * Issue #2767 — every `url_redirects` refusal is answered in the request's language: the `message`
 * of the error envelope comes from the module's bundle (`errors.<CODE>`), routed by the codes the
 * manifest declares (`errorCodes`), and falls back to the module's English bundle for a language
 * with no bundle. `code` and `details` are the same in every language, so a screen that
 * translates by `code` is unaffected.
 *
 * An administrator's language is their stored preference (`PATCH /admin/me/preferred-language`),
 * not the `accept-language` header; with no preference the header decides. One case per route
 * family: a single save, an update, the bulk deletions, and the setting `url_redirects` guards.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };
const BASE = '/api/v1/admin/url-redirects';
const SETTING = 'url_redirects.case_sensitive';

interface Envelope {
  error: { code: string; message: string; details?: unknown };
}

describe('url_redirects error envelopes in the request language (#2767)', () => {
  let h: BackendServerHandle;
  let channelId: string;
  let channelCode: string;
  const tag = randomUUID().slice(0, 8);

  const setLanguage = async (preferredLanguage: 'pl' | null): Promise<void> => {
    const res = await h.app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/me/preferred-language',
      cookies: ADMIN,
      payload: { preferredLanguage },
    });
    expect(res.statusCode, res.body).toBe(200);
  };

  const body = (source: string, extra: Record<string, unknown> = {}) => ({
    salesChannelId: channelId,
    languageCode: null,
    matchType: 'exact',
    source,
    target: { kind: 'path', path: `/to-${tag}` },
    ...extra,
  });

  /** The refusal one route family answers, asked once per language. */
  const families: Record<string, (headers: Record<string, string>) => Promise<{ statusCode: number; body: string; headers: Record<string, unknown> }>> = {
    'a single save': (headers) =>
      h.app.inject({ method: 'POST', url: `${BASE}/rules`, cookies: ADMIN, headers, payload: body(`/lang-${tag}`, { languageCode: 'xx' }) }),
    'an update': async (headers) => {
      const created = await h.app.inject({ method: 'POST', url: `${BASE}/rules`, cookies: ADMIN, payload: body(`/upd-${randomUUID().slice(0, 8)}`) });
      expect(created.statusCode, created.body).toBe(201);
      const id = (created.json() as { data: { id: string } }).data.id;
      return h.app.inject({
        method: 'PATCH',
        url: `${BASE}/rules/${id}`,
        cookies: ADMIN,
        headers,
        payload: { ...body(`/upd-${tag}-${randomUUID().slice(0, 8)}`), expectedVersion: 7 },
      });
    },
    'the bulk deletions': (headers) =>
      h.app.inject({ method: 'POST', url: `${BASE}/operations/${randomUUID()}/undo`, cookies: ADMIN, headers }),
    'the guarded setting': (headers) =>
      h.app.inject({
        method: 'PUT',
        url: `/api/v1/admin/settings/${SETTING}/value`,
        cookies: ADMIN,
        headers,
        payload: { scope: 'subset', salesChannelCodes: [channelCode], value: false },
      }),
  };

  const expected: Record<string, { status: number; code: string }> = {
    'a single save': { status: 422, code: 'URL_REDIRECT_LANGUAGE_NOT_SERVED' },
    'an update': { status: 409, code: 'URL_REDIRECT_VERSION_CONFLICT' },
    'the bulk deletions': { status: 404, code: 'URL_REDIRECT_OPERATION_NOT_FOUND' },
    'the guarded setting': { status: 422, code: 'URL_REDIRECT_CASE_VARIANTS_EXIST' },
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    const channel = await h.em().findOneOrFail(SalesChannel, { systemDefault: true });
    channelId = channel.id;
    channelCode = channel.code;
    // The guarded setting refuses only while it is on and case variants exist.
    const on = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/admin/settings/${SETTING}/value`,
      cookies: ADMIN,
      payload: { scope: 'subset', salesChannelCodes: [channelCode], value: true },
    });
    expect(on.statusCode, on.body).toBe(200);
    for (const source of [`/Variant-${tag}`, `/variant-${tag}`]) {
      const res = await h.app.inject({ method: 'POST', url: `${BASE}/rules`, cookies: ADMIN, payload: body(source) });
      expect(res.statusCode, res.body).toBe(201);
    }
  }, 60_000);

  afterAll(async () => {
    await setLanguage(null);
    await h.em().getConnection().execute('delete from url_redirect_rules where source_path_folded = ?', [`/variant-${tag}`]);
    await h.app.inject({ method: 'DELETE', url: `/api/v1/admin/settings/${SETTING}/values?salesChannelCodes=${channelCode}`, cookies: ADMIN });
    await teardownBackendServer(h);
  });

  /** A sentence as the module's bundle ships it, so the test pins the routing and not the wording. */
  async function sentenceOf(language: 'en' | 'pl', code: string): Promise<string> {
    const { readFile } = await import('node:fs/promises');
    const { fileURLToPath } = await import('node:url');
    const bundle = JSON.parse(
      await readFile(fileURLToPath(new URL(`../../../../packages/modules/url_redirects/i18n/${language}.json`, import.meta.url)), 'utf8'),
    ) as Record<string, string>;
    const sentence = bundle[`errors.${code}`];
    expect(sentence, `errors.${code} in ${language}.json`).toBeTypeOf('string');
    return sentence as string;
  }

  for (const family of ['a single save', 'an update', 'the bulk deletions', 'the guarded setting']) {
    it(`answers ${family} in Polish for a Polish administrator, and in English for a language with no bundle`, async () => {
      const want = expected[family]!;
      const [plSentence, enSentence] = [await sentenceOf('pl', want.code), await sentenceOf('en', want.code)];
      expect(plSentence).not.toBe(enSentence);

      await setLanguage('pl');
      const polish = await families[family]!({});
      expect(polish.statusCode, polish.body).toBe(want.status);
      const pl = JSON.parse(polish.body) as Envelope;
      expect(pl.error.code).toBe(want.code);
      expect(pl.error.message).toBe(plSentence);
      expect(polish.headers['content-language']).toBe('pl');

      await setLanguage(null);
      const fallback = await families[family]!({ 'accept-language': 'de' });
      expect(fallback.statusCode, fallback.body).toBe(want.status);
      const en = JSON.parse(fallback.body) as Envelope;
      expect(en.error.code).toBe(want.code);
      expect(en.error.message).toBe(enSentence);
      // The code and the shape of the details do not change with the language.
      expect(Object.keys((en.error.details ?? {}) as object).sort()).toEqual(Object.keys((pl.error.details ?? {}) as object).sort());
    });
  }
});
