---
"@endora-commerce/mod-catalog": minor
---

A tab other modules add to the product editor can join the editor's one Save
(`specs/197-universal-record-tabs/`, WP-12, layer 2a). A contributed panel that does not take part
behaves as before.

- The panel receives the editor's `saveSession` beside `productId`, `productType` and `scope`. A
  participant it registers with `useSaveParticipant` is counted in the editor's Save, unsaved-change
  count and guard. Its write runs after the product's own write.
- The tab shows the unsaved marker (a dot, and "unsaved changes" in its accessible name) while its
  participant holds a change.
- In the save summary, **Show** for that participant opens its tab and focuses the first invalid
  field.
- **Reload** after a version conflict discards the participant's change with the rest, and the
  open panel remounts and reads its values again.
