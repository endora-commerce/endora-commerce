import type {
  CommunicationConsentProofEnding,
  CommunicationConsentProofLookupReason,
  CommunicationConsentSource,
} from '@endora-commerce/contracts';
import { defineEnumLabels } from '@endora-commerce/admin-kit/lib';

export const proofReasonLabels = defineEnumLabels<CommunicationConsentProofLookupReason>({
  customer_request: 'proofs.reason.customerRequest',
  complaint: 'proofs.reason.complaint',
  authority_request: 'proofs.reason.authorityRequest',
  legal_claim: 'proofs.reason.legalClaim',
});

export const proofSourceLabels = defineEnumLabels<CommunicationConsentSource>({
  checkout: 'proofs.source.checkout',
  account: 'proofs.source.account',
});

export const proofEndingLabels = defineEnumLabels<CommunicationConsentProofEnding>({
  email_link: 'proofs.ending.emailLink',
  account: 'proofs.ending.account',
  sender_changed: 'proofs.ending.senderChanged',
  anonymized: 'proofs.ending.anonymized',
});
