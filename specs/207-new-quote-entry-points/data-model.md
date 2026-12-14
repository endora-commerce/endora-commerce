# Data model: New Quote Request from a Project and from an Organization

## No schema change

This feature has no migration, no new `@Entity()`, no new column, no new index and no new setting.

**Why none is needed**

- **The Project link already exists.** A Quote Request belonging to a Project is a
  `project_links` row (`packages/modules/projects/src/backend/entities/project-link.entity.ts`):
  - `project_id`, `record_kind = 'quote_request'`, `record_id`, `organization_id`;
  - `linked_by_admin_user_id`, `linked_at`.

  The existing Command `projects.project.link_add` writes it (`link-service.ts`). This feature
  writes it the same way and only that way (FR-009). Each field it needs is already there:
  - `linked_by_admin_user_id` carries the creating administrator (FR-009 "attributable");
  - the unique key on `(record_kind, record_id)` is the at-most-one guarantee (FR-010);
  - the foreign key into the Project's Organizations is the Organization rule (FR-006).
- **"Made from creating a Quote Request" is an audit fact, not a row fact.** It is recorded as
  `stateAfter.source = 'quote_request_origin'` on the `link_add` audit entry, through the
  module's existing `withCallerOptions`. This is the mechanism `projectCommandPort` callers
  already use (`specs/186-aggregate-ports/` D-293.6). A `link_source` column on `project_links`
  was considered and rejected: no read path needs it (Q-1 in research.md asks whether the
  history screen should show it, and even then it can be read from the audit entry the history
  already reads).
- **The origin is transient.** `{ type, id }` lives on the create request and on the
  `rfq.created_by_admin.v1` payload only. `quote_requests` does not store it, and this feature
  does not either. The spec's *Key Entities* adds one origin **type value**, `projects_project`,
  not a field.
- **The Organization entry stores nothing.** It is a link with a query string. The created
  Quote Request is the existing one, with its parties preset by the existing rules of
  `specs/199-quote-request-parties/`.
- **Tasks on the Quote Request** are the existing Task context links (`tasks`), unchanged.

## Entities touched (read or written, all existing)

| Entity | Owner | This feature |
| --- | --- | --- |
| `ProjectLink` (`project_links`) | `projects` | **written** by the existing `link_add` Command, from the new subscriber |
| `Project`, `project_organizations` | `projects` | read: visibility, reach, Organization match (existing `ProjectAccess` / `LinkService` reads) |
| `AuditLogEntry` | platform | written by the Command Bus: one `projects.project.link_add` per link, actor = creating admin, `stateAfter` = `{ linkId, recordKind, recordId, organizationId, source: 'quote_request_origin' }` |
| `QuoteRequest` | `quote_requests` | read through `quoteRequestReadPort` (the existing linked-record owner read); never written |

## Validation rules (from the spec, enforced by existing code unless marked new)

- The Project exists and is visible to and in reach of the **creating administrator**: **new**
  caller of the existing `ProjectAccess.canSeeAs`.
- The administrator holds `projects:write`: **new** check in the subscriber. It mirrors the
  route gate of `POST /projects/:id/links`.
- The administrator holds `rfqs:handle`: the existing `LinkService.#readable`, plus the explicit
  pre-check.
- The Quote Request's Organization is one of the Project's: the existing `LinkService.link`,
  checked again under the Project lock.
- The record is in no other Project: the existing unique key, plus the new `holderOf` read to
  make redelivery quiet.

## State transitions

None. A Quote Request's status is untouched. A link is either created once or not at all.
