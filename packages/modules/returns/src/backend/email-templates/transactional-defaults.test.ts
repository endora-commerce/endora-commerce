import { describe, expect, it } from 'vitest';
import { renderEmailHtml } from '@endora-commerce/email-components/render/render-email-html';
import { renderEmailText } from '@endora-commerce/email-components/render/render-email-text';
import type { PuckDataTree } from '@endora-commerce/email-components/schema/envelope';
import { renderDirectives } from '@endora-commerce/email-components/directives/directive-engine';
import { buildReturnAuthorizedEmail } from './return-authorized.js';
import { buildReturnRejectedEmail } from './return-rejected.js';
import {
  RETURN_AUTHORIZED_DEFAULT,
  RETURN_COMMENT_ADDED_DEFAULT,
  RETURN_GUEST_AUTHORIZED_DEFAULT,
  RETURN_GUEST_COMMENT_ADDED_DEFAULT,
  RETURN_GUEST_LINK_REISSUED_DEFAULT,
  RETURN_GUEST_REJECTED_DEFAULT,
  RETURN_GUEST_STATUS_ENTERED_DEFAULT,
  RETURN_GUEST_SUBMITTED_DEFAULT,
  RETURN_GUEST_VERIFICATION_DEFAULT,
  RETURN_NEW_CASE_DEFAULT,
  RETURN_REJECTED_DEFAULT,
  RETURN_STATUS_ENTERED_DEFAULT,
  RETURN_SUBMITTED_DEFAULT,
  RETURN_WITHDRAWAL_ACKNOWLEDGEMENT_DEFAULT,
} from './transactional-defaults.js';

/**
 * `specs/180-off-platform-complaints/` T017 (FR-A05, FR-A11, FR-A20, FR-A31, FR-A44;
 * contracts/settings-emails-events.md §2): the four new defaults, English and Polish,
 * naming only their declared variables.
 */
const DECLARED: Record<string, { defaults: typeof RETURN_NEW_CASE_DEFAULT; variables: string[] }> = {
  return_new_case: {
    defaults: RETURN_NEW_CASE_DEFAULT,
    variables: ['caseReference', 'kindLabel', 'customerName', 'organizationName', 'productList', 'offPlatform', 'submittedAt', 'adminCaseUrl'],
  },
  return_submitted: {
    defaults: RETURN_SUBMITTED_DEFAULT,
    variables: ['caseReference', 'kindLabel', 'productList', 'submittedAt', 'caseUrl'],
  },
  return_comment_added: { defaults: RETURN_COMMENT_ADDED_DEFAULT, variables: ['caseReference', 'commentBody', 'caseUrl'] },
  return_status_entered: { defaults: RETURN_STATUS_ENTERED_DEFAULT, variables: ['caseReference', 'statusName', 'caseUrl'] },
};

const LANGUAGES = ['en-US', 'pl-PL'];
const LINK = 'https://shop.test/returns/track/token-1';

/** Both parts of a default body as they are sent, the shared header and footer left out. */
function renderBody(defaults: { defaultContent: Record<string, unknown> }, language: string, context: Record<string, string>) {
  const tree = (defaults.defaultContent as { languages: Record<string, PuckDataTree> }).languages[language]!;
  return { html: renderDirectives(renderEmailHtml(tree), context), text: renderDirectives(renderEmailText(tree), context) };
}

/** Every `{{var x}}` and `{{if x}}` a text names. */
function namedVariables(text: string): Set<string> {
  return new Set([...text.matchAll(/\{\{(?:var|if)\s+([a-zA-Z0-9_]+)\s*\}\}/g)].map((m) => m[1]!));
}

