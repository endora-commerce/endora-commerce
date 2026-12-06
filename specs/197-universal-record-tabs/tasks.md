---
description: "Work packages for universal record-tab extensions"
---

# Tasks: Universal record-tab extensions

**Input**: `specs/197-universal-record-tabs/` — spec.md, plan.md, research.md, data-model.md,
contracts/record-tab-hosts.md (RT7–RT15), contracts/record-tab-participation.md (P1–P4).

**Organisation.** Each **work package (WP)** is sized to become one GitHub issue labelled
`architecture`, milestone 0.115.0, and one merge request. Tasks inside a WP are its TDD steps. Tests
come first in every WP (Principle III). `[P]` marks WPs that can run in parallel once their
dependencies are merged.

**Scope (owner rulings, 2026-12-04).** Every WP is in 0.115.0: layers 1, 2a and 2b (OQ-1 = C) and
the contract-surface rows (OQ-7 = A). WP-7 to WP-9 may slip to the next release without holding
the others (OQ-2 = A). `<moduleId>.<localId>` is the recommended tab-id convention, warned on and
never required (OQ-6 = C; WP-1, WP-2). Nothing in this spec is a breaking change.

**Every WP's definition of done**: `pnpm run build:packages`; `pnpm -r run typecheck`;
`pnpm -r run lint`; the WP's targeted tests; `pnpm --filter '!backend' run test` for the packages it
touches; `pnpm --filter backend run check:admin-zones` (and `check:admin-forms` where named); a
changeset for each published package changed; no edit to generated files or another module's
migrations.

## Dependency graph

```text
WP-1 ──┬── WP-2 [P]
       ├── WP-3 [P] ──┐
       ├── WP-4 [P]   │
       ├── WP-5 [P] ──┼── WP-12 (needs WP-11) ── WP-14 (2b slots)
       ├── WP-6 [P] ──┘        WP-3 ── WP-13 (2b scopes)
       ├── WP-7 [P], WP-8 [P], WP-9 [P]   (may slip)
       ├── WP-10 [P]
       ├── WP-11 [P]
       └── WP-15 [P]
```

---

## Layer 1 — base

### WP-1 — Host declarations, tab-id convention, kit reads them, Opportunity migrated (US3, FR-001 – FR-006b, FR-021, FR-024, FR-028 conventions half)

Packages: `contracts`, `admin-kit`, `crm`; `specs/conventions/module-admin-surfaces.md`.

- [x] T001 Contracts type test: every `RECORD_TAB_ZONE_NAMES` member has a `RECORD_TAB_HOSTS` entry
  and vice versa; `defaultTab ∈ reservedIds`; ids match the tab-id pattern
  (`packages/contracts/src/admin-contributions.test.ts`). Red. Done in #2278.
- [x] T002 Add `RecordTabHostDeclaration` and `RECORD_TAB_HOSTS` with the
  `opportunity.detail.tabs` entry (RT7) in `packages/contracts/src/admin-contributions.ts`; update
  the RT1 naming comment to RT8. Done in #2278.
- [x] T003 Kit test: a contribution whose id is in the declaration's `reservedIds` is not drawn even
  when the host passes no `reservedIds` option; the option still adds ids
  (`packages/admin-kit/src/zones/use-record-tab-zone.test.tsx`). Red, then implement RT9. Done in
  #2278; the test is in `admin/test/kit/kit-record-tab-zone.test.tsx`, where the kit's
  hook tests run (`admin-kit` has no test runner of its own).
- [x] T003a Contracts and kit tests (red first): `RecordTabDeclarationSchema.id` accepts `tasks`
  and `quote_requests.notes`, refuses `tasks:tasks` and an upper-case id; a contributed tab button
  and its panel carry `data-module="<module>"` (`TabItem.module`, `renderPanel`). Implement RT7a.
  Done in #2278.
- [x] T004 `crm`: replace the `reservedIds` option's role with the declaration; add a test that
  `OPPORTUNITY_TAB_IDS` equals the declaration's `reservedIds` and `DEFAULT_TAB_ID` its
  `defaultTab`. Existing Opportunity tests pass unedited (FR-021). Done in #2278.
- [x] T005 `specs/conventions/module-admin-surfaces.md`: new § *Record-tab hosts* (RT10 recipe,
  placement default, `?tab=` rule, the `<moduleId>.<localId>` tab-id convention, reserved-id upkeep, FR-023 obligation for new strips, the host
  test). One home; no restatement in `AGENTS.md`. Done in #2278.
