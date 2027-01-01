import { simpleEmailBodyTree } from '@endora-commerce/email-components/defaults/simple-email-body';

/** The code this module declares in its manifest's `transactionalEmails`. */
export const NEWSLETTER_CONFIRMATION_EMAIL_CODE = 'newsletter_confirmation';

/**
 * The e-mail a sign-up under double opt-in is confirmed from, in the two
 * languages the platform ships. An operator rewords it per channel and language.
 *
 * The link stands on the button alone: the plain-text part writes a button's
 * address out, and in the body the long address would widen the e-mail on a phone.
 */
export const NEWSLETTER_CONFIRMATION_EMAIL_DEFAULT = {
  defaultSubject: {
    'en-US': 'Confirm your newsletter subscription',
    'pl-PL': 'Potwierdź zapis do newslettera',
  } as Record<string, string>,
  defaultContent: {
    schema_version: 1,
    languages: {
      'en-US': simpleEmailBodyTree({
        idPrefix: 'newsletter-confirmation',
        heading: 'Confirm your newsletter subscription',
        text: [
          'Hello,',
          '',
          'This e-mail address was entered in our newsletter form. Click the button below to confirm that you want to receive the newsletter.',
          '',
          'If you did not ask for this, ignore this message: nothing changes until the link is opened.',
        ].join('\n'),
        ctaLabel: 'Confirm the subscription',
        ctaHref: '{{var confirmUrl}}',
      }),
      'pl-PL': simpleEmailBodyTree({
        idPrefix: 'newsletter-confirmation',
        heading: 'Potwierdź zapis do newslettera',
        text: [
          'Dzień dobry,',
          '',
          'Ten adres e-mail podano w formularzu naszego newslettera. Kliknij przycisk poniżej, aby potwierdzić, że chcesz go otrzymywać.',
          '',
          'Jeśli to nie była Twoja prośba, zignoruj tę wiadomość: bez otwarcia linku nic się nie zmieni.',
        ].join('\n'),
        ctaLabel: 'Potwierdź zapis',
        ctaHref: '{{var confirmUrl}}',
      }),
    },
  } as Record<string, unknown>,
  languages: ['en-US', 'pl-PL'],
  nonDeactivatable: {
    reason:
      'Required to confirm a newsletter sign-up — switching it off leaves the recipient with no way to complete the sign-up, and no fallback email is sent.',
  },
};

/** Issue #3755 — the code of the notice an erased subscriber's address gets. */
export const NEWSLETTER_ERASURE_NOTICE_EMAIL_CODE = 'newsletter_erasure_notice';

/**
 * The e-mail that tells an erased subscriber's address, once, that it is off the list and gets no marketing
 * e-mail, and — while `keptUntil` is set — that a record of the consent is kept in a separate archive until
 * then, seen only by authorised staff. No link and no marketing: the shop's header and footer around one
 * text. The archive sentence stands in `{{if keptUntil}}`, so an operator's rewording keeps it conditional.
 * The module sends it only when a proof was kept; without one the sentence would be left out.
 */
export const NEWSLETTER_ERASURE_NOTICE_EMAIL_DEFAULT = {
  defaultSubject: {
    'en-US': 'You have been removed from our newsletter',
    'pl-PL': 'Usunęliśmy Twój adres z newslettera',
  } as Record<string, string>,
  defaultContent: {
    schema_version: 1,
    languages: {
      'en-US': simpleEmailBodyTree({
        idPrefix: 'newsletter-erasure-notice',
        heading: 'You are off our newsletter list',
        text: [
          'Hello,',
          '',
          'Your e-mail address has been removed from our newsletter list. You will receive no more marketing e-mails from us.',
          '{{if keptUntil}}',
          'A record of the consent you gave is kept in a separate archive until {{var keptUntil}}. Only authorised staff can see it, and nothing is sent from it.{{/if}}',
        ].join('\n'),
      }),
      'pl-PL': simpleEmailBodyTree({
        idPrefix: 'newsletter-erasure-notice',
        heading: 'Nie ma Cię już na liście newslettera',
        text: [
          'Dzień dobry,',
          '',
          'Twój adres e-mail został usunięty z listy naszego newslettera. Nie otrzymasz od nas więcej e-maili marketingowych.',
          '{{if keptUntil}}',
          'Zapis udzielonej zgody przechowujemy w osobnym archiwum do {{var keptUntil}}. Mają do niego wgląd tylko upoważnieni pracownicy i nic nie jest z niego wysyłane.{{/if}}',
        ].join('\n'),
      }),
    },
  } as Record<string, unknown>,
  languages: ['en-US', 'pl-PL'],
  nonDeactivatable: {
    reason:
      'Tells a deleted subscriber that the address is off the list and how long the record of the consent is kept — switching it off would leave them without that message.',
  },
};

/**
 * `keptUntil` as the notice writes it: a date in the subscriber's language, read in UTC since the archive
 * keeps a moment; for no language, or one the runtime does not know, the neutral `YYYY-MM-DD`.
 */
export function formatKeptUntil(at: Date, language: string | null): string {
  if (language) {
    try {
      return new Intl.DateTimeFormat(language, { dateStyle: 'long', timeZone: 'UTC' }).format(at);
    } catch {
      // A tag the runtime cannot format in: the neutral date below.
    }
  }
  return at.toISOString().slice(0, 10);
}
