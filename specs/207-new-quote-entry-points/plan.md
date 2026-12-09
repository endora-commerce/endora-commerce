# Implementation Plan: New Quote Request from a Project and from an Organization

**Branch**: `feat/207-new-quote-entry-points` | **Date**: 2026-12-09 | **Spec**: [spec.md](./spec.md)

**Input**: `specs/207-new-quote-entry-points/spec.md`, clarified (round 2: exhausted), 0 markers.

**Measured against**: `origin/master` `8b4de619a5`. Re-run the drift command of research R-11
in T001.

## Summary

Three entry points, two of them new, and no new data:

- **Project → New quote request** (US1). `projects` adds an action to the Quote Requests group
  of a Project's linked records. It opens the existing create screen with the Project as
  `origin` (`type: projects_project`), the single Organization as `organizationId`, and a
  `returnTo` back to the Project's *Linked records* tab. On return, a notice modelled on crm's
  `CreatedDocumentNotice` says "linking…", then "linked as <number>", or "created but not
  linked" with *Open*.
- **The link** (FR-006 – FR-010). A `projects` subscriber on `rfq.created_by_admin.v1` treats
  the origin as a claim. It checks the claim as the creating administrator:
  - the Project is visible to them and in their reach (`ProjectAccess.canSeeAs`);
  - they hold `projects:write` and `rfqs:handle`.

  It then runs the **unchanged** `LinkService.link` under `withSystemScopeActingFor(adminUserId)`
  with `source: 'quote_request_origin'`. That is one `projects.project.link_add` Command, audited
  as that administrator, emitting `PROJECTS_EVENTS.RECORD_LINKED`. The organization match, the
  "one Project per record" rule and the lock stay `LinkService`'s own. A refusal is one
  operator-log line and nothing else. A redelivered event finds the record already held by this
  Project and does nothing.
- **Organization → New quote request** (US2). `quote_requests` contributes a small panel to the
  zone `organization.detail.sales`, gated `rfqs:handle`. Its action opens
  `/quote-requests/new?organizationId=…&returnTo=/organizations/<id>?tab=sales&quoteRequestCreated=1`.
  On return, the panel says the Quote Request was created, with its number and *Open*.
  `organizations` already offers the Sales tab whenever the zone has a contribution, so it does
  not change.
- **Tasks on the Quote Request** (US3). Already shipped. Existing tests hold it (research R-09);
  nothing is built.

No schema change, no contracts (Zod) change, no create-form change, no `crm` / `organizations` /
`tasks` change, no new permission, no new palette action, no new dependency.

## Technical Context

**Language/Version**: TypeScript 5.x strict, Node ≥ 22.22.2.
**Primary Dependencies**: existing only. Backend: Fastify, MikroORM, the platform's `EventBus` /
`CommandBus` / tenancy escape hatch. Admin: React 19, react-router-dom 7, `@endora-commerce/admin-kit`
(`Button`, `EditorSection`, `InlineStatus`, `useInlineStatus`, `withReturnTo`, `useAuth`,
`useModulePresence`, `zoneComponent`). **No new runtime, dev or workspace dependency.**
**Storage**: PostgreSQL. Unchanged; the existing `project_links` row is written by the existing
Command.
**Testing**: Vitest. Backend unit tests sit beside the service. [PG] integration tests go in
`backend/test/integration/projects/` and run on `setupBackendServer`. Admin tests go in
`admin/test/modules/{projects,quote_requests}/` with `renderWithI18n` and `withSession`.
**Target Platform**: the Admin UI and the admin API of the backend.
**Project Type**: monorepo web application. The changes stay inside two module packages:
`packages/modules/projects` and `packages/modules/quote_requests`.
**Performance Goals**: the subscriber runs inline in the create request, after the commit and
before the reply (`EventBus.run` dispatches buffered events once the Command's transaction has
committed, awaiting each handler). Its cost on a create with a Project origin:
- one `canSeeAs` (a fixed number of statements);
- one permission read;
- the link's existing reads and its one Command.

A create without a Project origin returns after one string compare.
**Constraints**:
- The create reply is byte-identical with or without a Project origin (FR-007).
- Nothing reaches the caller about a refused Project (no existence oracle; XI).
- The subscriber never swallows `ModuleDisabledError` (`check:port-catches`).
**Scale/Scope**:
- about 3 new source files and 4 edited ones across 2 packages;
- about 12 new pl+en keys;
- 2 module doc pages, each with its Polish artefact.

## Constitution Check

*GATE: passed before Phase 0; re-checked after Phase 1. Verdict: **PASS**, no violations, Complexity
Tracking empty.*

