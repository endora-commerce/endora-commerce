---
"@endora-commerce/contracts": minor
---

The product editor becomes a record-tab host: a module may add a whole tab to its strip
(`specs/197-universal-record-tabs/`, WP-3). Additive; nothing is renamed or removed.

- `AdminZoneNameSchema` and `RECORD_TAB_ZONE_NAMES` gain `product.editor.tabs`. Contribute to it
  with `recordTabComponent('product.editor.tabs', …)` from `@endora-commerce/admin-kit`.
- New export `ProductEditorTabZoneProps`, the zone's props in `AdminZonePropsMap`: `productId`,
  `productType` (the product's type as a string, empty until the editor has read the product, so
  `match: { productType: 'configurable' }` narrows a tab to configurable products) and `scope`
  (`ScopeRef`, the editor scope the panel is shown at).
- `RECORD_TAB_HOSTS` gains `product.editor.tabs`: host `catalog`, reserved ids `details`,
  `attributes`, `pricing`, `variants`, `composite`, `media`, `inventory`, `links`, `channels`,
  `seo` and the retired aliases `attachments` and `scopes`; default tab `details`. A contributed
  tab claiming one of them is not drawn.
- `RecordTabZoneName` widens to include `product.editor.tabs`. Code that switches exhaustively over
  it gains a case.
