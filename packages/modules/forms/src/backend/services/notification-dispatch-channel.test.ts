import { describe, expect, it } from 'vitest';
import {
  formDefinitionSchema,
  parseMessage,
  renderPlain,
  type AdminI18nTranslatePort,
  type EmailMailerSendInput,
  type EmailMailerSendOutcome,
  type TranslateOptions,
  type MessageNodes,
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
    translate: async () => {
      throw new Error('Plain translate is not used here');
    },
    translateRich: async (moduleId, key, _language, options) => {
      asked.push(options);
      return [{ kind: 'text', text: options?.channel === CHANNEL && key.endsWith('subject') ? 'CHANNEL WORDING' : `${moduleId}.${key}` }];
    },
  };
}

async function sendFor(salesChannelId: string, options: {
  i18n?: AdminI18nTranslatePort;
  subject?: NotificationSubject;
} = {}): Promise<{
  sent: EmailMailerSendInput[];
  asked: Array<TranslateOptions | undefined>;
}> {
  const sent: EmailMailerSendInput[] = [];
  const asked: Array<TranslateOptions | undefined> = [];
  let claimed = false;
  const dispatch = new NotificationDispatch({
    isPresent: () => true,
    store: {
      load: async () => options.subject ?? subjectOn(salesChannelId),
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
    translate: bundleTranslate(options.i18n ?? resolver(asked)),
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

// Like the CMS WP-6 fixture: parse the effective text as the translation port
// does. Plain translate deliberately drops tags; only translateRich retains
// the structure the consumer needs for HTML. No production bundle is changed.
const TAGGED_MAIL: Record<string, string> = {
  'mail.notification.subject': 'New <b>entry</b> for <i>{form}</i>',
  'mail.notification.heading': 'New <b>entry</b> for <i>{form}</i>',
  'mail.notification.replyHint': 'Reply with <b>care</b> and <i>kindness</i>.',
  'mail.notification.noAnswers': 'No <b>visible</b> <i>answers</i>.',
  'mail.notification.page': 'Source <b>page</b> (<i>URL</i>)',
  'mail.confirmation.subject': 'Your <b>entry</b> for <i>{form}</i>',
  'mail.confirmation.body': 'Thanks <b>{form}</b> for your <i>message</i>.',
  'mail.confirmation.summary': 'Your <b>submitted</b> <i>answers</i>',
};

function mailPort(tagged = true, overrides: Record<string, string> = {}): AdminI18nTranslatePort {
  const nodesFor = (key: string, options?: TranslateOptions): MessageNodes => {
    const scope = options?.channel === null ? 'INSTANCE' : options?.channel === CHANNEL ? 'CHANNEL' : 'OTHER';
    const source = overrides[key] ?? TAGGED_MAIL[key] ?? key;
    const parsed = parseMessage(`${scope}: ${tagged ? source : source.replace(/<\/?[bi]>/g, '')}`);
    if (!parsed.ok) throw new Error(`Invalid tagged mail fixture: ${source}`);
    return parsed.message.nodes;
  };
  return {
    translate: async (_moduleId, key, _language, params, options) => renderPlain(nodesFor(key, options), params),
    translateRich: async (_moduleId, key, _language, options) => nodesFor(key, options),
    translatePlural: async () => { throw new Error('This fixture has no plural keys'); },
  };
}

function richSubject(): NotificationSubject {
  const subject = subjectOn(CHANNEL);
  return {
    ...subject,
    form: { ...subject.form, name: 'Acme & <img src=x onerror=alert(1)>' },
    entry: { ...subject.entry, pageUrl: '/contact?a=1&b=2' },
    version: {
      ...subject.version,
      definition: {
        ...subject.version.definition,
        behaviour: {
          ...subject.version.definition.behaviour,
          confirmationEmail: { enabled: true, includeSummary: true },
        },
      },
    },
  };
}

describe('forms rich mail — tagged translations through dispatch (#2444, FR-039)', () => {
  it.each([true, false])('renders a tagged boolean answer as HTML and plain text (answer=%s)', async (answer) => {
    const subject = richSubject();
    const section = subject.version.definition.sections[0]!;
    const { sent } = await sendFor(CHANNEL, {
      i18n: mailPort(true, { 'mail.yes': '<b>Yes</b> & <i>agreed</i>', 'mail.no': '<i>No</i> & <b>declined</b>' }),
      subject: {
        ...subject,
        entry: { ...subject.entry, answers: { ...subject.entry.answers, consent: answer } },
        version: {
          ...subject.version,
          definition: formDefinitionSchema.parse({
            ...subject.version.definition,
            sections: [{ ...section, fields: [...section.fields, { id: 'consent', type: 'marketing_consent', key: 'consent' }] }],
          }),
        },
      },
    });
    expect(sent).toHaveLength(2);
    for (const mail of sent) {
      const scope = isConfirmation(mail) ? 'CHANNEL' : 'INSTANCE';
      expect(mail.html).toContain(`${scope}: ${answer ? '<strong>Yes</strong> &amp; <em>agreed</em>' : '<em>No</em> &amp; <strong>declined</strong>'}</td>`);
      expect(mail.text).toContain(`consent: ${scope}: ${answer ? 'Yes & agreed' : 'No & declined'}`);
    }
  });

  it('does not reinterpret braces or markup inside interpolation values', async () => {
    const subject = subjectOn(CHANNEL);
    const value = 'Literal {form} {constructor} & <b>data</b>';
    const { sent } = await sendFor(CHANNEL, {
      i18n: mailPort(),
      subject: { ...subject, form: { ...subject.form, name: value } },
    });
    expect(sent).toHaveLength(2);
    for (const mail of sent) {
      expect(mail.subject).toContain(value);
      expect(mail.text).toContain(value);
      expect(mail.html).toContain('Literal {form} {constructor} &amp; &lt;b&gt;data&lt;/b&gt;');
      expect(mail.html).not.toContain('<b>data</b>');
    }
  });

  it('preserves the translation port missing-key placeholder in both alternatives', async () => {
    const { sent } = await sendFor(CHANNEL);
    const shop = sent.find((mail) => !isConfirmation(mail))!;
    const confirmation = sent.find(isConfirmation)!;
    expect(shop.subject).toBe('forms.mail.notification.subject');
    expect(shop.text).toContain('forms.mail.notification.heading');
    expect(shop.html).toContain('<strong>forms.mail.notification.heading</strong>');
    expect(confirmation.text).toBe('forms.mail.confirmation.body');
    expect(confirmation.html).toContain('<p style="margin:0 0 16px;">forms.mail.confirmation.body</p>');
  });

  it('renders unnamed and named translation links without supplied addresses as text', async () => {
    const linked = '<link><b>Help</b></link> & <link:policy><i>policy</i></link:policy>';
    const { sent } = await sendFor(CHANNEL, {
      i18n: mailPort(true, { 'mail.notification.heading': linked, 'mail.confirmation.body': linked }),
    });
    expect(sent).toHaveLength(2);
    for (const mail of sent) {
      expect(mail.html).toContain('<strong>Help</strong> &amp; <em>policy</em>');
      expect(mail.html).not.toMatch(/<a\b|href=|<link/);
      expect(mail.text).toContain('Help & policy');
      expect(mail.text).not.toMatch(/<\/?(?:link|b|i)|undefined/);
    }
  });

  it.each([
    ['shop heading', false, 'INSTANCE: New <strong>entry</strong> for <em>Acme &amp; &lt;img src=x onerror=alert(1)&gt;</em>'],
    ['shop reply hint', false, 'INSTANCE: Reply with <strong>care</strong> and <em>kindness</em>.'],
    ['shop page label', false, 'INSTANCE: Source <strong>page</strong> (<em>URL</em>)'],
    ['confirmation body', true, 'CHANNEL: Thanks <strong>Acme &amp; &lt;img src=x onerror=alert(1)&gt;</strong> for your <em>message</em>.'],
    ['confirmation summary', true, 'CHANNEL: Your <strong>submitted</strong> <em>answers</em>'],
  ] as const)('renders bold and italic in the %s', async (_label, confirmation, expected) => {
    const { sent } = await sendFor(CHANNEL, { i18n: mailPort(), subject: richSubject() });
    expect(sent.find((mail) => isConfirmation(mail) === confirmation)?.html).toContain(expected);
  });

  it('renders bold and italic in the shop no-answers sentence', async () => {
    const subject = richSubject();
    const { sent } = await sendFor(CHANNEL, {
      i18n: mailPort(),
      subject: { ...subject, entry: { ...subject.entry, answers: {} } },
    });
    expect(sent.find((mail) => !isConfirmation(mail))?.html).toContain('INSTANCE: No <strong>visible</strong> <em>answers</em>.');
  });

  it.each([false, true])('keeps words without formatting tags in plain text (confirmation=%s)', async (confirmation) => {
    const { sent } = await sendFor(CHANNEL, { i18n: mailPort(), subject: richSubject() });
    const mail = sent.find((mail) => isConfirmation(mail) === confirmation)!;
    expect(mail.text).toContain(confirmation ? 'CHANNEL: Thanks Acme & <img src=x onerror=alert(1)> for your message.' : 'INSTANCE: New entry for Acme & <img src=x onerror=alert(1)>');
    expect(mail.text).not.toMatch(/<\/?(?:b|i|strong|em)>/);
  });

  it.each([false, true])('keeps a tagged subject plain (confirmation=%s)', async (confirmation) => {
    const { sent } = await sendFor(CHANNEL, { i18n: mailPort(), subject: subjectOn(CHANNEL) });
    expect(sent.find((mail) => isConfirmation(mail) === confirmation)?.subject).toBe(
      confirmation ? 'CHANNEL: Your entry for Contact' : 'INSTANCE: New entry for Contact',
    );
  });

  it.each([false, true])('escapes interpolated markup as data in HTML (confirmation=%s)', async (confirmation) => {
    const { sent } = await sendFor(CHANNEL, { i18n: mailPort(), subject: richSubject() });
    const html = sent.find((mail) => isConfirmation(mail) === confirmation)!.html!;
    expect(html).toContain('Acme &amp; &lt;img src=x onerror=alert(1)&gt;');
    expect(html).not.toContain('<img');
  });

  it('preserves untagged wording at instance scope for shop mail and entry scope for confirmation', async () => {
    const { sent } = await sendFor(CHANNEL, { i18n: mailPort(false) });
    expect(sent.find((mail) => !isConfirmation(mail))).toMatchObject({
      subject: 'INSTANCE: New entry for Contact',
      text: expect.stringContaining('INSTANCE: New entry for Contact'),
      html: expect.stringContaining('<strong>INSTANCE: New entry for Contact</strong>'),
    });
    expect(sent.find(isConfirmation)).toMatchObject({
      subject: 'CHANNEL: Your entry for Contact',
      text: 'CHANNEL: Thanks Contact for your message.',
      html: expect.stringContaining('CHANNEL: Thanks Contact for your message.'),
    });
    const wrapper = '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#15202b;">';
    const cell = 'padding:4px 12px 4px 0;vertical-align:top;';
    expect(sent.find((mail) => !isConfirmation(mail))?.text).toBe(
      'INSTANCE: New entry for Contact\n\nName: Ada\nE-mail: ada@example.com\n\nINSTANCE: Reply with care and kindness.',
    );
    expect(sent.find((mail) => !isConfirmation(mail))?.html).toBe(
      wrapper + '<p style="margin:0 0 16px;font-size:16px;"><strong>INSTANCE: New entry for Contact</strong></p>' +
      '<table role="presentation" style="border-collapse:collapse;margin:0 0 16px;">' +
      `<tr><th scope="row" style="${cell}text-align:left;font-weight:600;">Name</th><td style="${cell}white-space:pre-wrap;">Ada</td></tr>` +
      `<tr><th scope="row" style="${cell}text-align:left;font-weight:600;">E-mail</th><td style="${cell}white-space:pre-wrap;">ada@example.com</td></tr></table>` +
      '<p style="margin:16px 0 0;color:#5b6773;">INSTANCE: Reply with care and kindness.</p></div>',
    );
    expect(sent.find(isConfirmation)?.html).toBe(
      wrapper + '<p style="margin:0 0 16px;">CHANNEL: Thanks Contact for your message.</p></div>',
    );
  });

  it('retains operator-authored confirmation sanitization alongside bundle prose', async () => {
    const subject = subjectOn(CHANNEL);
    const { sent } = await sendFor(CHANNEL, {
      i18n: mailPort(),
      subject: {
        ...subject,
        version: {
          ...subject.version,
          definition: {
            ...subject.version.definition,
            texts: {
              'en-US': {
                'email.confirmation.subject': 'Operator subject',
                'email.confirmation.body': '<p>Operator <strong>reply</strong> <a href="javascript:alert(1)">here</a></p><script>alert(1)</script>',
              },
            },
          },
        },
      },
    });
    const mail = sent.find(isConfirmation)!;
    expect(mail.subject).toBe('Operator subject');
    expect(mail.html).toContain('Operator <strong>reply</strong>');
    expect(mail.html).not.toMatch(/<script|javascript:/);
    expect(mail.text).toContain('Operator reply');
    expect(mail.text).not.toContain('alert(1)');
  });
});