- [x] T006 Changesets for `@endora-commerce/contracts`, `@endora-commerce/admin-kit`, `crm`; all
  additive (the tab-id pattern widens). Done in #2278.

### WP-2 [P] — `check:admin-zones` record-tab findings and label coverage (FR-025, FR-026)

Depends on WP-1. Files: `backend/scripts/check-admin-zones.ts`, its tests,
`backend/test/unit/_i18n/registered-bundles-shape.test.ts`.

- [x] T010 Red proofs for `record-tab-zone-wrong-renderer`, `record-tab-id-reserved`,
  `record-tab-id-duplicate`, `record-tab-id-foreign-prefix`, `computed-tab-id` (RT15), per
  `specs/conventions/check-estate.md`; a test that `record-tab-id-not-namespaced` is printed as a
  warning (it fires on `tasks`' `tasks`) and leaves the exit status at 0; the listing of zone, tab id
  and module. Done in #2288.
- [x] T011 Implement; read the reserved ids from the built contracts; extend the read disclosure
  with record-tab contributions and host declarations read. Done in #2288; the read
  line gains `record-tab-hosts:<n>/<n>` and the summary line `record-tab-hosts=` and
  `record-tabs=`.
- [x] T012 Registered-bundles test: a record-tab `labelKey` or `countLabelKey` missing from a
  contributor's `en.json` or `pl.json` fails (red proof, then implement). Done in #2288.
- [x] T013 Inventory row in `specs/conventions/check-inventory.md` updated for the new findings.
  Done in #2288.

### WP-3 [P] — Product editor adopts `product.editor.tabs` (US1, US2, FR-007, FR-015, FR-020)

Depends on WP-1. Module: `catalog`. Also runs `scripts/check-paid-admin-layers.sh` (193 P-3).

- [x] T020 Host test (RT14) with a test-only contributor, including `match: { productType:
  'configurable' }` and `?tab=` with `?scope=` preserved (`ProductEditor.record-tabs.test.tsx`). Red.
  Done in #2282; the test is in `admin/test/modules/catalog/ProductEditor.record-tabs.test.tsx`,
  where the product editor's screen tests run (`mod-catalog`'s own runner is `node`-only).
- [x] T021 Contracts: member `product.editor.tabs`, `ProductEditorTabZoneProps` (`productId`,
  `productType`, `scope`), declaration (data-model §1, including `attachments`, `scopes` aliases).
  Done in #2282.
- [x] T022 `ProductEditor.tsx`: one `useRecordTabZone` call with memoised props; splice after `seo`;
  body falls through to `renderPanel(activeTab)`; `activeTab` accepts a contributed id; a hidden id
  falls back to `details`. Create form untouched (FR-015). Done in #2282; the editor's own
  tab constants moved to `packages/modules/catalog/src/admin/lib/product-editor-tabs.ts`.
- [x] T023 Test: `TAB_IDS ∪ keys(REMOVED_TABS)` equals the declaration's `reservedIds`
  (`packages/modules/catalog/src/admin/lib/product-editor-tabs.host-declaration.test.ts`). Done in
  #2282.
- [x] T024 193 P-1 snapshot, P-2 mount counts, the off-state integration test (P-6) and the catalog
  suite pass unedited; MR records the paid admin-layer build run. Done in #2282.

### WP-4 [P] — Order detail adopts `order.detail.tabs` and gains `?tab=` (US1, US2, FR-013, FR-020)

Depends on WP-1. Module: `orders`.

- [x] T030 Host test (RT14) plus: no `?tab=` opens Overview; selecting a tab replaces history. Red.
  Done in #2290; the test is `admin/test/modules/orders/OrderDetail.record-tabs.test.tsx`.
- [x] T031 Contracts: member, props (`OrderDetailZoneProps` reused), declaration. Done in
  #2290; the test is `packages/contracts/src/admin-contributions.order-tabs.test.ts`.
- [x] T032 `OrderDetail.tsx`: tab from `?tab=` (replace), hook call, splice after `comments`,
  `renderPanel`. The Payment tab-body zone is unchanged. Done in #2290; the tab constants
  and `orderTabOf` are `packages/modules/orders/src/admin/lib/order-detail-tabs.ts`, and selecting a
  tab also keeps `returnTo` and the navigation state (RT12).
- [x] T033 Test: the tab constants equal the declaration. Done in #2290
  (`order-detail-tabs.test.ts`).

### WP-5 [P] — Organization detail adopts `organization.detail.tabs` (US1, US2, FR-020)

