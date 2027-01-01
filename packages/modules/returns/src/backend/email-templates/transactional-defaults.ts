// Default subject + content for the returns transactional emails (feature 047).

import { simpleEmailBodyTree } from '@endora-commerce/email-components/defaults/simple-email-body';
import type { PuckDataTree } from '@endora-commerce/email-components/schema/envelope';

const LANGS = ['en-US', 'pl-PL'];

/** The wording for a return and for a complaint: the sender fills one of the two variables (#3347). */
function byKind(forReturn: string, forComplaint: string): string {
  return `{{if isReturn}}${forReturn}{{/if}}{{if isComplaint}}${forComplaint}{{/if}}`;
}

export const RETURN_AUTHORIZED_DEFAULT = {
  defaultSubject: {
    'en-US': byKind('Your return {{var rmaNumber}} was approved', 'Your complaint {{var rmaNumber}} was approved'),
    'pl-PL': byKind(
      'Twój zwrot {{var rmaNumber}} został zaakceptowany',
      'Twoja reklamacja {{var rmaNumber}} została zaakceptowana',
    ),
  } as Record<string, string>,
  defaultContent: {
    schema_version: 1,
    languages: {
      'en-US': simpleEmailBodyTree({
        idPrefix: 'return-ok',
        heading: byKind('Return approved', 'Complaint approved'),
        text: [
          `${byKind('Your return request', 'Your complaint')} has been approved. Your RMA number is {{var rmaNumber}}.`,
          '{{if goodsExpected}}Please write this RMA number on the package or the return label before sending the goods back.{{/if}}{{if goodsNotExpected}}You have nothing to send back unless the goods have reached you or still do. In that case, write this RMA number on the package.{{/if}}',
          '{{if returnAddress}}Send the goods back to: {{var returnAddress}}.{{/if}}',
          '{{if costByShop}}The shop pays for sending the goods back.{{/if}}{{if costByCustomer}}You pay for sending the goods back.{{/if}}',
          'You can track the case from your account under Returns.',
        ].join('\n'),
      }),
      'pl-PL': simpleEmailBodyTree({
        idPrefix: 'return-ok',
        heading: byKind('Zwrot zaakceptowany', 'Reklamacja zaakceptowana'),
        text: [
          `${byKind('Twój wniosek o zwrot został zaakceptowany', 'Twoja reklamacja została zaakceptowana')}. Numer RMA to {{var rmaNumber}}.`,
          '{{if goodsExpected}}Umieść ten numer RMA na paczce lub etykiecie zwrotnej przed odesłaniem towaru.{{/if}}{{if goodsNotExpected}}Nie musisz nic odsyłać, chyba że towar już do Ciebie dotarł lub jeszcze dotrze. Wtedy umieść ten numer RMA na paczce.{{/if}}',
          '{{if returnAddress}}Odeślij towar na adres: {{var returnAddress}}.{{/if}}',
          '{{if costByShop}}Koszt odesłania towaru pokrywa sklep.{{/if}}{{if costByCustomer}}Koszt odesłania towaru pokrywasz Ty.{{/if}}',
          'Status sprawy możesz śledzić w swoim koncie w sekcji Zwroty.',
        ].join('\n'),
      }),
    },
  } as Record<string, unknown>,
  languages: LANGS,
};

export const RETURN_REJECTED_DEFAULT = {
  defaultSubject: {
    'en-US': byKind('Your return request was declined', 'Your complaint was declined'),
    'pl-PL': byKind('Twój wniosek o zwrot został odrzucony', 'Twoja reklamacja została odrzucona'),
  } as Record<string, string>,
  defaultContent: {
    schema_version: 1,
    languages: {
      'en-US': simpleEmailBodyTree({
        idPrefix: 'return-no',
        heading: byKind('Return declined', 'Complaint declined'),
        text: [
          `We have reviewed your ${byKind('return request', 'complaint')} and are unable to accept it.`,
          '{{if reason}}Reason: {{var reason}}{{/if}}',
          'If you have questions, you can reply on the case from your account under Returns.',
        ].join('\n'),
      }),
      'pl-PL': simpleEmailBodyTree({
        idPrefix: 'return-no',
        heading: byKind('Zwrot odrzucony', 'Reklamacja odrzucona'),
        text: [
          byKind(
            'Rozpatrzyliśmy Twój wniosek o zwrot i nie możemy go zaakceptować.',
            'Rozpatrzyliśmy Twoją reklamację i nie możemy jej zaakceptować.',
          ),
          '{{if reason}}Powód: {{var reason}}{{/if}}',
          'W razie pytań możesz odpowiedzieć w sprawie ze swojego konta w sekcji Zwroty.',
        ].join('\n'),
      }),
    },
  } as Record<string, unknown>,
  languages: LANGS,
};

