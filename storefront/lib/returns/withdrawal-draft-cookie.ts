import { cookies } from 'next/headers';
import { WITHDRAWAL_DRAFT_AT_COOKIE, WITHDRAWAL_DRAFT_COOKIE, withdrawalDraftPathOf } from './withdrawal';

/**
 * Issue #905 — the withdrawal draft ends with the session: it holds the consumer's name, address and
 * account number. Its cookie belongs to one order's withdrawal pages, so it is removed at the path the
 * shop-wide marker names; a marker that names no withdrawal's pages removes nothing but itself.
 */
export async function clearWithdrawalDraft(): Promise<void> {
  const jar = await cookies();
  const path = withdrawalDraftPathOf(jar.get(WITHDRAWAL_DRAFT_AT_COOKIE)?.value);
  if (path !== null) jar.delete({ name: WITHDRAWAL_DRAFT_COOKIE, path });
  jar.delete(WITHDRAWAL_DRAFT_AT_COOKIE);
}
