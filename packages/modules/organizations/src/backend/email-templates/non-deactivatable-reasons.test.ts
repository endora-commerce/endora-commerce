import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EMAIL_VERIFICATION_DEFAULT, ORGANIZATION_INVITATION_DEFAULT, PASSWORD_RESET_DEFAULT } from './transactional-defaults.js';
import { CUSTOMER_EMAIL_VERIFICATION_DEFAULT } from './customer-verification.js';
import { JOIN_REQUEST_EMAIL_CONFIRMATION_CODE, JOIN_REQUEST_EMAIL_CONFIRMATION_DEFAULT } from './join-request-defaults.js';
import { REGISTRATION_TAX_ID_REGISTERED_DEFAULT, REGISTRATION_TAX_ID_REGISTERED_EMAIL_CODE } from './registration-outcome-defaults.js';

/**
 * Issue #1809 — why each of this module's protected e-mails cannot be switched
 * off, in every shipped language. The transactional-e-mail list reads the
 * sentence from this module's bundle under `transactionalEmails.<code>.reason`
 * in the reader's language, and keeps the English below when there is none —
 * which is what the issue reported. So the English entry is held to the
 * declared sentence and the Polish one to being there.
 */
const bundle = (language: 'en' | 'pl'): Record<string, string> =>
  JSON.parse(readFileSync(new URL(`../../../i18n/${language}.json`, import.meta.url), 'utf8')) as Record<string, string>;

const PROTECTED: Record<string, { nonDeactivatable: { reason: string } }> = {
  email_verification: EMAIL_VERIFICATION_DEFAULT,
  organization_invitation: ORGANIZATION_INVITATION_DEFAULT,
  customer_password_reset: PASSWORD_RESET_DEFAULT,
  customer_email_verification: CUSTOMER_EMAIL_VERIFICATION_DEFAULT,
  // `specs/191-membership-join-requests/` — without it the address is never confirmed.
  [JOIN_REQUEST_EMAIL_CONFIRMATION_CODE]: JOIN_REQUEST_EMAIL_CONFIRMATION_DEFAULT,
  // The registrant's only answer when the tax ID already has a business account.
  [REGISTRATION_TAX_ID_REGISTERED_EMAIL_CODE]: REGISTRATION_TAX_ID_REGISTERED_DEFAULT,
};

describe.each(Object.entries(PROTECTED))('%s', (code, defaults) => {
  const key = `transactionalEmails.${code}.reason`;

  it('ships its reason in English, as declared, and in Polish', () => {
    expect(bundle('en')[key]).toBe(defaults.nonDeactivatable.reason);
    expect(bundle('pl')[key]).toEqual(expect.any(String));
    expect(bundle('pl')[key]).not.toBe(defaults.nonDeactivatable.reason);
  });
});
