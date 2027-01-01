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
    resolveText: async ({ language, senderName, shopName }) => {
      const names: Record<string, string> = { '{company}': senderName, '{shop}': shopName };
      // In one pass, so a name that holds a placeholder is left as it is.
      return (await translate(MODULE_ID, 'requestConsent.text', translationLanguageOf(language) ?? 'en')).replace(
        /\{(?:company|shop)\}/g,
        (placeholder) => names[placeholder]!,
      );
    },
    labelMessage: { scope: MODULE_ID, key: 'consentPurpose.reviewRequests.label' },
  };
}
