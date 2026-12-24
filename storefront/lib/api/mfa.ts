import type { CartMergeOutcomePublic, MfaSetupTicketCompleteResponse } from '@endora-commerce/contracts';
import { apiMutate, apiGetAuthed } from './mutations';
import type { RequestContext } from './client';
import { rememberKnownDevice, signInCookieHeader } from '../session';

function pickSessionCookie(setCookie: string[]): string | null {
  for (const header of setCookie) {
    const match = /(?:^|;\s*)?b2b_session=([^;]+)/.exec(header);
    if (match) return match[1] ?? null;
  }
  return null;
}

/**
 * Feature 042 US3 — enforced-but-unenrolled setup-ticket flow. `begin` returns
 * the secret for the forced-setup screen; `complete` activates and returns a
 * session cookie.
 */
export async function beginMfaSetupTicket(
  setupTicket: string,
  ctx?: RequestContext,
): Promise<{ secret: string; otpauthUri: string }> {
  const res = await apiMutate<{ secret: string; otpauthUri: string }>({
    method: 'POST',
    path: '/api/v1/auth/customer/mfa/setup-ticket/begin',
    body: { setupTicket },
    ...(ctx ? { ctx } : {}),
  });
  return res.data!;
}

export async function completeMfaSetupTicket(
  setupTicket: string,
  code: string,
  ctx?: RequestContext,
): Promise<{
  recoveryCodes: string[];
  sessionCookieValue: string | null;
  basketMerge: CartMergeOutcomePublic | null;
}> {
  const res = await apiMutate<MfaSetupTicketCompleteResponse['data']>({
    method: 'POST',
    path: '/api/v1/auth/customer/mfa/setup-ticket/complete',
    body: { setupTicket, code },
    // Issue #368 — the session is established here, so the signed-out basket
    // travels with this call and the backend merges it; so does the signed-out
    // comparison, which the backend carries over (issue #1189).
    rawCookieHeader: await signInCookieHeader(),
    ...(ctx ? { ctx } : {}),
  });
  // A completed sign-in: keep the known-device cookie the backend set with it.
  await rememberKnownDevice(res.setCookie);
  return {
    recoveryCodes: res.data!.recoveryCodes,
    sessionCookieValue: pickSessionCookie(res.setCookie),
    basketMerge: res.data!.basketMerge ?? res.data!.cartMerge ?? null,
  };
}

/** Feature 042 US3 — org-admin sets per-organization 2FA enforcement. */
export async function setOrganizationMfaPolicy(
  sessionCookie: string,
  enforceTotp: boolean,
): Promise<{ enforceTotp: boolean }> {
  const res = await apiMutate<{ enforceTotp: boolean }>({
    method: 'PUT',
    path: '/api/v1/account/organization/mfa-policy',
    body: { enforceTotp },
    sessionCookie,
  });
  return res.data!;
}

/**
 * Storefront self-service 2FA wrappers (feature 042, US1). All calls are made
 * with the customer's `b2b_session` cookie (server-side; the cookie is
 * httpOnly).
 */

/**
 * One federated identity linked to the account (issue #194).
 *
 * `canUnlink` is the **server's** verdict, not a count the storefront takes:
 * an account created by a social sign-in has a random password nobody knows,
 * so removing its last link can remove its only way in. `unlinkBlockedReason`
 * names why, so the surface can offer the repair instead of a dead end.
 */
export interface MfaSocialLink {
  provider: 'google' | 'microsoft';
  email: string;
  linkedAt: string;
  canUnlink: boolean;
  unlinkBlockedReason: 'last_credential' | null;
}

export interface MfaStatus {
  totpActive: boolean;
  recoveryCodesRemaining: number;
  totpEnabledForScope: boolean;
  totpEnforcedForScope: boolean;
  /**
   * Issue #935 — the server's verdict on turning the factor off: refused
   * (`409 MFA_LAST_FACTOR_REQUIRED`) while it is the last one and the store's
   * setting on this channel or the organization's policy requires it.
   */
  canDisable: boolean;
  disableBlockedReason: 'factor_required' | null;
  socialLinks: MfaSocialLink[];
}

export async function getMfaStatus(
  sessionCookie: string,
  ctx?: RequestContext,
): Promise<MfaStatus> {
  return apiGetAuthed<MfaStatus>({
    path: '/api/v1/account/mfa/status',
    sessionCookie,
    ...(ctx ? { ctx } : {}),
  });
}

export async function startMfaSetup(
  sessionCookie: string,
): Promise<{ secret: string; otpauthUri: string }> {
  const res = await apiMutate<{ secret: string; otpauthUri: string }>({
    method: 'POST',
    path: '/api/v1/account/mfa/setup',
    sessionCookie,
  });
  return res.data!;
}

export async function activateMfa(
  sessionCookie: string,
  code: string,
): Promise<{ recoveryCodes: string[] }> {
  const res = await apiMutate<{ recoveryCodes: string[] }>({
    method: 'POST',
    path: '/api/v1/account/mfa/activate',
    body: { code },
    sessionCookie,
  });
  return res.data!;
}

export async function disableMfa(sessionCookie: string, code: string): Promise<void> {
  await apiMutate<{ status: 'disabled' }>({
    method: 'POST',
    path: '/api/v1/account/mfa/disable',
    body: { code },
    sessionCookie,
  });
}

/**
 * Sever a linked identity (issue #194). The backend refuses — 409
 * `MFA_SOCIAL_LAST_CREDENTIAL` — when it is the account's only link, whatever
 * the surface rendered.
 */
export async function unlinkMfaSocialIdentity(
  sessionCookie: string,
  provider: MfaSocialLink['provider'],
): Promise<void> {
  await apiMutate<{ status: 'unlinked'; provider: string }>({
    method: 'DELETE',
    path: `/api/v1/account/mfa/social-links/${provider}`,
    sessionCookie,
  });
}

/**
 * Begin linking a sign-in provider: the account holder's current password or
 * second-factor code answers a single-use ticket, which the browser is sent to
 * `/auth/federated/start` with. Refused — `403 CURRENT_PASSWORD_INVALID`, `403
 * MFA_INVALID_CODE`, `409 MFA_SOCIAL_PROVIDER_ALREADY_LINKED`, `403
 * IMPERSONATION_NOT_PERMITTED` — as a `StorefrontApiError`.
 */
export async function requestMfaSocialLinkTicket(
  sessionCookie: string,
  provider: MfaSocialLink['provider'],
  proof: { password?: string; code?: string },
): Promise<string> {
  const res = await apiMutate<{ ticket: string }>({
    method: 'POST',
    path: `/api/v1/account/mfa/social-links/${provider}/link`,
    body: proof,
    sessionCookie,
  });
  return res.data!.ticket;
}

export async function regenerateMfaRecoveryCodes(
  sessionCookie: string,
  code: string,
): Promise<{ recoveryCodes: string[] }> {
  const res = await apiMutate<{ recoveryCodes: string[] }>({
    method: 'POST',
    path: '/api/v1/account/mfa/recovery-codes/regenerate',
    body: { code },
    sessionCookie,
  });
  return res.data!;
}
