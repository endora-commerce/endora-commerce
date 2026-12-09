# Research: New Quote Request from a Project and from an Organization

Decisions for `plan.md`. Each one is **decision → rationale → alternatives rejected**. Paths are
relative to the repository root. Module paths are relative to `packages/modules/` where the
text says so.

---

## R-01 — Which module owns each piece

**Decision**

| Piece | Owner | Mechanism |
| --- | --- | --- |
| *New quote request* on the Project (FR-001, FR-003 – FR-005) | `projects` | Mounted inside its own `LinkedRecords.tsx`, in the Quote Requests group, beside the picker |
| Linking notice on the Project (FR-008) | `projects` | Same component; reads its own links list |
| Origin type `projects_project` and the subscriber (FR-006, FR-007, FR-009, FR-010) | `projects` | `ctx.subscribe(RFQ_CREATED_BY_ADMIN_EVENT, …)` in `projects/src/backend/index.ts` |
| *New quote request* on the Organization's Sales tab, and its notice (FR-011 – FR-013) | `quote_requests` | `zoneComponent('organization.detail.sales', …)` in `quote_requests/src/admin/index.ts` |
| Sales tab offered when that is its only contribution (FR-012) | `organizations`, **unchanged** | `OrganizationDetail.tsx:241-242`: `salesTabShown = canSeeSalesReps \|\| salesContributions.length > 0` already counts any contribution the kit lets through |
| Tasks on the Quote Request (FR-014) | `tasks` + `quote_requests`, **unchanged** | `tasks/src/admin/index.ts:142` → host in `RfqDetail.tsx` |

**Rationale**

- An entry point belongs to whoever owns the noun the **user acts on and learns about**:
  - the Project link, and the notice that reports it, are Project facts;
  - the Organization panel creates a Quote Request and reports on that Quote Request, so it
    needs `rfqs:handle`, `quote_requests`' presence, and `quote_requests`' own read of the new
    number.
- Putting the Organization action in `quote_requests` makes FR-012 hold by construction:
  - it does not depend on `crm` or `projects`;
  - it disappears with `quote_requests`;
  - `organizations` needs no edit, because a zone contribution is how a module adds to that tab.
- This matches the precedent: `crm` contributes `OrganizationOpportunities` and `projects`
  contributes `OrganizationProjects` to the same zone.

**Alternatives rejected**

- **The Organization action in `organizations`**, a button in the Sales tab host. Rejected:
  - `organizations` would have to know `quote_requests`' route and permission code, and ask
    for that module's presence: a reverse dependency on a switchable module, against I and XVII.
  - It is also non-deactivatable, so its code would carry a dead branch whenever
    `quote_requests` is off.
- **The Organization action in `crm` or `projects`**, next to their existing panels. Rejected:
  FR-012 says it must not depend on either.
- **The Project action as a contribution from `quote_requests`** to a Project zone. Rejected:
  - no such zone exists, and the action must sit inside the linked-records group (FR-005);
  - its visibility rule is the Project's link rule, which only `projects` knows;
  - `quote_requests` would have to learn the origin type, which the spec forbids (*Assumptions*).

---

## R-02 — How the claim is checked "as the creating administrator" (FR-006, FR-009)

**Decision**

`QuoteRequestOriginLinkService.onCreated(payload)`, in
`projects/src/backend/services/quote-request-origin-link-service.ts`.

The subscriber parses `origin` itself first, with `OriginReferenceSchema.safeParse`, as crm's
`readEventOrigin` does. Only for `type === 'projects_project'` does it enter
`enterSystemScope('projects: a quote request named a project as its origin', …)`, as crm's
subscriber does, and call the service there. So every other admin create costs one parse and a
string compare, with no escape-hatch audit record and no scope.

The service repeats step 1 so that it is complete on its own for the unit test. The steps run in
this order; the first one that fails ends it:

1. `origin?.type !== 'projects_project'` → `not-ours`. Nothing is logged.
2. `adminUserId === null` → `refused` (`no-creating-administrator`). This is a create run by
   `quoteRequestCommandPort` under a bare `withSystemScope`; there is nobody whose rights could
   be checked.
3. `owners.isPresent('quote_request')` is false → `owner-absent`. This is decided, not caught,
   so `ModuleDisabledError` is never swallowed (`check:port-catches`).
3a. `linkService.holderOf('quote_request', rfqId)` equal to `origin.id` → `already-linked`, one
   `info` line (`PlatformLogger` has no `debug` level). This is FR-010's redelivery. It is asked
   **before** the rights (fix round, code review): a redelivery after the creator lost a right
   describes a Quote Request that is in fact linked, so it is not a `missing-permission` warning.
4. `access.canSeeAs(adminUserId, origin.id)`. This is `ProjectAccess.canSeeAsMany`'s
   established check of **another** administrator (`project-access.ts:646`):
   - active, holding `projects:read`;
   - both rules (Organization reach with every Organization of the Project in reach, and
     visibility) against **their own** reach, as `adminTenantScopePort.resolveForAdmins`
     establishes it.

   False → `refused` (`project-not-visible`). This one answer covers a missing Project, a
   malformed id, a Project of another tenant and one out of reach; for these it answers false
   and never throws (`project-access.ts:664-706`).

   It does **not** exclude a Project merged into another: it applies `visibleProjectSqlFor`
   without the `live()` wrapper. A merged-away Project is refused at step 7 instead, where
   `lockProject` refuses every write to it (`PROJECT_NOT_FOUND`).
5. The administrator holds `projects:write` **and** `rfqs:handle`, read through
   `PermissionReadPort.listPermissions(adminUserId)`; the wildcard counts. Otherwise →
   `refused` (`missing-permission`, naming the missing code in the log only).
6. The holder read at step 3a is another Project → `refused` (`held-by-another-project`).
7. `withSystemScopeActingFor(adminUserId, 'projects: link a quote request to the project it was created from', () => linkService.link(origin.id, { kind: 'quote_request', recordId: rfqId }, { source: 'quote_request_origin' }))`:
   - returns → `linked`;
   - throws: **one catch, in this order**:
     1. `ModuleDisabledError` → **rethrown**. It extends `HttpError`
        (`packages/platform/src/kernel/lifecycle/plugin-helpers.ts:37`), so it must be tested
        first. Step 3 has already decided presence, so this happens only if an owner went off
        between the two lines; the bus isolates the throw (`check:port-catches`). The isolation
        is `EventBus.dispatch`'s per-handler `try`/`catch`
        (`packages/platform/src/events/bus.ts:124-132`): a handler that throws is logged and
        skipped, and `run` still returns the emitter's result. So FR-007's "the reply is the
        same" holds even when this handler throws; T003 proves it on a real `EventBus`, and
        T006 through the real create route with the handler made to reject.
     2. any other `HttpError` → `refused`, logging its `code`. That covers:
        - `PROJECT_LINK_ORGANIZATION_MISMATCH` (FR-006 Organization rule);
        - `PROJECT_NOT_FOUND` from `loadVisible` / `lockProject` (merged-away, or lost since
          step 4);
        - `PROJECT_RECORD_ALREADY_LINKED` from the unique key in a race — except when the holder,
          read again, is `origin.id`: two deliveries of one create at once, the other one won,
          and this one is answered `already-linked` at `info` like step 3a.
     3. anything else → logged at `error` with the error object, then swallowed. The create has
        committed and nobody is left to hear it; the bus would only `console.warn` it.