describe.each(Object.entries(DECLARED))('%s', (_code, { defaults, variables }) => {
  it('ships a subject and a body in en-US and pl-PL', () => {
    expect(Object.keys(defaults.defaultSubject).sort()).toEqual(LANGUAGES);
    const languages = (defaults.defaultContent as { languages: Record<string, unknown> }).languages;
    expect(Object.keys(languages).sort()).toEqual(LANGUAGES);
    expect(defaults.languages).toEqual(LANGUAGES);
  });

  it('names the case reference in every subject', () => {
    for (const language of LANGUAGES) {
      expect(defaults.defaultSubject[language]).toContain('{{var caseReference}}');
    }
  });

  it('names its declared variables and no other', () => {
    const text = JSON.stringify(defaults);
    for (const name of namedVariables(text)) expect(variables).toContain(name);
  });

  it('promises no processing time', () => {
    const text = JSON.stringify(defaults);
    expect(text).not.toMatch(/\b(within|in)\s+\d+\s*(business\s+)?(days?|hours?|working)/i);
    expect(text).not.toMatch(/w ciągu\s+\d+|w terminie\s+\d+|\d+\s+dni/i);
  });
});

/**
 * `specs/181-guest-complaints/` T021 (FR-025; contracts/settings-emails-events.md §2):
 * the guest's verification link — English and Polish, its declared variables only, the
 * account sentence only inside `{{if hasAccount}}`, and never switched off.
 */
describe('return_guest_verification', () => {
  const defaults = RETURN_GUEST_VERIFICATION_DEFAULT;
  const variables = ['verifyUrl', 'linkValidMinutes', 'hasAccount', 'accountSignInUrl'];

  it('ships a subject and a body in en-US and pl-PL', () => {
    expect(Object.keys(defaults.defaultSubject).sort()).toEqual(LANGUAGES);
    const languages = (defaults.defaultContent as { languages: Record<string, unknown> }).languages;
    expect(Object.keys(languages).sort()).toEqual(LANGUAGES);
  });

  it('names its declared variables and no other, and carries the link in every language', () => {
    const text = JSON.stringify(defaults);
    for (const name of namedVariables(text)) expect(variables).toContain(name);
    const languages = (defaults.defaultContent as { languages: Record<string, unknown> }).languages;
    for (const language of LANGUAGES) expect(JSON.stringify(languages[language])).toContain('{{var verifyUrl}}');
  });

  it('offers to sign in only to an address that belongs to an account', () => {
    const page = 'https://shop.test/login';
    for (const language of LANGUAGES) {
      const withAccount = renderBody(defaults, language, { verifyUrl: LINK, hasAccount: 'yes', accountSignInUrl: page });
      const without = renderBody(defaults, language, { verifyUrl: LINK, hasAccount: '', accountSignInUrl: '' });
      expect(withAccount.html).toContain(`href="${page}"`);
      expect(withAccount.text).toContain(page);
      expect(without.html.match(/<a /g)).toHaveLength(1);
      expect(without.text).not.toMatch(/customer account|konta klienta|Sign in|Zaloguj/);
    }
  });

  it('cannot be switched off, and says why', () => {
    expect(defaults.nonDeactivatable?.reason).toMatch(/only way/);
  });

  it('promises no processing time', () => {
    const text = JSON.stringify(defaults);
    expect(text).not.toMatch(/\b(within|in)\s+\d+\s*(business\s+)?(days?|hours?|working)/i);
    expect(text).not.toMatch(/w ciągu\s+\d+|w terminie\s+\d+|\d+\s+dni/i);
  });
});

/**
 * Issue #3347 — the accepted and declined e-mails name what the customer filed, a return
 * or a complaint, and give the RMA number once.
 */
