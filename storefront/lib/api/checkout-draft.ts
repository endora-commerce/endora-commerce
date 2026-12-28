import type { CheckoutDraft } from '@endora-commerce/contracts';
import { apiGetAuthed, apiMutate } from './mutations';

/**
 * Issue #3642 — what the buyer chose at checkout, kept after a refused placement so that
 * "Try again" reopens checkout as they left it.
 *
 * The backend keeps it (`orders`, `GET` / `PUT` / `DELETE /api/v1/checkout/draft`), one per buyer
 * session, scoped to the buyer's Organization, for an hour after it was written; a read does not
 * extend or consume it. The session the call forwards is what names the draft: there is no id to
 * pass, and nothing of it is in a cookie or a URL.
 */

export type { CheckoutDraft };

const PATH = '/api/v1/checkout/draft';

/** The buyer session's draft, or `null` when there is none: never written, cleared or expired. */
export async function readCheckoutDraft(sessionCookie: string): Promise<CheckoutDraft | null> {
  return apiGetAuthed<CheckoutDraft | null>({ path: PATH, sessionCookie });
}

/** Replaces the buyer session's draft. Throws when the backend does not keep it. */
export async function writeCheckoutDraft(sessionCookie: string, draft: CheckoutDraft): Promise<void> {
  await apiMutate<CheckoutDraft>({ method: 'PUT', path: PATH, body: draft, sessionCookie });
}

/** Drops the buyer session's draft. */
export async function clearCheckoutDraft(sessionCookie: string): Promise<void> {
  await apiMutate<never>({ method: 'DELETE', path: PATH, sessionCookie });
}
