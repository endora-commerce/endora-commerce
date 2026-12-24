---
'@endora-commerce/mod-newsletter': minor
'@endora-commerce/contracts': minor
---

A newsletter sign-up made while registering belongs to the new customer account. `POST /api/v1/me/newsletter/subscribe` takes `source: 'registration'`, which records the consents with that source and keeps the channel of the request.

An address that is subscribed already is linked to an account when the account's e-mail is verified, or when the confirmation link sent for its sign-up is followed; a subscriber of another account is never moved. Until then the account's newsletter page shows what its own sign-up was answered, and unsubscribing there takes back that sign-up.