// ---------------------------------------------------------------------------
// `specs/180-off-platform-complaints/` phase A — the four notification e-mails
// (contracts/settings-emails-events.md §2, research R-5). Every subject names
// `{{var caseReference}}` (FR-A44); none promises a processing time.
// ---------------------------------------------------------------------------

export const RETURN_NEW_CASE_DEFAULT = {
  defaultSubject: {
    'en-US': 'New {{var kindLabel}} {{var caseReference}}',
    'pl-PL': 'Nowe zgłoszenie: {{var kindLabel}} {{var caseReference}}',
  } as Record<string, string>,
  defaultContent: {
    schema_version: 1,
    languages: {
      'en-US': simpleEmailBodyTree({
        idPrefix: 'return-new-case',
        heading: 'New {{var kindLabel}} {{var caseReference}}',
        text: [
          'A customer filed a case on {{var submittedAt}}.',
          'Customer: {{var customerName}}',
          'Organization: {{var organizationName}}',
          'Products: {{var productList}}',
          '{{if offPlatform}}The goods were not bought on this platform.{{/if}}',
        ].join('\n'),
        ctaLabel: 'Open the case',
        ctaHref: '{{var adminCaseUrl}}',
      }),
      'pl-PL': simpleEmailBodyTree({
        idPrefix: 'return-new-case',
        heading: 'Nowe zgłoszenie: {{var kindLabel}} {{var caseReference}}',
        text: [
          'Klient złożył zgłoszenie {{var submittedAt}}.',
          'Klient: {{var customerName}}',
          'Organizacja: {{var organizationName}}',
          'Produkty: {{var productList}}',
          '{{if offPlatform}}Towar nie został kupiony na tej platformie.{{/if}}',
        ].join('\n'),
        ctaLabel: 'Otwórz zgłoszenie',
        ctaHref: '{{var adminCaseUrl}}',
      }),
    },
  } as Record<string, unknown>,
  languages: LANGS,
};

export const RETURN_SUBMITTED_DEFAULT = {
  defaultSubject: {
    'en-US': 'We received your {{var kindLabel}} {{var caseReference}}',
    'pl-PL': 'Otrzymaliśmy Twoje zgłoszenie: {{var kindLabel}} {{var caseReference}}',
  } as Record<string, string>,
  defaultContent: {
    schema_version: 1,
    languages: {
      'en-US': simpleEmailBodyTree({
        idPrefix: 'return-submitted',
        heading: 'We received your {{var kindLabel}}',
        text: [
          'Thank you. We received your {{var kindLabel}} {{var caseReference}} on {{var submittedAt}}.',
          'Products: {{var productList}}',
          'We will let you know as soon as we have reviewed it.',
          '{{if caseUrl}}You can follow the case in your account.{{/if}}',
        ].join('\n'),
        ctaLabel: 'View the case',
        ctaHref: '{{var caseUrl}}',
      }),
      'pl-PL': simpleEmailBodyTree({
        idPrefix: 'return-submitted',
        heading: 'Otrzymaliśmy Twoje zgłoszenie',
        text: [
          'Dziękujemy. Otrzymaliśmy Twoje zgłoszenie ({{var kindLabel}}) {{var caseReference}} z dnia {{var submittedAt}}.',
          'Produkty: {{var productList}}',
          'Poinformujemy Cię, gdy je rozpatrzymy.',
          '{{if caseUrl}}Status zgłoszenia możesz śledzić w swoim koncie.{{/if}}',
        ].join('\n'),
        ctaLabel: 'Zobacz zgłoszenie',
        ctaHref: '{{var caseUrl}}',
      }),
    },
  } as Record<string, unknown>,
  languages: LANGS,
};

/**
 * The acknowledgement of a consumer's withdrawal (issue #905): the statement's content with the
 * date and time it was received, on a durable medium (Directive 2011/83 art. 11a(4)). It takes the
 * place of `return_submitted` for a withdrawal and cannot be switched off. The wording is plain
 * text the operator may edit; every variable named here is part of what the law asks for, apart
 * from the case's reference and link.
 */
/**
 * The wording of the acknowledgement in each language it comes in: the e-mail's default, and the
 * plain text the operator is offered when the e-mail cannot go out (issue
 * #905). It states when the statement was received and nothing about when it is sent, so it
 * reads right also when it goes out days later.
 */
export const RETURN_WITHDRAWAL_ACKNOWLEDGEMENT_WORDING: Readonly<
  Record<'en-US' | 'pl-PL', { subject: string; heading: string; lines: readonly string[]; ctaLabel: string }>
