---
'@endora-commerce/contracts': minor
---

**Breaking.** `CustomerAccountReadPort` gains two required methods, `listDueForHistoryRedaction(version, limit)` and `hasDueForHistoryRedaction(version)`, and `CustomerAccountCommandPort` gains one, `recordHistoryRedaction(id, version, options?)` (#3585). With them, the retention sweep redacts the history of accounts anonymized under older redaction rules again. A hand-written implementation of either port must add the methods. A replacement port that keeps no version answers an empty list from `listDueForHistoryRedaction`, `false` from `hasDueForHistoryRedaction`, and the account record unchanged from `recordHistoryRedaction`; the sweep then redacts no older account again. `CUSTOMER_ACCOUNT_AUDIT_KEEP_KEYS` also keeps `communicationConsentCount` and `historyRedactionVersion`, two numbers a `customer_account` audit entry records after the account's history is redacted. A later re-redaction therefore keeps them.
