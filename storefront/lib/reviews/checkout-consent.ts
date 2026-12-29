import { productReviewRequestConsentGrantSchema, type CommunicationConsentWording } from '@endora-commerce/contracts';
import { StorefrontApiError, type RequestContext } from '../api/client';
import type { ModulePresenceSet } from '../api/module-presence';
import { getRequestConsent, grantRequestConsent } from '../api/product-reviews';
import { settledWithin } from './product-reviews-read';

/**
 * The consent to e-mails asking for a review, at the checkout (`specs/215-product-reviews/`
 * contracts/storefront-rendering.md §7, FR-066). It is never the checkout's business: a consent that
 * cannot be read is not offered, and one that cannot be recorded is not given. Since issue #2681 it is
 * the checkout section `product_reviews.requestConsent` (`lib/checkout/sections/index.ts`): the host
 * gates its read on the module, waits for it half a second at most and reads a failure as nothing, as
 * it does every section's. The record never rejects and is not waited for longer than its bound.
 */

/** A checkout page that reads the consent itself waits for it this long (`readCheckoutConsent`). */
const READ_WAIT_MS = 500;
/** The placed order's buyer waits for this before the confirmation. */
const RECORD_WAIT_MS = 3_000;

export const CONSENT_FIELD = 'reviewRequestConsent';
/** The hash of the text the box was labelled with, so the consent recorded is the one that was read. */
export const CONSENT_HASH_FIELD = 'reviewRequestConsentTextHash';

interface Scope {
  readonly session: string;
  readonly ctx: RequestContext;
  readonly modules: ModulePresenceSet;
}

/** What the checkout offers: `null` where nothing is asked, or the customer agreed already. */
export async function readRequestConsentWording(session: string, ctx: RequestContext): Promise<CommunicationConsentWording | null> {
  const state = await getRequestConsent(session, ctx);
  return state.offered && !state.active ? state.wording : null;
}

/**
 * The consent as a 0.117.0 checkout page read it, presence and bound included: kept so that a shop's
 * unchanged copy of that page still builds and behaves as it did. The current page reads it through
 * the section host instead.
 */
export async function readCheckoutConsent({ session, ctx, modules }: Scope): Promise<CommunicationConsentWording | null> {
  if (!modules.isPresent('product_reviews')) return null;
  return await settledWithin(READ_WAIT_MS, readRequestConsentWording(session, ctx), null);
}

/** After the order is placed: records the ticked box, or logs by code that it was not recorded. */
export async function recordCheckoutConsent(formData: { get(name: string): FormDataEntryValue | null }, orderId: string, { session, ctx, modules }: Scope): Promise<void> {
  if (formData.get(CONSENT_FIELD) === null || !modules.isPresent('product_reviews')) return;
  const input = productReviewRequestConsentGrantSchema.safeParse({
    source: 'checkout',
    orderId,
    textHash: formData.get(CONSENT_HASH_FIELD),
  });
  const failure = input.success
    ? await settledWithin(
        RECORD_WAIT_MS,
        grantRequestConsent(session, ctx, input.data).then(
          () => null,
          (err: unknown) => (err instanceof StorefrontApiError ? err.code : 'UNAVAILABLE'),
        ),
        'TIMEOUT',
      )
    : 'VALIDATION_FAILED';
  // The code only: an error's message can hold the consent's text.
  if (failure !== null) console.warn('[reviews] a consent given at the checkout was not recorded', { orderId, code: failure });
}