> = {
  'en-US': {
    subject: 'We received your withdrawal from the contract (order {{var orderNumber}})',
    heading: 'We received your withdrawal from the contract',
    lines: [
      'We received your statement of withdrawal on {{var submittedAt}}. Keep this e-mail as your confirmation.',
      'Name: {{var consumerName}}',
      'Order: {{var orderNumber}}',
      '{{if wholeOrder}}You withdraw from the whole order{{/if}}{{if partOfOrder}}You withdraw from part of the order{{/if}}: {{var withdrawnItems}}',
      '{{if notIncludedItems}}Not included, because it cannot be returned: {{var notIncludedItems}}{{/if}}',
      'E-mail address for this confirmation: {{var confirmationEmail}}',
      'Case: {{var caseReference}}',
      '{{if refundAccountRejected}}The bank account number you gave was not valid, so we did not keep it. Your withdrawal stands. Contact us to give the right number.{{/if}}',
      'We refund your payment within 14 days of receiving the statement.{{if goodsExpected}} We may wait with the refund until the goods, or proof that you sent them back, reach us.{{/if}}',
      '{{if returnAddress}}Send the goods back to: {{var returnAddress}}.{{/if}}',
      '{{if costByShop}}The shop pays for sending the goods back.{{/if}}{{if costByCustomer}}You pay for sending the goods back.{{/if}}',
      '{{if caseUrl}}You can follow the case and write to us on its page.{{/if}}',
      '{{if shopContact}}Contact: {{var shopContact}}{{/if}}',
    ],
    ctaLabel: 'View the case',
  },
  'pl-PL': {
    subject: 'Otrzymaliśmy Twoje oświadczenie o odstąpieniu od umowy (zamówienie {{var orderNumber}})',
    heading: 'Otrzymaliśmy Twoje oświadczenie o odstąpieniu od umowy',
    lines: [
      'Twoje oświadczenie o odstąpieniu od umowy otrzymaliśmy {{var submittedAt}}. Zachowaj tę wiadomość jako potwierdzenie.',
      'Imię i nazwisko: {{var consumerName}}',
      'Zamówienie: {{var orderNumber}}',
      '{{if wholeOrder}}Odstępujesz od umowy w całości{{/if}}{{if partOfOrder}}Odstępujesz od umowy w części{{/if}}: {{var withdrawnItems}}',
      '{{if notIncludedItems}}Nie obejmuje produktów, których nie można zwrócić: {{var notIncludedItems}}{{/if}}',
      'Adres e-mail do tego potwierdzenia: {{var confirmationEmail}}',
      'Sprawa: {{var caseReference}}',
      '{{if refundAccountRejected}}Podany numer rachunku bankowego był nieprawidłowy, więc go nie zapisaliśmy. Twoje odstąpienie od umowy jest ważne. Skontaktuj się z nami, aby podać właściwy numer.{{/if}}',
      'Płatność zwrócimy w ciągu 14 dni od otrzymania oświadczenia.{{if goodsExpected}} Możemy wstrzymać się ze zwrotem do chwili otrzymania towaru lub dowodu jego odesłania.{{/if}}',
      '{{if returnAddress}}Odeślij towar na adres: {{var returnAddress}}.{{/if}}',
      '{{if costByShop}}Koszt odesłania towaru pokrywa sklep.{{/if}}{{if costByCustomer}}Koszt odesłania towaru pokrywasz Ty.{{/if}}',
      '{{if caseUrl}}Na stronie sprawy sprawdzisz jej stan i napiszesz do nas.{{/if}}',
      '{{if shopContact}}Kontakt: {{var shopContact}}{{/if}}',
    ],
    ctaLabel: 'Zobacz sprawę',
  },
};

const acknowledgementBody = (language: 'en-US' | 'pl-PL') => {
  const wording = RETURN_WITHDRAWAL_ACKNOWLEDGEMENT_WORDING[language];
  return simpleEmailBodyTree({
    idPrefix: 'return-withdrawal',
    heading: wording.heading,
    text: wording.lines.join('\n'),
    ctaLabel: wording.ctaLabel,
    ctaHref: '{{var caseUrl}}',
  });
};

export const RETURN_WITHDRAWAL_ACKNOWLEDGEMENT_DEFAULT = {
  defaultSubject: {
    'en-US': RETURN_WITHDRAWAL_ACKNOWLEDGEMENT_WORDING['en-US'].subject,
    'pl-PL': RETURN_WITHDRAWAL_ACKNOWLEDGEMENT_WORDING['pl-PL'].subject,
  } as Record<string, string>,
  defaultContent: {
    schema_version: 1,
    languages: {
      'en-US': acknowledgementBody('en-US'),
      'pl-PL': acknowledgementBody('pl-PL'),
    },
  } as Record<string, unknown>,
  languages: LANGS,
  nonDeactivatable: { reason: 'The law requires the shop to confirm a withdrawal it received.' },
};

