---
"@endora-commerce/contracts": minor
---

The customer detail becomes a record-tab host: a module may add a whole tab to its strip
(`specs/197-universal-record-tabs/`, WP-6). Additive; nothing is renamed or removed.

- `AdminZoneNameSchema` and `RECORD_TAB_ZONE_NAMES` gain `customer.detail.tabs`. Contribute to it
  with `recordTabComponent('customer.detail.tabs', …)` from `@endora-commerce/admin-kit`.
- New export `CustomerDetailTabZoneProps`, the zone's props in `AdminZonePropsMap`: `customerId`
  only. It carries no save session: a contributed tab saves its own data, immediately, outside the
  page's one Save.
- `RECORD_TAB_HOSTS` gains `customer.detail.tabs`: host `customers`, reserved ids `profile` and
  `activity`, default tab `profile`. A contributed tab claiming one of them is not drawn.
- `RecordTabZoneName` widens to include `customer.detail.tabs`. Code that switches exhaustively over
  it gains a case.
