---
"@endora-commerce/mod-api-keys": minor
---

An API key bound to a customer account works only while that account is active. While the account is blocked, deleted or anonymised, or belongs to another organization than the key, the key is refused with the same `401 UNAUTHORIZED` a revoked key gets. Blocking, deleting, removing the member from its organization and anonymising the account also revoke every active key bound to it, each recorded as `api_key.revoke` with `revokedBecause` `service_account_blocked` or `service_account_removed`; unblocking or restoring the account does not revive them. While `api_keys` is switched off nothing is revoked, and a key whose account is still withdrawn is refused once it is back on.