/**
 * A withdrawal was cancelled (issue #905): the contract stands. It goes out whoever cancelled the
 * case, so no withdrawal ends without the consumer knowing.
 */
export const RETURN_WITHDRAWAL_CANCELLED_DEFAULT = {
  defaultSubject: {
    'en-US': '{{if byCustomer}}You cancelled your withdrawal{{/if}}{{if byShop}}We cancelled your withdrawal{{/if}} (order {{var orderNumber}})',
    'pl-PL': '{{if byCustomer}}Twoje odstąpienie od umowy zostało anulowane{{/if}}{{if byShop}}Anulowaliśmy Twoje odstąpienie od umowy{{/if}} (zamówienie {{var orderNumber}})',
  } as Record<string, string>,
  defaultContent: {
    schema_version: 1,
    languages: {
      'en-US': simpleEmailBodyTree({
        idPrefix: 'return-withdrawal-cancelled',
        heading: 'Your withdrawal was cancelled',
        text: [
          '{{if byCustomer}}You cancelled{{/if}}{{if byShop}}We cancelled{{/if}} the withdrawal from the contract we received from you on {{var submittedAt}}. The contract for order {{var orderNumber}} stands.',
          'Products: {{var withdrawnItems}}',
          'You can withdraw again as long as the withdrawal period runs.{{if withdrawUntil}} Counted from the day we completed the order, it ends on {{var withdrawUntil}}. If you received the goods later, you have longer: contact us.{{/if}}',
          '{{if byCustomer}}If you did not mean to cancel it, withdraw again or contact us.{{/if}}{{if byShop}}You did not ask for this? Withdraw again or contact us.{{/if}}',
          '{{if shopContact}}Contact: {{var shopContact}}{{/if}}',
        ].join('\n'),
        ctaLabel: 'View the order',
        ctaHref: '{{var orderUrl}}',
      }),
      'pl-PL': simpleEmailBodyTree({
        idPrefix: 'return-withdrawal-cancelled',
        heading: 'Twoje odstąpienie od umowy zostało anulowane',
        text: [
          '{{if byCustomer}}Na Twoją prośbę anulowaliśmy{{/if}}{{if byShop}}Anulowaliśmy{{/if}} odstąpienie od umowy, które otrzymaliśmy od Ciebie {{var submittedAt}}. Umowa dotycząca zamówienia {{var orderNumber}} obowiązuje.',
          'Produkty: {{var withdrawnItems}}',
          'Możesz odstąpić od umowy ponownie, dopóki trwa termin na odstąpienie.{{if withdrawUntil}} Liczony od dnia, w którym zrealizowaliśmy zamówienie, kończy się {{var withdrawUntil}}. Jeśli towar dotarł do Ciebie później, masz więcej czasu: skontaktuj się z nami.{{/if}}',
          '{{if byCustomer}}Jeśli anulowanie nie było Twoim zamiarem, odstąp od umowy ponownie lub skontaktuj się z nami.{{/if}}{{if byShop}}To nie była Twoja prośba? Odstąp od umowy ponownie lub skontaktuj się z nami.{{/if}}',
          '{{if shopContact}}Kontakt: {{var shopContact}}{{/if}}',
        ].join('\n'),
        ctaLabel: 'Zobacz zamówienie',
        ctaHref: '{{var orderUrl}}',
      }),
    },
  } as Record<string, unknown>,
  languages: LANGS,
  nonDeactivatable: { reason: 'The consumer must have a record that the contract stands again.' },
};

export const RETURN_COMMENT_ADDED_DEFAULT = {
  defaultSubject: {
    'en-US': 'A message about your case {{var caseReference}}',
    'pl-PL': 'Wiadomość w sprawie zgłoszenia {{var caseReference}}',
  } as Record<string, string>,
  defaultContent: {
    schema_version: 1,
    languages: {
      'en-US': simpleEmailBodyTree({
        idPrefix: 'return-comment',
        heading: 'A message about your case {{var caseReference}}',
        text: [
          '{{var commentBody}}',
          '{{if caseUrl}}You can reply on the case in your account.{{/if}}',
        ].join('\n'),
        ctaLabel: 'Open the case',
        ctaHref: '{{var caseUrl}}',
      }),
      'pl-PL': simpleEmailBodyTree({
        idPrefix: 'return-comment',
        heading: 'Wiadomość w sprawie zgłoszenia {{var caseReference}}',
        text: [
          '{{var commentBody}}',
          '{{if caseUrl}}Możesz odpowiedzieć w zgłoszeniu w swoim koncie.{{/if}}',
        ].join('\n'),
        ctaLabel: 'Otwórz zgłoszenie',
        ctaHref: '{{var caseUrl}}',
      }),
    },
  } as Record<string, unknown>,
  languages: LANGS,
};

