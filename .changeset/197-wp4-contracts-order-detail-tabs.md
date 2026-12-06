---
"@endora-commerce/contracts": minor
---

The order detail becomes a record-tab host: a module may add a whole tab to its strip
(`specs/197-universal-record-tabs/`, WP-4). Additive; nothing is renamed or removed.

- `AdminZoneNameSchema` and `RECORD_TAB_ZONE_NAMES` gain `order.detail.tabs`. Contribute to it
  with `recordTabComponent('order.detail.tabs', …)` from `@endora-commerce/admin-kit`.
- Its props in `AdminZonePropsMap` are the existing `OrderDetailZoneProps`: `orderId` and no save
  session, because the order detail has no Save and a contributed panel writes immediately.
- `RECORD_TAB_HOSTS` gains `order.detail.tabs`: host `orders`, reserved ids `overview`,
  `payment`, `delivery` and `comments`; default tab `overview`. A contributed tab claiming one of
  them is not drawn.
- `RecordTabZoneName` widens to include `order.detail.tabs`. Code that switches exhaustively over
  it gains a case.
- `order.detail.payment`, the body of the screen's own Payment tab, is unchanged.
