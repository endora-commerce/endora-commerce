---
"@endora-commerce/contracts": minor
---

**Breaking.** The proof archive of e-mail consents holds newsletter consents as well as an account's (#3755). `CommunicationConsentProof` has `kind` (`account` or `newsletter`), `consentType`, `textRich` and `confirmedAt`, all `null` for an account's proof. For a newsletter proof `salesChannelId`, `senderName`, `notice` and `privacyPolicyUrl` may be `null`, `purposeCode` holds the consent's code and `source` is one of the newsletter's sources: a client that reads these fields as always set has to accept `null` now. `CommunicationConsentProofEnding` adds `unsubscribed` and `subscriber_deleted`. New: `communicationConsentProofKindSchema`, `communicationConsentProofSourceSchema`, and the types `CommunicationConsentProofRecord`, `CommunicationConsentProofArchiveOutcome` and `CommunicationConsentProofNotArchivedReason` that `consentProofArchivePort` in `@endora-commerce/mod-customer-accounts/ports` takes and answers.