Depends on WP-1. Module: `organizations`.

- [x] T040 Host test (RT14), including a contributed immediate write leaving the page Save count at
  0 (FR-012). Red. Done in #2283; the test is
  `admin/test/modules/organizations/OrganizationDetail.record-tabs.test.tsx`.
- [x] T041 Contracts: member, props (`OrganizationDetailSalesZoneProps` shape: `organizationId`),
  declaration. Done in #2283.
- [x] T042 `OrganizationDetail.tsx`: hook call, splice after `sales`, `renderPanel`;
  `organizationTabOf` accepts contributed ids. Done in #2283; the tab constants and
  `organizationTabOf` moved to `packages/modules/organizations/src/admin/lib/organization-detail-tabs.ts`
  (re-exported from the page), and the run follows Tax when Sales is not offered.
- [x] T043 Test: the tab constants equal the declaration. Done in #2283
  (`organization-detail-tabs.host-declaration.test.ts`).

### WP-6 [P] — Customer detail adopts `customer.detail.tabs` (US1, US2, FR-020)

Depends on WP-1. Module: `customers`.

- [x] T050 Host test (RT14), including the Profile tab staying mounted (hidden) while a contributed
  tab is open, as it does for Activity. Red. Done in #2284;
  `admin/test/modules/customers/CustomerDetail.record-tabs.test.tsx`.
- [x] T051 Contracts: member, `CustomerDetailTabZoneProps` (`customerId`), declaration. Done in
  #2284; the zone's contracts test is
  `packages/contracts/src/admin-contributions.customer-detail-tabs.test.ts`.
- [x] T052 `CustomerDetail.tsx`: hook call, splice between `profile` and `activity`, `renderPanel`;
  `customerTabOf` accepts contributed ids. Done in #2284; the tab constants and
  `customerTabOf` moved to `packages/modules/customers/src/admin/lib/customer-detail-tabs.ts`, which
  the page re-exports `customerTabOf` from.
- [x] T053 Test: the tab constants equal the declaration. Done in #2284;
  `packages/modules/customers/src/admin/lib/customer-detail-tabs.test.ts`.

### WP-7 [P] — Quote request detail adopts `quote_request.detail.tabs` and gains `?tab=` (US5; may slip)

Depends on WP-1. Module: `quote_requests`. Steps as WP-4; slot between `modify` and `history`; the
Modify draft survives a switch to a contributed tab (test).

- [x] As T030: host test (RT14) plus no `?tab=` opens Overview, selecting a tab replaces history and
  keeps `returnTo`, `?tab=modify` on first paint and on a closed request, and the Modify draft kept
  across a switch to a contributed tab (US5 scenario 2). Red. Done in #2318; the test is in
  `admin/test/modules/quote_requests/RfqDetail.record-tabs.test.tsx`, where the screen's tests run.
- [x] As T031: contracts member `quote_request.detail.tabs`, props `QuoteRequestDetailZoneProps`
  reused, declaration. Done in #2318.
- [x] As T032: `RfqDetail.tsx`: tab from `?tab=` (replace), hook call, splice between `modify` and
  `history` (after `overview` on a closed request), `renderPanel`. Done in #2318; the screen's own
  tab constants and the `?tab=` decision are `packages/modules/quote_requests/src/admin/lib/rfq-detail-tabs.ts`.
- [x] As T033: the tab constants equal the declaration
  (`packages/modules/quote_requests/src/admin/lib/rfq-detail-tabs.host-declaration.test.ts`). Done
  in #2318.

### WP-8 [P] — Project detail adopts `project.detail.tabs` (US5; may slip)

Depends on WP-1. Module: `projects`. Steps as WP-5; slot before `history`; `tabFromSearch` accepts
contributed ids; the declaration's `reservedIds` equal `PROJECT_TABS` ids; update the
`project.detail.after` doc comment that records this as an open owner question.

- [x] As T040: host test (RT14) with a test-only contributor, plus `?tab=` on first paint, selecting
  a tab replacing the entry and keeping the other parameters and the navigation state, the default
  tab staying the bare address, and History staying last. Red. Done in #2319; the test is in
  `admin/test/modules/projects/ProjectDetail.record-tabs.test.tsx`, where the screen's tests run.
  The FR-012 Save-count case does not apply: the Project screen edits inline and has no page Save.
- [x] As T041: contracts member `project.detail.tabs`, props `ProjectDetailZoneProps` reused,
  declaration; the `project.detail.after` doc comment updated. Done in #2319.
