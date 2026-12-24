import {
  PRODUCT_REVIEW_REQUEST_CONSENT_PURPOSE,
  translationLanguageOf,
  type CommunicationConsentPurpose,
} from '@endora-commerce/contracts';

const MODULE_ID = 'product_reviews';

/**
 * What a review-request e-mail is sent under, for `customer_accounts`' communication-consent register
 * (`specs/215-product-reviews/contracts/communication-consents.md` §1). The text is this module's
 * bundle copy with the deployment's wording; the register hashes and stores exactly that string.
 */
export function createReviewRequestPurpose(
  translate: (moduleId: string, key: string, language: string) => Promise<string>,
): CommunicationConsentPurpose {
  return {
    code: PRODUCT_REVIEW_REQUEST_CONSENT_PURPOSE,
    contributorModuleId: MODULE_ID,
    resolveText: ({ language }) => translate(MODULE_ID, 'requestConsent.text', translationLanguageOf(language) ?? 'en'),
    labelMessage: { scope: MODULE_ID, key: 'consentPurpose.reviewRequests.label' },
  };
}
