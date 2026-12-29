---
"@endora-commerce/contracts": minor
---

**Breaking.** `OrderReadPort` gains a required method, `findIdsByBusinessId(businessId)`: the ids of the orders with exactly that number, whatever its case. A hand-written implementation of the port adds it (#3020).

`secretReencryptionRegistry` lets a module have the values it keeps under `SETTINGS_SECRET_ENCRYPTION_KEY` re-encrypted by `settings reencrypt-secrets`. New schemas and error codes describe the search for the proof of an anonymised customer's e-mail consents.
