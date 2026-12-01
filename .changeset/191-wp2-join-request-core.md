---
'@endora-commerce/mod-organizations': minor
---

**Join requests: storage, Commands and server-side port** (`specs/191-membership-join-requests/`, WP-2, issue #1832). Nothing reaches a registrant or an administrator yet. The registration branch, the notices and the storefront and admin screens come in later releases. With the default settings, no request is ever created.

- **Table** `organization_join_requests`, created by migration `Migration20261201T090839OrganizationsJoinRequests`. A request belongs to the Organization it asks to join. An account can have only one open request, and a second one is refused with `409 ORGANIZATION_JOIN_REQUEST_OPEN`. Only an approved request records the placement and the granted role.
- **Commands:** `organization.join_request.create`, `.submit`, `.approve`, `.reject`, `.withdraw` and `.expire`. Each one is hookable, as declared in the manifest, and records one audit entry with names and codes only. That entry never holds the note, the typed company name, the rejection reason or the placement's id. An approval records `placement: 'target' | 'branch'`. `organization.join_request.erase_texts` is not hookable.
- **Approval** can place the person in the target or in one of its live, active branches. A company administrator can choose a branch only with roll-up, and an operator only within their reach. A server-side caller can choose any branch. The move itself is the membership Command `customer_account.organization.change`, run as a child with `source: 'join_request'`. A blocked branch is refused with `409 ORGANIZATION_JOIN_REQUEST_NOT_APPROVABLE` and the issue `placement_not_active`. A branch that is not eligible, or a role that does not belong to the placement, is refused with `404`.
- **Port** `organizationJoinRequestPort`: `requestToJoin`, `approve`, `listPlacements`, `reject`, `withdraw` and `findOpenForAccount`. It checks no permission, so the caller is responsible for authority.
- **Events:** `organization.join_request.created.v1` and `organization.join_request.decided.v1`. The decided event carries `placementOrganizationId`.
- **Settings:** `organizations.join_requests.decided_by` (`organization_administrators` by default, or `operator`), `.expiry_days` (14, from 1 to 90) and `.daily_limit_per_organization` (20, from 1 to 1000). A stored value outside its range is read as the default. The daily limit returns `429 ORGANIZATION_JOIN_REQUEST_LIMIT` and counts requests per UTC day.
- **Subscribers:** a request's free texts are erased when its account is anonymised. An open request is withdrawn when the account moves to another Organization by any other path.
- **Worker:** a BullMQ sweep runs every 15 minutes and expires overdue open requests (`organizations.join_request_expiry.sweep`).
- The package now declares `bullmq` and `ioredis` as peer dependencies.
