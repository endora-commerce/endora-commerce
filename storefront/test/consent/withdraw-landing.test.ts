import { describe, expect, it } from 'vitest';
import type { UrlLanguageState } from '../../lib/i18n/locale-path';
import { sanitiseNext } from '../../lib/auth/next-path';
import { isOpenOnClosedStore } from '../../lib/channel/closed-store';
import { isSecretBearingPath, redactSecretPath } from '../../lib/analytics/secret-paths';
import { CONSENTS_RETURN_PATH, consentLinkToken, isConsentLinkPath, landingAction } from '../../lib/consent/withdraw-landing';

/** `specs/215-product-reviews/` T123, contracts/communication-consents.md §9.3, §9.4 (FR-069). */
const PLAIN: UrlLanguageState = { languages: [], aliases: [], current: 'en-US' };
const POLISH: UrlLanguageState = {
  languages: [
    { languageCode: 'en-US', prefix: 'en', prefixed: false },
    { languageCode: 'pl-PL', prefix: 'pl', prefixed: true },
  ] as unknown as UrlLanguageState['languages'],
  aliases: [],
  current: 'pl-PL',
};

describe('the way out of a link that no longer works', () => {
  it('leads a signed-out visitor through sign-in to their consents, in the page’s language', () => {
    expect(landingAction(false, PLAIN)).toEqual({
      labelKey: 'communicationConsents.withdrawInvalid.signIn',
      href: '/login?next=%2Faccount%2Fcommunication-consents%3Fat%3Dconsents',
    });
    expect(landingAction(false, POLISH).href).toBe('/pl/login?next=%2Faccount%2Fcommunication-consents%3Fat%3Dconsents');
  });

  it('leads a signed-in customer straight to them', () => {
    expect(landingAction(true, PLAIN)).toEqual({
      labelKey: 'communicationConsents.withdrawInvalid.manage',
      href: '/account/communication-consents#consents',
    });
    expect(landingAction(true, POLISH).href).toBe('/pl/account/communication-consents#consents');
  });

  it('is a return address sign-in keeps whole, where it refuses one that leaves the shop', () => {
    expect(sanitiseNext(CONSENTS_RETURN_PATH)).toBe(CONSENTS_RETURN_PATH);
    for (const away of [
      'https://evil.example',
      '//evil.example',
      '/\\evil.example',
      '/%2F%2Fevil.example',
      '/%252F%252Fevil.example',
      '/\t/evil.example',
    ]) {
      expect(sanitiseNext(away), away).toBe('/account');
    }
  });
});

describe('the token of a withdrawal link', () => {
  it('is kept only in the shape the backend issues', () => {
    expect(consentLinkToken('abc_DEF-123')).toBe('abc_DEF-123');
    for (const bad of [null, undefined, '', 'a b', 'abc=', 'x'.repeat(513), 'a;b']) {
      expect(consentLinkToken(bad), String(bad).slice(0, 10)).toBeNull();
    }
  });

  it('is in an address no analytics tag may read or report', () => {
    expect(isSecretBearingPath('/consent/withdraw/link')).toBe(true);
    expect(isSecretBearingPath('/pl/consent/withdraw/link?token=t')).toBe(true);
    expect(redactSecretPath('/pl/consent/withdraw/link?token=t')).toBe('/pl/consent/withdraw/link');
    expect(isSecretBearingPath('/consent/withdraw')).toBe(false);
  });
});

describe('a store closed to visitors', () => {
  it('still opens the withdrawal pages: withdrawing needs no access to the shop', () => {
    for (const path of ['/consent/withdraw/link', '/consent/withdraw', '/consent/withdraw/invalid']) {
      expect(isOpenOnClosedStore(path), path).toBe(true);
      expect(isConsentLinkPath(path), path).toBe(true);
    }
    expect(isOpenOnClosedStore('/consent')).toBe(false);
    expect(isConsentLinkPath('/account')).toBe(false);
    expect(isConsentLinkPath(null)).toBe(false);
  });
});
