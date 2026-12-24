import type { ReactNode } from 'react';
import type { CommunicationConsentWording } from '@endora-commerce/contracts';
import type { Translator } from '../../lib/i18n/messages';
import { CONSENT_FIELD, CONSENT_HASH_FIELD } from '../../lib/reviews/checkout-consent';

/**
 * The checkout's box for e-mails asking for a review (`specs/215-product-reviews/` FR-064): never
 * ticked beforehand, never required, and in a group of its own, so no other agreement carries it.
 */
export function ReviewRequestConsentField({
  wording,
  t,
}: {
  wording: CommunicationConsentWording;
  t: Translator;
}): ReactNode {
  return (
    <fieldset className="m-0 border-0 p-0">
      <legend className="p-0 font-semibold">{t('reviews.requests.checkoutLegend')}</legend>
      <input type="hidden" name={CONSENT_HASH_FIELD} value={wording.textHash} />
      <ConsentBox name={CONSENT_FIELD} wording={wording} t={t} />
    </fieldset>
  );
}

/**
 * One box labelled with the consent's own text; the whole text is its target. What the customer has to
 * know and does not agree to stands under it.
 */
export function ConsentBox({
  name,
  wording,
  ticked = false,
  t,
}: {
  name: string;
  wording: CommunicationConsentWording;
  ticked?: boolean;
  t: Translator;
}): ReactNode {
  const noticeId = `${name}-notice`;
  return (
    <div>
      <label className="flex min-h-touch items-start gap-2 py-[10px]">
        <input type="checkbox" name={name} defaultChecked={ticked} aria-describedby={noticeId} className="mt-[3px] shrink-0" />
        <span className="min-w-0 whitespace-pre-line [overflow-wrap:anywhere]">{wording.text}</span>
      </label>
      <ConsentNotice id={noticeId} wording={wording} t={t} />
    </div>
  );
}

/** How to withdraw, who controls the data, and the privacy policy, in a new tab so that no form is lost. */
export function ConsentNotice({ id, wording, t }: { id: string; wording: CommunicationConsentWording; t: Translator }): ReactNode {
  return (
    <p id={id} className="m-0 whitespace-pre-line text-[13px] text-fg-soft [overflow-wrap:anywhere]">
      {wording.notice}{' '}
      <a href={wording.privacyPolicyUrl} target="_blank" rel="noopener noreferrer" className="inline-block py-[4px] underline">
        {t('communicationConsents.privacyPolicy')}
      </a>
    </p>
  );
}
