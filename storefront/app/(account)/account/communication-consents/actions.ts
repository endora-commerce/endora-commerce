'use server';

import { revalidatePath } from 'next/cache';
import { withdrawOwnConsent } from '../../../../lib/api/communication-consents';
import { CONSENTS_PATH, CONSENTS_SIGN_IN_PATH } from '../../../../lib/consent/withdraw-landing';
import { localeRedirect } from '../../../../lib/i18n/navigation';
import { getServerContext } from '../../../../lib/server-context';
import { getSessionCookie } from '../../../../lib/session';

/** *Withdraw* on one consent of the signed-in customer; the list says what came of it. */
export async function withdrawOwnConsentAction(form: FormData): Promise<void> {
  const session = await getSessionCookie();
  if (!session) return await localeRedirect(CONSENTS_SIGN_IN_PATH);
  const { ctx } = await getServerContext();
  let failed = false;
  try {
    await withdrawOwnConsent(session, ctx, String(form.get('purposeCode') ?? ''));
  } catch {
    failed = true;
  }
  revalidatePath('/', 'layout');
  // Outside the `try`: `redirect` throws by design.
  return await localeRedirect(failed ? `${CONSENTS_PATH}?status=error` : `${CONSENTS_PATH}?status=withdrawn`);
}
