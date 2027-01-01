import type {
  CommunicationConsentProofEnding,
  CommunicationConsentProofKind,
  CommunicationConsentProofLookupReason,
  CommunicationConsentProofSource,
  NewsletterConsentType,
} from '@endora-commerce/contracts';
import { defineEnumLabels } from '@endora-commerce/admin-kit/lib';

export const proofReasonLabels = defineEnumLabels<CommunicationConsentProofLookupReason>({
  customer_request: 'proofs.reason.customerRequest',
  complaint: 'proofs.reason.complaint',
  authority_request: 'proofs.reason.authorityRequest',
  legal_claim: 'proofs.reason.legalClaim',
});

export const proofSourceLabels = defineEnumLabels<CommunicationConsentProofSource>({
  checkout: 'proofs.source.checkout',
  account: 'proofs.source.account',
  'cms-block': 'proofs.source.cmsBlock',
  storefront: 'proofs.source.storefront',
  registration: 'proofs.source.registration',
  admin: 'proofs.source.admin',
  api: 'proofs.source.api',
});

export const proofKindLabels = defineEnumLabels<CommunicationConsentProofKind>({
  account: 'proofs.kind.account',
  newsletter: 'proofs.kind.newsletter',
});

export const proofTypeLabels = defineEnumLabels<NewsletterConsentType>({
  privacy: 'proofs.type.privacy',
  marketing: 'proofs.type.marketing',
  terms: 'proofs.type.terms',
});

export const proofEndingLabels = defineEnumLabels<CommunicationConsentProofEnding>({
  email_link: 'proofs.ending.emailLink',
  account: 'proofs.ending.account',
  sender_changed: 'proofs.ending.senderChanged',
  anonymized: 'proofs.ending.anonymized',
  unsubscribed: 'proofs.ending.unsubscribed',
  subscriber_deleted: 'proofs.ending.subscriberDeleted',
});
