---
"@endora-commerce/mod-organizations": minor
---

A private customer is asked to verify their e-mail address (issue #3174).

- The new e-mail `customer_email_verification`, a template in English and Polish, goes out after a private registration and after an administrator changed the address, on the sales channel and in the language of the request or of the account.
- `POST /api/v1/me/email-verification/resend` sends it again: at most 5 e-mails an hour for one account and 5 for one address, with the same 202 in every case.
- A verification link proves the one address it was sent to. Links sent before the upgrade are refused.
- An unverified customer can do everything as before, and existing accounts get no e-mail on their own.
