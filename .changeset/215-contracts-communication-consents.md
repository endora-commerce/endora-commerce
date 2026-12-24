---
"@endora-commerce/contracts": minor
---

Adds the communication-consent shapes: the ports `CommunicationConsentPort` and `CommunicationConsentPurposeRegistryPort`, the purpose and grant types, the Zod schemas of the customer's list and of the withdrawal link, and the error codes `COMMUNICATION_CONSENT_TEXT_CHANGED`, `COMMUNICATION_CONSENT_PURPOSE_UNAVAILABLE` and `COMMUNICATION_CONSENT_LINK_INVALID`. Additive.

A consent holds on one sales channel and names its sender: `CommunicationConsentKey` addresses one, `CommunicationConsentWording` is everything the customer is shown, and `offeredOn` tells whether a channel can ask at all, `canBeAgreedTo` whether there is a wording to agree to in a language. `withdrawalToken` answers the consent's id with the token, for `emailSent`.
