---
"@endora-commerce/contracts": minor
---

The organization detail becomes a record-tab host: a module may add a whole tab to its strip
(`specs/197-universal-record-tabs/`, WP-5). Additive; nothing is renamed or removed.

- `AdminZoneNameSchema` and `RECORD_TAB_ZONE_NAMES` gain `organization.detail.tabs`. Contribute to
  it with `recordTabComponent('organization.detail.tabs', …)` from `@endora-commerce/admin-kit`.
- Its props in `AdminZonePropsMap` are the existing `OrganizationDetailSalesZoneProps`:
  `organizationId` and no save session, because a contributed panel saves its own data
  immediately and the page's one Save does not count it.
- `RECORD_TAB_HOSTS` gains `organization.detail.tabs`: host `organizations`, reserved ids
  `overview`, `members`, `commerce`, `tax` and `sales`; default tab `overview`. A contributed tab
  claiming one of them is not drawn.
- `RecordTabZoneName` widens to include `organization.detail.tabs`. Code that switches
  exhaustively over it gains a case.
- `organization.detail.sales`, the body of the screen's own Sales tab, is unchanged.
