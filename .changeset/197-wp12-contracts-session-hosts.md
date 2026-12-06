---
"@endora-commerce/contracts": minor
---

The product editor, the organization detail and the customer detail offer their one Save to the
tabs other modules add (`specs/197-universal-record-tabs/`, WP-12, layer 2a).

- `ProductEditorTabZoneProps` gains the required `saveSession: EditorSaveSessionHandle`.
- `organization.detail.tabs` takes `OrganizationDetailZoneProps` (`organizationId`, `saveSession`)
  and `customer.detail.tabs` takes `CustomerDetailZoneProps` (`customerId`, `saveSession`) in
  `AdminZonePropsMap`. `OrganizationDetailSalesZoneProps` stays the props of
  `organization.detail.sales` and does not change.
- `RECORD_TAB_HOSTS` sets `saveSession: true` on the three hosts.
- A contributed panel takes part in the host's Save by passing `props.saveSession` to
  `useSaveParticipant` from `@endora-commerce/admin-kit/lib`. A panel that does not call it saves
  its own data immediately, as before.
- Code that builds these zones' props, such as a test harness that renders a panel, now passes a
  `saveSession` handle.
