---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-quote-requests': minor
'@endora-commerce/admin-shell': patch
'@endora-commerce/mod-customers': patch
'@endora-commerce/mod-cms': patch
'@endora-commerce/page-builder-admin': patch
'@endora-commerce/mod-transactional-emails': patch
'@endora-commerce/mod-i18n': patch
'@endora-commerce/admin-kit': patch
'@endora-commerce/mod-product-visibility-rules': patch
'@endora-commerce/mod-crm': patch
'@endora-commerce/mod-projects': patch
'@endora-commerce/mod-tasks': patch
---

A read-only admin role can now read quote requests and is no longer offered controls the server
refuses (#3238).

- A new permission, **View quote requests** (`rfqs:read`), opens the quote request list, a quote
  request's page, its history, the pending-quotes tile and quote requests in the global search.
  Every admin `GET` route of the module accepts `rfqs:read` or `rfqs:handle`, except the quote PDF
  and the three that serve only the create screen (`create-defaults`, `party-candidates`,
  `branch-search`), which stay on `rfqs:handle`. A role holding only `rfqs:read` sees no write
  controls on the list or the quote request page; it can choose and apply the shared saved views,
  and cannot save or delete one. The command palette's quote request entry stays on
  `rfqs:handle`. Existing roles made by an operator do not get `rfqs:read` automatically: add it on
  the Roles screen.
- Product visibility treats `rfqs:read` as it treats `rfqs:handle`: an unmapped role holding
  either sees no products, on the quote's line data too, and the roles overview says so.
  `PRODUCT_VISIBILITY_FAIL_CLOSED_PERMISSIONS` lists both codes; the single
  `PRODUCT_VISIBILITY_FAIL_CLOSED_PERMISSION` stays as it was.
  The product visibility screens and the module's description now say "views or handles quote
  requests".
- The CRM, Projects and Tasks panels and links on a quote request read it with `rfqs:read` or
  `rfqs:handle`. Linking a quote request, the pickers that offer one to link, creating an
  opportunity linked to one and adding a task from its panel stay on `rfqs:handle`. The task list's
  filter by a linked record offers and names quote requests with `rfqs:read` or `rfqs:handle`:
  `GET /api/v1/admin/tasks/lookups/records` takes `purpose=link` (the default, as before) or
  `purpose=filter` (`TaskRecordLookupQuerySchema.purpose`).
- The saved-views control takes an `applyOnly` prop, `false` by default: the views are listed and
  applied, with no Save view or Delete view.
- A customer's page offers block, unblock, password reset, delete and restore only with
  `customers:manage`, Reset 2FA only with `mfa:reset`, and impersonation only with
  `customers:impersonate`.
- The Modules screen disables the module switch, with a reason, without
  `platform.modules.activate`, and no longer asks for the dashboard choices without it.
- A read-only CMS page editor no longer offers section presets, the row bar's layout and
  add-column actions, or a content slider's add and remove slide.
- The shared e-mail editor pane takes a `readOnly` prop, `false` by default. The transactional
  e-mail, block and template editors open it read-only, with a notice, for an operator without
  `transactional_emails:write`: no block palette, drag and drop, field edits, row layout actions,
  templates, Clear canvas, nor undo and redo shortcuts.
