---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-organizations': minor
---

**Join requests on the storefront: the registrant and company administrators** (`specs/191-membership-join-requests/`, WP-5, issue #1832).

`@endora-commerce/contracts`:

- **Lists:** `registrantJoinRequestResponseSchema` (`{ data: RegistrantJoinRequestView | null }`), `companyJoinRequestListQuerySchema` (`state` `pending` | `decided`, `page`, `pageSize` ≤ 100) with `companyJoinRequestListResponseSchema`, and `adminJoinRequestListQuerySchema` (`state` one state, `decided` or `all`; `routing`; `organizationId`; `sort` `createdAt` | `-createdAt`) with `adminJoinRequestListResponseSchema`. Each page carries `meta: { page, pageSize, total }`.
- **Members list:** `organizationMemberListResponseSchema` gains an optional `pendingJoinRequestCount`.

`@endora-commerce/mod-organizations`:

- **Registrant routes:** `GET /api/v1/me/join-request` answers the caller's latest request, open or decided in the last 30 days, or `null`. `POST /api/v1/me/join-request/:id/withdraw` takes `{ expectedVersion }`. Another account's request answers `404`. Neither reply names the company asked to be joined.
- **Company administrator routes** (the *Administrator* role, otherwise `403 FORBIDDEN`): `GET /api/v1/organizations/mine/join-requests`, `GET …/:id/placements`, `POST …/:id/approve` (`{ placementOrganizationId?, organizationRoleId?, expectedVersion }`) and `POST …/:id/reject` (`{ reason?, expectedVersion }`). They reach only requests addressed to the caller's own Organization and routed to its administrators. Roll-up widens where a person may be placed, never which requests an administrator decides.
- **Members list:** `GET /api/v1/organizations/mine/members` answers `pendingJoinRequestCount`.
- **Fix:** `organization_join_requests.decided_by_kind` is widened from `varchar(16)` to `varchar(32)` (migration `Migration20261201T154728OrganizationsJoinRequestDeciderKindLength`). Before the fix, a decision by a company administrator (`organization_administrator`) failed.
