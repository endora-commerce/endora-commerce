# Feature Specification: Universal record-tab extensions

**Feature Branch**: `spec/197-record-tab-extensions`
**Created**: 2026-12-04
**Status**: Draft, all owner questions resolved (owner, 2026-12-04; § *Resolved questions*,
OQ-1 to OQ-7). No clarification markers remain.
**Input**: Issue #2240, *Admin: a universal mechanism for module-contributed tabs on tabbed record
screens (product, order, organization, customer, …)*. The owner asked for every tabbed record
screen in the admin to be considered, and for one tab-extension mechanism that also serves tabbed
screens added later. Owner direction relayed on 2026-12-04: a tab is, first of all, an arbitrary
content panel that may or may not add data to the host's save, so the design is **layered** (a
minimal base layer every host adopts, and an opt-in participation layer), and the prior art of
Magento 2, Medusa.js v2 and Sylius is compared (`research.md` § *Prior art*). Implementation is
planned for release 0.115.0; after approval the work packages in `tasks.md` become issues labelled
`architecture`.

**Related**: `specs/183-record-tab-contributions/` (the record-tab zone, `useRecordTabZone`,
`recordTabComponent`, and its only host `opportunity.detail.tabs`);
`specs/193-admin-form-extensions/` (declared forms, field slots, the `extensions` envelope, field
rules); `specs/180-one-save-zone-editors/` (the one Save and the save session);
`specs/conventions/module-admin-surfaces.md` § *Zone-panel editors save once* and § *Form
extensions*; `specs/conventions/module-activation.md`; `specs/conventions/contract-surface.md`.

## Context

A module can already add these things to another module's admin screen:

| Seam | What the contributor adds | Who owns the tab button | Joins the host's one Save |
| --- | --- | --- | --- |
| Stack zone (`<AdminZone>`) | panels in a stack | no tab | yes, on a host with a session (180) |
| Tab-body zone (`order.detail.payment`, `product.editor.channels`, `product.editor.seo`, `organization.detail.sales`, `profile.security`) | the body of a tab | the host: id, label and position | `product.editor.channels` only |
| Route-tab zone (`<RouteTabsZone>`: `order.entry.tabs`, `ledger.section.tabs`) | a link to another page | the contributor | no (each tab is a page) |
| Record-tab zone (`useRecordTabZone`: `opportunity.detail.tabs`) | a whole in-page tab: label, count, panel | the contributor | no |
| Field slot (193) | fields in a section of a declared form | no tab | yes, inside the host part |

Only the record-tab zone lets a module add a whole tab with its own label, and it has one host.
Every other record screen hard-codes its tab list, so an instance that needs a tab on the product
editor or the order detail has to edit core, which Principles I and XV forbid.

## The two layers

**Layer 1 — the base layer (required on every adopted host).** A contributed tab is an arbitrary
content panel: a label, an optional count, presence on both axes and a read permission, an order,
and an address (`?tab=`). If it has data of its own, it saves that data itself, through its own
module's API and Command. It does not touch the host's save. This is 183's record-tab zone,
generalised to every tabbed record screen. A host adopts it in one small merge request: one zone
member, one host declaration, one hook call, one splice.

**Layer 2 — the participation layer (opt-in, per contribution).** Only a tab that declares it
joins the host's one Save. It has two parts:

- **2a, one Save.** The tab's panel is a save-session participant (spec 180 as it stands): its
  changes count in the host's Save and its unsaved-changes guard, the tab shows the unsaved marker,
  and a refusal's **Show** selects the tab. Available on hosts that already have a save session
  (product, organization, customer).
- **2b, host-entity fields and scope.** On a scoped host (the product editor) the tab declares the
  scopes it supports, and the host shows its global-only notice elsewhere. For fields that are
  facts about the host record, the tab reuses spec 193's field slots, the `extensions` envelope and
  field rules, anchored to the tab. No new rule engine, permission model or write path is built.

Layer 2 adds nothing a layer-1 tab must know about. All three parts (1, 2a, 2b) ship in 0.115.0
(OQ-1 = C, owner, 2026-12-04).

## Inventory of tabbed screens *(mandatory for this feature)*

Measured on `origin/master` at 2026-12-04 by searching `packages/` and `admin/` for `RecordTabs`,
`RouteTabs`, `RouteTabsZone`, `<Tabs`, `TabItem` and `searchParams.get('tab')`. A **record screen**
shows one stored record, reached by its id. A section strip, a language switch or a list filter is
not a record tab strip.

