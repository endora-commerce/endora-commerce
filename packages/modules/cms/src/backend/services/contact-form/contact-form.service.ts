import { randomUUID } from 'node:crypto';
import {
  ERROR_CODES,
  pickOperatorText,
  type AdminI18nTranslatePort,
  type ContactFormSubmission,
  type EmailMailerPort,
  type TranslationLanguage,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { messageLanguageOf } from '@endora-commerce/platform/kernel';
import { composeContactFormMail } from './contact-form-mail.js';

/** The request's resolved sales channel, as far as the contact form reads it. */
export interface ContactFormChannel {
  id: string;
  /** The channel's name per language. */
  name: Readonly<Record<string, string>>;
  /** BCP-47, e.g. `pl-PL`; the e-mail is written in its primary subtag when that language is enabled. */
  defaultLanguage: string;
}

export interface ContactFormServiceDeps {
  /** `email`'s `emailMailer`, resolved per call by the caller's `lazyPort`. */
  mailer: EmailMailerPort;
  /** `_i18n`'s `adminI18nService`, resolved per call by the caller's `lazyPort`. */
  translator: AdminI18nTranslatePort;
  /** `cms.contact_form_recipients` for one channel, read per request. */
  readRecipients: (salesChannelId: string) => Promise<readonly string[]>;
}

/** The delivery record's `kind` for every contact-form message. */
export const CONTACT_FORM_MAIL_KIND = 'cms.contact_form';

/**
 * Feature 169 (FR-017–FR-019, research R-6) — one submission, one e-mail per configured
 * recipient of the request's channel, through the platform mailer, with the shopper as
 * Reply-To. Stores nothing: the mailer's own delivery record is handed a fixed subject, the
 * operator's address and no `meta`, so nothing the shopper typed reaches a table.
 */
export class ContactFormService {
  constructor(private readonly deps: ContactFormServiceDeps) {}

  async submit(submission: ContactFormSubmission, channel: ContactFormChannel): Promise<{ status: 'sent' }> {
    // A bot filled the field a person never sees: answer as if sent, send nothing.
    if (typeof submission.website === 'string' && submission.website.trim() !== '') return { status: 'sent' };

    const recipients = uniqueAddresses(await this.deps.readRecipients(channel.id));
    if (recipients.length === 0) {
      throw new HttpError(
        409,
        ERROR_CODES.CMS_CONTACT_FORM_UNAVAILABLE,
        'The contact form cannot send messages on this sales channel: no recipients are configured.',
      );
    }

    const language = mailLanguage(channel.defaultLanguage);
    const mail = await composeContactFormMail({
      submission,
      channelName: channelName(channel),
      // Spec 206 — formatted sentences (FR-039), and instance wording: the message is
      // addressed to the shop's recipients, which FR-008 puts at instance scope, while
      // the storefront request it is sent from would otherwise resolve its channel.
      translate: (key) => this.deps.translator.translateRich('cms', key, language, { channel: null }),
    });

    const batch = randomUUID();
    const outcomes = await Promise.allSettled(
      recipients.map((to, index) =>
        this.deps.mailer.send({
          messageId: `cms-contact-${batch}-${index}`,
          to,
          replyTo: submission.email,
          subject: mail.subject,
          text: mail.text,
          html: mail.html,
          kind: CONTACT_FORM_MAIL_KIND,
          salesChannelId: channel.id,
        }),
      ),
    );
    if (outcomes.some((outcome) => outcome.status === 'fulfilled')) return { status: 'sent' };
    // Every send failed. The mailer recorded each failure with its transport detail; the
    // shopper is told only that the message did not go out.
    throw new HttpError(500, ERROR_CODES.INTERNAL, 'The message could not be sent.');
  }
}

function uniqueAddresses(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const address = typeof value === 'string' ? value.trim() : '';
    if (address === '' || seen.has(address.toLowerCase())) continue;
    seen.add(address.toLowerCase());
    out.push(address);
  }
  return out;
}

/**
 * The channel's default language as a translation language: `pl-PL` → `pl`, an
 * enabled `de-AT` → `de`; a language that is not enabled → English (issue #2457).
 */
export function mailLanguage(defaultLanguage: string): TranslationLanguage {
  return messageLanguageOf(defaultLanguage.trim());
}

/**
 * The channel's name in the operator-text order (issue #2457): its default
 * language, a name of the same primary language, then English; a name stored
 * only in another language is still better than none.
 */
function channelName(channel: ContactFormChannel): string {
  const names = channel.name ?? {};
  return (
    pickOperatorText(names, channel.defaultLanguage, null) ||
    Object.values(names).find((name) => typeof name === 'string' && name.trim() !== '') ||
    ''
  );
}