**Delivery semantics (fix round, security L-2).** `rfq.created_by_admin.v1` travels on the
in-process `EventBus` (`packages/platform/src/events/bus.ts:1-8`): `emit` buffers inside the
create's scope (`:47-56`) and `run` dispatches once the scope has resolved, each handler awaited
once (`:107-133`). There is no retry, no timer and no queue, and `ctx.subscribe` adds only the
presence gate (`packages/platform/src/kernel/lifecycle/plugin-helpers.ts:462-473`). Durable
delivery with retries is the webhook worker's, not this bus's. So a "redelivery" is only the same
event emitted twice, never a delayed retry, and a redelivery arriving after a manual unlink — which
would re-link a record the representative removed — is not reachable.

Every `refused` writes **one** `warn` line through `ctx.log`, carrying:
- `projectId`, `quoteRequestId`, `organizationId`, `adminUserId`;
- `reason`;
- for an `HttpError`, its `code`, `statusCode` and `details`, in full.

The message is `projects: a quote request named a project as its origin and was not linked to
it`. Nothing reaches the create reply (FR-007).

Inside step 7, `LinkService.link` runs exactly as for the route:
- `loadVisible` applies the visibility rule for this administrator, because `actingAdminUserId()`
  answers their id;
- `#readable` asks `rfqs:handle` of them and reads the Quote Request;
- it checks that the Quote Request's Organization is one of the Project's, before and again
  under the lock;
- the Command records `linkedByAdminUserId = actor.actorAdminUserId`, `actorAdminUserId` on the
  audit entry, and `stateAfter.source = 'quote_request_origin'` through `withCallerOptions`;
- `RECORD_LINKED` is emitted after its commit.

**Rationale**

- FR-006 says "evaluated as themselves and not as the system" and "every right the manual link
  … requires at that moment". The manual link's rights are four:
  - the route gate `projects:write`;
  - `loadVisible` (visibility and reach);
  - `#readable` (`rfqs:handle`, and the record within reach);
  - the Organization match.
- `withSystemScopeActingFor` makes the actor that administrator. So every check `LinkService`
  makes from the **actor** (visibility rule, `projects:read`, `projects:see_all`, `rfqs:handle`,
  audit attribution) is theirs, unchanged.
- What it widens is **reach** (system). Steps 4 and 5 restore exactly that:
  - `canSeeAs` checks the Project against their own reach;
  - a Project is visible only with **every** Organization in reach, and the Quote Request's
    Organization must be one of them (step 7). So the Quote Request's Organization is in their
    reach by implication, and no separate reach read is needed for it.
  - `projects:write` is checked explicitly because it is only a route gate today
    (`routes.links.ts`).
- The pattern has a precedent in this module, with a test:
  - `withSystemScopeActingFor` is the platform's sanctioned, escape-hatch-audited context for
    work done on an administrator's behalf (`packages/platform/src/tenancy/escape-hatch.ts:101`);
  - `backend/test/integration/projects/project-command-port.worker.test.ts:150-160` already
    proves that `projects.project.link_add` and its siblings record `source` in `stateAfter`,
    and record the acting administrator as actor where the context names one.
- The administrator id comes from the event, which `quote_requests` fills from the
  authenticated operator (`quote-request-admin-commands.ts:697-707`). It is never from request
  input, which is what the helper's contract demands.
- It does not depend on **where** the event is dispatched. Today that is inline in the create
  request. If `quoteRequestCommandPort.create` runs in a worker acting for an administrator, the
  answer is the same.

**Alternatives rejected**

- **Rely on the ambient request context.** The handler runs inline, after the commit, in the
  creating request's async context, so `LinkService.link` would see the administrator's real
  tenant context. Rejected:
  - it is correct only while the bus dispatches inline in that request. A port caller under
    `withSystemScope`, or any future deferred dispatch, would evaluate as somebody else or as
    nobody;
  - it reads an implicit context in a subscriber, where crm's subscriber on the same event
    establishes an explicit one (`crm/src/backend/index.ts:824-835`, `enterSystemScope`);
  - it would also need a guard that "the ambient actor is the event's `adminUserId`", which is
    the explicit check under another name.
