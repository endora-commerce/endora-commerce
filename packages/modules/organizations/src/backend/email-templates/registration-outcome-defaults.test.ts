import { describe, expect, it } from 'vitest';
import { manifest } from '../../manifest.js';
import {
  REGISTRATION_TAX_ID_REGISTERED_DEFAULT,
  REGISTRATION_TAX_ID_REGISTERED_EMAIL_CODE,
  buildTaxIdRegisteredEmail,
} from './registration-outcome-defaults.js';

/**
 * The e-mail that tells a registrant their tax ID already has a business
 * account: declared in the manifest with the variables its defaults use,
 * shipped in English and Polish, and an in-code fallback that fills them.
 */
describe('the tax-ID-registered registration e-mail', () => {
  it('is declared with the variables its defaults use', () => {
    const declared = manifest.transactionalEmails?.find((email) => email.code === REGISTRATION_TAX_ID_REGISTERED_EMAIL_CODE);
    expect(declared?.variables.map((variable) => variable.key)).toEqual(['requestedName', 'taxId']);
    const used = new Set(
      [...JSON.stringify(REGISTRATION_TAX_ID_REGISTERED_DEFAULT).matchAll(/\{\{var (\w+)\}\}/g)].map((match) => match[1]),
    );
    expect([...used].sort()).toEqual(['requestedName', 'taxId']);
  });

  it('ships an English and a Polish default with no link', () => {
    expect(Object.keys(REGISTRATION_TAX_ID_REGISTERED_DEFAULT.defaultSubject)).toEqual(['en-US', 'pl-PL']);
    expect(Object.keys(REGISTRATION_TAX_ID_REGISTERED_DEFAULT.defaultContent['languages'] as object)).toEqual(['en-US', 'pl-PL']);
    expect(JSON.stringify(REGISTRATION_TAX_ID_REGISTERED_DEFAULT)).not.toMatch(/https?:|Url\}\}/);
  });

  it('falls back to an English message addressed to the registrant, the variables filled', () => {
    const message = buildTaxIdRegisteredEmail({
      messageKey: 'k1',
      recipientEmail: 'ola@example.test',
      requestedName: 'Acme',
      taxId: 'PL5260001246',
    });
    expect(message).toMatchObject({
      messageId: `${REGISTRATION_TAX_ID_REGISTERED_EMAIL_CODE}:k1`,
      to: 'ola@example.test',
      subject: 'Your registration of Acme',
    });
    expect(message.text).toContain('a business account with tax ID PL5260001246 already exists');
    expect(message.text).not.toContain('{{var');
  });
});