### Record screens

| # | Screen (module, file) | Tabs today | Address | Scope | Save model | Read / write gate | Decision: layer 1 (OQ-2) | Layer 2 available (OQ-1) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| R1 | Product editor (`catalog`, `pages/ProductEditor.tsx`) | details, attributes, pricing, variants¹, composite¹, media, inventory, links, channels², seo²; retired aliases `attachments`, `scopes` | `?tab=` (with `?scope=`, `?field=`, `?scopeMap=`) | global, channel, channel + language; `GLOBAL_ONLY_TABS` = pricing, variants, composite, links, channels | one Save: `SaveSessionProvider` keyed per product and scope; staged scoped-values write; declared form `product.edit`, slot fields at Global | `catalog:read` / `catalog:write` | **Adopt, P1**: `product.editor.tabs` | 2a, 2b (scopes; slots at Global) |
| R2 | Order detail (`orders`, `pages/OrderDetail.tsx`) | overview, payment², delivery, comments (count) | local state; no `?tab=` | none | no Save; every action is an immediate audited write | `orders:read` / `orders:write` | **Adopt, P1**: `order.detail.tabs`; gains `?tab=` | none (no session, no declared form) |
| R3 | Organization detail (`organizations`, `pages/OrganizationDetail.tsx`) | overview, members, commerce, tax, sales² | `?tab=` (overview = bare address) | none | one Save: `SaveSessionProvider`, declared form `organization.edit`, tab unsaved markers | `customers:read` / `customers:manage` and finer codes | **Adopt, P1**: `organization.detail.tabs` | 2a, 2b (slots) |
| R4 | Customer detail (`customers`, `pages/CustomerDetail.tsx`) | profile, activity | `?tab=` (profile = bare address) | none | one Save: `SaveSessionProvider`, declared form `customer_account.edit` | `customers:read` / `customers:manage` | **Adopt, P1**: `customer.detail.tabs` | 2a, 2b (slots) |
| R5 | Opportunity detail (`crm`, `pages/OpportunityDetail.tsx`) | overview, links, events, notes, messages, attachments, history, plus contributed (`tasks`) | `?tab=` | none | inline editing of facts and slot fields (`slotSave: inline`); no session | `crm:read` / `crm:write` | **Already adopted** (183). **Migrate, P1** to the host declaration; no contributor change | 2b (slots, inline) |
| R6 | Quote request detail (`quote_requests`, `pages/RfqDetail.tsx`) | overview, modify³, history | local state; no `?tab=` | none | Modify draft with its own guard; immediate actions | `rfqs:handle` (read and write) | **Adopt, P2**: `quote_request.detail.tabs`; gains `?tab=` | none |
| R7 | Project detail (`projects`, `pages/ProjectDetail.tsx`) | stages, tasks⁴, links, stage-history, notes, messages, attachments, history (`project-detail/tabs.ts`) | `?tab=` | none | inline editing (`project.edit`, slot inline mode) | `projects:read` / `projects:write` | **Adopt, P2**: `project.detail.tabs` (the open owner question recorded on `project.detail.after`) | 2b (slots, inline) |
| R8 | Task detail (`tasks`, `pages/TaskDetail.tsx`) | comments, attachments, history (counts) | `?tab=` | none | immediate writes | `tasks:read` / `tasks:write` | **Adopt, P2**: `task.detail.tabs` | none |
| R9 | Price book (`price_lists`, `pages/PriceBookPage.tsx`) | settings, prices | `?tab=` | none | settings form with its own Save; prices immediate | `price_lists:read` / `price_lists:write` | **Not in 0.115.0.** A configuration record with two tabs and no request; it uses `Tabs`, not `RecordTabs` | — |
| R10 | Product feed detail (`product_feeds`, `pages/ProductFeedDetailPage.tsx`) | overview, runs, delivery, settings | local state | none | settings form with its own Save | `product_feeds:read` / `product_feeds:write` | **Not in 0.115.0**, on R9's terms | — |
| R11 | Form builder (`forms`, `pages/FormBuilderPage.tsx`) | fields, settings, notifications, versions | local state | none | builder with its own Save and versions | `forms:read` / `forms:write` | **Not in 0.115.0**: a builder, not a record view | — |

