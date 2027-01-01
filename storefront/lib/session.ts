import { cookies, headers } from 'next/headers';
import {
  CART_MERGE_FLASH_COOKIE_NAME,
  CUSTOMER_KNOWN_DEVICE_COOKIE_NAME,
  MFA_CHALLENGE_COOKIE_NAME,
  RETURNS_GUEST_SESSION_COOKIE,
} from '@endora-commerce/contracts';
import { COUPON_CODE } from './checkout/coupon-removed';
import type { Flash } from './flash';
import { openCookieValue, sealCookieValue } from './sealed-cookie';
import { siteUrl } from './seo/site-url';

/**
 * Storefront session helpers (T150–T155).
 *
 * The storefront stores the `b2b_session` cookie issued by the backend
 * verbatim — it's an opaque session id, scoped to the storefront origin.
 * Server actions call `setSessionCookie` after a successful login and
 * `clearSessionCookie` after logout; pages call `getSessionCookie` to
 * check whether the caller is authenticated.
 */

/**
 * Whether a cookie this storefront sets carries `Secure`.
 *
 * It follows the configuration and the request, not the build mode: a
 * configured `https://` site address (`NEXT_PUBLIC_SITE_URL`) always sets it,
 * and so does a request that reached the storefront over https, as the proxy in
 * front of it reports in `x-forwarded-proto` (Next.js sets the header itself
 * when nothing in front of it does). A forwarded `http` cannot switch it off for
 * a site configured as https. A production build served over plain http on a
 * private network therefore still gets its cookies back, and a development
 * server behind a TLS proxy marks them `Secure`.
 */
export async function secureCookie(): Promise<boolean> {
  if (siteUrl().protocol === 'https:') return true;
  const forwarded = (await headers()).get('x-forwarded-proto');
  return forwarded?.split(',')[0]?.trim().toLowerCase() === 'https';
}

const SESSION_COOKIE = 'b2b_session';
const ANON_CART_COOKIE = 'b2b_cart_anon';
/**
 * The signed-out comparison's owner token, set by the `comparisons` backend
 * module on the browser's own calls (`httpOnly`). The storefront never writes
 * it; it only forwards it with a sign-in (issue #1189).
 */
const ANON_COMPARE_COOKIE = 'compare_token';
// Published by the contracts package: the backend sets the same cookie when a
// federated sign-in carries the signed-out basket over (issue #1188).
const CART_MERGE_FLASH_COOKIE = CART_MERGE_FLASH_COOKIE_NAME;
const REMOVED_COUPON_FLASH_COOKIE = 'b2b_removed_coupon_flash';
const SIGN_IN_EMAIL_FLASH_COOKIE = 'b2b_sign_in_email_flash';
// Published by the contracts package: the backend sets the same cookie when a
// federated sign-in hands over to the second step.
const MFA_CHALLENGE_COOKIE = MFA_CHALLENGE_COOKIE_NAME;

/**
 * Feature 042 — short-lived, httpOnly cookie holding the opaque second-step
 * challenge id between the password step and the code screen. Never exposed in
 * a URL; cleared once the second step completes (or the attempt is abandoned).
 */
export async function setMfaChallengeCookie(challengeId: string): Promise<void> {
  const jar = await cookies();
  jar.set(MFA_CHALLENGE_COOKIE, challengeId, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: await secureCookie(),
    maxAge: 5 * 60,
  });
}

export async function getMfaChallengeCookie(): Promise<string | null> {
  const jar = await cookies();
  return jar.get(MFA_CHALLENGE_COOKIE)?.value ?? null;
}

export async function clearMfaChallengeCookie(): Promise<void> {
  const jar = await cookies();
  jar.delete(MFA_CHALLENGE_COOKIE);
}

const MFA_SETUP_COOKIE = 'b2b_mfa_setup';
const MFA_RECOVERY_FLASH_COOKIE = 'b2b_mfa_recovery_flash';
const MFA_SETUP_TICKET_COOKIE = 'b2b_mfa_setup_ticket';

/**
 * The second-factor enrolment cookies below carry a TOTP secret, a setup
 * ticket or recovery codes, so their values are sealed (`./sealed-cookie.ts`):
 * the browser holds ciphertext only, and a value this storefront did not seal
 * — altered, sealed under another key, or the plain JSON these cookies held
 * before — reads as absent.
 */
function isStringRecord<K extends string>(value: unknown, keys: readonly K[]): value is Record<K, string> {
  if (value === null || typeof value !== 'object') return false;
  return keys.every((k) => typeof (value as Record<string, unknown>)[k] === 'string');
}

