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

export const JOIN_REQUEST_RECEIVED_EMAIL_CODE = 'organization_join_request_received';
export const JOIN_REQUEST_APPROVED_EMAIL_CODE = 'organization_join_request_approved';
export const JOIN_REQUEST_REJECTED_EMAIL_CODE = 'organization_join_request_rejected';
export const JOIN_REQUEST_EXPIRED_EMAIL_CODE = 'organization_join_request_expired';

function notice(idPrefix: string, subject: Record<'en-US' | 'pl-PL', string>, body: Record<'en-US' | 'pl-PL', { heading: string; text: string[]; cta?: string }>, ctaHref?: string) {
  const tree = (language: 'en-US' | 'pl-PL') =>
    simpleEmailBodyTree({
      idPrefix,
      heading: body[language].heading,
      text: body[language].text.join('\n'),
      ...(body[language].cta && ctaHref ? { ctaLabel: body[language].cta, ctaHref } : {}),
    });
  return {
    defaultSubject: subject as Record<string, string>,
    defaultContent: { schema_version: 1, languages: { 'en-US': tree('en-US'), 'pl-PL': tree('pl-PL') } } as Record<string, unknown>,
    languages: LANGS,
  };
}

/** To every active Administrator of the target, in their own language, when a request is routed to the company. */
export const JOIN_REQUEST_RECEIVED_DEFAULT = notice(
  'join-received',
  {
    'en-US': '{{var registrantName}} asks to join your company',
    'pl-PL': '{{var registrantName}} prosi o dołączenie do Twojej firmy',
  },
  {
    'en-US': {
      heading: 'A request to join your company',
      text: [
        'Hi,',
        '',
        '{{var registrantName}} ({{var registrantEmail}}) registered with your company\'s tax ID {{var taxId}} and asks to join it.',
        'The company name they typed: {{var requestedName}}.',
        '',
        'Approve or reject the request before {{var expiresOn}}; after that it expires.',
      ],
      cta: 'Review the request',
    },
    'pl-PL': {
      heading: 'Prośba o dołączenie do Twojej firmy',
      text: [
        'Witaj,',
        '',
        '{{var registrantName}} ({{var registrantEmail}}) zarejestrował(a) się z NIP-em Twojej firmy {{var taxId}} i prosi o dołączenie do niej.',
        'Wpisana nazwa firmy: {{var requestedName}}.',
        '',
        'Zaakceptuj albo odrzuć prośbę przed {{var expiresOn}}; potem wygaśnie.',
      ],
      cta: 'Przejrzyj prośbę',
    },
  },
  '{{var reviewUrl}}',
);

/**
 * To the registrant. Two variants by `companyName` (`contracts/join-requests.md`
 * §4): set only when the placement is a branch of the company.
 */
export const JOIN_REQUEST_APPROVED_DEFAULT = notice(
  'join-approved',
  {
    'en-US': 'You are now a member of {{var organizationName}}',
    'pl-PL': 'Jesteś teraz członkiem organizacji {{var organizationName}}',
  },
  {
    'en-US': {
      heading: 'Your request was approved',
      text: [
        'Hi,',
        '',
        'You are now a member of {{var organizationName}}{{if companyName}}, part of {{var companyName}}{{/if}}.',
        '',
        'Sign in to shop with your company\'s prices and terms.',
      ],
    },
    'pl-PL': {
      heading: 'Twoja prośba została zaakceptowana',
      text: [
        'Witaj,',
        '',
        'Jesteś teraz członkiem organizacji {{var organizationName}}{{if companyName}}, należącej do {{var companyName}}{{/if}}.',
        '',
        'Zaloguj się, aby kupować z cenami i warunkami swojej firmy.',
      ],
    },
  },
);

export const JOIN_REQUEST_REJECTED_DEFAULT = notice(
  'join-rejected',
  {
    'en-US': 'Your request to join {{var requestedName}} was rejected',
    'pl-PL': 'Twoja prośba o dołączenie do {{var requestedName}} została odrzucona',
  },
  {
    'en-US': {
      heading: 'Your request was rejected',
      text: ['Hi,', '', 'Your request to join {{var requestedName}} was rejected.', '{{if reason}}Reason: {{var reason}}{{/if}}', '', 'Your account stays open.'],
    },
    'pl-PL': {
      heading: 'Twoja prośba została odrzucona',
      text: ['Witaj,', '', 'Twoja prośba o dołączenie do {{var requestedName}} została odrzucona.', '{{if reason}}Powód: {{var reason}}{{/if}}', '', 'Twoje konto pozostaje aktywne.'],
    },
  },
);

export const JOIN_REQUEST_EXPIRED_DEFAULT = notice(
  'join-expired',
  {
    'en-US': 'Your request to join {{var requestedName}} has expired',
    'pl-PL': 'Twoja prośba o dołączenie do {{var requestedName}} wygasła',
  },
  {
    'en-US': {
      heading: 'Your request has expired',
      text: ['Hi,', '', 'Nobody decided your request to join {{var requestedName}} in time, so it has expired.'],
    },
    'pl-PL': {
      heading: 'Twoja prośba wygasła',
      text: ['Witaj,', '', 'Nikt nie rozpatrzył na czas Twojej prośby o dołączenie do {{var requestedName}}, więc wygasła.'],
    },
  },
);
