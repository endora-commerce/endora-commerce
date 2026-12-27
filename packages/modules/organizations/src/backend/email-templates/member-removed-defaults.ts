import { simpleEmailBodyTree } from '@endora-commerce/email-components/defaults/simple-email-body';

/**
 * To a person whom an administrator of their company, or an operator, removed from it (issue
 * #3115). It names nobody and gives no reason. The person may have access to other companies, so it
 * speaks of this company, and of the account only where the account was closed.
 */
export const MEMBER_REMOVED_EMAIL_CODE = 'organization_member_removed';

const TEXT = {
  'en-US': {
    subject: 'Your access to {{var organizationName}} has ended',
    heading: 'Your access has ended',
    body: [
      'Hi,',
      '',
      'You no longer have access to the company account of {{var organizationName}} in our shop.',
      '{{if accountClosed}}Your customer account was closed with it, so you can no longer sign in with this e-mail address.{{/if}}',
      '',
      '{{if newsletterEmail}}Your newsletter subscription for {{var newsletterEmail}} goes on. <a href="{{var unsubscribeUrl}}">Unsubscribe from the newsletter</a> if you do not want it any more.{{/if}}',
    ],
  },
  'pl-PL': {
    subject: 'Twój dostęp do {{var organizationName}} został zakończony',
    heading: 'Twój dostęp został zakończony',
    body: [
      'Witaj,',
      '',
      'Nie masz już dostępu do konta firmy {{var organizationName}} w naszym sklepie.',
      '{{if accountClosed}}Zamknęliśmy też Twoje konto klienta, więc nie zalogujesz się już tym adresem e-mail.{{/if}}',
      '',
      '{{if newsletterEmail}}Zapis na newsletter dla adresu {{var newsletterEmail}} obowiązuje dalej. Jeśli już go nie chcesz, <a href="{{var unsubscribeUrl}}">wypisz się z newslettera</a>.{{/if}}',
    ],
  },
} as const;

const treeOf = (language: keyof typeof TEXT) =>
  simpleEmailBodyTree({ idPrefix: 'member-removed', heading: TEXT[language].heading, text: TEXT[language].body.join('\n') });

export const MEMBER_REMOVED_DEFAULT = {
  defaultSubject: { 'en-US': TEXT['en-US'].subject, 'pl-PL': TEXT['pl-PL'].subject } as Record<string, string>,
  defaultContent: {
    schema_version: 1,
    languages: { 'en-US': treeOf('en-US'), 'pl-PL': treeOf('pl-PL') },
  } as Record<string, unknown>,
  languages: ['en-US', 'pl-PL'],
};