/**
 * Feature 042 US3 — carries the enforced-setup ticket + the secret to display
 * between the password step and the forced-setup screen (no session yet).
 */
export async function setMfaSetupTicketCookie(value: {
  setupTicket: string;
  secret: string;
  otpauthUri: string;
}): Promise<void> {
  const sealed = sealCookieValue(MFA_SETUP_TICKET_COOKIE, value);
  const jar = await cookies();
  jar.set(MFA_SETUP_TICKET_COOKIE, sealed, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: await secureCookie(),
    maxAge: 10 * 60,
  });
}

export async function getMfaSetupTicketCookie(): Promise<{
  setupTicket: string;
  secret: string;
  otpauthUri: string;
} | null> {
  const jar = await cookies();
  const value = openCookieValue(MFA_SETUP_TICKET_COOKIE, jar.get(MFA_SETUP_TICKET_COOKIE)?.value);
  if (!isStringRecord(value, ['setupTicket', 'secret', 'otpauthUri'] as const)) return null;
  return { setupTicket: value.setupTicket, secret: value.secret, otpauthUri: value.otpauthUri };
}

export async function clearMfaSetupTicketCookie(): Promise<void> {
  const jar = await cookies();
  jar.delete(MFA_SETUP_TICKET_COOKIE);
}

/** Holds the pending enrolment secret between "start setup" and "confirm". */
export async function setMfaSetupCookie(value: {
  secret: string;
  otpauthUri: string;
}): Promise<void> {
  const sealed = sealCookieValue(MFA_SETUP_COOKIE, value);
  const jar = await cookies();
  jar.set(MFA_SETUP_COOKIE, sealed, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: await secureCookie(),
    maxAge: 10 * 60,
  });
}

export async function getMfaSetupCookie(): Promise<{
  secret: string;
  otpauthUri: string;
} | null> {
  const jar = await cookies();
  const value = openCookieValue(MFA_SETUP_COOKIE, jar.get(MFA_SETUP_COOKIE)?.value);
  if (!isStringRecord(value, ['secret', 'otpauthUri'] as const)) return null;
  return { secret: value.secret, otpauthUri: value.otpauthUri };
}

export async function clearMfaSetupCookie(): Promise<void> {
  const jar = await cookies();
  jar.delete(MFA_SETUP_COOKIE);
}

/** One-shot delivery of freshly issued recovery codes to the "done" view. */
export async function setMfaRecoveryFlash(codes: string[]): Promise<void> {
  const sealed = sealCookieValue(MFA_RECOVERY_FLASH_COOKIE, codes);
  const jar = await cookies();
  jar.set(MFA_RECOVERY_FLASH_COOKIE, sealed, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: await secureCookie(),
    maxAge: 10 * 60,
  });
}

/**
 * Read the recovery codes to show, or `null`. The render that shows them only reads: it may not
 * change a cookie (`lib/flash.ts`), so the page drops them with `ForgetFlash`.
 */
export async function readMfaRecoveryFlash(): Promise<string[] | null> {
  const jar = await cookies();
  const raw = jar.get(MFA_RECOVERY_FLASH_COOKIE)?.value;
  if (!raw) return null;
  const value = openCookieValue(MFA_RECOVERY_FLASH_COOKIE, raw);
  return Array.isArray(value) && value.every((code) => typeof code === 'string') ? (value as string[]) : null;
}

/**
 * Feature 037-cart-merge-on-login — buyer-facing outcomes that warrant a
 * post-login confirmation toast. The internal `noop_*` variants and the
 * line-count diagnostics never travel through this cookie; only the
 * observable outcome does.
 */
export type CartMergeFlashOutcome = 'adopted' | 'merged';

/** Read the storefront `b2b_session` cookie, or null if anonymous. */
export async function getSessionCookie(): Promise<string | null> {
  const jar = await cookies();
  return jar.get(SESSION_COOKIE)?.value ?? null;
}

/** Persist the session cookie issued by the backend. */
export async function setSessionCookie(value: string, expiresAt?: Date): Promise<void> {
  const jar = await cookies();
  jar.set(SESSION_COOKIE, value, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: await secureCookie(),
    ...(expiresAt ? { expires: expiresAt } : {}),
  });
}

/** Clear the session cookie after logout / session loss. */
export async function clearSessionCookie(): Promise<void> {
  const jar = await cookies();
  jar.delete(SESSION_COOKIE);
}

