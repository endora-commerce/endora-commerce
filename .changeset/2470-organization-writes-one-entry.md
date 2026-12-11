---
'@endora-commerce/mod-organizations': minor
'@endora-commerce/mod-customer-accounts': minor
---

Issue #2470: three organization writes now record one audit entry each, the Command's, written in the write's transaction.

- Adding a member (`POST /api/v1/admin/organizations/:id/members`) records `customer_account.create` from `customer_accounts` only. The hand-written `customer_account.admin_create` entry is no longer recorded.
- `customer_account.create` names the keys of the custom fields an account was created with as `changedCustomFields`: never their values, and only when there are any. This holds for every caller: the admin member add, a business registration's first user and a join request. The outbox data of the hookable action is unchanged.
- Accepting an invitation runs the `organization.invite_accept` Command, which marks the invitation accepted and records the entry with it. The entry's state is unchanged: the new account and the role by id.
- A VAT validation runs the `organization.tax_id_validation` Command, which stores the validation row, the Organization's validation summary and an auto-filled legal name, and records the entry with them. The state is the provider and outcome codes and `appliedAutoFill`, which is now always a boolean.

`InvitationService` no longer takes an `auditLog` dependency, and `OrganizationTaxIdValidationService` takes a `commandBus` in place of its `auditLog`. The responses, status codes and permissions are unchanged. If you filter the audit log on `customer_account.admin_create`, filter on `customer_account.create` instead. Older entries keep their action.
