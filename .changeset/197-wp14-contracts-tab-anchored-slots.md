---
"@endora-commerce/contracts": minor
---

A slot field can be anchored to a record tab its own module contributes
(`specs/197-universal-record-tabs/`, WP-14, layer 2b). Every existing anchor, layout and host
declaration behaves as before, but the anchor union widens, so read the first item if you narrow it.

- `AdminFieldContributionSchema.anchor` accepts a third variant, `{ tab: '<tabId>', position:
  'start' | 'end' }`, where `<tabId>` follows the record-tab id pattern. `FormLayoutSlot['anchor']`
  widens with it. **A consumer that narrows the anchor with `'field' in anchor` and treats the
  else branch as a section anchor now misreads a tab anchor**: test `'tab' in anchor` (or
  `'section' in anchor`) explicitly and handle the new case.
- `RecordTabHostDeclaration` gains `slotForms?: readonly string[]`: the declared forms whose slot
  fields may be anchored to a contributed tab on that host. `RECORD_TAB_HOSTS` lists
  `organization.edit` on `organization.detail.tabs`, `customer_account.edit` on
  `customer.detail.tabs` and `product.edit` on `product.editor.tabs`.
- `formTabLayout({ tab, slots, hidden?, values? })` lays out the slots on one tab: `start` before
  `end`, then weight, module id and key, each slot followed by its own module's slots anchored on
  it, as in a section. `formLayout` never places a tab-anchored slot in a section.
- `formLayoutSlotTab(wireKey, slots)` names the tab a slot is laid out on, following its own
  module's anchor chain, or `null`.
