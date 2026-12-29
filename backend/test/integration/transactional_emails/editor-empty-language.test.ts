import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { registerTranslationLanguageProvider } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { InMemoryMailer } from '../../../../packages/modules/email/src/backend/services/mailer.js';
import { TransactionalEmailService } from '../../../../packages/modules/transactional_emails/src/backend/services/transactional-email.service.js';
import { ContentResolver } from '../../../../packages/modules/transactional_emails/src/backend/services/content-resolver.js';
import { BrandingService } from '../../../../packages/modules/transactional_emails/src/backend/services/branding.service.js';
import { EmbedResolver } from '../../../../packages/modules/transactional_emails/src/backend/services/embed-resolver.js';
import { EmailDefaultsRegistry } from '../../../../packages/modules/transactional_emails/src/backend/services/email-defaults-registry.js';
import {
  SettingNotRegistered,
  type SettingsService,
} from '../../../src/kernel/settings/settings.service.js';

/**
 * Issue #3779 — the e-mail detail answered a language with no text in it with the text the send
 * falls back to (English), and said nothing about it, so the editor showed that text under the
 * chosen language's name and a save stored it as that language's content. The detail now says
 * which language its text is in (`effective.language`) and which languages have text at the scope
 * (`contentLanguages`). The send and the preview still fall back exactly as before.
 */

const ADMIN_COOKIE = { b2b_admin_session: 'stub-admin-session' };
const BASE = '/api/v1/admin/transactional-emails';
const CODE = 'customer_email_verification';

const fakeSettings = {
  get: async (code: string) => {
    throw new SettingNotRegistered(code);
  },
} as unknown as SettingsService;

type Detail = {
  scope: { salesChannelId: string | null; language: string };
  effective: { subject: string; source: string; language: string };
  contentLanguages: string[];
};

describe('transactional emails — a language with no text, in the editor and in the send (issue #3779)', () => {
  let h: BackendServerHandle;
  let unregister: (() => void) | undefined;
  let emailId: string;
  const run = randomUUID().slice(0, 8);

  const dropGerman = async (): Promise<void> => {
    await h
      .em()
      .getConnection()
      .execute(`delete from transactional_email_contents where email_id = ? and language = 'de-DE'`, [emailId]);
  };

  const open = async (language: string): Promise<Detail> => {
    const res = await h.app.inject({ method: 'GET', url: `${BASE}/${CODE}?language=${language}`, cookies: ADMIN_COOKIE });
    expect(res.statusCode).toBe(200);
    return (res.json() as { data: Detail }).data;
  };

  const service = (mailer: InMemoryMailer): TransactionalEmailService =>
    new TransactionalEmailService({
      emFactory: h.em,
      contentResolver: new ContentResolver(),
      branding: new BrandingService(fakeSettings),
      embeds: new EmbedResolver(),
      defaults: new EmailDefaultsRegistry(),
      // This suite sends and reads only; a Command reaching the bus is a defect.
      commandBus: { run: () => Promise.reject(new Error('no write in this suite')) },
      mailer,
    });

  beforeAll(async () => {
    h = await setupBackendServer();
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    const [row] = await h
      .em()
      .getConnection()
      .execute<Array<{ id: string }>>(`select id from transactional_emails where code = ?`, [CODE]);
    emailId = row!.id;
    await dropGerman();
  });

  afterEach(dropGerman);

  afterAll(async () => {
    unregister?.();
    if (emailId) await dropGerman();
    await teardownBackendServer(h);
  });

  it('says the text it answers a language without text with is in another language', async () => {
    const german = await open('de-DE');
    expect(german.scope.language).toBe('de-DE');
    // The fallback text is still there, for whoever relies on it — but labelled as English.
    expect(german.effective.subject).toBe('Verify your email address');
    expect(german.effective.language).toBe('en-US');
    expect(german.contentLanguages).toEqual(expect.arrayContaining(['en-US', 'pl-PL']));
    expect(german.contentLanguages).not.toContain('de-DE');

    const polish = await open('pl-PL');
    expect(polish.effective.language).toBe('pl-PL');
    expect(polish.effective.subject).toBe('Potwierdź swój adres e-mail');
  });

  it('says the language has text once it is stored', async () => {
    await h
      .em()
      .getConnection()
      .execute(
        `insert into transactional_email_contents
           (id, email_id, sales_channel_id, language, subject, content, version, created_at, updated_at)
         values (?, ?, null, 'de-DE', ?, ?::jsonb, 1, now(), now())`,
        [randomUUID(), emailId, `Bestätigen Sie Ihre E-Mail ${run}`, JSON.stringify({ root: { props: {} }, content: [], zones: {} })],
      );

    const german = await open('de-DE');
    expect(german.effective.language).toBe('de-DE');
    expect(german.effective.subject).toBe(`Bestätigen Sie Ihre E-Mail ${run}`);
    expect(german.contentLanguages).toContain('de-DE');

    const reset = await h.app.inject({
      method: 'DELETE',
      url: `${BASE}/${CODE}/content?language=de-DE`,
      cookies: ADMIN_COOKIE,
    });
    expect(reset.statusCode).toBe(200);
    // What the scope inherits once German is gone: English, and labelled so.
    expect((reset.json() as { data: { language: string } }).data.language).toBe('en-US');
  });

  it('labels a save with the language it stored', async () => {
    try {
      const saved = await h.app.inject({
        method: 'PUT',
        url: `${BASE}/${CODE}/content?language=pl-PL`,
        cookies: ADMIN_COOKIE,
        payload: { subject: `Potwierdź ${run}`, content: { root: { props: {} }, content: [], zones: {} } },
      });
      expect(saved.statusCode).toBe(200);
      expect((saved.json() as { data: { language: string } }).data.language).toBe('pl-PL');
    } finally {
      await h
        .em()
        .getConnection()
        .execute(
          `delete from transactional_email_contents where email_id = ? and sales_channel_id is null and language = 'pl-PL'`,
          [emailId],
        );
    }
  });

  it('still sends a reader of a language without text the English text, as before', async () => {
    const mailer = new InMemoryMailer();
    await service(mailer).send({
      code: CODE,
      salesChannelId: null,
      language: 'de-DE',
      to: 'kaeufer@example.com',
      messageId: `${CODE}:de-fallback-${run}`,
      variables: { verifyUrl: 'https://shop.example/verify?token=t' },
    });
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]!.subject).toBe('Verify your email address');
  });

  it('still previews a language without text in English, as before', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: `${BASE}/${CODE}/preview`,
      cookies: ADMIN_COOKIE,
      payload: { language: 'de-DE' },
    });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { data: { subject: string } }).data.subject).toBe('Verify your email address');
  });
});