/** Read the anonymous cart cookie minted by `POST /cart/items` for guests. */
export async function getAnonCartCookie(): Promise<string | null> {
  const jar = await cookies();
  return jar.get(ANON_CART_COOKIE)?.value ?? null;
}

/**
 * `specs/181-guest-complaints/` research R-4 — the guest complaint session, or `null`.
 *
 * Read on its own, as the anonymous cart's cookie is: the guest API client
 * (`lib/api/returns-guest.ts`) forwards this one value in an allow-listed `Cookie` header and
 * nothing else of the jar, so a customer session the same browser holds never reaches the
 * guest routes. The cookie is set and deleted by the guest flow's route handlers.
 */
export async function getReturnsGuestSession(): Promise<string | null> {
  const jar = await cookies();
  return jar.get(RETURNS_GUEST_SESSION_COOKIE)?.value ?? null;
}

/** Persist the anon cart cookie returned by the backend on first add. */
export async function setAnonCartCookie(value: string): Promise<void> {
  const jar = await cookies();
  jar.set(ANON_CART_COOKIE, value, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: await secureCookie(),
  });
}

/**
 * Delete the anon cart cookie. Called after a successful login-time cart merge:
 * the anonymous cart has been drained into the customer cart and marked
 * `completed` backend-side, so the cookie now points at an empty cart. Leaving
 * it set makes the storefront read that drained cart whenever the session is
 * not the active cart actor (e.g. after the session expires), which surfaces as
 * a cart that "disappeared". The backend already sends a clear-cookie header on
 * merge, but a Next.js server action must mirror it into the browser jar.
 */
export async function clearAnonCartCookie(): Promise<void> {
  const jar = await cookies();
  jar.delete(ANON_CART_COOKIE);
}

/**
 * Flash-cookie writer used by the login server action after a successful
 * cart-merge. The next page render reads the cookie via
 * `readCartMergeFlash` and shows a confirmation toast, which drops it.
 * Lifetime is 30 seconds — long enough to survive the redirect,
 * short enough that a dropped render does not leave the toast latent for
 * tomorrow's session.
 */
export async function setCartMergeFlash(outcome: CartMergeFlashOutcome): Promise<void> {
  const jar = await cookies();
  jar.set(CART_MERGE_FLASH_COOKIE, outcome, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: await secureCookie(),
    maxAge: 30,
  });
}

/**
 * Read the outcome of the sign-in's cart merge, or `null`. The render that shows the toast only
 * reads: it may not change a cookie (`lib/flash.ts`), so the toast drops it with `ForgetFlash`.
 */
export async function readCartMergeFlash(): Promise<CartMergeFlashOutcome | null> {
  const jar = await cookies();
  const value = jar.get(CART_MERGE_FLASH_COOKIE)?.value ?? null;
  return value === 'adopted' || value === 'merged' ? value : null;
}

/**
 * The code of the coupon a refused order lost (issue #3638), for the checkout failure page the
 * redirect leads to. It lives for a minute; past that the page says the same without the code.
 */
export async function setRemovedCouponFlash(code: string | null): Promise<void> {
  const jar = await cookies();
  if (code === null) {
    jar.delete(REMOVED_COUPON_FLASH_COOKIE);
    return;
  }
  jar.set(REMOVED_COUPON_FLASH_COOKIE, code, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: await secureCookie(),
    maxAge: 60,
  });
}

export async function readRemovedCouponFlash(): Promise<string | null> {
  const value = (await cookies()).get(REMOVED_COUPON_FLASH_COOKIE)?.value ?? '';
  return COUPON_CODE.test(value) ? value : null;
}

/**
 * The e-mail address of a sign-in that was refused (issue #3822), so that the form shows it again.
 * It lives for a minute and never travels in the address.
 */
export async function setSignInEmailFlash(email: string | null): Promise<void> {
  const jar = await cookies();
  if (!email || email.length > 254) {
    jar.delete(SIGN_IN_EMAIL_FLASH_COOKIE);
    return;
  }
  jar.set(SIGN_IN_EMAIL_FLASH_COOKIE, email, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: await secureCookie(),
    maxAge: 60,
  });
}

export async function readSignInEmailFlash(): Promise<string> {
  return (await cookies()).get(SIGN_IN_EMAIL_FLASH_COOKIE)?.value ?? '';
}

const FLASH_COOKIES: Readonly<Record<Flash, string>> = {
  'cart-merge': CART_MERGE_FLASH_COOKIE,
  'recovery-codes': MFA_RECOVERY_FLASH_COOKIE,
};