¹ shown by product type. ² a tab-body zone: the host owns the button, a module fills the body
(OQ-5). ³ hidden on a terminal request. ⁴ gated on `tasks` being present and readable.

### Screens that are not record tab strips (excluded)

| Screen | Why excluded |
| --- | --- |
| Profile (`admin-shell`, `ProfilePage.tsx`), command hooks (`admin-shell`, `CommandHooksPage.tsx`) | route tabs between pages of the shell, not tabs of a record; `profile.security` stays a tab-body zone |
| Section strips: `CrmConfigurationTabs`, `ProjectConfigurationTabs`, `TaskConfigurationTabs`, `SettingsSectionTabs`, `InvoiceSectionTabs`, `FeedSectionTabs`, the invoice-ledger pages (`ledger.section.tabs`), order entry (`order.entry.tabs` on `OrderCreatePage` and `QuickOrderOnBehalfPage`) | navigation between pages; `<RouteTabsZone>` already covers a contributed entry |
| Dictionaries (`DictionaryPage.tsx`) | tabs between three collections, not one record |
| Consent editor (`ConsentEditorPage.tsx`), `ContentLanguageTabs` | language switch inside a section |
| Products list, display-mode overrides, taxonomy revisions, `ListPage`, `ProductBrowserDialog` | list filters and pickers |
| Category editor, sales-channel editor, invoice detail | record screens with no tab strip; they keep their stack zones |

## User Scenarios & Testing *(mandatory)*

### Layer 1 — base

#### User Story 1 — A module adds a tab to the product, order, organization and customer screens (Priority: P1)

An integrator ships a module, for example an overlay module of one deployment, that adds a
*Logistics* tab to the product editor and a *Warranty claims* tab to the order detail. Each tab
shows the module's own data and saves it, if at all, through the module's own API.

**Why this priority**: It is the issue's goal, and it is all most contributed tabs need.

**Independent Test**: For each of R1 to R4, a test-only module contributes one tab with a count.

**Acceptance Scenarios**:

1. **Given** the contributing module is present and the operator holds the tab's read permission,
   **When** the host opens, **Then** the tab is in the strip at the host's slot for contributed
   tabs, labelled from the contributor's bundle in the admin language, with its count once loaded.
2. **Given** the operator selects the tab, **Then** the address becomes `?tab=<id>` (replace, not
   push), and the panel renders with the zone's props (the record id; on the product editor also
   the product type and the editor scope).
3. **Given** a saved link `…?tab=<id>`, **When** it opens, **Then** that tab is selected on first
   paint, on every adopted host, the order detail included.
4. **Given** the panel writes, **Then** each write is immediate and runs through the contributor's
   own route and Command, its section shows the kit's "Applies immediately" badge, and the host's
   Save, its unsaved count and its guard are not affected.
5. **Given** two contributed tabs, **Then** they appear together in the host's slot, ordered by
   weight and then module id.
6. **Given** the panel throws, **Then** only its body shows the zone error state; the strip and the
   other tabs keep working.

---

#### User Story 2 — A tab is absent when its module is off or not readable (Priority: P1)

**Why this priority**: Principle XVII (NN).

**Acceptance Scenarios**:

1. **Given** the contributing module is off on either axis, or the operator lacks the tab's read
   permission, **When** any adopted host opens, **Then** there is no tab, no chunk is downloaded and
   no request reaches the contributor's routes.
2. **Given** either case, **When** the address names the tab, **Then** the host's default tab opens,
   with no error and no rewrite of the address.
3. **Given** the tab is selected, **When** its module is switched off in another session and the
   page next re-reads activation, **Then** the tab leaves the strip and the default tab is shown.
4. **Given** a contribution narrowed with `match` (for example to configurable products), **When**
   the record does not match, **Then** the tab is not drawn and `?tab=<id>` opens the default tab.

---

#### User Story 3 — The Opportunity keeps working, on the one mechanism (Priority: P1)

**Acceptance Scenarios**:

1. **Given** the change is deployed, **When** an Opportunity opens, **Then** its strip, the *Tasks*
   tab, its label, its count and its position are unchanged, and selecting it sets
   `?tab=tasks.tasks` (OQ-6 = B).
2. **Given** a saved link or bookmark `/crm/opportunities/<id>?tab=tasks`, **When** it opens,
   **Then** the *Tasks* tab is selected and the address is rewritten to `?tab=tasks.tasks` with
   `replace` (no new history entry), following the product editor's `REMOVED_TABS` precedent.
