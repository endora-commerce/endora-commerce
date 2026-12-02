---
'@endora-commerce/mod-organizations': minor
---

**Join requests: notices** (`specs/191-membership-join-requests/`, WP-4, issue #1832). They are sent after each join-request Command commits, from its outbox row.

- **Routed to the company** (on submit, or on a port request for an address that is already confirmed): every active Administrator of the company gets `organization_join_request_received`, each in their own language. Administrators of a branch are never told.
- **Routed to the operator:** one admin bell entry (`organizations.join_request_queued`), when `admin_notifications` is present.
- **Approved, rejected or expired:** the registrant gets `organization_join_request_approved`, `_rejected` (with the reason, when one was given) or `_expired`. Where `customer_notifications` is present, they also get an entry in the storefront notification centre. The approved notice names the Organization the person joined and, for a branch, the company it is part of. A withdrawal tells nobody.
- Four new transactional e-mails with en and pl defaults, editable by the operator. The module declares a new non-binding edge `degrades-without customerNotificationRecordPort`.
