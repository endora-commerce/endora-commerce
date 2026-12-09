---
"@endora-commerce/mod-settings": minor
"@endora-commerce/mod-mfa": minor
---

Secret setting values and second-factor secrets open only where they are stored. `settings` writes a secret value set from the admin once per location — the platform-wide value, or each sales channel's row — each bound to that location. `mfa` writes each TOTP secret with a `v3:<kid>:` prefix bound to its enrolment, so a secret copied into another enrolment row fails to decrypt like a damaged one; rows with the `v2:<kid>:` prefix or no prefix keep reading. `settings reencrypt-secrets` and `mfa reencrypt-secrets` move values still in the earlier format to the current one, counting them as re-encrypted even under the current key; a second run reports 0. A value whose re-encryption does not open at its own location again is reported as unreadable and left as stored. No migration. A release before this one cannot read a value in the new format.