- **Build the administrator's full tenant context** (`resolveTenantContext({ kind: 'admin' }, scope)`)
  and run under it. Rejected:
  - `resolveTenantContext` is request-pipeline-only; no module reaches it
    (`packages/platform/src/tenancy/index.ts` header, `contracts/host-package.md` §1.3);
  - widening the platform surface for one subscriber is out of proportion when
    `withSystemScopeActingFor` + `canSeeAs` already answer the question.
- **Check in pure system scope** (crm's shape: `enterSystemScope` and `linkAutomatically` with no
  actor). Rejected:
  - the link would be audited with a null actor and `linkedBy: null`, which breaks FR-009
    ("attributable to the creating administrator");
  - `LinkService`'s own visibility and permission checks would pass for the system, which
    breaks FR-006.
- **A new `projectCommandPort.linkAs(adminUserId, …)` port method.** Rejected: nobody outside
  `projects` needs it (IV). The subscriber is the module's own code and can use its own
  services.

---

## R-03 — The origin type's name, and where it is written

**Decision**

- The value is `projects_project`.
- `projects/src/backend/services/quote-request-origin-link-service.ts` exports
  `PROJECT_ORIGIN_TYPE`.
- The admin has its own copy in `projects/src/admin/lib/quote-request-origin.ts`, a pure TS file
  with no React.
- A unit test beside the service imports both and asserts they are equal.

**Rationale**

- `OriginReferenceSchema.type` is a free lower-case identifier
  (`packages/contracts/src/common.ts:150`).
- The only precedent, `crm_opportunity`, is `<module id>_<noun>`.
- crm also keeps its admin copy as a literal (`CreateFromOpportunity.tsx` `ORIGIN_TYPE`). A
  shared pure file plus an equality test keeps the two from drifting without a cross-layer
  import.

**Alternatives rejected**

- **`project`.** Rejected: it does not say whose word it is, and the next module to answer an
  origin could collide with it.
- **A constant in `@endora-commerce/contracts`.** Rejected:
  - `quote_requests` must stay ignorant of it (spec, *Assumptions*), and no other module reads it;
  - crm set the precedent of a module-local word;
  - publishing it would add a contracts changeset and a public symbol for no consumer.
- **Importing the backend constant into the admin file.** Rejected: the admin bundle must not
  pull backend modules (it would drag `@mikro-orm` imports through the service file).

---

## R-04 — Wait and poll on the Project screen (FR-008)

**Decision**

- `CreatedQuoteRequestNotice` copies `crm/src/admin/components/CreateFromOpportunity.tsx`
  `CreatedDocumentNotice`. It speaks only when **both** hold:
  - the return address carries this module's marker `created=quote_request`;
  - `location.state.createdDocument.id` is a string.
- It looks for that id among the Project's links (`kind === 'quote_request'`).
- While the link is absent it re-reads with `LinkedRecords`' own `load()`, at the pauses
  `[300, 700, 1500, 3000]` ms, the same as crm's `LINK_WAIT_PAUSES`. Then it settles:
  - **found** → `success`: "Linked as <number>". The number comes from the link row.
  - **not found after the last pause** → `warning`: "Created, but not linked to this project."
    plus *Open*. *Open* goes to `withReturnTo('/quote-requests/<id>', here)`.
- When the link is found, `onLinksChanged` is called, so the Project's count re-reads once.
- The `InlineStatus` region is mounted empty and filled after the first paint (WCAG 2.2 SC
  4.1.3), sitting beside the *New quote request* button that started it (crm's issue #1499
  placement).

**Rationale**

- FR-008 says "the same pattern the Opportunity screen uses".
- Today the link is written **before** the create reply (inline dispatch; see R-02), so the
  first read normally finds it and "linking…" is shown for at most one paint.
- The pauses cover a slower path, e.g. a port-created Quote Request or a future deferred
  dispatch, without a new mechanism.

**Alternatives rejected**

