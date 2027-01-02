---
"@endora-commerce/mod-admin-actions": minor
---

The palette honours a manifest action's `audience` (#3964). `GET /api/v1/admin/admin-actions` leaves out an `audience: 'all-customers'` action for an administrator whose customer reach is restricted, read from the request's tenant scope on every request, so a reach restricted later takes effect on the next read. A reach that cannot be read, and a stored value this release does not know, leave the action out; an action without `audience` is served as before.

- The migration `Migration20270101T143157AdminActionsAudience` adds the nullable column `module_actions.audience`; the boot reconcile writes it from the manifests.
- `AdminActionsServiceDeps` and `AdminActionsModuleDeps` take an optional `seesEveryCustomer: () => boolean`. Without it, every action with an `audience` is left out.
- The module guide documents the field in English and Polish.
