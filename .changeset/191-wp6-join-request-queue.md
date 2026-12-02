---
'@endora-commerce/mod-organizations': minor
---

**The operator's queue of join requests** (`specs/191-membership-join-requests/`, WP-6, issue #1832).

- **Permissions:** `organizations:read-join-requests` (*View organization join requests*, requires `customers:read`) and `organizations:decide-join-requests` (*Approve and reject organization join requests*, requires the read code). Neither is in a predefined role, so grant them to the roles that moderate registrations.
- **Admin API:** `GET /api/v1/admin/organization-join-requests` (`state`, `routing`, `organizationId`, `sort`, `page`, `pageSize`; pending requests, oldest first, by default) and `GET …/:id` need the read code. `GET …/:id/placements`, `POST …/:id/approve` (`{ placementOrganizationId?, organizationRoleId?, expectedVersion }`) and `POST …/:id/reject` (`{ reason?, expectedVersion }`) need the decide code. A request whose company the operator does not reach answers `404`. An operator decides whatever the routing.
- **Admin UI:** the queue at `/organizations/join-requests` has filters, a detail drawer showing *Placed in* for an approved request, and approve and reject dialogs. The approve dialog offers a *Place in* choice only when more than one placement is listed. The page also adds a sidebar entry and the palette action `open-organization-join-requests`. The Organization detail's members section links to its pending requests.
- **Bell:** the operator's in-app notification for a request waiting on an operator now opens that request in the queue (`/organizations/join-requests?request=<id>`) instead of the company's detail.
