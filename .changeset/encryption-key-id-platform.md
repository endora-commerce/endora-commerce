---
"@endora-commerce/platform": minor
---

Encrypted values carry a key id, and the reader accepts previous keys. A secret setting envelope now records `kid`, the first 8 hex characters of the SHA-256 of the key it was written under; `decryptSecretValue` and `SettingsService` also read under the keys in `SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS` (comma-separated, a new optional environment input), and an envelope naming a key id no configured key has throws `EncryptionKeyUnknown`. An envelope written before key ids is read under the current key, then each previous key. The kernel barrel publishes `EncryptionKeyRing`, `EncryptionKeyUnknown`, `EncryptionKeyInvalid`, `parseEncryptionKeyList`, `unreadableReason`, `ENCRYPTION_KEY_ID_RE`, `reencryptInBatches`, `parseReencryptionArgs`, `formatReencryptionReport`, `reencryptionHelp` and `reencryptSecretSettings`, which re-encrypts every stored secret setting value under the current key.
