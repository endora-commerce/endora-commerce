---
'@endora-commerce/mod-customer-accounts': minor
'@endora-commerce/mod-customers': patch
'@endora-commerce/mod-organizations': patch
---

**Membership moves are one audited Command on every path** (`specs/191-membership-join-requests/`, WP-1, issue #1831).

`@endora-commerce/mod-customer-accounts`:

- `membershipPort.detachToPersonal({ customerAccountId, source })` moves an account to its own personal Organization as its Administrator. If that Organization does not exist yet, it is created in the same transaction. It runs `customer_account.organization.change` in the new mode `detach_to_personal`. That mode refuses to move the last active administrator out of a company (`409 ORG_OWNER_DEPLETION`). An account that is already in its own personal Organization is returned with `changed: false`, and nothing is written or recorded.
- `customerAccountLifecycleWritePort.setOrganization` and `.detachToPersonalOrganization` (deprecated) now run the same Command with `source: 'operator'`. They record **`customer_account.organization.change`** with `mode` and `source`, and no longer the hand-written `customer_account.organization_assigned` / `customer_account.organization_unassigned` entries. Entries written before keep their old action names. Both methods ignore `actorAdminUserId`: the actor is the one in the current context. `detachToPersonalOrganization` no longer reads its `personalOrganizationId` and `organizationRoleId` arguments, because the Command finds the account's own personal Organization and its Administrator role. A move now also announces `customer_account.organization_changed.v1`, and command hooks on that action now run for these moves.
- The customer-account audit allowlist now includes `mode` and `mergeId`.

`@endora-commerce/mod-customers`: the admin *Assign to organization* and *Unassign* actions run `membershipPort` (`source: 'operator'`). The routes and the screen are unchanged. **Behaviour change:** *Assign* now also refuses to move a company's last active administrator into another Organization (`409 ORG_OWNER_DEPLETION`), as *Unassign* already did. The duplicate depletion check in this module is removed.

`@endora-commerce/mod-organizations`: when `personalOrganizationPort.ensureForCustomerAccount` repairs an account whose Organization row is missing, it now uses `membershipPort.detachToPersonal` with `source: 'personal_organization_repair'`. That is one recorded Command instead of a provisioning write followed by the unaudited `attachToOrganization`. The manifest acknowledges the `membershipPort` edge to `customer_accounts`.

**Upgrade note:** audit-log readers, reports and hooks that filter on `customer_account.organization_assigned` or `customer_account.organization_unassigned` must also match `customer_account.organization.change`. Its `stateAfter.mode` is `move` or `detach_to_personal`.
