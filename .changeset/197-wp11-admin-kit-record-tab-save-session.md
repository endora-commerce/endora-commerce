---
"@endora-commerce/admin-kit": minor
---

A contributed record tab can join its host's one Save (`specs/197-universal-record-tabs/`, WP-11,
layer 2a). Additive; a host or contribution that uses none of it behaves as before.

- `useRecordTabZone`'s `renderPanel(id)` tells the save session which tab the panel is: a
  participant registered inside it with `useSaveParticipant` records that tab.
- `useSaveSession()` gains `tabOf(partId): string | null` — the contributed tab a participant lives
  on, or `null` for a host-owned section and a stack zone's part. A host's **Show** handler selects
  it, when it is not `null`, before its own zone-to-tab mapping.
- `RecordTabZoneItem` gains `unsaved?: string`: the `core` words "unsaved changes" while a counted
  participant of that tab holds a change, absent otherwise. It is set only when the zone props carry
  a live `saveSession`. Spread it into `TabItem.unsaved`, which draws the dot and adds the words to
  the tab's accessible name.
- `RecordTabZoneOptions` gains `panelKey?: string | number`, which keys the selected contributed
  panel: pass the key the host bumps on discard-and-reload, so the panel remounts and re-reads.
