// The registration outcome a registrant learns by e-mail rather than from the
// reply: `POST /api/v1/organizations/register` answers every tax ID with one
// `202 registration_received`. A free tax ID is told by `email_verification`,
// a company the registrant may ask to join by
// `organization_join_request_email_confirmation`, and a tax ID that already
// belongs to a business account the registrant cannot join by the e-mail
// declared here.

import type { EmailMailerSendInput } from '@endora-commerce/contracts';
import { simpleEmailBodyTree } from '@endora-commerce/email-components/defaults/simple-email-body';

const LANGS = ['en-US', 'pl-PL'];

export const REGISTRATION_TAX_ID_REGISTERED_EMAIL_CODE = 'organization_registration_tax_id_registered';

/**
 * Protected like the other registration e-mails: it is the only answer the
 * registrant gets. Switched off, the storefront tells them to check their
 * e-mail and nothing arrives.
 */
export const REGISTRATION_OUTCOME_REQUIRED = {
  reason:
    'Required to tell a registrant what happened to their registration — the storefront asks them to ' +
    'check their e-mail, so switching it off leaves them with no answer, and no fallback email is sent.',
} as const;

const TEXT_EN = [
  'Hi,',
  '',
  'Thank you for registering {{var requestedName}} in our store. We could not create a new business account, because a business account with tax ID {{var taxId}} already exists here.',
  '',
  'If you work for this business, ask its administrator to invite you. If you think this is a mistake, contact us or send the registration again.',
  '',
  'If you did not register, you can ignore this message. No account was created.',
];

export const REGISTRATION_TAX_ID_REGISTERED_DEFAULT = {
  defaultSubject: {
    'en-US': 'Your registration of {{var requestedName}}',
    'pl-PL': 'Twoja rejestracja firmy {{var requestedName}}',
  } as Record<string, string>,
  defaultContent: {
    schema_version: 1,
    languages: {
      'en-US': simpleEmailBodyTree({
        idPrefix: 'registration-tax-id-registered',
        heading: 'This business already has an account',
        text: TEXT_EN.join('\n'),
      }),
      'pl-PL': simpleEmailBodyTree({
        idPrefix: 'registration-tax-id-registered',
        heading: 'Ta firma ma już konto',
        text: [
          'Dzień dobry,',
          '',
          'Dziękujemy za rejestrację firmy {{var requestedName}} w naszym sklepie. Nie mogliśmy założyć nowego konta firmowego, ponieważ konto firmowe z numerem NIP {{var taxId}} już u nas istnieje.',
          '',
          'Jeśli pracujesz w tej firmie, poproś jej administratora o zaproszenie. Jeśli uważasz, że to pomyłka, skontaktuj się z nami lub wyślij rejestrację ponownie.',
          '',
          'Jeśli to nie Ty się rejestrowałeś, zignoruj tę wiadomość. Żadne konto nie zostało utworzone.',
        ].join('\n'),
      }),
    },
  } as Record<string, unknown>,
  languages: LANGS,
  nonDeactivatable: REGISTRATION_OUTCOME_REQUIRED,
};

export interface BuildTaxIdRegisteredEmailInput {
  /** The id this one message is sent under; a fresh one per registration. */
  readonly messageKey: string;
  readonly recipientEmail: string;
  /** The company name as the registrant typed it. */
  readonly requestedName: string;
  /** The tax ID in its stored, canonical form. */
  readonly taxId: string;
}

/** The in-code fallback, in English, sent when no template answers. */
export function buildTaxIdRegisteredEmail(input: BuildTaxIdRegisteredEmailInput): EmailMailerSendInput {
  const fill = (line: string) =>
    line.replace('{{var requestedName}}', input.requestedName).replace('{{var taxId}}', input.taxId);
  return {
    messageId: `${REGISTRATION_TAX_ID_REGISTERED_EMAIL_CODE}:${input.messageKey}`,
    to: input.recipientEmail,
    subject: fill(REGISTRATION_TAX_ID_REGISTERED_DEFAULT.defaultSubject['en-US']!),
    text: TEXT_EN.map(fill).join('\n'),
    meta: { kind: REGISTRATION_TAX_ID_REGISTERED_EMAIL_CODE },
  };
}
