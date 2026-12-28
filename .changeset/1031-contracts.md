---
"@endora-commerce/contracts": minor
---

**Breaking.** `history` is now a reserved id of the `organization.detail.tabs` zone, because the organization page has a **History** tab of its own (#1031). A tab your module contributes there under that id is no longer drawn: choose another id for it. Also new: `ShortenedHistoryValue` and `isShortenedHistoryValue`, a long value a record history kept in part.
