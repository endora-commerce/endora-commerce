'use server';

import { communicationConsentPurposeCodeSchema } from '@endora-commerce/contracts';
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
  const purpose = String(form.get('purposeCode') ?? '');
  let failed = false;
  try {
    await withdrawOwnConsent(session, ctx, purpose);
  } catch {
    failed = true;
  }
  revalidatePath('/', 'layout');
  // Outside the `try`: `redirect` throws by design. The purpose makes a second withdrawal in a row another
  // address, so its answer is announced again.
  // The field came from the browser, so only a well-formed code goes into it.
  const status = `${CONSENTS_PATH}?status=${failed ? 'error' : 'withdrawn'}`;
  if (!communicationConsentPurposeCodeSchema.safeParse(purpose).success) return await localeRedirect(status);
  return await localeRedirect(`${status}&purpose=${purpose}`);
}