- **No polling, because the link is synchronous today.** Rejected: that couples the screen to a
  dispatch detail, and the spec asks for the "linking…" phase explicitly.
- **Returning a link outcome on the create reply.** Rejected: FR-002 and FR-007 say the create
  screen and its reply must not change, and `quote_requests` must not know about Projects.
- **A server-sent event or a websocket.** Rejected (IV).

---

## R-05 — Idempotency under redelivery (FR-010)

**Decision**

- `LinkService` gains `holderOf(kind, recordId): Promise<string | null>`, a public wrapper of the
  private `#holder`, with no behaviour change.
- The origin service asks it before the rights (R-02 step 3a): the same Project → `already-linked`;
  another Project → `refused`.
- A concurrent duplicate that passes step 6 at the same moment is stopped by the existing unique
  key on `(record_kind, record_id)`. `LinkService` turns that into `PROJECT_RECORD_ALREADY_LINKED`,
  which the service logs as refused.
- So the audit trail and the history have exactly one `link_add` (SC-005).

**Rationale**

- The unique key is the authority; the read only makes the common redelivery quiet, instead of a
  warning that would look like a defect.
- crm's `linkAutomatically` makes the same distinction (`already-linked`).

**Alternatives rejected**

- **Catch the 409 and compare `details.project.id`.** Rejected: `details.project` is present only
  when the caller may see the holder (`#nameIfVisible`), so the answer would depend on visibility.
- **A dedupe table keyed by `eventId`.** Rejected: it is a schema change for a property the unique
  key already gives.

---

## R-06 — Return addresses and markers

**Decision**

- **Project** returnTo: `/projects/<projectId>?tab=links&created=quote_request`.
  - `links` is the Linked records tab id (`projects/src/admin/pages/project-detail/tabs.ts:84`).
  - `created=quote_request` mirrors crm, on a page `projects` owns.
- **Organization** returnTo: `/organizations/<organizationId>?tab=sales&quoteRequestCreated=1`.
  - The page is `organizations`' and the panel is a guest on it, so the marker is namespaced to
    the guest. That way no other panel on the Sales tab (crm's, projects') reacts to it, and a
    future crm `created=` marker on that page cannot collide.
- Both rely on the create screen's existing rules: `returnTo` must be an app path
  (`RfqCreatePage.tsx:136-142`), and `createdDocument: { id }` arrives in the navigation state
  (`:702-708`).
- The query string carries `originType` and `originId` only from the Project.
- It carries `organizationId` only when the Project has exactly one Organization (clarification
  of 2026-12-09), and always from the Organization screen.

**Alternatives rejected**

- **A plain `created=quote_request` on the Organization page.** Rejected for the collision above.
- **Returning to the Project's overview tab.** Rejected: FR-005 puts the notice in the Quote
  Requests group, which lives on the `links` tab.

---

## R-07 — The Organization panel: shape, weight, number lookup

**Decision**

- `quote_requests/src/admin/zones/OrganizationNewQuoteRequest.tsx` is an `EditorSection`:
  - title *Quote requests*;
  - a one-line description;
  - an `action` link-button *New quote request* (`min-h-11 sm:min-h-9`, as `OrganizationProjects`);
  - an `InlineStatus` body that is empty except after a return.
- It is registered with `zoneComponent('organization.detail.sales', () => import(…), { weight: 500, requiredPermission: 'rfqs:handle' })`.
- On return with the marker and a `createdDocument.id`, it reads the Quote Request through
  `quote_requests`' own admin API client (the detail read the module already uses) to get its
  number. It then shows `success`: "Quote request <number> created." plus *Open*.
- If that read fails, it still says "Quote request created." plus *Open*, with no number
  (FR-013 "naming its number when available").

**Rationale**

- Weight 500 places it before crm (600) and projects (650): it is the most frequent starting
  point (US2), and the existing two keep their relative order.
- `requiredPermission` lets the zone kit apply the permission and both presence axes, so the
  chunk is not even fetched for anyone else (FR-012, FR-015).

