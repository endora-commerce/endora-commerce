import { cookies } from 'next/headers';
import type { WithdrawalAvailability } from '@endora-commerce/contracts';
import { StorefrontApiError } from '../api/client';
import { getWithdrawalAvailability } from '../api/returns';
import { localeRedirect } from '../i18n/navigation';
import { isRecordId } from '../record-id';
import { getServerContext } from '../server-context';
import { getSessionCookie } from '../session';
import { WITHDRAWAL_DRAFT_COOKIE, decodeWithdrawalDraft, withdrawalHref, type WithdrawalDraft } from './withdrawal';

/**
 * What every page of an order's withdrawal starts from (issue #905): the session, or the way through
 * signing in and back to the form; and what the backend says of the order. `null` = not this
 * account's order, which a colleague's order and one that does not exist both are.
 */
export async function withdrawalPage(
  orderId: string,
): Promise<{ session: string; availability: WithdrawalAvailability | null; draft: WithdrawalDraft | null }> {
  const session = await getSessionCookie();
  if (!session) return await localeRedirect(`/login?next=${encodeURIComponent(withdrawalHref(orderId))}`);
  if (!isRecordId(orderId)) return { session, availability: null, draft: null };
  try {
    const availability = await getWithdrawalAvailability(session, orderId, (await getServerContext()).ctx);
    const raw = (await cookies()).get(WITHDRAWAL_DRAFT_COOKIE)?.value;
    return { session, availability, draft: decodeWithdrawalDraft(raw, availability) };
  } catch (err) {
    if (err instanceof StorefrontApiError && err.status === 404) return { session, availability: null, draft: null };
    throw err;
  }
}
