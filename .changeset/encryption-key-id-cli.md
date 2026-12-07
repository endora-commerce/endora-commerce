---
"@endora-commerce/cli": patch
---

`endora new` writes `SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS` and `MFA_SECRET_ENCRYPTION_KEY_PREVIOUS` into the backend environment of the compose file it renders, empty by default, so an instance can rotate its encryption keys.
