// Server-only client of the communication-consent register
// (`specs/215-product-reviews/contracts/communication-consents.md` §3).

import { cache } from 'react';
import type { MyCommunicationConsents } from '@endora-commerce/contracts';
import { StorefrontApiError, type RequestContext } from './client';
import { apiGetAuthed, apiMutate } from './mutations';

/**
 * What a withdrawal link's call came to. `unavailable` is an outage or the visitor's limit, not a fault
 * of the link: the customer can try again. Any other refusal cannot succeed as sent, so the link is dead.
 */
export type ConsentLinkOutcome = 'accepted' | 'invalid' | 'unavailable';

interface LinkCallOptions {
  readonly ctx?: RequestContext;
  /** The visitor's address: the backend limits these routes per visitor, not per storefront. */
  readonly forwardedFor?: string | null;
}

/** Without a session: the link works whoever is signed in. */
async function callWithToken(path: string, token: string, opts: LinkCallOptions): Promise<ConsentLinkOutcome> {
  try {
    await apiMutate<null>({
      path,
      method: 'POST',
      body: { token },
      ...(opts.ctx ? { ctx: opts.ctx } : {}),
      ...(opts.forwardedFor ? { headers: { 'x-forwarded-for': opts.forwardedFor } } : {}),
    });
    return 'accepted';
  } catch (err) {
    const refused = err instanceof StorefrontApiError && err.status >= 400 && err.status < 500 && err.status !== 429;
    return refused ? 'invalid' : 'unavailable';
  }
}

/** Whether the link still works. Writes nothing. */
export function checkConsentLink(token: string, opts: LinkCallOptions = {}): Promise<ConsentLinkOutcome> {
  return callWithToken('/api/v1/communication-consents/withdraw/check', token, opts);
}

/** Withdraws the consent the link was sent for. */
export function withdrawByConsentLink(token: string, opts: LinkCallOptions = {}): Promise<ConsentLinkOutcome> {
  return callWithToken('/api/v1/communication-consents/withdraw', token, opts);
}

/**
 * The signed-in customer's active consents; throws on any refusal. Read once per request: the account
 * menu and the list both ask. Keyed on primitives, because `cache` compares its arguments by identity.
 */
export const getOwnConsents = cache(
  (sessionCookie: string, salesChannelCode?: string, locale?: string): Promise<MyCommunicationConsents> =>
    apiGetAuthed<MyCommunicationConsents>({
      path: '/api/v1/me/communication-consents',
      sessionCookie,
      ctx: { salesChannelCode, locale },
    }),
);

/** Withdraws one of the customer's own consents; the same answer when it is not active any more. */
export async function withdrawOwnConsent(sessionCookie: string, ctx: RequestContext, purposeCode: string): Promise<void> {
  await apiMutate<null>({
    path: `/api/v1/me/communication-consents/${encodeURIComponent(purposeCode)}`,
    method: 'DELETE',
    sessionCookie,
    ctx,
  });
}