3. **Given** `tasks`' contribution, **Then** its only change is its tab id (`tasks.tasks`) and the
   legacy alias it declares (`tasks`); its panel, count and permission are unchanged.

---

#### User Story 4 — A module author adds a tab to any host without editing it (Priority: P2)

**Acceptance Scenarios**:

1. **Given** a contribution declared with the kit helper, **When** it is built, **Then** `tsc`
   checks the panel and the count loader against the zone's props, and the static checks refuse a
   tab id not prefixed with the module's id and a tab id another contribution to the zone already
   uses.
2. **Given** a tabbed record screen added later, **When** its author follows the documented steps,
   **Then** it adopts with one zone member, one host declaration, one hook call and one splice, and
   no kit change.
3. **Given** the developer documentation, **Then** it explains in English and Polish how to add a
   tab to a host and when a tab should opt into layer 2.

---

#### User Story 5 — Quote request, project and task screens take contributed tabs (Priority: P2; may slip, OQ-2 = A)

**Acceptance Scenarios**:

1. **Given** R6, R7 and R8 adopted, **Then** US1 scenarios 1 to 5 and US2 hold on each.
2. **Given** the quote request's *Modify* tab holds a draft, **When** a contributed tab is selected,
   **Then** the draft is kept, as it is today for a switch to *History*.

### Layer 2 — participation (opt-in per contribution; in 0.115.0 by OQ-1 = C)

#### User Story 6 — An editable tab joins the host's one Save (Priority: P2, layer 2a)

**Independent Test**: A test-only tab on R1, R3 and R4 registers one save-session participant.

**Acceptance Scenarios**:

1. **Given** the operator changed a value in the contributed tab, **When** they switch to another
   tab, **Then** the change is kept, the contributed tab shows the unsaved marker (a dot, and the
   words "unsaved changes" in its accessible name), and the host's Save counts the change.
2. **Given** changes in a host tab and in the contributed tab, **When** the operator saves, **Then**
   the host's write runs first and the tab's second, through the contributor's own audited Command,
   and the host says how many changes it saved.
3. **Given** the tab's validation refuses a value, **When** the operator saves, **Then** nothing is
   written, the summary lists the tab's part with **Show**, and **Show** selects the contributed tab
   and focuses its first invalid field.
4. **Given** the host's write answered `409`, **When** the operator chooses *Reload*, **Then** every
   staged change is discarded, the tab's too, and the tab re-reads its values.
5. **Given** unsaved changes in the contributed tab only, **When** the operator leaves the record or
   switches scope, **Then** the host's one guard asks Save / Discard / Stay.
6. **Given** the tab's own write fails after the host's succeeded, **Then** the summary reports a
   partial save, the tab keeps its draft, and the next Save writes only that part.
7. **Given** the tab has unsaved changes, **When** its module is switched off and activation is
   re-read, **Then** the session drops them with the kit's "switched off" notice.

---

#### User Story 7 — A tab declares its scopes on the product editor (Priority: P2, layer 2b)

**Acceptance Scenarios**:

1. **Given** a tab that declares it supports Global only, **When** the editor is at a channel or a
   channel and language, **Then** the tab stays in the strip and its body is the editor's own
   global-only notice, with *Edit at Global* for an operator who may write (OQ-4 = A).
2. **Given** a tab that declares Global and channel, **When** the editor is at a channel, **Then**
   its panel renders, and its participant belongs to that scope's session.
3. **Given** a layer-1 tab, which declares no scopes, **Then** it renders at every scope, receives
   the scope in its props, and is responsible for what it shows there.

---

#### User Story 8 — A tab holds fields of the host record, governed by field rules (Priority: P2, layer 2b)

An integrator wants a tab whose fields are facts about the record itself (an organization's
*Credit insurance* number), which an operator override may relabel or make required, and which the
record's own audit entry records.

**Acceptance Scenarios**:

1. **Given** slot fields anchored to a contributed tab, **When** the tab opens, **Then** they render
   through the kit with their labels, help and read-only state, as slot fields in a host section do.
2. **Given** the operator edits them and saves, **Then** their values travel in the host's one
   request in `extensions.<moduleId>`, are written by the contributor's hook inside the host's
   Command, and appear in that Command's audit entry.
3. **Given** a field rule refuses a value (`422 FIELD_RULE_VIOLATION`), **Then** the host selects
   the contributed tab and shows the message on the field.
