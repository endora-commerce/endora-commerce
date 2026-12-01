// `specs/191-membership-join-requests/` `contracts/join-requests.md` §4 — the
// join requests' transactional e-mails: their codes, their en + pl defaults,
// and the in-code fallback of the confirmation, which the route sends after
// the registration commits because it carries the raw token (research R-17).

import type { EmailMailerSendInput } from '@endora-commerce/contracts';
import { simpleEmailBodyTree } from '@endora-commerce/email-components/defaults/simple-email-body';

const LANGS = ['en-US', 'pl-PL'];

export const JOIN_REQUEST_EMAIL_CONFIRMATION_CODE = 'organization_join_request_email_confirmation';

/**
 * Required to complete the flow, as `email_verification` is: switched off, the
 * address is never confirmed and the request never reaches a decider.
 */
const REQUIRED_FOR_ACCOUNT_ACCESS = {
  reason:
    'Required to create or regain access to an account — switching it off leaves the ' +
    'recipient with no way to complete the flow, and no fallback email is sent.',
} as const;

export const JOIN_REQUEST_EMAIL_CONFIRMATION_DEFAULT = {
  defaultSubject: {
    'en-US': 'Confirm your email to send your request to join {{var requestedName}}',
    'pl-PL': 'Potwierdź adres e-mail, aby wysłać prośbę o dołączenie do {{var requestedName}}',
  } as Record<string, string>,
  defaultContent: {
    schema_version: 1,
    languages: {
      'en-US': simpleEmailBodyTree({
        idPrefix: 'join-confirm',
        heading: 'Confirm your email',
        text: [
          'Hi,',
          '',
          'A company with tax ID {{var taxId}} is already registered in our store. Your account was created, and once you confirm this address we will ask the company to accept you as a member.',
          '',
          'Click the button below to confirm your email address.',
          '',
          'If you did not register, you can ignore this message.',
        ].join('\n'),
        ctaLabel: 'Confirm email',
        ctaHref: '{{var confirmUrl}}',
      }),
      'pl-PL': simpleEmailBodyTree({
        idPrefix: 'join-confirm',
        heading: 'Potwierdź swój adres e-mail',
        text: [
          'Witaj,',
          '',
          'Firma o numerze NIP {{var taxId}} jest już zarejestrowana w naszym sklepie. Twoje konto zostało utworzone, a gdy potwierdzisz ten adres, poprosimy firmę o przyjęcie Cię jako członka.',
          '',
          'Kliknij przycisk poniżej, aby potwierdzić adres e-mail.',
          '',
          'Jeśli to nie Ty się rejestrowałeś, zignoruj tę wiadomość.',
        ].join('\n'),
        ctaLabel: 'Potwierdź e-mail',
        ctaHref: '{{var confirmUrl}}',
      }),
    },
  } as Record<string, unknown>,
  languages: LANGS,
  nonDeactivatable: REQUIRED_FOR_ACCOUNT_ACCESS,
};

export interface BuildJoinRequestConfirmationInput {
  readonly customerAccountId: string;
  readonly rawToken: string;
  readonly recipientEmail: string;
  readonly requestedName: string;
  readonly taxId: string;
  readonly storefrontBaseUrl: string;
  /** Puts the storefront language prefix on the page path, as the verification e-mail does. */
  readonly pagePath?: (path: string) => string;
}

/**
 * The confirmation's in-code fallback, sent when no template answers. The
 * link is the storefront's `/verify` page: verifying the address submits the
 * request (R-11).
 */
export function buildJoinRequestConfirmationEmail(input: BuildJoinRequestConfirmationInput): EmailMailerSendInput {
  const base = input.storefrontBaseUrl.endsWith('/') ? input.storefrontBaseUrl.slice(0, -1) : input.storefrontBaseUrl;
  const path = `/verify?token=${encodeURIComponent(input.rawToken)}`;
  const confirmUrl = `${base}${input.pagePath ? input.pagePath(path) : path}`;
  return {
    messageId: `${JOIN_REQUEST_EMAIL_CONFIRMATION_CODE}:${input.customerAccountId}`,
    to: input.recipientEmail,
    subject: `Confirm your email to send your request to join ${input.requestedName}`,
    text: [
      'Hi,',
      '',
      `A company with tax ID ${input.taxId} is already registered in our store. Your account was created, and once you confirm this address we will ask the company to accept you as a member.`,
      '',
      'Confirm your email address by opening this link:',
      confirmUrl,
      '',
      'If you did not register, you can ignore this message.',
    ].join('\n'),
    meta: {
      kind: JOIN_REQUEST_EMAIL_CONFIRMATION_CODE,
      customerAccountId: input.customerAccountId,
      confirmUrl,
    },
  };
}
