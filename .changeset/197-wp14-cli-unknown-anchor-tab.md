---
"@endora-commerce/cli": minor
---

The admin-forms analysis reads a slot anchored to a contributed record tab
(`specs/197-universal-record-tabs/` FR-050, FR-053): `FormsSlotAnchor` gains `{ tab, position }`,
`FormsLayer` gains `recordTabs` (the layer's `zones` read as literal zone and tab id), and
`AdminFormsInput` an optional `recordTabHosts`. A new refusal, `unknown-anchor-tab`, reports a slot
anchored on a tab its own module does not contribute, or on a form the tab's host does not list in
`RECORD_TAB_HOSTS[…].slotForms`; a tab anchor at `before`/`after` is `position-anchor-mismatch`.