describe('the accepted and declined e-mails name the kind of the case (#3347)', () => {
  const RETURN = { isReturn: 'yes', isComplaint: '' };
  const COMPLAINT = { isReturn: '', isComplaint: 'yes' };
  const render = (defaults: typeof RETURN_AUTHORIZED_DEFAULT, language: string, kind: typeof RETURN) => {
    const context = { ...kind, rmaNumber: 'RMA-7', reason: 'Used' };
    const { languages } = defaults.defaultContent as { languages: Record<string, unknown> };
    return {
      subject: renderDirectives(defaults.defaultSubject[language]!, context),
      body: renderDirectives(JSON.stringify(languages[language]), context),
    };
  };

  it.each([
    ['en-US', RETURN, 'Your return RMA-7 was approved', 'Your return request was declined'],
    ['en-US', COMPLAINT, 'Your complaint RMA-7 was approved', 'Your complaint was declined'],
    ['pl-PL', RETURN, 'Twój zwrot RMA-7 został zaakceptowany', 'Twój wniosek o zwrot został odrzucony'],
    ['pl-PL', COMPLAINT, 'Twoja reklamacja RMA-7 została zaakceptowana', 'Twoja reklamacja została odrzucona'],
  ])('%s, %o', (language, kind, approved, declined) => {
    const other = kind === COMPLAINT ? /Your return|Return (approved|declined)|return request|[Zz]wrot (?!RMA|lub)/ : /[Cc]omplaint|[Rr]eklamacj/;
    const accepted = render(RETURN_AUTHORIZED_DEFAULT, language, kind);
    const rejected = render(RETURN_REJECTED_DEFAULT, language, kind);
    expect(accepted.subject).toBe(approved);
    expect(rejected.subject).toBe(declined);
    expect(accepted.body).not.toMatch(other);
    expect(rejected.body).not.toMatch(other);
  });

  it('says the same in the built-in texts used without a template sender', () => {
    const base = { to: 'a@example.com', returnCaseId: 'r1' };
    const accepted = buildReturnAuthorizedEmail({ ...base, rmaNumber: 'RMA-7', kind: 'complaint' });
    const rejected = buildReturnRejectedEmail({ ...base, reason: '', kind: 'complaint' });
    expect(accepted.subject).toBe('Your complaint RMA-7 was approved');
    expect(rejected.subject).toBe('Your complaint was declined');
    expect(`${accepted.text}${rejected.text}`).not.toContain('return request');
    expect(buildReturnAuthorizedEmail({ ...base, rmaNumber: 'RMA-7', kind: 'return' }).subject).toBe('Your return RMA-7 was approved');
  });
});

/** The case e-mails of the shop and of a customer with an account (issue #3372). */
type LinkedEmail = [code: string, defaults: { defaultContent: Record<string, unknown> }, variable: string];
const CASE_EMAILS: LinkedEmail[] = [
  ['return_new_case', RETURN_NEW_CASE_DEFAULT, 'adminCaseUrl'],
  ['return_submitted', RETURN_SUBMITTED_DEFAULT, 'caseUrl'],
  ['return_comment_added', RETURN_COMMENT_ADDED_DEFAULT, 'caseUrl'],
  ['return_status_entered', RETURN_STATUS_ENTERED_DEFAULT, 'caseUrl'],
];

/** Issues #3361 and #3372 — each address is a link to click, and a bare address only in the plain text. */
describe('the links in the default e-mails (#3361, #3372)', () => {
  it.each<LinkedEmail>([
    ...CASE_EMAILS,
    ['return_guest_verification', RETURN_GUEST_VERIFICATION_DEFAULT, 'verifyUrl'],
    ['return_guest_submitted', RETURN_GUEST_SUBMITTED_DEFAULT, 'trackingUrl'],
    ['return_guest_comment_added', RETURN_GUEST_COMMENT_ADDED_DEFAULT, 'trackingUrl'],
    ['return_guest_status_entered', RETURN_GUEST_STATUS_ENTERED_DEFAULT, 'trackingUrl'],
    ['return_guest_authorized', RETURN_GUEST_AUTHORIZED_DEFAULT, 'trackingUrl'],
    ['return_guest_rejected', RETURN_GUEST_REJECTED_DEFAULT, 'trackingUrl'],
    ['return_guest_link_reissued', RETURN_GUEST_LINK_REISSUED_DEFAULT, 'trackingUrl'],
  ])('%s', (_code, defaults, variable) => {
    for (const language of LANGUAGES) {
      const { html, text } = renderBody(defaults, language, { [variable]: LINK });
      const links = [...html.matchAll(/<a href="([^"]*)"[^>]*>([^<]*)<\/a>/g)];
      expect(links.map((link) => link[1])).toEqual([LINK]);
      expect(links[0]![2]).toMatch(/^\p{L}[\p{L} ]+$/u);
      expect(html.replace(/<[^>]+>/g, '')).not.toContain(LINK);
      expect(text).toContain(LINK);
    }
  });

  it.each(CASE_EMAILS)('%s has no button while its address is empty', (_code, defaults, variable) => {
    for (const language of LANGUAGES) expect(renderBody(defaults, language, { [variable]: '' }).html).not.toContain('<a ');
  });
});

