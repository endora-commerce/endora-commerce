---
'@endora-commerce/mod-catalog': patch
---

The audit log entry of a category edit now names the custom fields whose value changed, in `changedCustomFields`, without their values. Until now an edit of custom fields alone recorded an entry that showed no change.
