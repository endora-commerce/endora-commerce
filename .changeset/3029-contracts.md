---
"@endora-commerce/contracts": minor
---

`TransactionalEmailSendInput` and `EmailMailerSendInput` take an optional `listUnsubscribe: { url }`, the address of a mail program's own unsubscribe button, typed as `EmailListUnsubscribe`. New constants: `LIST_UNSUBSCRIBE_ONE_CLICK_BODY` (`List-Unsubscribe=One-Click`, RFC 8058) and `COMMUNICATION_CONSENT_ONE_CLICK_PATH` (`/consent/withdraw/one-click`), the storefront address that withdraws a consent on a one-click POST (#3029).
