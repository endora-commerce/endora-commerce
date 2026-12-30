'use server';

import { revalidatePath } from 'next/cache';
import { cancelMyReturn } from '../api/returns';
import { localeRedirect } from '../i18n/navigation';
import { isRecordId } from '../record-id';
import { getServerContext } from '../server-context';
import { getSessionCookie } from '../session';

/**
 * Issue #905 — the customer cancels their case from its page, behind the page's confirmation. The
 * API decides whether it may; a refusal is thrown back to the dialog, which says that it failed,
 * and a cancel that went through refreshes the page, which then shows the case cancelled.
 */
export async function cancelReturnAction(formData: FormData): Promise<void> {
  const value = formData.get('id');
  const id = typeof value === 'string' ? value : '';
  if (!isRecordId(id)) throw new Error('No return case to cancel.');
  const session = await getSessionCookie();
  if (!session) return await localeRedirect(`/login?next=/returns/${id}`);
  const { ctx } = await getServerContext();
  await cancelMyReturn(session, id, ctx);
  revalidatePath(`/returns/${id}`);
}
