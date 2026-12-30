import type { CheckoutSection } from './contract';
import { reviewRequestConsentSection } from './review-request-consent';

/**
 * The checkout sections **this template** ships (issue #2681). A shop adds its own and removes these
 * in `../local-sections.tsx`, never here; `./compose.ts` merges the two lists.
 */
export const TEMPLATE_CHECKOUT_SECTIONS: readonly CheckoutSection[] = [reviewRequestConsentSection];