/**
 * Issues #3777 and #3896 — where the goods go back to and who pays for sending them: each sentence
 * only inside its block, in both languages, and the cost never in a guest's complaint.
 */
describe('how the goods travel back (#3777, #3896)', () => {
  const ADDRESS = 'Returns desk, Magazynowa 1, 00-001 Warszawa, Poland';
  const SENTENCES = {
    'en-US': {
      address: `Send the goods back to: ${ADDRESS}.`,
      shop: 'The shop pays for sending the goods back.',
      customer: 'You pay for sending the goods back.',
    },
    'pl-PL': {
      address: `Odeślij towar na adres: ${ADDRESS}.`,
      shop: 'Koszt odesłania towaru pokrywa sklep.',
      customer: 'Koszt odesłania towaru pokrywasz Ty.',
    },
  } as const;
  const BASE = { isReturn: 'yes', isComplaint: '', goodsExpected: 'yes', rmaNumber: 'RMA-7', trackingUrl: LINK };
  const EMAILS: Array<[string, { defaultContent: Record<string, unknown> }, boolean]> = [
    ['return_authorized', RETURN_AUTHORIZED_DEFAULT, true],
    ['return_withdrawal_acknowledgement', RETURN_WITHDRAWAL_ACKNOWLEDGEMENT_DEFAULT, true],
    ['return_guest_authorized', RETURN_GUEST_AUTHORIZED_DEFAULT, false],
  ];

  describe.each(EMAILS)('%s', (_code, defaults, statesCost) => {
    it.each(LANGUAGES)('says each sentence only inside its block (%s)', (language) => {
      const words = SENTENCES[language as keyof typeof SENTENCES];
      const none = renderBody(defaults, language, { ...BASE, returnAddress: '', costByShop: '', costByCustomer: '' }).text;
      expect(none).not.toContain(words.address);
      expect(none).not.toContain(words.shop);
      expect(none).not.toContain(words.customer);

      const shop = renderBody(defaults, language, { ...BASE, returnAddress: ADDRESS, costByShop: 'yes', costByCustomer: '' }).text;
      expect(shop).toContain(words.address);
      expect(shop.includes(words.shop)).toBe(statesCost);
      expect(shop).not.toContain(words.customer);

      const customer = renderBody(defaults, language, { ...BASE, returnAddress: '', costByShop: '', costByCustomer: 'yes' }).text;
      expect(customer).not.toContain(words.address);
      expect(customer.includes(words.customer)).toBe(statesCost);
      expect(customer).not.toContain(words.shop);
    });
  });

  it('says the same in the built-in text used without a template sender', () => {
    const base = { to: 'a@example.com', returnCaseId: 'r1', rmaNumber: 'RMA-7', kind: 'return' as const };
    const told = buildReturnAuthorizedEmail({ ...base, returnAddress: ADDRESS, costBearer: 'shop' }).text;
    expect(told).toContain(SENTENCES['en-US'].address);
    expect(told).toContain(SENTENCES['en-US'].shop);
    expect(buildReturnAuthorizedEmail({ ...base, costBearer: 'customer' }).text).toContain(SENTENCES['en-US'].customer);
    expect(buildReturnAuthorizedEmail(base).text).not.toMatch(/Send the goods back to|for sending the goods back/);
  });
});
