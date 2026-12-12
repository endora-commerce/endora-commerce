---
'@endora-commerce/mod-organizations': minor
'@endora-commerce/mod-customer-accounts': patch
---

Issue #1382: two member writes on the organization screen now record one audit entry each, the Command's, written in the write's transaction. Before, the route also wrote a second entry by hand after the write had committed.

- Editing a member's profile (`PATCH /api/v1/admin/organizations/:id/members/:customerAccountId`) records `customer_account.update_profile` from `customer_accounts`: the names of the fields that changed and the operator. The hand-written `customer_account.admin_profile_update` entry is no longer recorded.
- Removing a member (`DELETE /api/v1/admin/organizations/:id/members/:customerAccountId`) records `customer_account.remove_member` against the Organization: the member by id and its role by id and kind. The hand-written `customer_account.admin_remove` entry, recorded against the member, is no longer recorded.

The responses, status codes and permissions are unchanged. If you filter the audit log on `customer_account.admin_profile_update` or `customer_account.admin_remove`, filter on `customer_account.update_profile` or `customer_account.remove_member` instead; for a removal, look it up on the Organization rather than on the member. Older entries keep their action.

`customer_accounts`' documentation no longer says that the member panel's profile edit and removal record a `customer_account.admin_*` entry of their own; only adding a member still does (`customer_account.admin_create`).