**Alternatives rejected**

- **A bare button with no section.** Rejected: the zone renders with `chrome="section"`, and a
  heading-less control would be the only one on the tab without context.
- **Listing the Organization's Quote Requests in the panel.** Rejected: *Out of Scope*.
- **Weight after crm and projects.** Viable. It is a designer call and can be changed in one
  line; recorded here so the review does not reopen it silently.

---

## R-08 — Module-off behaviour and where each is tested (FR-015 – FR-019)

| Module off | Behaviour | Test |
| --- | --- | --- |
| `quote_requests` | No event is emitted, so the subscriber does nothing. The Project button is hidden (`isPresent('quote_requests')`, the same condition as the picker). The Organization panel is not rendered (zone kit). If it was the only Sales contribution and the reader lacks `organizations:assign-sales-rep`, the Sales tab is not offered. | admin: `LinkedRecords.new-quote-request.test.tsx` (button absent), `organization-new-quote-request.test.tsx` (panel and tab absent, restored when back) |
| `projects` | `ctx.subscribe` is gated by `subscribeForModule`, so a Project origin is ignored: the create replies 201 and no link exists, even after `projects` is back. The Project screen does not exist. The Organization panel is unaffected. | [PG] `backend/test/integration/projects/off-state.test.ts` (new case); admin: `organization-new-quote-request.test.tsx` (panel present with only `quote_requests` on) |
| `crm` | No dependency. The link is made as with crm on, and crm's subscriber answers `not-ours` for this type. | [PG] `quote-request-origin.test.ts` (one case under `withModuleOff('crm', …)`) |
| `organizations` | Non-deactivatable (`organizations/src/manifest.ts`, tenancy root), so the host always exists. FR-018 holds structurally. | `organization-new-quote-request.test.tsx` asserts `activation.nonDeactivatable: true` on its manifest |
| `tasks` | Existing behaviour (FR-014). | existing `admin/test/modules/tasks/off-state.test.tsx`, `TasksPanel.test.tsx:160` |

`check:off-state-coverage` is run in Phase 6, to confirm that the new zone contribution is
counted by an off-state assertion.

---

## R-09 — FR-014: is a screen-level Tasks test needed?

**Decision**

No new test. The owner's acceptance ("a Task linked to the Quote Request shows on its screen")
is the composition of three links, each already held:

1. `tasks` contributes to `quote_request.detail.sidebar`, behind `tasks:read`
   (`admin/test/modules/tasks/TasksPanel.test.tsx:100`, and
   `packages/modules/tasks/src/admin/index.test.ts`).
2. The panel lists the Quote Request's linked Tasks with status, assignees and due date
   (`TasksPanel.test.tsx:111`, the `quote_request` row of its table at `:51`).
3. `RfqDetail` mounts the `quote_request.detail.sidebar` host with the Quote Request's id
   (`admin/test/modules/quote_requests/RfqDetail.sidebar-zone.test.tsx`).

Off and no-permission are covered by `TasksPanel.test.tsx:160` and `tasks/off-state.test.tsx`.

Phase 6 runs these three files and records them in the FR table. `quickstart.md` § 3 walks it by
hand.

**Alternatives rejected**

- **A new test rendering `RfqDetail` with the real tasks contribution.** Rejected (IV): it
  re-proves links 1–3 together, and the spec says "No new build". If the product-owner wants the
  literal screen-level proof at analyze, it is one test file and does not change this plan.

---

## R-10 — Documentation, i18n, changesets

**Decision**

