---
"@endora-commerce/mod-settings": minor
"@endora-commerce/mod-credentials": minor
"@endora-commerce/mod-product-feeds": minor
"@endora-commerce/mod-mfa": minor
---

Each module that stores encrypted values writes the key id with them, reads values written under a previous key, and declares a `reencrypt-secrets` operator command that re-encrypts its stored values under the current key in batches (`--dry-run`, `--batch-size=<n>`), reports how many were re-encrypted, already current and unreadable, and exits 1 when any is unreadable: `settings` (secret setting values), `credentials` (secret credential fields), `product_feeds` (stored feed tokens) read `SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS`; `mfa` (TOTP secrets) reads the new optional `MFA_SECRET_ENCRYPTION_KEY_PREVIOUS` and stores the key id as a `v2:<kid>:` prefix of the ciphertext, with no migration. A value naming a key id no configured key has is refused with a message naming that id.
