---
"@endora-commerce/admin-kit": minor
"@endora-commerce/mod-i18n": patch
---

Add optional `dirtyCount` to `StickyFormActions` and `UnsavedChangesHint` for a pluralised
unsaved-changes hint. `StickyFormActions` accepts the count without `dirty` or a
`SaveSessionProvider`. A supplied count takes precedence over `dirty`: positive counts show
the number of unsaved changes, and zero leaves the polite live region mounted and empty.
Callers that omit the count retain their existing behaviour.

Ship the corresponding `core` translation keys, `form.unsavedChanges.count.*`, in English
and Polish. Existing `saveSession.action.count.*` Save button labels are unchanged.
