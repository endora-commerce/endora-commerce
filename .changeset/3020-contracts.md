---
"@endora-commerce/contracts": minor
---

`secretReencryptionRegistry` lets a module have the values it keeps under `SETTINGS_SECRET_ENCRYPTION_KEY` re-encrypted by `settings reencrypt-secrets`. New schemas and error codes describe the search for the proof of an anonymised customer's e-mail consents (#3020). `OrderReadPort` has an optional `findIdsByBusinessId`, the orders with exactly one number; without it a proof is not searched for by order.
