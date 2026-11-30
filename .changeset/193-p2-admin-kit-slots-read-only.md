---
'@endora-commerce/admin-kit': minor
---

**`useDeclaredForm` gains `slotsReadOnly` and `discardSlots()`** (`specs/193-admin-form-extensions/` WP-P2, FR-127). Additive only.

- `slotsReadOnly: true` makes every slot field read-only, and never submitted, while the host's own fields follow `readOnly` — for a host whose slot values are written at one level of its record alone (the product editor below Global), or whose read of them has not answered.
- The controller's `discardSlots()` drops every staged slot value and its error, so the slots show the host read's values again — for a host's Discard.