- **i18n** (FR-021):
  - `projects/i18n/{en,pl}.json` gains `links.quote.create`, `.linking`, `.linked` (`{number}`),
    `.notLinked`, `.open`.
  - `quote_requests/i18n/{en,pl}.json` gains `organizationSales.title`, `.description`,
    `.create`, `.created` (`{number}`), `.createdNoNumber`, `.open`.
  - Every key is written in full at its call site (crm's `wording()` pattern), so the copy checks
    find each one. Polish is translated, not copied.
- **Docs**:
  - `projects/docs/projects.md`, § linked records: the action, who sees it, the origin type
    `projects_project`, the link rule, and the operator log line on refusal.
  - `quote_requests/docs/quote_requests.md`, § create request (`:1775`): the two new openers and
    the Sales-tab panel.
  - For both: the Polish artefacts under `docs/translation-cache/pl/` and
    `docs/i18n/pl/docusaurus-plugin-content-docs/current/modules/`, then
    `check:docs-translations` (`specs/conventions/module-documentation.md`, Polish translations).
- **Changesets** (one per meaning, written for the package consumer):
  - `@endora-commerce/mod-projects`: minor. *New quote request* on a Project, and the
    `projects_project` origin answered on `rfq.created_by_admin.v1`.
  - `@endora-commerce/mod-quote-requests`: minor. The Sales-tab panel.

  No tracker id and no client name in either (commercial-data C2).

---

## R-11 — Drift and the concurrent CRM work

**Decision**

- T001 re-runs:

  ```bash
  git fetch origin && git log --oneline 8b4de619a5..origin/master -- \
    packages/modules/projects packages/modules/quote_requests packages/modules/crm \
    packages/modules/organizations/src/admin packages/contracts/src/common.ts \
    packages/contracts/src/quote-requests.ts packages/platform/src/tenancy/escape-hatch.ts
  ```

  It also checks that `specs/207-*` is still free on `origin/master`.
- If the concurrent quote-led CRM work has landed, T001 also reads its subscriber on
  `PROJECTS_EVENTS.RECORD_LINKED`. This feature owes it exactly FR-009 (the link Command and its
  event) and nothing more.

**T001 result (2026-12-09).** The drift command printed nothing: `origin/master` is still
`8b4de619a5` for every path above. `specs/207-*` is free on `origin/master`. The concurrent
quote-led CRM work has not landed: nothing in `packages/modules/crm/src` subscribes to
`PROJECTS_EVENTS.RECORD_LINKED`, so there is nothing to read against FR-009 yet.

**Risk noted, not resolved here.** Subscribers of one event run in composition order. On
`rfq.created_by_admin.v1`, crm's handler (auto-create when its setting is on) and this one both
run, and the `RECORD_LINKED` emitted by this one is dispatched inside its own handler. If the
CRM work's `RECORD_LINKED` handler expects crm's auto-created Opportunity to exist already, the
outcome depends on that order. The spec's edge case says it must not. Ensuring that belongs to
the CRM work, which consumes the event. It is listed as Q-3 for the product-owner.

---

## Product questions raised for `speckit.analyze`

All three are answered: see spec.md § Clarifications → *Analyze 2026-12-09*. Q-1: no history
label; the audit entry alone identifies the link. Q-2: refused, the system is never a linking
actor. Q-3: either order works for the CRM work. The questions are kept below as they were asked.

- **Q-1 (FR-009, "identifiable as made from creating a Quote Request").** The plan makes it
  identifiable in the **audit entry** (`stateAfter.source = 'quote_request_origin'`, actor =
  creating admin). `ProjectHistory.tsx` does not render `source` today, so the Project's
  history shows the link like any manual one, "linked by <admin>". Should the history *screen*
  say "linked when the quote request was created"? If yes, add one task to Phase 4 (a label
  plus 2 keys); no backend change.
- **Q-2 (FR-006 with no administrator).** A Quote Request created through
  `quoteRequestCommandPort.create` under a bare `withSystemScope` emits `adminUserId: null`. The
  plan **refuses** a Project origin then, because there is nobody whose rights to check. Confirm
  this, rather than "link as the system".
- **Q-3 (edge case "crm also subscribes").** The ordering risk in R-11. It is for the concurrent
  CRM work's plan, and the product-owner should make sure that plan carries it.
