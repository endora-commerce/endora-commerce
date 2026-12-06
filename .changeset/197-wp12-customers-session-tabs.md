---
"@endora-commerce/mod-customers": minor
---

A tab other modules add to the customer detail can join the page's one Save
(`specs/197-universal-record-tabs/`, WP-12, layer 2a). A contributed panel that does not take part
behaves as before.

- The panel receives the page's `saveSession` beside `customerId`. A participant it registers with
  `useSaveParticipant` is counted in the page's Save and its leave prompt. Its write runs after
  the customer's custom fields.
- The contributed tab shows the unsaved marker while its participant holds a change. Profile's
  marker no longer counts a participant that lives on a contributed tab.
- In the save summary, **Show** for that participant opens its tab and focuses the first invalid
  field.