4. **Given** the operator lacks the slot's write permission, **Then** the field is read-only and the
   server refuses a write with `403 FIELD_WRITE_FORBIDDEN` all the same.
5. **Given** the product editor is not at Global, **Then** slot fields in a contributed tab are not
   editable (193 FR-127).

### Edge Cases

- **Many contributed tabs.** The strip scrolls (`b2b-tabs-scroll`); no host caps the number.
- **A contributed id equal to a host tab or a retired alias.** Impossible by construction: host
  ids are plain and contributed ids carry a `.` (FR-006).
- **Two contributions of one module with one id.** The lower weight wins; the check refuses it in
  the tree.
- **A legacy id equal to a host tab or another contribution's legacy id.** Refused by the check;
  at run time the host's tab, then the earlier contribution, wins.
- **A host tab added later with an id a contribution already uses.** The host's declaration gains
  the id in the same merge request (FR-024); the check reports every in-tree contribution it now
  shadows; an installed package learns of it from the release's upgrade note.
- **A layer-1 tab on a host with a Save.** Its writes are immediate and its sections say so; the
  host's guard does not count it. A panel that stages without joining the session is a defect of
  the panel (FR-012).
- **A layer-2a participant in a tab never opened.** It never registers, so it is clean and not
  written.
- **A tab whose panel would render nothing for this operator.** It must not be drawn empty: the
  contribution's read permission covers every read its panel needs (FR-011).
- **The record changes without a remount** (same route, another id). Panels remount by key; counts
  re-read.
- **The order and quote request screens gain `?tab=`.** An address without it opens the default
  tab, as today; nothing else changes.

## Requirements *(mandatory)*

### Functional Requirements

#### Layer 1 — the mechanism

- **FR-001**: The record-tab zone of `specs/183-record-tab-contributions/` MUST be the only
  mechanism by which a module contributes a whole in-page tab to another module's record screen. No
  second contribution kind, hook or registry is introduced.
- **FR-002**: Every record-tab zone MUST have a **host declaration** in `@endora-commerce/contracts`
  beside its zone member, stating the hosting module, its reserved tab ids (its own tabs and every
  retired alias it still redirects) and its default tab. Layer 2 adds fields to it (FR-030, FR-040,
  FR-050); a layer-1 host leaves them out.
- **FR-003**: Record-tab zone members MUST be named `<host>.<screen>.tabs` from the host's own words:
  `.detail.tabs` for a detail screen, `product.editor.tabs` for the product editor. One member per
  host screen (183 Z13).
- **FR-004**: The kit MUST read the reserved ids from the host declaration. A host MAY still pass
  extra reserved ids; the effective set is the union.
- **FR-005**: A contributed tab MUST keep 183's declaration and nothing more for layer 1: id, label
  key, optional count-label key, optional count loader, weight, optional `requiredPermission`,
  optional `match`, panel.
- **FR-006**: A contributed tab id MUST be namespaced with the contributing module's id (OQ-6 = B):
  `<moduleId>.<localId>`, where `<moduleId>` is the registry key of the contributing module
  (`moduleIdRe`, `^_?[a-z][a-z0-9_]*$`) and `<localId>` matches `^[a-z][a-z0-9-]{0,31}$`; for example
  `tasks.tasks` or `quote_requests.notes`. The full pattern is
  `^_?[a-z][a-z0-9_]*\.[a-z][a-z0-9-]{0,31}$`, at most 96 characters. Every character is in
  RFC 3986's unreserved set, so the id travels in `?tab=` unencoded (`URLSearchParams` leaves `.`,
  `_` and `-` alone; a `:` separator was rejected because it serialises as `%3A`). Host-owned tab ids
  stay plain (`^[a-z][a-z0-9-]{0,31}$`, no `.`), so a host id and a contributed id can never be
  equal. A contributed id MUST be unique within its zone; with the prefix, only two contributions of
  one module can collide.
- **FR-006a**: The contribution schema MUST refuse a contributed id that does not match the
  namespaced pattern, and `check:admin-zones` MUST refuse one whose prefix is not the contributing
  module's id (`record-tab-id-not-namespaced`). The schema cannot know the module (it is the registry
  key, D-142); the check and the kit (development warning, not drawn) can.