export const RETURN_STATUS_ENTERED_DEFAULT = {
  defaultSubject: {
    'en-US': 'Your case {{var caseReference}}: {{var statusName}}',
    'pl-PL': 'Twoje zgłoszenie {{var caseReference}}: {{var statusName}}',
  } as Record<string, string>,
  defaultContent: {
    schema_version: 1,
    languages: {
      'en-US': simpleEmailBodyTree({
        idPrefix: 'return-status',
        heading: 'Your case {{var caseReference}} has a new status',
        text: [
          'The status of your case {{var caseReference}} is now: {{var statusName}}.',
          '{{if caseUrl}}See the details in your account.{{/if}}',
        ].join('\n'),
        ctaLabel: 'View the case',
        ctaHref: '{{var caseUrl}}',
      }),
      'pl-PL': simpleEmailBodyTree({
        idPrefix: 'return-status',
        heading: 'Zmiana statusu zgłoszenia {{var caseReference}}',
        text: [
          'Twoje zgłoszenie {{var caseReference}} ma teraz status: {{var statusName}}.',
          '{{if caseUrl}}Szczegóły znajdziesz w swoim koncie.{{/if}}',
        ].join('\n'),
        ctaLabel: 'Zobacz zgłoszenie',
        ctaHref: '{{var caseUrl}}',
      }),
    },
  } as Record<string, unknown>,
  languages: LANGS,
};

// ---------------------------------------------------------------------------
// `specs/181-guest-complaints/` — complaints from guests without an account
// (contracts/settings-emails-events.md §2, research R-7). Sent in the sales
// channel's language; no default promises a processing time.
// ---------------------------------------------------------------------------

type Block = { type: string; props: Record<string, unknown> };

/**
 * The guest's verification e-mail: the simple layout with a button that opens the form, then
 * the account sentence with its own sign-in button. `accountSignInUrl` is empty for an address
 * without an account, and a button whose address is an empty variable is left out.
 */
function guestVerificationTree(copy: {
  idPrefix: string;
  heading: string;
  text: string;
  ctaLabel: string;
  account: string;
  signInLabel: string;
}): PuckDataTree {
  const { idPrefix, account, signInLabel, ...rest } = copy;
  const tree = simpleEmailBodyTree({ idPrefix, ...rest, ctaHref: '{{var verifyUrl}}' });
  const content = [...(tree.content ?? [])] as Block[];
  const at = content.findIndex((block) => block.type === 'transactional_emails.EmailButton');
  const button = content[at]!;
  content.splice(
    at + 1,
    0,
    {
      type: 'transactional_emails.EmailText',
      props: { id: `${idPrefix}-account`, text: `{{if hasAccount}}${account}{{/if}}`, align: 'left' },
    },
    { ...button, props: { ...button.props, id: `${idPrefix}-sign-in`, label: signInLabel, href: '{{var accountSignInUrl}}' } },
  );
  return { ...tree, content };
}

/** The button to the guest's private page of the case; the plain text part gives its bare address (#3361). */
const TRACKING_LINK = {
  en: { ctaLabel: 'Open your complaint', ctaHref: '{{var trackingUrl}}' },
  pl: { ctaLabel: 'Otwórz swoją reklamację', ctaHref: '{{var trackingUrl}}' },
};

/**
 * The one-time link that starts a guest's complaint (FR-020, FR-025). It cannot be
 * switched off: it is the only way a guest can start one. The account sentence is
 * filled by the worker only for an address that belongs to an account.
 */
export const RETURN_GUEST_VERIFICATION_DEFAULT = {
  defaultSubject: {
    'en-US': 'Confirm your e-mail address to file a complaint',
    'pl-PL': 'Potwierdź adres e-mail, aby złożyć reklamację',
  } as Record<string, string>,
  defaultContent: {
    schema_version: 1,
    languages: {
      'en-US': guestVerificationTree({
        idPrefix: 'return-guest-verify',
        heading: 'Confirm your e-mail address',
        text: [
          'To file a complaint about goods you bought elsewhere, open the form with the link below and choose Continue.',
          'The link works once and for {{var linkValidMinutes}} minutes.',
          'If you did not ask for this, you can ignore this e-mail.',
        ].join('\n'),
        ctaLabel: 'Open the complaint form',
        account: 'This address belongs to a customer account. If you sign in first, the complaint will appear in your account.',
        signInLabel: 'Sign in',
      }),
      'pl-PL': guestVerificationTree({
        idPrefix: 'return-guest-verify',
        heading: 'Potwierdź adres e-mail',
        text: [
          'Aby złożyć reklamację towaru kupionego gdzie indziej, otwórz formularz linkiem poniżej i wybierz Przejdź dalej.',
          'Link działa jeden raz i przez {{var linkValidMinutes}} minut.',
          'Jeśli to nie Ty, zignoruj tę wiadomość.',
        ].join('\n'),
        ctaLabel: 'Otwórz formularz reklamacji',
        account: 'Ten adres należy do konta klienta. Jeśli najpierw się zalogujesz, reklamacja pojawi się w Twoim koncie.',
        signInLabel: 'Zaloguj się',
      }),
    },
  } as Record<string, unknown>,
  languages: LANGS,
  nonDeactivatable: { reason: 'The only way a guest can start a complaint.' },
};

