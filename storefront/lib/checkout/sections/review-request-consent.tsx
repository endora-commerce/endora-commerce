import type { CommunicationConsentWording } from '@endora-commerce/contracts';
import { ReviewRequestConsentField } from '../../../components/reviews/ReviewRequestConsentField';
import {
  CONSENT_FIELD,
  CONSENT_HASH_FIELD,
  readRequestConsentWording,
  recordCheckoutConsent,
} from '../../reviews/checkout-consent';
import { defineCheckoutSection } from './contract';

/**
 * `specs/215-product-reviews/` FR-064, FR-066 — the box for e-mails asking for a review, as a checkout
 * section (issue #2681). Its markup, its field names and its record are the ones it had before.
 *
 * It hands `order.place` nothing: the consent is recorded by its own route and Command after the
 * order exists, so a consent that cannot be recorded never costs the order, and the grant keeps the
 * request's language and channel.
 *
 * `buyerOnly` — a consent is the customer's own to give, so an administrator acting for them is not
 * asked, and neither is anybody the page cannot tell apart from them.
 */
export const reviewRequestConsentSection = defineCheckoutSection<CommunicationConsentWording>({
  id: 'product_reviews.requestConsent',
  order: 100,
  fields: [CONSENT_FIELD, CONSENT_HASH_FIELD],
  buyerOnly: true,
  load: ({ session, ctx }) => readRequestConsentWording(session, ctx),
  render: (wording, { t }) => <ReviewRequestConsentField wording={wording} t={t} />,
  afterPlaced: (fields, orderId, scope) => recordCheckoutConsent(fields, orderId, scope),
});
