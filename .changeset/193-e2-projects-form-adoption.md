---
'@endora-commerce/mod-projects': minor
---

**Projects adopts admin form extensions** (`specs/193-admin-form-extensions/` WP-E2, FR-013, FR-015, FR-080, FR-081; D-300.64 to D-300.67).

- The manifest declares `fieldSets: [PROJECT_FIELD_SET]` and `adminForms: [project.create]`. The backend registers `projects.project.create` and `projects.project.update` as the field set's writers with `ctx.fieldSets`, writing nothing a rule could hold: the set is presentation only, and the writers are what slot modules ride on.
- `POST /api/v1/admin/projects` hands `extensions` to `projects.project.create`; `PATCH /api/v1/admin/projects/:id` hands it to `projects.project.update` alone, the first of the edit's Commands, so a slot's refusal leaves nothing written. A key no present hook module claims is answered `422 COMMAND_EXTENSION_UNCLAIMED` before anything is written.
- **A `PATCH` carrying `extensions` now runs `projects.project.update` even when it names no core field** (D-300.65). It takes the row lock, holds the body's `version` (`409 PROJECT_CHANGED`) and advances it, records one `projects.project.update` entry, and hands the hooks `changedFields: []`. An empty `extensions: {}` does the same. A `PATCH` without `extensions` behaves as before.
- `GET` and `PATCH /api/v1/admin/projects/:id` serve `?extensions=<moduleId>[,…]`: each requested module's `adminReads` side-table value, keyed by module, or `null`. An absent or switched-off module's key is omitted. Without the parameter the answer is unchanged.
- *New project* renders the Project's own fields through the admin kit's declared form, so a module may add a slot field at an anchor and its value is saved in the create's one request. Effective overrides (label, help, placeholder, position) apply. With no slot and no override, the screen is unchanged. The Project page's slot fields follow in a later change.
