import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
 * Issue #2457 (rulings Q1, Q2) — a template e-mail follows every enabled
 * language. A global body stored under `de-DE` answers a reader on a `de-AT`
 * channel while German is enabled: the reader's language is looked up across
 * every scope before English, and a regional variant reads its primary
 * language's body.
 */

const fakeSettings = {
  get: async (code: string) => {
    throw new SettingNotRegistered(code);
  },
} as unknown as SettingsService;

const CODE = 'order_confirmation';
const CHANNEL = '00000000-0000-0000-0000-0000000000aa';

describe('transactional emails — a template e-mail follows an enabled language (issue #2457)', () => {
  let h: BackendServerHandle;
  let unregister: (() => void) | undefined;
  let emailId: string;
  const run = randomUUID().slice(0, 8);

  beforeAll(async () => {
    h = await setupBackendServer();
    const conn = h.em().getConnection();
    const [row] = await conn.execute<Array<{ id: string }>>(`select id from transactional_emails where code = ?`, [CODE]);
    emailId = row!.id;
    await conn.execute(
      `delete from transactional_email_contents where email_id = ? and sales_channel_id is null and language = 'de-DE'`,
      [emailId],
    );
    await conn.execute(
      `insert into transactional_email_contents
         (id, email_id, sales_channel_id, language, subject, content, version, created_at, updated_at)
       values (?, ?, null, 'de-DE', ?, ?::jsonb, 1, now(), now())`,
      [
        randomUUID(),
        emailId,
        `Bestellung {{var order.businessId}} ${run}`,
        JSON.stringify({
          root: { props: {} },
          content: [{ type: 'transactional_emails.EmailText', props: { id: 't1', text: 'Hallo {{var customer.firstName}}', align: 'left' } }],
          zones: {},
        }),
      ],
    );
  });

  afterAll(async () => {
    unregister?.();
    if (emailId) {
      await h
        .em()
        .getConnection()
        .execute(
          `delete from transactional_email_contents where email_id = ? and sales_channel_id is null and language = 'de-DE'`,
          [emailId],
        );
    }
    await teardownBackendServer(h);
  });

  it('sends the global de-DE body to a de-AT reader while German is enabled', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    const mailer = new InMemoryMailer();
    const service = new TransactionalEmailService({
      emFactory: h.em,
      contentResolver: new ContentResolver(),
      branding: new BrandingService(fakeSettings),
      embeds: new EmbedResolver(),
      defaults: new EmailDefaultsRegistry(),
      // Issue #2474 — this suite sends and reads only; a Command reaching the bus is a defect.
      commandBus: { run: () => Promise.reject(new Error('no write in this suite')) },
      mailer,
    });

    await service.send({
      code: CODE,
      salesChannelId: CHANNEL,
      language: 'de-AT',
      to: 'kaeufer@example.com',
      messageId: `order_confirmation:de-at-${run}`,
      variables: { order: { businessId: 'B-91', items: [] }, customer: { firstName: 'Lena' } },
    });

    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]!.subject).toBe(`Bestellung B-91 ${run}`);
    expect(mailer.sent[0]!.html).toContain('Hallo Lena');
  });
});