- **FR-006b**: A contribution MAY declare `legacyIds`: plain ids its tab was addressed by before
  namespacing. A host MUST rewrite a `?tab=` naming a visible contribution's legacy id to that
  contribution's namespaced id with `replace`, keeping every other query parameter and the navigation
  state. A legacy id MUST NOT be one of the host's reserved ids, and two contributions to one zone
  MUST NOT declare the same legacy id (`check:admin-zones`). The host learns the mapping from the
  kit, so it never spells the contributing module's id. While the contributing module is not drawn,
  a legacy id falls back to the default tab like any unknown id.
- **FR-007**: The zone props of each host MUST carry the record's id and, where a contribution
  needs to narrow with `match`, the matchable values as strings (the product editor: `productType`).
  The product editor's zone props also carry the editor scope.

#### Layer 1 — placement, presence, address, writes

- **FR-010**: Contributed tabs MUST be ordered by weight, then module id, and placed by the host as
  one contiguous run (OQ-3 = A). The default slot is after the host's content tabs and
  before its audit-trail tab (*History*, *Activity*), which stays last; a host without one puts them
  last.
- **FR-011**: A contributed tab MUST NOT be drawn when its module is off on either axis, its
  `requiredPermission` is not held, or its `match` does not agree. That permission MUST cover every
  read its panel needs, so a drawn tab is never empty.
- **FR-012**: A layer-1 panel MUST NOT stage changes. Its writes are immediate, through its own
  module's route (gated by its own `requireAdmin` code) and Command (`CommandBus.run`), and its
  sections carry the kit's `ImmediateBadge`.
- **FR-013**: Every adopted host MUST select a tab from `?tab=<id>` and replace (not push) the
  history entry when the operator selects a tab. The order detail and the quote request detail gain
  this.
- **FR-014**: A `?tab=` naming a contributed tab that is not drawn MUST open the host's default tab,
  with no error and no rewrite of the address. A tab that leaves the strip while selected falls back
  the same way.
- **FR-015**: A contributed tab MUST NOT be offered on a create form.
- **FR-016**: No host may name a contributing module (`check:admin-zones` `foreign-module-id`).

#### Layer 1 — adoption

- **FR-020**: `catalog` MUST adopt `product.editor.tabs` (R1); `orders`, `order.detail.tabs` (R2);
  `organizations`, `organization.detail.tabs` (R3); `customers`, `customer.detail.tabs` (R4). With
  no contribution, each host's tabs, order and behaviour MUST be unchanged; on the product editor
  that includes 193's invariants P-1 to P-6.
- **FR-021**: `crm`'s `opportunity.detail.tabs` (R5) MUST move to a host declaration with no change
  to its zone name, props or placement. `tasks`' contribution renames its id to `tasks.tasks` and
  declares `legacyIds: ['tasks']`; `crm` rewrites a legacy `?tab=tasks` (FR-006b), proven by a test.
  The `tasks` create screen's return address (the current `?tab=` URL) carries the new id.
- **FR-022**: `quote_requests` (R6), `projects` (R7) and `tasks` (R8) SHOULD adopt in 0.115.0; any
  of them may slip to the next release without holding the others (OQ-2 = A).
- **FR-023**: A tabbed record screen added after this feature MUST adopt layer 1 in the merge
  request that adds its strip, unless the merge request says why not.
- **FR-024**: A host that adds a tab of its own, or retires one into an alias, MUST add the id to its
  host declaration in the same merge request.

#### Layer 1 — checks, docs, cross-cutting

- **FR-025**: `check:admin-zones` MUST hold, for every record-tab zone: it is rendered with
  `useRecordTabZone` only; a contributed tab id is a string literal prefixed with the contributing
  module's id (FR-006a); no two contributions to the zone share an id; no legacy id is reserved by the
  host or declared twice (FR-006b).
- **FR-026**: The registered-bundles test MUST hold every record-tab label key and count-label key
  to an entry in both shipped languages of the contributing module's bundle.
- **FR-027**: Each adopting host MUST ship a test with a test-only contributed tab from a module of
  its own, proving: drawn and ordered, absent while off and without permission, and the `?tab=`
  deep link and fallback.
- **FR-028**: The developer documentation MUST gain a page on contributed record tabs, in English
  (`docs/docs/architecture/admin-record-tabs.md`) and Polish (its translation under `docs/i18n/pl/`),
  covering both layers and when a tab should opt into layer 2.
  `specs/conventions/module-admin-surfaces.md` MUST gain a *Record-tab hosts* section, the single
  home of the host obligations (FR-002, FR-010, FR-013, FR-023, FR-024, FR-027). The module pages
  of each adopting host MUST say that other modules may add tabs, in EN and PL.
