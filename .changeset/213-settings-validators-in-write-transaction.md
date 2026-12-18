---
'@endora-commerce/mod-settings': patch
---

A contributed setting write validator that declares `transactional: true` (`SettingWriteValidator.transactional`) now runs inside the Command that stores the value, on its transaction, which it receives as `em` (`SettingWriteValidationInput.em`). A transaction-scoped lock it takes is then held until the value commits. `url_redirects.case_sensitive` relies on this, so that turning case sensitivity off cannot race a redirect saved with a case variant.

Every other validator runs as before: ahead of the Command, with no transaction open and no `em`. In both cases a refusal writes nothing and records no audit entry, and it comes before the version check. For a `secret` setting whose validator is transactional, a missing encryption key is reported before that validator's refusal. No shipped validator of a `secret` setting is transactional.
