---
'@endora-commerce/mod-catalog': minor
'@endora-commerce/mod-crm': minor
'@endora-commerce/mod-customer-accounts': minor
'@endora-commerce/mod-orders': minor
'@endora-commerce/mod-organizations': minor
'@endora-commerce/mod-projects': minor
'@endora-commerce/mod-tasks': minor
'@endora-commerce/mod-quote-requests': minor
---

Issue #2672 — a write through these modules' aggregate ports records the caller's `source` as the audit entry's `callerSource`, no longer as `stateAfter.source`. A record field named `source` keeps its value (a CRM Opportunity's origin on `crm.opportunity.create`), and a removal written through a port records a `null` after-state again. Each module's own `withCallerOptions` copy is gone in favour of `@endora-commerce/platform/commands`.

- `quote_requests`: the admin Commands and the `assign` child of a buyer submission set `callerSource` (the hook's module id for `assign`); `source` is no longer a recorded audit key. A hook module id that is not a valid caller code is mapped to one (lower-cased, other characters replaced with `_`, leading non-letters dropped, at most 64 characters), so the buyer's submission is not refused for it.
- `orders`: the status-authorship reader takes an entry's `callerSource`, and falls back to `stateAfter.source` for entries recorded before 0.116.0.
- `customer_accounts`: `customer_account.set_preferred_language` keeps `source` in its state for `self_service` and `sign_in` only; another caller's code is the entry's `callerSource`.
- `catalog`: `product.scoped_values.import` keeps `source` in its states and sets `callerSource` as well.
- `projects`: the link a quote request's origin makes records `quote_request_origin` as `callerSource`.
- `crm`: the Opportunity history's `withoutCallerSource` now matters only for entries recorded before 0.116.0.
