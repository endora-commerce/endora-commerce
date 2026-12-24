import type { EmailDefaults, EmailMailerSendInput } from '@endora-commerce/contracts';
import { simpleEmailBodyTree } from '@endora-commerce/email-components/defaults/simple-email-body';

/**
 * Issue #3174 — the e-mail that asks a customer to verify the address of their
 * account: after a private registration, on *Send again*, and after an
 * administrator changed the address. A code of its own beside
 * `email_verification`, whose words announce the registration of a company.
 */
export const CUSTOMER_EMAIL_VERIFICATION_EMAIL_CODE = 'customer_email_verification';

const body = (words: { heading: string; text: readonly string[]; ctaLabel: string }) =>
  simpleEmailBodyTree({
    idPrefix: 'customer-verify',
    heading: words.heading,
    text: words.text.join('\n'),
    ctaLabel: words.ctaLabel,
    ctaHref: '{{var verifyUrl}}',
  });

export const CUSTOMER_EMAIL_VERIFICATION_DEFAULT = {
  defaultSubject: {
    'en-US': 'Verify your email address',
    'pl-PL': 'Potwierdź swój adres e-mail',
  },
  defaultContent: {
    schema_version: 1,
    languages: {
      'en-US': body({
        heading: 'Verify your email address',
        text: [
          'Hi,',
          '',
          'This address belongs to an account in our store. Click the button below to confirm that it is yours. The link works for 48 hours.',
          '',
          'If you do not have an account with us, you can ignore this message.',
        ],
        ctaLabel: 'Verify email',
      }),
      'pl-PL': body({
        heading: 'Potwierdź swój adres e-mail',
        text: [
          'Dzień dobry,',
          '',
          'Ten adres należy do konta w naszym sklepie. Kliknij przycisk poniżej, aby potwierdzić, że jest Twój. Link działa przez 48 godzin.',
          '',
          'Jeśli nie masz u nas konta, zignoruj tę wiadomość.',
        ],
        ctaLabel: 'Potwierdź adres',
      }),
    },
  },
  languages: ['en-US', 'pl-PL'],
  nonDeactivatable: {
    reason:
      'Required to verify an email address — switching it off leaves customers with no way ' +
      'to verify theirs, and no fallback email is sent.',
  },
} satisfies EmailDefaults & { languages: string[] };

export interface BuildCustomerVerificationInput {
  readonly customerAccountId: string;
  readonly rawToken: string;
  readonly recipientEmail: string;
  readonly storefrontBaseUrl: string;
  /** Puts the storefront language prefix on the page path. */
  readonly pagePath: (path: string) => string;
}

/** The in-code fallback, sent when no template answers. The link is the storefront's `/verify` page. */
export function buildCustomerVerificationEmail(input: BuildCustomerVerificationInput): EmailMailerSendInput {
  const base = input.storefrontBaseUrl.replace(/\/+$/, '');
  const verifyUrl = `${base}${input.pagePath(`/verify?token=${encodeURIComponent(input.rawToken)}`)}`;
  return {
    messageId: `${CUSTOMER_EMAIL_VERIFICATION_EMAIL_CODE}:${input.customerAccountId}`,
    to: input.recipientEmail,
    subject: CUSTOMER_EMAIL_VERIFICATION_DEFAULT.defaultSubject['en-US'],
    text: [
      'Hi,',
      '',
      'This address belongs to an account in our store. Confirm that it is yours by opening this link, which works for 48 hours:',
      verifyUrl,
      '',
      'If you do not have an account with us, you can ignore this message.',
    ].join('\n'),
    meta: { kind: CUSTOMER_EMAIL_VERIFICATION_EMAIL_CODE, customerAccountId: input.customerAccountId, verifyUrl },
  };
}