- **FR-029**: The feature MUST add no runtime dependency, entity, migration, permission code,
  setting or palette action (a record tab is part of a detail screen, not a palette destination).
  Every change to a published shape MUST be additive; no sanctioned break and no D-number is needed
  (`research.md` R12).

#### Layer 2a — one Save (opt-in per contribution; in 0.115.0)

- **FR-030**: A host declaration MUST say whether the host's zones carry a save session. On such a
  host the record-tab zone props MUST carry the session handle, and a contributed panel MAY join
  the host's one Save through `useSaveParticipant`, under every rule of `module-admin-surfaces.md`
  § *Zone-panel editors save once*. A panel that does not call it is a layer-1 tab.
- **FR-031**: The save session MUST record, for each participant registered from a contributed tab,
  the tab it lives on, so the summary's **Show** selects that tab before it focuses the first
  invalid field.
- **FR-032**: A contributed tab MUST show the kit's unsaved marker while any of its participants
  holds an unsaved change, and only then.
- **FR-033**: A participating panel MUST keep every unsaved value in its participant's draft, never
  in component state alone; the panel unmounts when another tab is selected, and the session keeps
  the draft (180 R2).
- **FR-034**: A host's discard-and-reload MUST discard the contributed tabs' participants with
  everything else and MUST remount the selected contributed panel, so it re-reads.
- **FR-035**: A participating panel's `writable` flag is derived from its own module's write code.
  A contribution MUST NOT declare a write permission of its own (193 D-300.91).
- **FR-036**: Each host with a session MUST extend its FR-027 test to prove the count, the order, the
  **Show** routing, the unsaved marker and the partial-failure retry (180 SC-006).

#### Layer 2b — scopes and host-entity fields (opt-in per contribution; in 0.115.0)

- **FR-040**: A host declaration MAY list the editor scope levels the host edits at. A contributed
  tab on such a host MAY declare `scopes`, a subset that includes `global`; a tab that declares none
  renders at every scope (layer 1). A tab outside its declared scopes shows the host's global-only
  notice (OQ-4 = A).
- **FR-041**: `scopes` MUST be refused on a zone whose host declaration lists no scope levels, and
  without `global` (`check:admin-zones`).
- **FR-050**: A host declaration MAY list the declared forms whose slot fields may be anchored to a
  contributed tab on it. A slot field MAY then be anchored `{ tab: '<tabId>', position: 'start' |
  'end' }` to a tab the same module contributes there, and the contributed panel renders those
  fields with a kit component.
- **FR-051**: Slot fields in a contributed tab MUST follow every rule of 193 unchanged: the served
  `slotPermissions` decide read-only, `adminReads` decides whether the field renders, field rules
  are enforced in the host's Command for every writer, the values ride in the host part (not as
  participants), and product slot fields are written at Global only. No new rule, permission or
  write mechanism is introduced.
- **FR-052**: A field-rule or slot refusal on a slot in a contributed tab MUST select that tab and
  show the message on the field.
- **FR-053**: `check:admin-forms` MUST resolve a slot's `{ tab }` anchor to a tab its module
  contributes on a host that lists the slot's form, and refuse it otherwise.

### Key Entities

- **Record-tab host declaration**: what a host publishes about its strip. Layer 1: host module,
  reserved ids, default tab. Layer 2: save session, scope levels, slot-capable forms. Lives in
  contracts; not stored.
- **Contributed record tab**: a zone contribution with tab data; its id is namespaced
  (`<moduleId>.<localId>`) and it may declare `legacyIds`; layer 2b adds optional `scopes`.
- **Tab-anchored slot field** (2b): a 193 slot field whose anchor is a contributed tab.
- **Save-session participant** (2a): unchanged, but now records the tab it lives on.

## Success Criteria *(mandatory)*

- **SC-001**: Each layer-1 host adoption is one merge request in the host's module that changes no
  file of the kit.