- [x] As T042: `ProjectDetail.tsx`: hook call, splice before `history`, `renderPanel`;
  `tabFromSearch` accepts contributed ids
  (`packages/modules/projects/src/admin/pages/project-detail/tabs.test.ts`). Done in #2319.
- [x] As T043: the declaration's `reservedIds` equal the `PROJECT_TABS` ids and `defaultTab` equals
  `DEFAULT_TAB_ID`
  (`packages/modules/projects/src/admin/pages/project-detail/tabs.host-declaration.test.ts`). Done
  in #2319.

### WP-9 [P] — Task detail adopts `task.detail.tabs` (US5; may slip)

Depends on WP-1. Module: `tasks`. Steps as WP-5; slot between `attachments` and `history`;
`taskTabFromSearch` accepts contributed ids.

- [x] As T040: host test (RT14) with a test-only contributor, plus `?tab=` on first paint, selecting
  a tab replacing the entry and keeping the other parameters and the navigation state, the default
  tab staying the bare address, and History staying last. Red. Done in #2321; the test is in
  `admin/test/modules/tasks/TaskDetail.record-tabs.test.tsx`, where the screen's tests run.
  The FR-012 Save-count case does not apply: the Task screen edits inline and has no page Save.
- [x] As T041: contracts member `task.detail.tabs`, props `TaskDetailZoneProps` reused,
  declaration. Done in #2321.
- [x] As T042: `TaskDetail.tsx`: hook call, splice between `attachments` and `history`,
  `renderPanel`; `taskTabFromSearch` accepts contributed ids
  (`packages/modules/tasks/src/admin/lib/task-tabs.test.ts`). Done in #2321.
- [x] As T043: the declaration's `reservedIds` equal `TASK_TABS` and `defaultTab` equals
  `DEFAULT_TASK_TAB`
  (`packages/modules/tasks/src/admin/lib/task-tabs.host-declaration.test.ts`). Done in #2321.

### WP-10 [P] — Developer documentation, EN and PL (US4, FR-028)

Depends on WP-1.

- [x] T060 `docs/docs/architecture/admin-record-tabs.md`: hosts, the declaration, placement,
  presence and the address, layer-1 writes, when to opt into layer 2 (written for what has
  shipped; layer-2 sections land with WP-12 to WP-14), the checks, and the prior-art comparison in
  short. Done here, with the 2a and 2b sections (T082, T092) and the page in the Architecture
  sidebar. The *Host-entity fields on a contributed tab* section was a heading and one sentence
  until WP-14 (#2274) merged; its body landed as T103. The examples name modules and files rather than module
  source paths (`check:module-docs` `derived-fact-in-prose`), so only the contracts snippet is
  `verbatim-from`-checked.
- [x] T061 Polish translation under `docs/i18n/pl/docusaurus-plugin-content-docs/current/architecture/`,
  pinned; `check:docs-translations` 0 findings. The glossary in
  `docs/docs/contributing/translations.md` gains the admin zone, record tab and save session rows.
- [x] T062 One paragraph in `customisation-ladder.md` § *Declared form extensions* and in
  `admin-form-extensions.md` pointing to the page (EN and PL). Done: the `customisation-ladder.md`
  paragraph, and, after WP-14 merged, the `admin-form-extensions.md` paragraph at the end of
  § *On a tab your module contributes*, linking the page and its `#host-entity-fields` section. EN
  and PL, re-pinned.
- [x] T063 Each adopted host's module page (`packages/modules/<id>/docs/<page>.md`, and its Polish
  cache entry and materialised file under `docs/i18n/pl/`, then `check:docs-translations`, per
  `specs/conventions/module-documentation.md`): "other modules may add tabs to this screen", added
  in that host's WP or here for hosts already merged. Done here for `catalog`, `orders`,
  `organizations`, `customers`, `quote_requests`, `projects` and `tasks`, with a patch changeset;
  `crm.md` already said it. `projects.md` said a project took no contributed tab, which WP-8 had
  made false. The pages name the guide in prose and do not link it: a module page may not link
  the site's own tree (`module-documentation.md` item 1b, `site-tree-link`).

---

## Layer 2a — one Save (in scope, OQ-1 = C)

### WP-11 [P] — Kit: tab-aware save session, unsaved marker, remount key (US6, FR-030 – FR-033, FR-035)

Depends on WP-1. Packages: `contracts` (P1 `saveSession` field and its type test), `admin-kit`,
`_i18n` (core string).

