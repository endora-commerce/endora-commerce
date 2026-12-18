---
'@endora-commerce/mod-settings': patch
---

Contributed setting write validators now run inside the Command that stores the value, on its transaction, which they receive as `em` (`SettingWriteValidationInput.em`). A refusal still writes nothing and records no audit entry, and it still comes before the version check. What changes is that a transaction-scoped lock a validator takes is now held until the value commits. `url_redirects.case_sensitive` relies on this, so that turning case sensitivity off cannot race a redirect saved with a case variant.

For a `secret` setting that also has a validator, a missing encryption key is now reported before the validator's refusal. No shipped validator answers for a `secret` setting.
