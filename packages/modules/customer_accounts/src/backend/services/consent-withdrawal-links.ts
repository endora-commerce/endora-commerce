import { COMMUNICATION_CONSENT_LINK_TOKEN_MAX_LENGTH, isUuidShape } from '@endora-commerce/contracts';

/**
 * The token of a withdrawal link (`specs/215-product-reviews/contracts/communication-consents.md` §4):
 * the consent's id under the platform's purpose-bound seal, never a stored secret. The seal is
 * deterministic, so every e-mail about one consent carries the same link, and its key comes from the
 * session key, so rotating that key voids every link already sent.
 *
 * The seal is named by its shape: a module may not import the platform's composition subpath
 * (`check:platform-surface`). `returns` does the same for its guest links.
 */
export interface ConsentLinkSeal {
  seal(purpose: string, payload: string): string;
  /** The payload, or `null` for a token of another purpose or key, an altered one, garbage. */
  open(purpose: string, token: string): string | null;
}

export const CONSENT_WITHDRAWAL_PURPOSE = 'customer_accounts.consent-withdrawal.v1';

export interface ConsentWithdrawalLinks {
  token(consentId: string): string;
  /** The consent's id, or `null` for anything that is not a withdrawal token of this session key. */
  open(token: string): string | null;
}

export function createConsentWithdrawalLinks(seal: ConsentLinkSeal): ConsentWithdrawalLinks {
  return {
    token: (consentId) => seal.seal(CONSENT_WITHDRAWAL_PURPOSE, consentId),
    open: (token) => {
      if (token.length === 0 || token.length > COMMUNICATION_CONSENT_LINK_TOKEN_MAX_LENGTH) return null;
      const payload = seal.open(CONSENT_WITHDRAWAL_PURPOSE, token);
      return payload !== null && isUuidShape(payload) ? payload : null;
    },
  };
}