- **SC-002**: A test-only module adds a tab to each of R1 to R4 with zero lines changed in the host.
- **SC-003**: With no contribution, each adopted host's accessible structure equals its
  pre-adoption snapshot (the product editor's P-1 snapshot, unedited).
- **SC-004**: A tab nobody may see costs zero requests and zero downloaded chunks.
- **SC-005**: With layer 2a, one Save writes a host change and a contributed-tab change in one
  operator action, each in the audit log under its own Command.
- **SC-006**: Every FR traces to a test that fails before its change (Principle III).
- **SC-007**: The Opportunity's *Tasks* tab behaves unchanged apart from its address, and every
  saved `?tab=tasks` link still opens it (rewritten to `?tab=tasks.tasks`).

## Assumptions

- No production module gains a tab in this feature. Each host proves the mechanism with a test-only
  contributor (`research.md` R18).
- Tab-body zones (`order.detail.payment`, `product.editor.channels`, `product.editor.seo`,
  `organization.detail.sales`, `profile.security`) stay as they are (OQ-5 = A).
- The quote request's *Modify* tab keeps its own draft and guard.
- With layer 2b, the operator form-layout screen (193) lists tab-anchored slot fields under the
  contributed tab's label; positions apply within that tab only (193 FR-128).
- `../paid-modules` was read on 2026-12-04: no paid module uses `RecordTabs`, `useRecordTabZone`,
  `recordTabComponent`, `RECORD_TAB_ZONE_NAMES` or a record-tab zone. They contribute to stack and
  route-tab zones and read `AdminZoneProps` of `product.editor.details.before`,
  `product.editor.pricing.before` and `product.editor.field.after`, none of which changes.

## Resolved questions

All rulings: owner, 2026-12-04.

- **OQ-1 — How much of layer 2 ships in 0.115.0? Resolved: C (owner, 2026-12-04).** Layers 1, 2a
  and 2b, including product-editor scopes and tab-anchored slot fields. Options were A (layer 1
  only), B (layers 1 and 2a, the architect's recommendation) and C.
- **OQ-2 — Which screens adopt layer 1 in 0.115.0? Resolved: A (owner, 2026-12-04).** R1 to R8;
  R6 to R8 may slip to the next release without holding the others.
- **OQ-3 — How is a contributed tab placed? Resolved: A (owner, 2026-12-04).** One host-chosen
  slot; contributions order by weight, then module id.
- **OQ-4 — What does the product editor show for a tab outside its declared scopes? Resolved: A
  (owner, 2026-12-04).** The global-only notice alone; the panel is not mounted.
- **OQ-5 — Do tab-body zones move to contributed tabs? Resolved: A (owner, 2026-12-04).** No; they
  stay a documented variant whose label and position the host owns.
- **OQ-6 — Are contributed tab ids namespaced by module? Resolved: B (owner, 2026-12-04).** Yes,
  because the prefix shows where a tab comes from. Format `<moduleId>.<localId>` (FR-006); host ids
  stay plain; legacy plain ids are rewritten with `replace` (FR-006b). The Opportunity's
  `?tab=tasks` becomes `?tab=tasks.tasks`, and saved links keep working. The architect had
  recommended A (no namespace) to avoid that rename.
- **OQ-7 — Do admin zone names and record-tab host declarations become contract-surface rows?
  Resolved: A (owner, 2026-12-04).** Zone name (stable, identity), zone props (additive-only, read),
  host reserved and default ids (stable, identity), derived by `check:release-intent` (WP-15).

### Contract-surface effect of OQ-6 B

- **The address.** The rename of `?tab=tasks` is a behavioural change covered by an alias: the old
  address keeps working, rewritten to the new one. Nothing a consumer compiles against changes.
- **The schema.** Requiring the namespaced pattern in `RecordTabDeclarationSchema.id` narrows what a
  contributor may supply, which is incompatible in the `write` direction for an out-of-tree
  contributor that uses a plain id. There is none: the only contributor is `tasks` (in tree), and
  `../paid-modules` has no record-tab contribution (read 2026-12-04), but third-party contributors
  may exist, so it is a break under `contract-surface.md` D-293.7. **D-304: namespaced record-tab
  ids, sanctioned break, owner 2026-12-04 (OQ-6 B).** The owner's OQ-6 ruling, made knowing that it
  renames `?tab=tasks`, is the sanction. Its three obligations: WP-1's changeset is marked
  `breaking change`; WP-10 adds the 0.115.0 upgrade-note item (EN and PL) with an explicit anchor;
  WP-15 adds the row to `backend/scripts/ledgers/contract-surface-breaks.ts`.
- **Everything else** (`legacyIds`, the new finding, the kit's rewrite helper) is additive.
