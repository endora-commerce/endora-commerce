---
"@endora-commerce/mod-customer-accounts": minor
---

New register of a customer's consents to e-mails that need one, `customer_communication_consents`. No module of this version asks for such a consent, so nothing changes for customers until one does.

- A module declares its purpose on `communicationConsentPurposeRegistry` and uses `communicationConsentPort`: `state` (the text to show and its hash), `grant`, `activeAmong` (ask it right before sending) and `withdrawalToken` (for the link in the e-mail). Both are typed in `@endora-commerce/contracts`. The stored text is the one the customer was shown; a grant with the hash of another text is refused with `409 COMMUNICATION_CONSENT_TEXT_CHANGED`, and one from a session an administrator opened on the customer's behalf with `403 COMMUNICATION_CONSENT_ON_BEHALF_REFUSED`.
- A signed-in customer reads and withdraws at `GET /api/v1/me/communication-consents` and `DELETE /api/v1/me/communication-consents/:purposeCode`. The link in an e-mail withdraws without a sign-in at `POST /api/v1/communication-consents/withdraw`, with `/withdraw/check` to tell whether the link works; both are limited to 60 requests in ten minutes per visitor.
- A consent can be withdrawn while the module that asked for it is off. The anonymisation of an account deletes its consents and records their number as `communicationConsentCount`.
- Grants and withdrawals are the audited Commands `communication_consent.grant` and `communication_consent.withdraw`; their entries never hold the text.

**Upgrade note.** The migration creates one empty table. Changing `SESSION_COOKIE_SECRET` voids the withdrawal links already sent; the account page still withdraws. The limit per visitor needs the backend to trust the storefront as a proxy (`TRUSTED_PROXY_HOPS` or `TRUSTED_PROXY_ADDRESSES`), as other public routes do. The storefront serves the withdrawal pages under `/consent`; only the addresses under `/consent/withdraw` are taken, so a CMS page at `/consent` keeps working. You may add `consent` to the setting *Reserved page-slug segments* (`cms.reserved_slug_segments`) to keep editors off it.
