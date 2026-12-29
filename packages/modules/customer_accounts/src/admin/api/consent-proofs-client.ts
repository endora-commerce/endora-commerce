import type {
  CommunicationConsentProofLookupBody,
  CommunicationConsentProofLookupResult,
  CommunicationConsentProofSearchOptions,
} from '@endora-commerce/contracts';
import { apiClient } from '@endora-commerce/admin-kit/lib';

const BASE = '/api/v1/admin/communication-consent-proofs';

/** The proof archive (`specs/215-product-reviews/contracts/consent-proofs.md` §4). */
export const consentProofsClient = {
  searchOptions(): Promise<CommunicationConsentProofSearchOptions> {
    return apiClient.get<{ data: CommunicationConsentProofSearchOptions }>(`${BASE}/search-options`).then((r) => r.data);
  },
  lookup(body: CommunicationConsentProofLookupBody): Promise<CommunicationConsentProofLookupResult> {
    return apiClient.post<{ data: CommunicationConsentProofLookupResult }>(`${BASE}/lookup`, body).then((r) => r.data);
  },
};