- [x] T070 Tests: `renderPanel` puts `tabId` in the contribution context; a participant registered
  inside records `tab`; `tabOf` returns it and `null` for host-owned parts; `unsaved` is set while a
  counted participant of that tab is dirty and cleared after save or discard; `panelKey` change
  remounts the panel. Red. Done in #2281; the tests are in
  `admin/test/kit/kit-record-tab-zone-save-session.test.tsx`, where the kit's hook tests run
  (`admin-kit` has no test runner of its own). The context's `tabId` is observed through the
  participant's recorded tab, since `ZoneContributionContext` is not exported. No record-tab zone
  carries a session in contracts before WP-12, so the cases hand `opportunity.detail.tabs` a
  session handle beside its own props.
- [x] T071 Implement P2 in `use-record-tab-zone.tsx`, `contribution-context.ts`,
  `session-store.ts`, `SaveSessionProvider.tsx`. Done in #2281; the hook reads the
  session from the zone props' `saveSession` handle, so a host without one, or with
  `INERT_SAVE_SESSION`, shows no marker.
- [x] T072 Contracts: `RecordTabHostDeclaration.saveSession`, with the props type test (P1). Done in
  #2281.
- [x] T073 `recordTabs.unsaved` in `packages/modules/_i18n/i18n/en.json` and `pl.json`. Done in
  #2281; a kit test reads the marker's words off both shipped bundles.

### WP-12 — Session hosts wire 2a: product, organization, customer (US6, FR-034, FR-036)

Depends on WP-11, WP-3, WP-5, WP-6. May be split into one MR per host.

- [x] T080 Per host, P2.1 test with a test-only participant: count, order, **Show** to the tab,
  unsaved marker, partial-failure retry, reload remount. Red. The tests are in each host's
  `admin/test/modules/<module>/*.record-tabs.test.tsx`. The customer detail has no reload case: it
  has no discard-and-reload and no reload key, so FR-034 holds vacuously there. The product
  editor's reload case was already green before the change. Its Reload re-reads through
  `switching`, which empties `data`, so every panel remounts behind the skeleton anyway.
- [x] T081 Per host: zone props gain `saveSession` (product: `ProductEditorTabZoneProps`;
  organization: switch to `OrganizationDetailZoneProps`; customer: switch to
  `CustomerDetailZoneProps`), declaration `saveSession: true`, `showPart` consults `tabOf`,
  `unsaved` spread into the items, `panelKey` from the host's reload key. The product editor's key
  is new and is bumped in `reloadDiscarding`. The organization passes its existing `reloadKey`.
  The customer passes none. `CustomerDetailTabZoneProps`, unreleased, is removed. The host-tab
  markers (organization Commerce, customer Profile) now count only the parts whose `tabOf` is
  `null`. The kit test now drives `organization.detail.tabs` without a cast.
- [x] T082 Docs page: the 2a section (EN and PL). Done in WP-10: § *Layer 2a: one Save* of
  `docs/docs/architecture/admin-record-tabs.md`. The operational item is in
  `specs/conventions/module-admin-surfaces.md` § *Record-tab hosts*, item 9.

---

## Layer 2b — scopes and host-entity fields (in scope, OQ-1 = C)

### WP-13 — Product editor scopes for contributed tabs (US7, FR-040, FR-041)

Depends on WP-3 and WP-12.

- [x] T090 Tests: `scopes: ['global']` at a channel shows the notice alone (OQ-4 = A, owner); a tab
  without `scopes` renders at every scope with the scope in props; `check:admin-zones`
  `record-tab-scopes-unscoped` red proofs. The kit cases are in
  `admin/test/kit/kit-record-tab-zone-scopes.test.tsx`, the host cases in
  `admin/test/modules/catalog/ProductEditor.record-tabs.test.tsx`. Red before T091: contracts 5 of
  30, admin 11 of 36, `check-admin-zones` 5 of 71, and the inventory's new proof. Two kit cases
  and one host case were green from the start: a tab without `scopes` already rendered at every
  scope (layer 1).
- [x] T091 Contracts: `RecordTabDeclarationSchema.scopes`, `RecordTabHostDeclaration.scopeLevels`;
  `recordTabComponent` option. Kit: `scopeLevel` option, `availableAtScope`. Product editor: the
  notice branch. Check: the finding. The `recordTabComponent` option is the zone-typed
  `tab.scopes` (`RecordTabDeclarationFor<Z>`): a type error on a host without `scopeLevels`. The
  schema also refuses a level the host does not declare. `renderPanel` returns `null` for a tab
  that is not available, so the panel is never mounted there. The notice reuses the editor's
  global-only notice with its own sentence, `productEditor.contributedTab.notAtScope` (EN and PL),
  because "The same at every scope." is not true of a tab that supports Global and channel.
  `check:admin-zones` also refuses `scopes` it cannot read, as `computed-tab-id` does.
