---
"@endora-commerce/contracts": minor
---

New `ShortenedHistoryValue` and `isShortenedHistoryValue`: a long value a record history kept in part (#1031). The organization page has a **History** tab of its own, so `history` is now a reserved id of the `organization.detail.tabs` zone: a tab a module contributes there under that id is no longer drawn, and needs another id.