/** Forget a one-time notice that was shown. For a route handler or a server action. */
export async function clearFlash(flash: Flash): Promise<void> {
  const jar = await cookies();
  jar.delete(FLASH_COOKIES[flash]);
}

/**
 * The known-device cookie of the customer sign-in throttle.
 *
 * A completed sign-in makes the backend set it, signed and `httpOnly`; an
 * attempt that carries it back is counted against that device's own budget
 * rather than the account's, which is what keeps a stranger who knows a
 * shopper's e-mail address from keeping them out. The storefront signs in from
 * a server action, so the browser never talks to the backend here: the cookie
 * has to be carried both ways — read from the browser and forwarded with the
 * sign-in, the second step and the reset request, and stored from the
 * backend's `Set-Cookie`. The value is opaque and stored verbatim.
 */

/** The `Cookie` header value forwarding the browser's known-device cookie, or `null`. */
export async function knownDeviceCookieHeader(): Promise<string | null> {
  return allowListedCookieHeader([CUSTOMER_KNOWN_DEVICE_COOKIE_NAME]);
}

/**
 * The `Cookie` header value for the calls that can establish a customer
 * session — the password sign-in (issue #358), the second-step verify and the
 * enforced-enrolment completion (issue #368) — or `null`: the known-device
 * cookie, the signed-out basket's `b2b_cart_anon` and the signed-out
 * comparison's `compare_token` (issue #1189).
 * The backend's post-sign-in step hands the anonymous basket to its merge
 * (`specs/154-sales-channel-access/contracts/basket-attribution.md` §3) and the
 * anonymous comparison to its adoption; it sees either only if it is forwarded
 * from here. Nothing else the browser holds is sent.
 */
export async function signInCookieHeader(): Promise<string | null> {
  return allowListedCookieHeader([CUSTOMER_KNOWN_DEVICE_COOKIE_NAME, ANON_CART_COOKIE, ANON_COMPARE_COOKIE]);
}

/**
 * The `Cookie` header value for redeeming a provider **link** — the browser's
 * own session, which the backend links the provider to only when it belongs to
 * the account that asked for the link, and the known-device cookie — or `null`.
 * A sign-in never sends the session: it is the one call that creates one.
 */
export async function linkCookieHeader(): Promise<string | null> {
  return allowListedCookieHeader([CUSTOMER_KNOWN_DEVICE_COOKIE_NAME, SESSION_COOKIE]);
}

/** The named cookies of the browser's jar, in the order named, as one `Cookie` header value. */
async function allowListedCookieHeader(names: readonly string[]): Promise<string | null> {
  const jar = await cookies();
  const pairs: string[] = [];
  for (const name of names) {
    const value = jar.get(name)?.value;
    if (value) pairs.push(`${name}=${encodeURIComponent(value)}`);
  }
  return pairs.length > 0 ? pairs.join('; ') : null;
}

/**
 * Store the known-device cookie the backend set on a completed sign-in, with
 * the lifetime the backend gave it. Does nothing when the response set none.
 */
export async function rememberKnownDevice(setCookie: string[]): Promise<void> {
  const cookie = pickKnownDeviceCookie(setCookie);
  if (!cookie) return;
  const jar = await cookies();
  jar.set(CUSTOMER_KNOWN_DEVICE_COOKIE_NAME, cookie.value, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: await secureCookie(),
    ...(cookie.maxAge !== undefined ? { maxAge: cookie.maxAge } : {}),
  });
}

/** The known-device cookie in a list of `Set-Cookie` values, decoded, or `null`. */
export function pickKnownDeviceCookie(
  setCookie: string[],
): { value: string; maxAge?: number } | null {
  const prefix = `${CUSTOMER_KNOWN_DEVICE_COOKIE_NAME}=`;
  for (const header of setCookie) {
    const [pair = '', ...attributes] = header.split(';');
    if (!pair.trim().startsWith(prefix)) continue;
    const raw = pair.trim().slice(prefix.length);
    if (!raw) return null;
    let value: string;
    try {
      value = decodeURIComponent(raw);
    } catch {
      return null;
    }
    const maxAgeAttribute = attributes
      .map((attribute) => attribute.trim())
      .find((attribute) => attribute.toLowerCase().startsWith('max-age='));
    const maxAge = maxAgeAttribute ? Number(maxAgeAttribute.slice('max-age='.length)) : NaN;
    return Number.isFinite(maxAge) && maxAge > 0 ? { value, maxAge } : { value };
  }
  return null;
}
