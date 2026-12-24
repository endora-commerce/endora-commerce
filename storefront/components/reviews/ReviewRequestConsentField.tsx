import type { ReactNode } from 'react';
import type { ProductReviewRequestConsentState } from '@endora-commerce/contracts';
import type { Translator } from '../../lib/i18n/messages';
import { CONSENT_FIELD, CONSENT_HASH_FIELD } from '../../lib/reviews/checkout-consent';

/**
 * The checkout's box for e-mails asking for a review (`specs/215-product-reviews/` FR-064): never
 * ticked beforehand, never required, and in a group of its own, so no other agreement carries it.
 */
export function ReviewRequestConsentField({
  consent,
  t,
}: {
  consent: ProductReviewRequestConsentState;
  t: Translator;
}): ReactNode {
  return (
    <fieldset className="m-0 border-0 p-0">
      <legend className="p-0 font-semibold">{t('reviews.requests.checkoutLegend')}</legend>
      <input type="hidden" name={CONSENT_HASH_FIELD} value={consent.textHash} />
      <ConsentBox name={CONSENT_FIELD} text={consent.text} />
    </fieldset>
  );
}

/** One box labelled with the consent's own text; the whole text is its target. */
export function ConsentBox({ name, text, ticked = false }: { name: string; text: string; ticked?: boolean }): ReactNode {
  return (
    <label className="flex min-h-touch items-start gap-2 py-[10px]">
      <input type="checkbox" name={name} defaultChecked={ticked} className="mt-[3px] shrink-0" />
      <span className="min-w-0 whitespace-pre-line [overflow-wrap:anywhere]">{text}</span>
    </label>
  );
}