// The guest twins of the account e-mails (research R-7). Each carries the private
// tracking link where the account e-mail sends the customer to their account; none
// promises a processing time.

/**
 * The guest's confirmation (FR-036, FR-045). It cannot be switched off: the link it
 * carries is the guest's only lasting way back to the case.
 */
export const RETURN_GUEST_SUBMITTED_DEFAULT = {
  defaultSubject: {
    'en-US': 'We received your complaint {{var caseReference}}',
    'pl-PL': 'Otrzymaliśmy Twoją reklamację {{var caseReference}}',
  } as Record<string, string>,
  defaultContent: {
    schema_version: 1,
    languages: {
      'en-US': simpleEmailBodyTree({
        idPrefix: 'return-guest-submitted',
        heading: 'We received your complaint',
        text: [
          'Thank you. We received your complaint {{var caseReference}} on {{var submittedAt}}.',
          'Products: {{var productList}}',
          'We will let you know as soon as we have reviewed it.',
          'Follow the case and reply to us with the private link below. Keep it: anyone who has it can see the case.',
        ].join('\n'),
        ...TRACKING_LINK.en,
      }),
      'pl-PL': simpleEmailBodyTree({
        idPrefix: 'return-guest-submitted',
        heading: 'Otrzymaliśmy Twoją reklamację',
        text: [
          'Dziękujemy. Otrzymaliśmy Twoją reklamację {{var caseReference}} z dnia {{var submittedAt}}.',
          'Produkty: {{var productList}}',
          'Poinformujemy Cię, gdy ją rozpatrzymy.',
          'Status reklamacji sprawdzisz i odpowiesz nam przez prywatny link poniżej. Zachowaj go: każdy, kto go ma, widzi zgłoszenie.',
        ].join('\n'),
        ...TRACKING_LINK.pl,
      }),
    },
  } as Record<string, unknown>,
  languages: LANGS,
  nonDeactivatable: { reason: "The guest's only lasting way back to the case." },
};

export const RETURN_GUEST_COMMENT_ADDED_DEFAULT = {
  defaultSubject: {
    'en-US': 'A message about your complaint {{var caseReference}}',
    'pl-PL': 'Wiadomość w sprawie reklamacji {{var caseReference}}',
  } as Record<string, string>,
  defaultContent: {
    schema_version: 1,
    languages: {
      'en-US': simpleEmailBodyTree({
        idPrefix: 'return-guest-comment',
        heading: 'A message about your complaint {{var caseReference}}',
        text: ['{{var commentBody}}', 'You can reply on the page of your complaint.'].join('\n'),
        ...TRACKING_LINK.en,
      }),
      'pl-PL': simpleEmailBodyTree({
        idPrefix: 'return-guest-comment',
        heading: 'Wiadomość w sprawie reklamacji {{var caseReference}}',
        text: ['{{var commentBody}}', 'Możesz odpowiedzieć na stronie swojej reklamacji.'].join('\n'),
        ...TRACKING_LINK.pl,
      }),
    },
  } as Record<string, unknown>,
  languages: LANGS,
};

export const RETURN_GUEST_STATUS_ENTERED_DEFAULT = {
  defaultSubject: {
    'en-US': 'Your complaint {{var caseReference}}: {{var statusName}}',
    'pl-PL': 'Twoja reklamacja {{var caseReference}}: {{var statusName}}',
  } as Record<string, string>,
  defaultContent: {
    schema_version: 1,
    languages: {
      'en-US': simpleEmailBodyTree({
        idPrefix: 'return-guest-status',
        heading: 'Your complaint {{var caseReference}} has a new status',
        text: [
          'The status of your complaint {{var caseReference}} is now: {{var statusName}}.',
          'See the details on the page of your complaint.',
        ].join('\n'),
        ...TRACKING_LINK.en,
      }),
      'pl-PL': simpleEmailBodyTree({
        idPrefix: 'return-guest-status',
        heading: 'Zmiana statusu reklamacji {{var caseReference}}',
        text: [
          'Twoja reklamacja {{var caseReference}} ma teraz status: {{var statusName}}.',
          'Szczegóły zobaczysz na stronie swojej reklamacji.',
        ].join('\n'),
        ...TRACKING_LINK.pl,
      }),
    },
  } as Record<string, unknown>,
  languages: LANGS,
};