- [x] T092 Docs page: the scopes section (EN and PL). Done in WP-10: § *Layer 2b: scopes* of
  `docs/docs/architecture/admin-record-tabs.md`. The operational item is in
  `specs/conventions/module-admin-surfaces.md` § *Record-tab hosts*, item 10.

### WP-14 — Slot fields anchored to a contributed tab (US8, FR-050 – FR-053)

Depends on WP-3, WP-5, WP-6 and WP-12. Packages: `contracts`, `admin-kit`, `cli`
(admin-forms analysis), `custom_fields` (form-layout screen grouping), the hosts with `slotForms`.

- [x] T100 Tests: `ContributedTabFields` renders the module's tab-anchored slots in layout order,
  read-only from `slotPermissions`, absent when the read withheld the key, inline on an inline
  host; `tabOfKey`; organization host test with a field rule refusal selecting the tab;
  `check:admin-forms` `unknown-anchor-tab` red proof. Red. The red runs: contracts
  (`admin-forms.tab-anchor.test.ts`, `admin-contributions.slot-forms.test.ts`) 9 of 12 failed; kit
  (`admin/test/kit/kit-contributed-tab-fields.test.tsx`) 9 of 9, then 2 of 11 for
  `refusedFieldPath`; organization host 2 of 20; customer host 1 of 18 and product editor 2 of 10,
  each proved red by reverting its host change; CLI (`admin-forms.tab-anchor.test.ts`) 10 of 10;
  the inventory's `unknown-anchor-tab` red proof; the form-layout screen 3 of 23.
- [x] T101 Contracts: the anchor variant, `slotForms`. Kit: `ContributedTabFields`, `tabOfKey`.
  Hosts: `renderPanel` inside `DeclaredFormProvider`; refusal routing. CLI: the finding. The
  contracts add `formTabLayout` and `formLayoutSlotTab` beside `formLayout`, so the kit, the CLI and
  the form-layout screen read one tab order. The kit adds `refusedFieldPath`, so the three hosts
  share one reading of a refusal's path, and `declaredFormTabs`. `slotForms` is declared by the
  organization, customer and product hosts only. The Opportunity and Project screens render their
  declared form inside one tab of their own, not around the strip, so they list none until they
  do. An operator position on a tab-anchored slot is ignored: its place is the tab.
- [x] T102 Form-layout screen lists tab-anchored slots under the tab label. It reads the tab's
  label from the module's own zone contribution through the kit's `useAdminContributions`, so it
  crosses no module boundary. It offers no position for such a slot, and the preview draws one
  group per tab.
- [x] T103 Docs: the host-entity fields section on the page and a paragraph in
  `admin-form-extensions.md` (EN and PL). The paragraph is done, in § *On a tab your module
  contributes* (EN and PL, re-pinned). The section is done in WP-10: § *Host-entity fields on a
  contributed tab* (`{#host-entity-fields}`) of `docs/docs/architecture/admin-record-tabs.md`, EN
  and PL, re-pinned; the page's layers table, declaration bullets, hosts table and checks list
  gained the layer, and its quoted product declaration gained the `slotForms` line. The operational item is in
  `specs/conventions/module-admin-surfaces.md` § *Record-tab hosts*, item 11, numbered after
  WP-13's item 10.

---

## Contract surface (in scope, OQ-7 = A)

### WP-15 [P] — Admin zone names and host declarations as contract-surface rows

Depends on WP-1.

- [x] T110 Rows in `specs/conventions/contract-surface.md`: admin zone name (stable, identity), zone
  props (additive-only, read), record-tab host reserved and default ids (stable, identity). Done in #2287.
- [x] T111 Derivation in `check:release-intent` with red proofs (a renamed zone, a removed prop, a
  removed reserved id); `docs/docs/architecture/contract-surface.md` (EN and PL). Done in #2287.

---

## Traceability

| User story | WPs |
| --- | --- |
| US1, US2 | WP-1, WP-3 – WP-6 |
| US3 | WP-1 |
| US4 | WP-1, WP-2, WP-10 |
| US5 | WP-7 – WP-9 |
| US6 | WP-11, WP-12 |
| US7 | WP-13 |
| US8 | WP-14 |
