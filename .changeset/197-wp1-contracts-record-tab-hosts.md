---
"@endora-commerce/contracts": minor
---

Record-tab zones gain host declarations, and a contributed tab id may carry its module's prefix
(`specs/197-universal-record-tabs/`, WP-1). Additive; nothing is renamed or removed.

- New export `RecordTabHostDeclaration`: `hostModule`, `reservedIds` (the host's own tab ids and
  every retired alias it still redirects) and `defaultTab` (where an unknown or hidden `?tab=`
  lands, a member of `reservedIds`).
- New export `RECORD_TAB_HOSTS`, one declaration per member of `RECORD_TAB_ZONE_NAMES`, typed
  `satisfies Record<RecordTabZoneName, RecordTabHostDeclaration>`. Its first entry is
  `opportunity.detail.tabs` (`crm`; `overview`, `links`, `events`, `notes`, `messages`,
  `attachments`, `history`; default `overview`).
- `RecordTabDeclarationSchema.id` now also accepts `<moduleId>.<localId>`, for example
  `quote_requests.notes`: the pattern is `^(_?[a-z][a-z0-9_]*\.)?[a-z][a-z0-9-]{0,31}$`, at most
  96 characters. Every plain id that was valid stays valid, so an existing contribution needs no
  change. The prefixed form is the recommended convention for new contributed tabs, because it
  shows where a tab comes from; every character is RFC 3986 unreserved, so the id travels in
  `?tab=` unencoded.