export const RETURN_GUEST_AUTHORIZED_DEFAULT = {
  defaultSubject: {
    'en-US': 'Your complaint {{var rmaNumber}} was approved',
    'pl-PL': 'Twoja reklamacja {{var rmaNumber}} została zaakceptowana',
  } as Record<string, string>,
  defaultContent: {
    schema_version: 1,
    languages: {
      'en-US': simpleEmailBodyTree({
        idPrefix: 'return-guest-ok',
        heading: 'Complaint approved',
        text: [
          'Your complaint has been approved. Your RMA number is {{var rmaNumber}}.',
          'Please write this RMA number on the package before sending the goods back.',
          '{{if returnAddress}}Send the goods back to: {{var returnAddress}}.{{/if}}',
          'Follow the case on the page of your complaint.',
        ].join('\n'),
        ...TRACKING_LINK.en,
      }),
      'pl-PL': simpleEmailBodyTree({
        idPrefix: 'return-guest-ok',
        heading: 'Reklamacja zaakceptowana',
        text: [
          'Twoja reklamacja została zaakceptowana. Numer RMA to {{var rmaNumber}}.',
          'Umieść ten numer RMA na paczce przed odesłaniem towaru.',
          '{{if returnAddress}}Odeślij towar na adres: {{var returnAddress}}.{{/if}}',
          'Status sprawdzisz na stronie swojej reklamacji.',
        ].join('\n'),
        ...TRACKING_LINK.pl,
      }),
    },
  } as Record<string, unknown>,
  languages: LANGS,
};

export const RETURN_GUEST_REJECTED_DEFAULT = {
  defaultSubject: {
    'en-US': 'Your complaint {{var caseReference}} was declined',
    'pl-PL': 'Twoja reklamacja {{var caseReference}} została odrzucona',
  } as Record<string, string>,
  defaultContent: {
    schema_version: 1,
    languages: {
      'en-US': simpleEmailBodyTree({
        idPrefix: 'return-guest-no',
        heading: 'Complaint declined',
        text: [
          'We have reviewed your complaint {{var caseReference}} and are unable to accept it.',
          '{{if rejectionReason}}Reason: {{var rejectionReason}}{{/if}}',
          'If you have questions, you can reply on the page of your complaint.',
        ].join('\n'),
        ...TRACKING_LINK.en,
      }),
      'pl-PL': simpleEmailBodyTree({
        idPrefix: 'return-guest-no',
        heading: 'Reklamacja odrzucona',
        text: [
          'Rozpatrzyliśmy Twoją reklamację {{var caseReference}} i nie możemy jej uznać.',
          '{{if rejectionReason}}Powód: {{var rejectionReason}}{{/if}}',
          'W razie pytań możesz odpowiedzieć na stronie swojej reklamacji.',
        ].join('\n'),
        ...TRACKING_LINK.pl,
      }),
    },
  } as Record<string, unknown>,
  languages: LANGS,
};

/** A replaced link (FR-046): the earlier one no longer works. */
export const RETURN_GUEST_LINK_REISSUED_DEFAULT = {
  defaultSubject: {
    'en-US': 'A new link to your complaint {{var caseReference}}',
    'pl-PL': 'Nowy link do Twojej reklamacji {{var caseReference}}',
  } as Record<string, string>,
  defaultContent: {
    schema_version: 1,
    languages: {
      'en-US': simpleEmailBodyTree({
        idPrefix: 'return-guest-link',
        heading: 'A new link to your complaint',
        text: [
          'Here is a new private link to your complaint {{var caseReference}}. The earlier link no longer works.',
        ].join('\n'),
        ...TRACKING_LINK.en,
      }),
      'pl-PL': simpleEmailBodyTree({
        idPrefix: 'return-guest-link',
        heading: 'Nowy link do Twojej reklamacji',
        text: [
          'Oto nowy prywatny link do Twojej reklamacji {{var caseReference}}. Poprzedni link już nie działa.',
        ].join('\n'),
        ...TRACKING_LINK.pl,
      }),
    },
  } as Record<string, unknown>,
  languages: LANGS,
};

/**
 * Issue #3284 — the end of the case: how it was settled, one paragraph of the
 * sentences that apply. What is left of a refund is *to be* paid out:
 * the e-mail never says that a transfer was made.
 */
