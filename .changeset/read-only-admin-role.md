---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-quote-requests': minor
'@endora-commerce/admin-shell': patch
'@endora-commerce/mod-customers': patch
'@endora-commerce/mod-cms': patch
'@endora-commerce/page-builder-admin': patch
'@endora-commerce/mod-transactional-emails': patch
'@endora-commerce/mod-i18n': patch
---

A read-only admin role can now read quote requests and is no longer offered controls the server
refuses (#3238).

- A new permission, **View quote requests** (`rfqs:read`), opens the quote request list, a quote
  request's page, its history, the pending-quotes tile and quote requests in the global search.
  Every admin `GET` route of the module accepts `rfqs:read` or `rfqs:handle`, except the quote PDF,
  which stays on `rfqs:handle`. A role holding only `rfqs:read` sees no write controls on the list
  or the quote request page. Existing roles made by an operator do not get `rfqs:read`
  automatically: add it on the Roles screen.
- A customer's page offers block, unblock, password reset, delete and restore only with
  `customers:manage`, Reset 2FA only with `mfa:reset`, and impersonation only with
  `customers:impersonate`.
- The Modules screen disables the module switch, with a reason, without
  `platform.modules.activate`, and no longer asks for the dashboard choices without it.
- A read-only CMS page editor no longer offers section presets.
- The shared e-mail editor pane takes a `readOnly` prop, `false` by default. The transactional
  e-mail, block and template editors open it read-only, with a notice, for an operator without
  `transactional_emails:write`: no block palette, drag and drop, field edits, row layout actions,
  templates, Clear canvas, nor undo and redo shortcuts.
