---
"@endora-commerce/contracts": patch
"@endora-commerce/mod-customer-accounts": patch
"@endora-commerce/mod-mfa": patch
"@endora-commerce/mod-organizations": patch
---

The current password a signed-in customer types on the account screens is now checked against the sign-in attempt limit, under the account's e-mail address: changing the password (`POST /api/v1/me/password`) and switching two-step verification off with the password (`customerPasswordVerificationPort`). Wrong passwords there and at sign-in share one budget, and while its wait runs every check answers `429 CUSTOMER_AUTHENTICATION_THROTTLED` with `Retry-After`, as the sign-in form does. A device the account has signed in on keeps its own budget. `CustomerPasswordVerificationPort.verifyPassword` and `CustomerChangePasswordContext` gain an optional known-device origin; `CustomerPasswordVerificationService` now takes the throttle as a required second constructor argument.
