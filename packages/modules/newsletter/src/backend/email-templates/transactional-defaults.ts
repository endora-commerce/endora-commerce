import { simpleEmailBodyTree } from '@endora-commerce/email-components/defaults/simple-email-body';

/** The code this module declares in its manifest's `transactionalEmails`. */
export const NEWSLETTER_CONFIRMATION_EMAIL_CODE = 'newsletter_confirmation';

/**
 * The e-mail a sign-up under double opt-in is confirmed from, in the two
 * languages the platform ships. An operator rewords it per channel and language.
 *
 * The link is also written into the body copy, so the plain-text part carries it.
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
          'If the button does not work, open this link: {{var confirmUrl}}',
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
          'Jeśli przycisk nie działa, otwórz ten link: {{var confirmUrl}}',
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