const SETTLED_WITHOUT_MONEY = {
  en: [
    '{{if isReplacement}}We settled it by replacing the goods. {{/if}}',
    '{{if isRepair}}We settled it by repairing the goods. {{/if}}',
    '{{if isSettledOutside}}It was settled outside the shop. {{/if}}',
  ],
  pl: [
    '{{if isReplacement}}Rozstrzygnięcie: wymiana towaru. {{/if}}',
    '{{if isRepair}}Rozstrzygnięcie: naprawa towaru. {{/if}}',
    '{{if isSettledOutside}}Sprawę zakończono poza sklepem. {{/if}}',
  ],
};

export const RETURN_SETTLED_DEFAULT = {
  defaultSubject: {
    'en-US': 'Your case {{var caseReference}} has been settled',
    'pl-PL': 'Zakończyliśmy Twoje zgłoszenie {{var caseReference}}',
  } as Record<string, string>,
  defaultContent: {
    schema_version: 1,
    languages: {
      'en-US': simpleEmailBodyTree({
        idPrefix: 'return-settled',
        heading: 'Your case {{var caseReference}} has been settled',
        text: [
          [
            '{{if refundAmount}}Your refund: {{var refundAmount}}. {{/if}}',
            '{{if creditAmount}}Your credit for future orders: {{var creditAmount}}. {{/if}}',
            '{{if amountDueLowered}}What you have to pay for the order is lower by {{var amountDueLowered}}. Nothing is paid out, because we have no payment for the order. {{/if}}',
            '{{if debtLowered}}What you owe for the order on your credit limit is lower by {{var debtLowered}}. {{/if}}',
            '{{if payoutAmount}}To be paid out to you: {{var payoutAmount}}. {{/if}}',
            '{{if remainingCredit}}Your credit for future orders: {{var remainingCredit}}. {{/if}}',
            '{{if outstandingCredit}}The shop will settle {{var outstandingCredit}} with you. {{/if}}',
            ...SETTLED_WITHOUT_MONEY.en,
            '{{if withheldAmount}}We withheld {{var withheldAmount}}. The case page says why. {{/if}}',
          ].join(''),
          '{{if caseUrl}}See the details in your account: {{var caseUrl}}{{/if}}',
        ].join('\n'),
      }),
      'pl-PL': simpleEmailBodyTree({
        idPrefix: 'return-settled',
        heading: 'Zakończyliśmy zgłoszenie {{var caseReference}}',
        text: [
          [
            '{{if refundAmount}}Zwrot pieniędzy: {{var refundAmount}}. {{/if}}',
            '{{if creditAmount}}Kredyt na przyszłe zamówienia: {{var creditAmount}}. {{/if}}',
            '{{if amountDueLowered}}Kwota do zapłaty za zamówienie jest niższa o {{var amountDueLowered}}. Nic nie wypłacamy, bo nie mamy wpłaty za to zamówienie. {{/if}}',
            '{{if debtLowered}}Kwota do zapłaty za zamówienie na limicie kredytowym jest niższa o {{var debtLowered}}. {{/if}}',
            '{{if payoutAmount}}Do wypłaty: {{var payoutAmount}}. {{/if}}',
            '{{if remainingCredit}}Kredyt na przyszłe zamówienia: {{var remainingCredit}}. {{/if}}',
            '{{if outstandingCredit}}{{var outstandingCredit}} rozliczy z Tobą sklep. {{/if}}',
            ...SETTLED_WITHOUT_MONEY.pl,
            '{{if withheldAmount}}Potrąciliśmy {{var withheldAmount}}. Powód znajdziesz na stronie zgłoszenia. {{/if}}',
          ].join(''),
          '{{if caseUrl}}Szczegóły znajdziesz w swoim koncie: {{var caseUrl}}{{/if}}',
        ].join('\n'),
      }),
    },
  } as Record<string, unknown>,
  languages: LANGS,
};

export const RETURN_GUEST_SETTLED_DEFAULT = {
  defaultSubject: {
    'en-US': 'Your complaint {{var caseReference}} has been settled',
    'pl-PL': 'Zakończyliśmy Twoją reklamację {{var caseReference}}',
  } as Record<string, string>,
  defaultContent: {
    schema_version: 1,
    languages: {
      'en-US': simpleEmailBodyTree({
        idPrefix: 'return-guest-settled',
        heading: 'Your complaint {{var caseReference}} has been settled',
        text: [SETTLED_WITHOUT_MONEY.en.join(''), 'See the details with your private link: {{var trackingUrl}}'].join('\n'),
      }),
      'pl-PL': simpleEmailBodyTree({
        idPrefix: 'return-guest-settled',
        heading: 'Zakończyliśmy reklamację {{var caseReference}}',
        text: [SETTLED_WITHOUT_MONEY.pl.join(''), 'Szczegóły zobaczysz przez swój prywatny link: {{var trackingUrl}}'].join('\n'),
      }),
    },
  } as Record<string, unknown>,
  languages: LANGS,
};
