import { describe, expect, it } from 'vitest';
import {
  formDefinitionSchema,
  type AdminI18nTranslatePort,
  type EmailMailerSendInput,
  type EmailMailerSendOutcome,
  type TranslateOptions,
} from '@endora-commerce/contracts';
import { bundleTranslate, NotificationDispatch, type NotificationSubject } from './notification-dispatch.js';

/**
 * Spec 206 (FR-008, research R16) — the two e-mails of a form entry are composed in a worker,
 * outside any request, for an entry on a sales channel:
 *
 *  - the **confirmation** is addressed to the submitter, a reader on that channel, so it is
 *    worded for **that** channel — an operator's channel override is used for an entry on the
 *    channel, the instance text for an entry on another one;
 *  - the **shop message** is addressed to the shop's recipients, which FR-008 puts at instance
 *    scope with every message addressed to administrators.
 *
 * There is no request to take either from, so both are passed.
 */

const ENTRY_ID = '0b0e5a8e-0000-4000-8000-000000000206';
const CHANNEL = '11111111-0000-4000-8000-000000000001';
const OTHER_CHANNEL = '11111111-0000-4000-8000-000000000002';

function subjectOn(salesChannelId: string): NotificationSubject {
  return {
    entry: {
      id: ENTRY_ID,
      status: 'new',
      salesChannelId,
      language: 'pl-PL',
      pageUrl: null,
      answers: { name: 'Ada', email: 'ada@example.com' },
      submitterEmail: 'ada@example.com',
    },
    form: { name: 'Contact', recipients: ['shop@example.com'], channelRecipients: {} },
    version: {
      definition: formDefinitionSchema.parse({
        schemaVersion: 1,
        sections: [
          {
            id: 's1',
            columns: 1,
            fields: [
              { id: 'f_name', type: 'text', key: 'name' },
              { id: 'f_mail', type: 'email', key: 'email', submitterEmail: true },
            ],
          },
        ],
        behaviour: {
          confirmation: { type: 'message' },
          captchaRequired: false,
          confirmationEmail: { enabled: true, includeSummary: false },
        },
        restrictions: { maxEntries: null, availableFrom: null, availableUntil: null, signedInOnly: false },
        texts: { 'en-US': { 'fields.f_name.label': 'Name', 'fields.f_mail.label': 'E-mail' } },
      }),
      defaultLanguage: 'en-US',
    },
  };
}

/** `_i18n` as far as the channel goes: a channel override for one key on {@link CHANNEL}. */
function resolver(asked: Array<TranslateOptions | undefined>): AdminI18nTranslatePort {
  return {
    translatePlural: async () => {
      throw new Error('translatePlural is not used here');
    },
    translateRich: async () => {
      throw new Error('translateRich is not used here');
    },
    translate: async (moduleId, key, _language, _params, options) => {
      asked.push(options);
      if (options?.channel === CHANNEL && key.endsWith('subject')) return 'CHANNEL WORDING';
      return `${moduleId}.${key}`;
    },
  };
}

async function sendFor(salesChannelId: string): Promise<{
  sent: EmailMailerSendInput[];
  asked: Array<TranslateOptions | undefined>;
}> {
  const sent: EmailMailerSendInput[] = [];
  const asked: Array<TranslateOptions | undefined> = [];
  let claimed = false;
  const dispatch = new NotificationDispatch({
    isPresent: () => true,
    store: {
      load: async () => subjectOn(salesChannelId),
      claimConfirmation: async () => {
        if (claimed) return false;
        claimed = true;
        return true;
      },
      releaseConfirmation: async () => {
        claimed = false;
      },
    },
    mailer: {
      async send(input: EmailMailerSendInput): Promise<EmailMailerSendOutcome> {
        sent.push(input);
        return { status: 'sent' };
      },
    },
    translate: bundleTranslate(resolver(asked)),
  });
  await dispatch.dispatch({ entryId: ENTRY_ID, shopLanguage: 'en-US' });
  return { sent, asked };
}

const SUBMITTER = 'ada@example.com';
const isConfirmation = (mail: EmailMailerSendInput): boolean => mail.to === SUBMITTER;

describe('forms notifications — the channel each e-mail is worded for (spec 206)', () => {
  it("words the confirmation for the entry's channel and the shop message at instance scope", async () => {
    const { sent, asked } = await sendFor(CHANNEL);
    expect(sent).toHaveLength(2);
    expect(asked.every((options) => options?.channel === CHANNEL || options?.channel === null)).toBe(true);
    expect(asked.some((options) => options?.channel === CHANNEL)).toBe(true);
    expect(asked.some((options) => options?.channel === null)).toBe(true);
    expect(sent.find(isConfirmation)?.subject).toContain('CHANNEL WORDING');
    expect(sent.find((mail) => !isConfirmation(mail))?.subject).not.toContain('CHANNEL WORDING');
  });

  it('uses the instance text for an entry on another channel', async () => {
    const elsewhere = await sendFor(OTHER_CHANNEL);
    expect(elsewhere.sent.some((mail) => mail.subject.includes('CHANNEL WORDING'))).toBe(false);
    expect(elsewhere.asked.some((options) => options?.channel === OTHER_CHANNEL)).toBe(true);
  });
});
