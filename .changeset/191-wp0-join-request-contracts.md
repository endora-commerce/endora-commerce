---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-organizations': patch
'@endora-commerce/mod-customer-accounts': patch
---

**Contracts for membership moves and join requests** (`specs/191-membership-join-requests/`, WP-0, issues #1831 and #1832).

`@endora-commerce/contracts`:

- **Registration reply:** `registerOrganizationResponseSchema` is now a discriminated union on `outcome`. `POST /api/v1/organizations/register` answers `201` with `{ outcome: 'organization_registered', organization, customerAccount, emailVerificationSent }`, which is the previous body plus `outcome`. A later release adds `202` with `{ outcome: 'join_request_sent', customerAccount, emailConfirmationSent }`. That reply has no `organization` key, and a store sees it only when it switches the conflict policy to `join_request`. Both members are exported: `registerOrganizationRegisteredResponseSchema` and `registerOrganizationJoinRequestResponseSchema`. Narrow on `outcome` before you read `organization`.
- **Registration request and options:** `registerOrganizationRequestSchema` takes an optional `joinRequestNote` (trimmed, at most 500 characters). `registrationOptionsResponseSchema` gains `joinRequestsOffered`, which defaults to `false` when the server leaves it out.
- **Join requests:** the new `organization-join-requests.ts` holds the states (`ORGANIZATION_JOIN_REQUEST_STATES`, `ORGANIZATION_JOIN_REQUEST_OPEN_STATES`), the codes for origin, routing, operator reason, decided-by kind and the `NOT_APPROVABLE` issue, and the views `organizationJoinRequestViewSchema`, `registrantJoinRequestViewSchema`, `companyJoinRequestViewSchema` and `adminJoinRequestViewSchema`. It also holds the placement list `joinRequestPlacementListSchema`, the approve, reject and withdraw bodies, the policy schemas `RegistrationConflictInputSchema` and `RegistrationConflictVerdictSchema`, the events `organization.join_request.created.v1` and `organization.join_request.decided.v1`, and the port interface `OrganizationJoinRequestPort` (container name `organizationJoinRequestPort`).
- **Hookable actions:** six new refs in `ORGANIZATION_HOOKABLE_ACTIONS`: `joinRequestCreate` and `joinRequestApprove` (`beforeCommit` and `afterCommit`), and `joinRequestSubmit`, `joinRequestReject`, `joinRequestWithdraw` and `joinRequestExpire` (`afterCommit` only). Their data types are `OrganizationJoinRequestHookData` and `OrganizationJoinRequestOutbox`.
- **Error codes:** `ORGANIZATION_JOIN_REQUEST_LIMIT`, `ORGANIZATION_JOIN_REQUEST_OPEN`, `ORGANIZATION_JOIN_REQUEST_DECIDED` and `ORGANIZATION_JOIN_REQUEST_NOT_APPROVABLE`. `REGISTRATION_CONFLICT_CHANGED` comes with the registration branch, which raises it.
- **Membership:** `membershipChangeSourceSchema` is now the same schema as `aggregateCommandSourceSchema` (same regex). `MEMBERSHIP_CHANGE_SOURCES` gains `personalOrganizationRepair`. The new `MembershipDetachInput` and `MembershipDetachCommandInput` types and `MembershipPort.detachToPersonal` are added, and `MembershipPort.changeCommand` also accepts a detach.
- **Account creation:** `PreparedCustomerAccountCreate.customerAccountId` is a new **required** field. It holds the id the prepared account will be written with. An implementation of `customerAccountMemberCommandPort` outside this repository must supply it.
- **Deprecated** (removal no earlier than the release after this one): `CustomerAccountLifecycleWritePort.setOrganization` is replaced by `MembershipPort.changeOrganization`. `CustomerAccountLifecycleWritePort.detachToPersonalOrganization` and `CustomerAccountMemberWritePort.attachToOrganization` are replaced by `MembershipPort.detachToPersonal`. `CustomerAccountOrganizationMoveInput.actorAdminUserId` is ignored: the move's actor is the ambient one.

`@endora-commerce/mod-organizations`: the registration reply carries `outcome: 'organization_registered'`, and `GET /api/v1/organizations/registration-options` answers `joinRequestsOffered: false`. The four new error codes are declared and translated (en, pl).

`@endora-commerce/mod-customer-accounts`: `customerAccountMemberCommandPort.prepareCreate` assigns the account id when the creation is prepared, and returns it as `customerAccountId`.
