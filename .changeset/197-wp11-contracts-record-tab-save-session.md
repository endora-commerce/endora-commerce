---
"@endora-commerce/contracts": minor
---

A record-tab host declaration can say that its zone carries the host's save session
(`specs/197-universal-record-tabs/`, WP-11, layer 2a). Additive; nothing is renamed or removed.

- `RecordTabHostDeclaration` gains the optional `saveSession?: boolean`. `true` means the zone's
  props carry `saveSession: EditorSaveSessionHandle`, so a contributed panel may join the host's one
  Save through `useSaveParticipant` from `@endora-commerce/admin-kit/lib`. Absent or `false` means
  the host has no session, and a contributed panel there writes immediately. A type test in the
  package holds every `RECORD_TAB_HOSTS` entry's flag equal to its zone props carrying the handle.
- `product.editor.tabs`, `organization.detail.tabs` and `customer.detail.tabs` set it (WP-12);
  `opportunity.detail.tabs` edits inline, has no session and does not.
