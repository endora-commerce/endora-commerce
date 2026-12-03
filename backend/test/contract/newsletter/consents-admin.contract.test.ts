import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  newsletterConsentDefinitionListResponseSchema,
  newsletterConsentDefinitionSchema,
  type InlineRichText,
  type NewsletterConsentDefinition,
} from '@endora-commerce/contracts';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { AdminRole, AdminUser } from '../../helpers/package-entities.js';
import { ADMIN_COOKIES } from '../../helpers/test-actors.js';

/**
 * `specs/196-newsletter-consents/` T018 — the admin consent-definition routes
 * (`contracts/newsletter-consents.contract.md` §5), through the real server and
 * its permission gates: `newsletter:read` for the reads, `newsletter:write` for
 * every write.
 */

const BASE = '/api/v1/admin/newsletter/consents';
const ADMIN = { b2b_session: 'stub-admin-session' };
/** Seeded by the harness: a role holding `orders:read` and nothing else. */
const RESTRICTED = { b2b_session: 'stub-restricted-admin-session' };

function text(words: string): InlineRichText {
  return { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: words }] }] };
}

describe('newsletter consent definitions — admin routes (T018)', () => {
  let h: BackendServerHandle;
  const stamp = Date.now();
  const READER_SESSION = `stub-newsletter-consent-reader-${stamp}`;
  const READER = { b2b_session: READER_SESSION };
  let defaultLanguage: string;
  let languages: string[];
  const createdCodes: string[] = [];
  /** The seeded default as this file found it; restored in `afterAll`, since the cases below save and move it. */
  let seedRow: Record<string, unknown> | undefined;

  beforeAll(async () => {
    h = await setupBackendServer();
    [seedRow] = (await h.em().getConnection().execute(
      `select type, texts, required, active, position, reviewed_at, first_granted_at, version
         from newsletter_consent_definitions where code = 'newsletter_marketing'`,
    )) as Array<Record<string, unknown>>;
    const em = h.em();
    const role = em.create(AdminRole, {
      code: `newsletter_consent_reader_${stamp}`,
      name: 'Consent reader',
      permissions: ['newsletter:read'],
    });
    await em.persist(role).flush();
    const account = em.create(AdminUser, {
      email: `consent-reader-${stamp}@audit.local`,
      passwordHash: 'x'.repeat(60),
      firstName: 'Consent',
      lastName: 'Reader',
      adminRoleId: role.id,
    });
    await em.persist(account).flush();
    ADMIN_COOKIES[READER_SESSION] = { adminUserId: account.id };

    const list = await h.app.inject({ method: 'GET', url: BASE, cookies: ADMIN });
    const body = newsletterConsentDefinitionListResponseSchema.parse(list.json().data);
    defaultLanguage = body.defaultLanguage;
    languages = body.languages;
  });

  afterAll(async () => {
    if (createdCodes.length > 0) {
      await h.em().execute(
        `delete from newsletter_consent_definitions where code in (${createdCodes.map(() => '?').join(', ')})`,
        createdCodes,
      );
    }
    // Leave the seeded default as it was found, so a later file on this
    // worker's database reads the seed rather than this file's edits.
    if (seedRow) {
      await h.em().getConnection().execute(
        `update newsletter_consent_definitions
            set type = ?, texts = ?::jsonb, required = ?, active = ?, position = ?, reviewed_at = ?,
                first_granted_at = ?, version = ?
          where code = 'newsletter_marketing'`,
        [
          seedRow['type'],
          JSON.stringify(seedRow['texts']),
          seedRow['required'],
          seedRow['active'],
          seedRow['position'],
          seedRow['reviewed_at'],
          seedRow['first_granted_at'],
          seedRow['version'],
        ],
      );
    }
    await teardownBackendServer(h);
  });

  async function create(code: string, extra: Record<string, unknown> = {}): Promise<NewsletterConsentDefinition> {
    const res = await h.app.inject({
      method: 'POST',
      url: BASE,
      cookies: ADMIN,
      payload: { code, type: 'privacy', texts: { [defaultLanguage]: text(`${code} text`) }, ...extra },
    });
    expect(res.statusCode, res.body).toBe(201);
    createdCodes.push(code);
    return newsletterConsentDefinitionSchema.parse(res.json().data);
  }

  it('lists the seeded default with the default and active languages', async () => {
    const res = await h.app.inject({ method: 'GET', url: BASE, cookies: ADMIN });
    expect(res.statusCode).toBe(200);
    const body = newsletterConsentDefinitionListResponseSchema.parse(res.json().data);
    expect(body.languages).toContain(body.defaultLanguage);
    const seeded = body.items.find((item) => item.code === 'newsletter_marketing');
    // Whether it is granted depends on which files this worker's database served
    // before (every subscribe grants it); `consent-schema.test.ts` asserts the seed itself.
    expect(seeded).toMatchObject({ type: 'marketing', required: true, active: true, salesChannelIds: [] });
    const positions = body.items.map((item) => item.position);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });

  it('gates the reads on newsletter:read and the writes on newsletter:write', async () => {
    const anonymous = await h.app.inject({ method: 'GET', url: BASE });
    expect([401, 403]).toContain(anonymous.statusCode);
    expect((await h.app.inject({ method: 'GET', url: BASE, cookies: RESTRICTED })).statusCode).toBe(403);
    expect((await h.app.inject({ method: 'GET', url: BASE, cookies: READER })).statusCode).toBe(200);

    // The editor's channel options, under the module's own read code.
    const channels = await h.app.inject({ method: 'GET', url: '/api/v1/admin/newsletter/sales-channels', cookies: READER });
    expect(channels.statusCode).toBe(200);
    const options = (channels.json() as { data: Array<{ code: string }> }).data;
    expect(options.map((option) => option.code)).toContain('default');
    expect(
      (await h.app.inject({ method: 'GET', url: '/api/v1/admin/newsletter/sales-channels', cookies: RESTRICTED })).statusCode,
    ).toBe(403);

    const payload = { code: `s196_reader_${stamp}`, type: 'privacy', texts: { [defaultLanguage]: text('x') } };
    expect((await h.app.inject({ method: 'POST', url: BASE, cookies: READER, payload })).statusCode).toBe(403);
    const anyId = randomUUID();
    expect(
      (await h.app.inject({ method: 'PATCH', url: `${BASE}/${anyId}`, cookies: READER, payload: { expectedVersion: 1 } }))
        .statusCode,
    ).toBe(403);
    expect(
      (
        await h.app.inject({
          method: 'POST',
          url: `${BASE}/${anyId}/move`,
          cookies: READER,
          payload: { position: 0, expectedVersion: 1 },
        })
      ).statusCode,
    ).toBe(403);
    expect((await h.app.inject({ method: 'DELETE', url: `${BASE}/${anyId}`, cookies: READER })).statusCode).toBe(403);
  });

  it('creates a definition with its untranslated languages, reviewed and appended', async () => {
    const created = await create(`s196_create_${stamp}`, { required: true });
    expect(created).toMatchObject({ type: 'privacy', required: true, active: true, reviewed: true, granted: false, version: 1 });
    expect(created.untranslatedLanguages).toEqual(languages.filter((language) => language !== defaultLanguage));

    const read = await h.app.inject({ method: 'GET', url: `${BASE}/${created.id}`, cookies: READER });
    expect(read.statusCode).toBe(200);
    expect(newsletterConsentDefinitionSchema.parse(read.json().data).id).toBe(created.id);
  });

  it('refuses a taken code 409, an unknown language and an unknown channel 422', async () => {
    const code = `s196_taken_${stamp}`;
    await create(code);
    const again = await h.app.inject({
      method: 'POST',
      url: BASE,
      cookies: ADMIN,
      payload: { code, type: 'privacy', texts: { [defaultLanguage]: text('x') } },
    });
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toMatchObject({ code: 'NEWSLETTER_CONSENT_CODE_TAKEN', details: { consentCode: code } });

    const language = await h.app.inject({
      method: 'POST',
      url: BASE,
      cookies: ADMIN,
      payload: { code: `s196_lang_${stamp}`, type: 'privacy', texts: { [defaultLanguage]: text('x'), 'xx-S196': text('y') } },
    });
    expect(language.statusCode).toBe(422);
    expect(language.json().error).toMatchObject({ code: 'VALIDATION_FAILED' });

    const channel = await h.app.inject({
      method: 'POST',
      url: BASE,
      cookies: ADMIN,
      payload: { code: `s196_chan_${stamp}`, type: 'privacy', texts: { [defaultLanguage]: text('x') }, salesChannelIds: [randomUUID()] },
    });
    expect(channel.statusCode).toBe(422);
    expect(channel.json().error).toMatchObject({ code: 'VALIDATION_FAILED' });

    const missing = await h.app.inject({
      method: 'POST',
      url: BASE,
      cookies: ADMIN,
      payload: { code: `s196_missing_${stamp}`, type: 'privacy', texts: { 'xx-S196': text('y') } },
    });
    expect([422]).toContain(missing.statusCode);
  });

  it('updates flags and channels, refuses a code in the body and a stale version', async () => {
    const created = await create(`s196_update_${stamp}`);
    const em = h.em();
    const channel = em.create(SalesChannel, {
      code: `s196-adm-${stamp}`.slice(0, 32),
      name: { en: 'S196' },
      defaultLanguage: 'en',
      defaultCurrency: 'EUR',
      languages: ['en'],
      currencies: ['EUR'],
      active: true,
      systemDefault: false,
      version: 1,
    });
    await em.persist(channel).flush();

    const patched = await h.app.inject({
      method: 'PATCH',
      url: `${BASE}/${created.id}`,
      cookies: ADMIN,
      payload: { expectedVersion: created.version, required: true, salesChannelIds: [channel.id] },
    });
    expect(patched.statusCode, patched.body).toBe(200);
    expect(newsletterConsentDefinitionSchema.parse(patched.json().data)).toMatchObject({
      required: true,
      salesChannelIds: [channel.id],
      version: created.version + 1,
    });

    const cleared = await h.app.inject({
      method: 'PATCH',
      url: `${BASE}/${created.id}`,
      cookies: ADMIN,
      payload: { expectedVersion: created.version + 1, salesChannelIds: [] },
    });
    expect(newsletterConsentDefinitionSchema.parse(cleared.json().data).salesChannelIds).toEqual([]);

    const withCode = await h.app.inject({
      method: 'PATCH',
      url: `${BASE}/${created.id}`,
      cookies: ADMIN,
      payload: { expectedVersion: created.version + 2, code: 'renamed' },
    });
    expect(withCode.statusCode).toBeGreaterThanOrEqual(400);
    expect(withCode.statusCode).toBeLessThan(500);

    const stale = await h.app.inject({
      method: 'PATCH',
      url: `${BASE}/${created.id}`,
      cookies: ADMIN,
      payload: { expectedVersion: created.version, active: false },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe('VERSION_CONFLICT');
  });

  it('marks the seeded default reviewed once an operator saves it unchanged (FR-006)', async () => {
    const list = newsletterConsentDefinitionListResponseSchema.parse(
      (await h.app.inject({ method: 'GET', url: BASE, cookies: ADMIN })).json().data,
    );
    const seeded = list.items.find((item) => item.code === 'newsletter_marketing')!;
    const saved = await h.app.inject({
      method: 'PATCH',
      url: `${BASE}/${seeded.id}`,
      cookies: ADMIN,
      payload: { expectedVersion: seeded.version, texts: seeded.texts },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(newsletterConsentDefinitionSchema.parse(saved.json().data).reviewed).toBe(true);
  });

  it('moves a definition and answers the reordered list', async () => {
    const created = await create(`s196_move_${stamp}`);
    const moved = await h.app.inject({
      method: 'POST',
      url: `${BASE}/${created.id}/move`,
      cookies: ADMIN,
      payload: { position: 0, expectedVersion: created.version },
    });
    expect(moved.statusCode, moved.body).toBe(200);
    const body = newsletterConsentDefinitionListResponseSchema.parse(moved.json().data);
    expect(body.items[0]!.id).toBe(created.id);
    expect(body.items.map((item) => item.position)).toEqual(body.items.map((_item, index) => index));
  });

  it('deletes a never-granted definition and refuses a granted one 409', async () => {
    const plain = await create(`s196_delete_${stamp}`);
    const deleted = await h.app.inject({ method: 'DELETE', url: `${BASE}/${plain.id}`, cookies: ADMIN });
    expect(deleted.statusCode).toBe(204);
    expect((await h.app.inject({ method: 'GET', url: `${BASE}/${plain.id}`, cookies: ADMIN })).statusCode).toBe(404);

    const code = `s196_granted_${stamp}`;
    const granted = await create(code);
    await h.em().execute(`update newsletter_consent_definitions set first_granted_at = now() where id = ?`, [granted.id]);
    const refused = await h.app.inject({ method: 'DELETE', url: `${BASE}/${granted.id}`, cookies: ADMIN });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toMatchObject({ code: 'NEWSLETTER_CONSENT_GRANTED', details: { consentCode: code } });
    const read = newsletterConsentDefinitionSchema.parse(
      (await h.app.inject({ method: 'GET', url: `${BASE}/${granted.id}`, cookies: ADMIN })).json().data,
    );
    expect(read.granted).toBe(true);
  });
});
