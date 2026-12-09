# Contract: entry points into the Quote Request create screen, and the Project origin

No Zod schema, route, port or event shape changes. This document fixes the **values and
behaviours** the feature adds on top of published contracts, so that the builder, the reviewers
and the module docs read from one place.

Published contracts it relies on, all unchanged:
- `OriginReferenceSchema` (`packages/contracts/src/common.ts:150`);
- `RFQ_CREATED_BY_ADMIN_EVENT` and `RfqCreatedByAdminEventPayload`
  (`packages/contracts/src/quote-requests.ts:1202-1220`);
- `PROJECTS_EVENTS.RECORD_LINKED` and `ProjectRecordLinkEvent`;
- `AdminZoneProps<'organization.detail.sales'>` (`{ organizationId }`);
- the create screen's query string (`quote_requests/docs/quote_requests.md`, § create request).

---

## §1 Origin type `projects_project` (owned by `projects`)

| Field | Value |
| --- | --- |
| `origin.type` | `projects_project` |
| `origin.id` | a Project id (uuid) |
| Sent by | `/quote-requests/new?originType=projects_project&originId=<projectId>…`, opened from the Project screen (§3). Any admin create request may carry it; it is a claim. |
| Read by | `projects` only. `quote_requests` validates the shape and hands it on unread. `crm` answers `not-ours`. |

## §2 `projects`' handling of `rfq.created_by_admin.v1`

It is subscribed with `ctx.subscribe`, so nothing happens while `projects` is off.

The handler parses `origin` first. Only for `projects_project` does it enter
`enterSystemScope(<reason>)` and call the service; every other create returns at once, with no
scope and no escape-hatch record.

**Input**: `{ rfqId, organizationId, adminUserId, origin }`.

**Outcomes**:

| Outcome | When | Effect | Log |
| --- | --- | --- | --- |
| `not-ours` | `origin` null or `origin.type !== 'projects_project'` | none | none |
| `owner-absent` | `quote_requests` not present (decided, not caught) | none | none |
| `refused` | `adminUserId` null; Project not visible to / not in reach of that admin (missing, forged, other tenant, out of reach); merged-away (refused by `lockProject` at the write); admin lacks `projects:write` or `rfqs:handle`; record held by another Project; `LinkService.link` refused (`PROJECT_LINK_ORGANIZATION_MISMATCH`, `PROJECT_NOT_FOUND`, `PROJECT_RECORD_ALREADY_LINKED` race won by another Project, …) | none | one `warn`: `projects: a quote request named a project as its origin and was not linked to it`, fields `{ projectId, quoteRequestId, organizationId, adminUserId, reason, code?, statusCode?, details? }` |
| `already-linked` | the record is already linked to **this** Project (redelivery) — asked before the rights, and also a `PROJECT_RECORD_ALREADY_LINKED` race won by this Project | none | `info` (`PlatformLogger` has no `debug` level) |
| `linked` | every check passed | one `projects.project.link_add` Command (below); `RECORD_LINKED` emitted once after its commit | none beyond the Command's own |
| (owner went off mid-handler) | `ModuleDisabledError`, which is checked **before** `HttpError` because it extends it | none | rethrown; the bus isolates it (`check:port-catches`) |
| (unexpected error) | anything not an `HttpError` | none | one `error` with the error object; not rethrown |

**The write** runs under `withSystemScopeActingFor(adminUserId, <reason>)`:

```text
LinkService.link(projectId, { kind: 'quote_request', recordId: rfqId }, { source: 'quote_request_origin' })
```

**Audit entry**:
- `action: 'projects.project.link_add'`, `objectType: 'project'`, `objectId: projectId`;
- `actorAdminUserId: adminUserId`;
- `stateBefore: null`;
- `stateAfter: { linkId, recordKind: 'quote_request', recordId, organizationId, source: 'quote_request_origin' }`.

**Link row**: `linked_by_admin_user_id = adminUserId`.

**Create reply**: byte-identical to the same request without `origin`, whatever the outcome
(FR-007). Nothing about the Project reaches the caller.

**Ordering**: the handler runs after the Quote Request's commit and before the create reply,
because `EventBus.run` dispatches buffered events once the Command has committed. Tests may rely
on the link being readable once the create has replied, but the screen does not (§3 polls).

## §3 Project entry (admin, owned by `projects`)

**Shown when** all of these hold, which is the Quote Request picker's condition in
`LinkedRecords.tsx`:
- `project.permissions.canWrite`;
- `isPresent('quote_requests')`;
- `project.organizations.length > 0`;
- `hasPermission('rfqs:handle')`.

**Placement**: the Quote Requests group of the Project's linked records, beside the picker.

**Href**: `/quote-requests/new?` followed by
- `originType=projects_project`
- `&originId=<projectId>`
- `[&organizationId=<id>]`, only when `project.organizations.length === 1`
- `&returnTo=` + encodeURIComponent(`/projects/<projectId>?tab=links&created=quote_request`)

**Notice**: shown when the location has `created=quote_request` **and** `state.createdDocument.id`.
- "Linking…" (`info`), while the link is absent and pauses `[300, 700, 1500, 3000]` ms remain;
- "Linked as <number>." (`success`);
- "Created, but not linked to this project." + *Open* (`warning`), where *Open* goes to
  `/quote-requests/<id>?returnTo=<here>`.

## §4 Organization entry (admin, owned by `quote_requests`)

**Contribution**:

```ts
zoneComponent('organization.detail.sales', () => import('./zones/OrganizationNewQuoteRequest.js'), { weight: 500, requiredPermission: 'rfqs:handle' })
```

**Href**: `/quote-requests/new?organizationId=<organizationId>&returnTo=` + encodeURIComponent(`/organizations/<organizationId>?tab=sales&quoteRequestCreated=1`).
It carries no origin (FR-011).

**Notice**: shown when the location has `quoteRequestCreated=1` **and** `state.createdDocument.id`.
- "Quote request <number> created." (`success`) + *Open*;
- if the number cannot be read: "Quote request created." + *Open*.

**Sales tab**: offered by `organizations` when the zone has any visible contribution
(`OrganizationDetail.tsx:241-242`). This contribution alone is enough (FR-012); no host change.

## §5 i18n keys (pl + en)

| Module | Keys |
| --- | --- |
| `projects` | `links.quote.create`, `links.quote.linking`, `links.quote.linked` (`{number}`), `links.quote.notLinked`, `links.quote.open` |
| `quote_requests` | `organizationSales.title`, `organizationSales.description`, `organizationSales.create`, `organizationSales.created` (`{number}`), `organizationSales.createdNoNumber`, `organizationSales.open` |