| Principle | How this plan meets it |
| --- | --- |
| **I. Modular (NN)** | Each piece lives in the module that owns the noun. The Project action and the subscriber are `projects`'. The Organization panel is `quote_requests`', as a zone contribution, the way `crm` and `projects` contribute to the same zone. Other modules are reached only through the `rfq.created_by_admin.v1` event, the `organization.detail.sales` zone, and the create screen's documented query string. `quote_requests` never learns the word `projects_project`. No module imports another's internals (research R-01). |
| **II. API-first** | No new endpoint. The published contracts this feature relies on are already Zod: `OriginReferenceSchema`, `RfqCreatedByAdminEventPayload`, `AdminZoneProps<'organization.detail.sales'>`. The new origin `type` value and the query strings are documented in `contracts/entry-points.md` and in both modules' docs. |
| **III. TDD (NN)** | Every FR has a failing test first (`tasks.md` § FR → task → test). The link rules are unit-tested against fakes, then proven [PG] through the real create route. |
| **IV. YAGNI** | No new dependency, table, setting, permission or port. `LinkService` gains one public read, `holderOf`, which wraps the private `#holder` (research R-05). |
| **V / VI / VIII** | TypeScript; existing naming. The origin type `projects_project` follows crm's `<module>_<noun>` (`crm_opportunity`). Everything is in English, with Polish only in `pl.json` and the Polish docs artefact. |
| **IX. UI reuse** | crm's notice pattern is copied, not imported: `InlineStatus`, mounted empty, filled after the first paint (WCAG 4.1.3). The panel uses `EditorSection`, as `OrganizationProjects` does. No new primitive. |
| **X. Queues** | Not applicable. The link is one Command inline in the event dispatch, as crm's origin link is. |
| **XI. Tenancy (NN)** | The claim is checked against the **creating administrator's own reach and rights**, never the system's (research R-02). The widening is the sanctioned, audited `withSystemScopeActingFor`, with a non-empty reason, and the admin id is the server-recorded one from the event (never request input). A refusal is indistinguishable to the caller from no origin at all. [PG] tests cover the out-of-reach, forged, foreign-Organization and other-tenant cases. |
| **XII. Channels** | Not touched. |
| **XIII. Command Bus (NN)** | The only write is the existing `projects.project.link_add` Command. It is audited, with actor = the creating admin and `stateAfter.source = 'quote_request_origin'`. There is no raw insert (FR-009). |
| **XIV / XV** | No field, no overlay. |
| **XVI. Palette** | No new palette action (FR-022). Both actions act on the record on screen. |
| **XVII. Toggleable (NN)** | Each surface gates on its owner's presence: `ctx.subscribe` for the subscriber, the zone kit for the panel, and `useModulePresence` for the button. The behaviour for each module switched off (FR-015 – FR-019) has an off-state test; see the table in research R-08. |

## Project Structure

### Documentation (this feature)

```text
specs/207-new-quote-entry-points/
├── spec.md              # product-owner (clarified)
├── plan.md              # this file
├── research.md          # R-01 … R-11: decisions with rejected alternatives
├── data-model.md        # no schema change, and why
├── quickstart.md        # manual walk for the three acceptance criteria
├── contracts/
│   └── entry-points.md  # origin type, event handling, audit shape, query strings, zone contribution
├── checklists/requirements.md
└── tasks.md
```

### Source Code (repository root)

```text
packages/modules/projects/
├── src/backend/services/
│   ├── quote-request-origin-link-service.ts        # NEW — the claim check + the link (R-02, R-03)
│   ├── quote-request-origin-link-service.test.ts   # NEW — unit, fakes
│   └── link-service.ts                             # EDIT — public `holderOf` (R-05)
├── src/backend/index.ts                            # EDIT — register service, `ctx.subscribe(RFQ_CREATED_BY_ADMIN_EVENT)`
├── src/admin/lib/quote-request-origin.ts           # NEW — origin type, href builder, marker (pure TS)
├── src/admin/components/NewQuoteRequestFromProject.tsx  # NEW — button + CreatedQuoteRequestNotice
├── src/admin/components/LinkedRecords.tsx          # EDIT — mounts both in the Quote Requests group
├── i18n/en.json, i18n/pl.json                      # EDIT — links.quote.*
└── docs/projects.md                                # EDIT — the action, the origin type, the log line

packages/modules/quote_requests/
├── src/admin/zones/OrganizationNewQuoteRequest.tsx # NEW — Sales-tab panel + created notice
├── src/admin/index.ts                              # EDIT — zoneComponent('organization.detail.sales', …)
├── i18n/en.json, i18n/pl.json                      # EDIT — organizationSales.*
└── docs/quote_requests.md                          # EDIT — the two entry points

backend/test/integration/projects/
├── quote-request-origin.test.ts                    # NEW [PG]
└── off-state.test.ts                               # EDIT [PG] — Project origin ignored while off

admin/test/modules/projects/LinkedRecords.new-quote-request.test.tsx              # NEW
admin/test/modules/quote_requests/organization-new-quote-request.test.tsx        # NEW

docs/translation-cache/pl/packages--modules--projects--docs--projects.md.json            # EDIT
docs/translation-cache/pl/packages--modules--quote_requests--docs--quote_requests.md.json # EDIT
docs/i18n/pl/… (the materialised Polish pages for both)                           # EDIT
.changeset/207-project-quote-origin.md, .changeset/207-organization-new-quote-request.md  # NEW
```

**Structure Decision**: two module packages and their tests; nothing in `backend/src`,
`packages/contracts`, `packages/platform`, `crm`, `organizations` or `tasks`. The generated admin
registry does not change: both modules already ship an `./admin` layer.

## Streams

The feature is small, so it is **one builder, one stream**. The backend block (Phases 2–3) and
the UI block (Phases 4–5) share no file except the projects i18n bundles. If two builders are
wanted anyway, the split is:
- **PA (backend)**: `packages/modules/projects/src/backend/**` and `backend/test/integration/projects/**`;
- **PB (admin)**: `packages/modules/*/src/admin/**`, `admin/test/modules/**`, both modules' `i18n/`.

`docs/` and the changesets go to whoever finishes last.

## Complexity Tracking

Empty: no violation to justify, and no new dependency.

## Handoff

Analyze is clean (2026-12-09). The items research.md listed as *Open product questions* (Q-1 –
Q-3) are answered in spec.md § Clarifications → *Analyze 2026-12-09*: no history label (Q-1), no
link without a creating administrator (Q-2), and no ordering constraint on this feature (Q-3).
Next: implement, following tasks.md.
