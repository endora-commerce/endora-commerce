---
"@endora-commerce/contracts": minor
---

The customer detail becomes a record-tab host: a module may add a whole tab to its strip
(`specs/197-universal-record-tabs/`, WP-6). Additive; nothing is renamed or removed.

- `AdminZoneNameSchema` and `RECORD_TAB_ZONE_NAMES` gain `customer.detail.tabs`. Contribute to it
  with `recordTabComponent('customer.detail.tabs', …)` from `@endora-commerce/admin-kit`.
- Its props in `AdminZonePropsMap` are the existing `CustomerDetailZoneProps`: `customerId` and the
  page's `saveSession` (WP-12, layer 2a).
- `RECORD_TAB_HOSTS` gains `customer.detail.tabs`: host `customers`, reserved ids `profile` and
  `activity`, default tab `profile`. A contributed tab claiming one of them is not drawn.
- `RecordTabZoneName` widens to include `customer.detail.tabs`. Code that switches exhaustively over
  it gains a case.
