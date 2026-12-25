import { communicationConsentWithdrawBodySchema } from '@endora-commerce/contracts';
import { pathAt } from '../arrived-at';
import { localizePath, type UrlLanguageState } from '../i18n/locale-path';

/**
 * Where a consent's withdrawal link leads (`specs/215-product-reviews/`
 * contracts/communication-consents.md §7, §9): the pure pieces its route handler, its pages and the
 * account area share.
 */

/** The heading of the account's *E-mail consents* list, which a visitor from sign-in lands on. */
export const CONSENTS_HEADING_ID = 'consents';
export const CONSENTS_PATH = '/account/communication-consents';
export const CONSENTS_RETURN_PATH = `${CONSENTS_PATH}#${CONSENTS_HEADING_ID}`;
/** Sign-in that returns to the list. */
export const CONSENTS_SIGN_IN_PATH = `/login?next=${encodeURIComponent(pathAt(CONSENTS_PATH, CONSENTS_HEADING_ID))}`;

export const CONSENT_WITHDRAW_PATH = '/consent/withdraw';
/** *This link no longer works*: one page for every link that cannot be used. */
export const CONSENT_LINK_INVALID_PATH = '/consent/withdraw/invalid';

/**
 * Carries the token from the link to the button, so the address of a page that loads analytics never
 * holds it. `Path=/`, because the page may sit under a language prefix.
 */
export const CONSENT_TOKEN_COOKIE = 'consent_withdraw_token';
export const CONSENT_TOKEN_MAX_AGE = 15 * 60;

/** The token if it has the shape the backend issues, else `null`. */
export function consentLinkToken(value: string | null | undefined): string | null {
  const parsed = communicationConsentWithdrawBodySchema.safeParse({ token: value });
  return parsed.success ? parsed.data.token : null;
}

/** Whether a logical path is one of the pages behind the link, which anybody holding it may use. */
export function isConsentLinkPath(pathname: string | null | undefined): boolean {
  return pathname === CONSENT_WITHDRAW_PATH || (pathname?.startsWith(`${CONSENT_WITHDRAW_PATH}/`) ?? false);
}

export interface LandingAction {
  readonly labelKey: 'communicationConsents.withdrawInvalid.signIn' | 'communicationConsents.withdrawInvalid.manage';
  readonly href: string;
}

/** The one action of the dead-link page. Built from constants: no address is ever read from the request. */
export function landingAction(signedIn: boolean, urlState: UrlLanguageState): LandingAction {
  return signedIn
    ? { labelKey: 'communicationConsents.withdrawInvalid.manage', href: localizePath(CONSENTS_RETURN_PATH, urlState) }
    : { labelKey: 'communicationConsents.withdrawInvalid.signIn', href: localizePath(CONSENTS_SIGN_IN_PATH, urlState) };
}
