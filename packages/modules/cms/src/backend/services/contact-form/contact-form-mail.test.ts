import { describe, expect, it } from 'vitest';
import { parseMessage, type ContactFormSubmission, type MessageNodes } from '@endora-commerce/contracts';
import { composeContactFormMail } from './contact-form-mail.js';

/**
 * Feature 169 (T099, data-model §3.3) — the e-mail a contact-form submission becomes. The
 * translator is a fake that answers the key itself — followed by `|{channel}` for the two
 * sentences that name the channel — so the test reads which sentence went where without
 * depending on either bundle's wording.
 */
const fakeTranslate = async (key: string): Promise<MessageNodes> =>
  key.endsWith('.subject') && !key.includes('.field.') || key.endsWith('.heading')
    ? [
        { kind: 'text', text: `${key}|` },
        { kind: 'placeholder', name: 'channel' },
      ]
    : [{ kind: 'text', text: key }];

/** A translator answering `text` for one key, parsed as `_i18n` parses an effective text. */
function answering(target: string, text: string): (key: string) => Promise<MessageNodes> {
  return async (key) => {
    if (key !== target) return fakeTranslate(key);
    const parsed = parseMessage(text);
    if (!parsed.ok) throw new Error(`fixture does not parse: ${text}`);
    return parsed.message.nodes;
  };
}

const MINIMUM: ContactFormSubmission = {
  email: 'shopper@example.com',
  message: 'Hello',
  privacyConsent: true,
};

describe('composeContactFormMail (feature 169)', () => {
  it('has a fixed subject naming the channel and nothing the shopper typed', async () => {
    const mail = await composeContactFormMail({
      submission: { ...MINIMUM, subject: 'Secret subject', name: 'Ada' },
      channelName: 'Acme Store',
      translate: fakeTranslate,
    });
    expect(mail.subject).toBe('contactForm.mail.subject|Acme Store');
    expect(mail.subject).not.toContain('Secret subject');
    expect(mail.subject).not.toContain('Ada');
  });

  it('lists one line per submitted field only, with the translated label', async () => {
    const mail = await composeContactFormMail({
      submission: { ...MINIMUM, name: 'Ada Lovelace', company: 'Acme' },
      channelName: 'Acme Store',
      translate: fakeTranslate,
    });
    expect(mail.text).toContain('contactForm.mail.field.name: Ada Lovelace');
    expect(mail.text).toContain('contactForm.mail.field.email: shopper@example.com');
    expect(mail.text).toContain('contactForm.mail.field.company: Acme');
    expect(mail.text).not.toContain('contactForm.mail.field.phone');
    expect(mail.text).not.toContain('contactForm.mail.field.subject');
    expect(mail.text).toContain('contactForm.mail.field.message');
    expect(mail.text).toContain('Hello');
  });

  it('labels the choice with the label the shopper saw', async () => {
    const mail = await composeContactFormMail({
      submission: { ...MINIMUM, choiceLabel: 'Region', choice: 'North' },
      channelName: 'Acme Store',
      translate: fakeTranslate,
    });
    expect(mail.text).toContain('Region: North');
    expect(mail.html).toContain('Region');
    expect(mail.html).toContain('North');
  });

  it('states both consents, the marketing one as yes or no', async () => {
    const yes = await composeContactFormMail({
      submission: { ...MINIMUM, marketingConsent: true },
      channelName: 'Acme Store',
      translate: fakeTranslate,
    });
    expect(yes.text).toContain('contactForm.mail.consent.privacy');
    expect(yes.text).toContain('contactForm.mail.consent.marketing.yes');
    const no = await composeContactFormMail({ submission: MINIMUM, channelName: 'Acme Store', translate: fakeTranslate });
    expect(no.text).toContain('contactForm.mail.consent.marketing.no');
    expect(no.text).not.toContain('contactForm.mail.consent.marketing.yes');
  });

  it('names the page it was sent from, when known', async () => {
    const mail = await composeContactFormMail({
      submission: { ...MINIMUM, pagePath: '/pl/contact' },
      channelName: 'Acme Store',
      translate: fakeTranslate,
    });
    expect(mail.text).toContain('contactForm.mail.page: /pl/contact');
    const without = await composeContactFormMail({ submission: MINIMUM, channelName: 'Acme Store', translate: fakeTranslate });
    expect(without.text).not.toContain('contactForm.mail.page');
  });

  it('escapes what the shopper typed in the HTML body and keeps the message line breaks', async () => {
    const mail = await composeContactFormMail({
      submission: { ...MINIMUM, name: '<b>Ada</b>', message: '<script>alert(1)</script>\nsecond line' },
      channelName: 'Acme & Sons',
      translate: fakeTranslate,
    });
    expect(mail.html).not.toContain('<script>');
    expect(mail.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(mail.html).toContain('&lt;b&gt;Ada&lt;/b&gt;');
    expect(mail.html).toContain('second line');
    expect(mail.html).not.toContain('Acme & Sons');
    expect(mail.text).toContain('<script>alert(1)</script>\nsecond line');
  });

  it('always has a plain-text body', async () => {
    const mail = await composeContactFormMail({ submission: MINIMUM, channelName: 'Acme Store', translate: fakeTranslate });
    expect(mail.text.trim().length).toBeGreaterThan(0);
    expect(mail.text).toContain('contactForm.mail.heading|Acme Store');
  });

  // Spec 206 (FR-039, contract § 6) — a translation may carry formatting tags. The HTML part
  // renders them as elements written here, with every text and value escaped; the text part
  // carries the words alone; the subject is plain text.
  it('renders a formatted sentence as escaped HTML in the HTML part and as plain text in the text part', async () => {
    const mail = await composeContactFormMail({
      submission: MINIMUM,
      channelName: 'Acme & <Sons>',
      translate: answering('contactForm.mail.heading', 'A <b>new</b> message from <i>{channel}</i> & co'),
    });
    expect(mail.html).toContain('A <strong>new</strong> message from <em>Acme &amp; &lt;Sons&gt;</em> &amp; co');
    expect(mail.text).toContain('A new message from Acme & <Sons> & co');
    expect(mail.text).not.toContain('<b>');
    expect(mail.text).not.toContain('<strong>');
  });

  it('writes the subject as plain text, tags dropped', async () => {
    const mail = await composeContactFormMail({
      submission: MINIMUM,
      channelName: 'Acme',
      translate: answering('contactForm.mail.subject', 'New <b>message</b> — {channel}'),
    });
    expect(mail.subject).toBe('New message — Acme');
  });

  it('renders a link with no address as its text in both parts', async () => {
    const mail = await composeContactFormMail({
      submission: MINIMUM,
      channelName: 'Acme',
      translate: answering('contactForm.mail.replyHint', 'Reply to <link>this e-mail</link>.'),
    });
    expect(mail.text).toContain('Reply to this e-mail.');
    expect(mail.html).toContain('Reply to this e-mail.');
    expect(mail.html).not.toContain('<a ');
  });

  it('escapes markup-looking text that is not a formatting tag', async () => {
    const mail = await composeContactFormMail({
      submission: MINIMUM,
      channelName: 'Acme',
      translate: answering('contactForm.mail.field.message', 'Message (a < b)'),
    });
    expect(mail.html).toContain('Message (a &lt; b)');
    expect(mail.text).toContain('Message (a < b):');
  });
});
