---
"@endora-commerce/test-kit": patch
---

The test server composes the settings reader with `SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS`, as the production composition does, so a test can read a secret setting written under a previous key.
