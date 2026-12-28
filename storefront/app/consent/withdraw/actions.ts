'use server';

import { cookies, headers } from 'next/headers';
import { withdrawByConsentLink } from '../../../lib/api/communication-consents';
import { CONSENT_LINK_INVALID_PATH, CONSENT_TOKEN_COOKIE, consentLinkToken } from '../../../lib/consent/withdraw-landing';
import { localeRedirect } from '../../../lib/i18n/navigation';
import { getServerContext } from '../../../lib/server-context';
import type { ConsentWithdrawState } from '../../../components/consent/ConsentWithdrawForm';

/**
 * The *Withdraw consent* button of the e-mail link (`specs/215-product-reviews/`
 * contracts/communication-consents.md §7). The token comes from the cookie the link left, and is let go
 * of once the backend has answered about it; after an outage it stays, so the button is the retry.
 */
export async function withdrawConsentAction(_prev: ConsentWithdrawState, _form: FormData): Promise<ConsentWithdrawState> {
  const jar = await cookies();
  const token = consentLinkToken(jar.get(CONSENT_TOKEN_COOKIE)?.value);
  // The link itself may be fine: only its hand-over is gone.
  if (!token) return 'expired';
  const { ctx } = await getServerContext();
  const outcome = await withdrawByConsentLink(token, { ctx, forwardedFor: (await headers()).get('x-forwarded-for') });
  if (outcome === 'unavailable') return 'unavailable';
  jar.delete({ name: CONSENT_TOKEN_COOKIE, path: '/' });
  if (outcome === 'invalid') return await localeRedirect(CONSENT_LINK_INVALID_PATH);
  return 'withdrawn';
}
