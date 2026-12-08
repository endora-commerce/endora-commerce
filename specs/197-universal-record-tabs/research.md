# Research: Universal record-tab extensions

Each decision is written as **decision → rationale → alternatives rejected**. A decision that the
owner must take is marked with its OQ number and states the recommendation only; `spec.md`
§ *Open questions* is where it is ruled.

Code read for this document (all on `origin/master`, 2026-12-04):

- `packages/admin-kit/src/zones/use-record-tab-zone.tsx`, `AdminZone.tsx`, `RouteTabsZone.tsx`,
  `use-admin-zone.ts`, `AdminContributionsProvider.tsx`
- `packages/admin-kit/src/save-session/SaveSessionProvider.tsx`, `session-store.ts`,
  `contribution-context.ts`, `run-save.ts`
- `packages/admin-kit/src/contributions/zone-component.ts`, `packages/admin-kit/src/ui/tabs.tsx`
- `packages/contracts/src/admin-contributions.ts` (zone enum, `RECORD_TAB_ZONE_NAMES`,
  `RecordTabDeclarationSchema`, `AdminZoneContributionSchema`, zone props)
- `packages/modules/catalog/src/admin/pages/ProductEditor.tsx` (`TAB_IDS`, `REMOVED_TABS`,
  `GLOBAL_ONLY_TABS`, `tabOfZone`, `save`, `reloadDiscarding`, `showPart`, `panel()`)
- `packages/modules/{orders,organizations,customers,crm,quote_requests,projects,tasks}/src/admin/pages/*Detail.tsx`
- `backend/scripts/check-admin-zones.ts`, `backend/scripts/check-admin-forms.ts`
- `specs/183-record-tab-contributions/`, `specs/193-admin-form-extensions/contracts/field-slots.md`,
  `form-field-declaration.md`, `product-editor-adoption.md`,
  `specs/180-one-save-zone-editors/contracts/save-participation.md`
- `<commercial modules' checkout>/modules/*/src/admin/index.ts` and their `zones/` (read-only)

## R0 — Two layers *(OQ-1 = C, owner 2026-12-04: all layers in 0.115.0)*

**Decision.** Layer 1 is the base every adopted host offers: a tab is an arbitrary content panel
with a label, an optional count, presence and a read permission, an order and an address; it saves
its own data, if any, through its own module's Command. Layer 2 is opt-in per contribution: 2a joins
the host's one Save (180 as it stands), 2b declares scopes and places 193 slot fields in the tab.

**Rationale.** Owner direction of 2026-12-04: most tabs are content panels that add nothing to the
host's save, and the mechanism must not force scope, field-rule and permission machinery on them.
Every prior-art system below separates the two the same way (a tab or widget that renders and saves
itself, and a form extension that rides the host's save). Layering also sizes the work: a host's
layer-1 adoption is one small merge request in its own module, and the kit work of layer 2 is
separate and can be deferred without touching any host's layer 1.

**Ruling: C (owner, 2026-12-04)**, all layers in 0.115.0. The architect had recommended B (layers 1 and 2a): 2a is a small kit change on top of 180 that the
three hosts with a session need for an editable tab to behave like their own tabs; 2b has no
contributor yet.

**Alternatives rejected.** *A single layer where every tab may stage, declare scopes and carry
slots*: it makes the simplest tab pay for the editor's model, and it couples every host adoption to
the product editor's. *Layer 2 as a different zone kind*: two mechanisms for one thing; opting in
is a property of the contribution (does its panel call `useSaveParticipant`, does it declare
`scopes`, do slots anchor to it), not of the zone.

## Prior art

The owner asked how Magento 2, Medusa.js v2 and Sylius let a module contribute tabs to admin record
screens. The facts below come from a research pass of 2026-12-04 over each project's documentation
and source; the links are its sources.

### Magento 2

- **Mechanism.** On UI-component forms (product, company) a module ships its own
  `view/adminhtml/ui_component/product_form.xml`, merged into the core form; a `<fieldset>` is a
  collapsible section. Dynamic structure comes from a form *modifier* (`ModifierInterface`,
  `modifyMeta` / `modifyData`) registered in `etc/adminhtml/di.xml` into the virtual type
  `Magento\Catalog\Ui\DataProvider\Product\Form\Modifier\Pool` with a `sortOrder`. The order view and
  the customer edit screen use a second, older system: `Magento\Backend\Block\Widget\Tab\TabInterface`
  blocks added through layout XML (`sales_order_view.xml`, `addTab` on `sales_order_tabs`).
  Sources: <https://developer.adobe.com/commerce/php/tutorials/admin/custom-product-creation-form>,
  <https://developer.adobe.com/commerce/php/tutorials/admin/custom-product-creation-form/modifier-class>,
  <https://developer.adobe.com/commerce/frontend-core/ui-components/concepts/modifier>.
- **Content.** Arbitrary (`htmlContent` or a custom JS component; a legacy tab is any block).
- **Save.** A fieldset's fields post with the host form, so there is one Save. EAV attributes save
  themselves; other data needs a plugin on `Product\Initialization\Helper::initialize` or an
  observer on `catalog_product_save_after`. Order-view tabs have no Save.
- **Scope.** The host handles store-view scope only for EAV attributes (*Use Default Value*);
  anything else is the extension's problem.
- **Permissions.** No declarative ACL per fieldset: a modifier calls
  `AuthorizationInterface::isAllowed()`, a legacy tab implements `canShowTab()` / `isHidden()`.
- **Ordering.** `sortOrder`; conditional visibility inside the modifier.
- **Pain.** Verbose XML and KnockoutJS, and two incompatible tab systems. Adobe's out-of-process
  Admin UI SDK exists partly because of this:
  <https://developer.adobe.com/commerce/extensibility/admin-ui-sdk/extension-points/product>.

### Medusa.js v2

- **Mechanism.** A React widget in `src/admin/widgets/*.tsx` exports `defineWidgetConfig({ zone })`.
  Zones are fixed per page (`product.details`, `product.details.side`, `order.details`,
  `order.details.side`, `customer.details`; none for companies). UI routes add whole pages, not
  tabs. Sources: <https://docs.medusajs.com/learn/fundamentals/admin/widgets>,
  <https://docs.medusajs.com/resources/admin-widget-injection-zones>.
- **Content.** Arbitrary; the widget receives the record as `data` (`DetailWidgetProps<AdminProduct>`).
- **Save.** The widget saves on its own through its own API route (a custom module and a module
  link). Core forms cannot be extended; `additional_data` and workflow hooks exist on the server but
  the admin UI does not use them: <https://github.com/medusajs/medusa/discussions/5133>.
- **Scope.** None. **Permissions.** No permission field in the widget config; RBAC is recent
  (v2.15.5) and a widget must check for itself.
- **Ordering.** The `.before` / `.after` zones are deprecated since v2.17.2; widgets append, and
  operators rearrange them in the Layout Composer. A conditional widget returns an empty fragment.
- **Pain.** No tabs, no fields in core forms, a second Save button, scope left to the extension.

### Sylius

- **Mechanism.** In 2.x, `sylius_twig_hooks` YAML. The product update screen has two hooks,
  `sylius_admin.product.update.content.form.side_navigation` (the tab links, priorities 900 to 0)
  and `…content.form.sections` (the panes); a plugin adds a hookable to **each** (a template or a
  Live Component with props). Source:
  <https://github.com/Sylius/Sylius/blob/2.1/src/Sylius/Bundle/AdminBundle/Resources/config/app/twig_hooks/product/update.yaml>.
  The 1.x menu event `sylius.menu.admin.product.form` (with `sylius_template_events`) was removed in
  2.0. Fields come from an `AbstractTypeExtension` on `ProductType`:
  <https://docs.sylius.com/the-customization-guide/customizing-forms>.
- **Save.** Form-extension fields mapped onto the extended entity ride the host's single Save;
  unmapped data needs a form event or listener. The order show page is not a form.
- **Scope.** The host scopes only its own translatable and channel-aware models; an extension field
  is scoped only if it is modelled that way.
- **Permissions.** No RBAC in core (it is in Sylius Plus) and nothing per tab.
- **Ordering.** `priority`, a static `enabled: false`; runtime conditions in the template.
- **Pain.** Hook names are discovered through the profiler, and one tab needs two hookables kept in
  sync.

### Comparison

| | Magento 2 | Medusa.js v2 | Sylius 2 | Endora (this spec) |
| --- | --- | --- | --- | --- |
| Unit of contribution | fieldset, modifier or tab block | zone widget | Twig hookable, twice (nav + section) | one record-tab contribution: label, count and panel together |
| Where | merged XML / DI pool | closed zone list per page | named hooks found in the profiler | closed, typed zone enum and props map (`AdminZoneNameSchema`, `AdminZonePropsMap`) |
| Arbitrary content | yes | yes | yes | yes (layer 1) |
| Joins the host's Save | yes for attributes, else observer or plugin | no | yes (form extension) | opt-in: 2a save session, 2b slot fields in the host Command |
| Scope handled by the host | EAV attributes only | no | its own models only | declared by the tab (2b); slot fields host-owned |
| Permission per tab | hand-checked | hand-checked | none in core | declared `requiredPermission`, applied before render |
| Server-enforced field permissions and rules | no | no | constraints of the extended form | `requireAdmin` gates, `fieldSlotHook` `writePermissions`, field rules in the Command (193) |
| Ordering | `sortOrder` | operator layout | `priority` | `weight`, then module id; host picks the slot |

### What we take and what we reject

| # | Point (research takeaway) | Our answer |
| --- | --- | --- |
| P1 | **The base unit needs no form.** All three converge on a slot plus an arbitrary component plus the record's context, with a stable name and priority ordering. | **Take.** That is layer 1: a closed zone name, `weight`, the record id (and the editor scope) as typed props, and an arbitrary panel that saves itself through its own Command (Medusa's widget model). We add what Medusa lacks: a tab of its own with a label and count, and presence decided before any chunk loads. |
| P2 | **The label and the content are one declaration.** Sylius needs two hookables per tab (navigation and section) that drift; Magento has two tab systems. | **Take.** One `recordTabComponent(...)` declares the tab's id, label, count and panel together (183), and one hook gives the host both the strip items and the panel. We reject Sylius' two-hook model and keep one system for every record screen (FR-001). |
| P3 | **Joining the host's Save must be opt-in and typed, never implicit**, and must not produce two Saves. Magento's flaw is that it is automatic for attributes and ad hoc for everything else; Medusa's widget forces a second Save. | **Take.** Layer 2 is opt-in per contribution and typed: a zone carries a save-session handle only when its host declaration says so (2a), so a panel on any other zone cannot try (`tsc` refuses it). Within 2a the host's one Save runs every part; a participant renders no Save of its own (180 item 3). We reject Magento's observer-after-save persistence: a contributed host field is written by a `fieldSlotHook` inside the host's Command and audited with it (2b, Principle XIII). |
| P4 | **Declarative permission codes on the panel and the fields, enforced on the server and in the UI** — a gap none of the three closes. | **We already have it, and reuse it.** A tab's read gate is its declared `requiredPermission`, applied before render; its own writes go through routes gated by `requireAdmin('<code>')` and the Command Bus; host-record fields use 193's `fieldSlotHook({ writePermissions })`, served to the UI as `slotPermissions` and refused server-side with `403 FIELD_WRITE_FORBIDDEN`, and field rules are enforced in the host's Command for every writer. No permission is hand-checked in a panel, and a contribution declares no write permission of its own (193 D-300.91). |
| P5 | **Scope belongs to the host for declared fields**: a field says global, channel or locale; the host renders the switcher and fallback. | **Take, partly.** The product editor already owns one scope switcher for the whole editor (174). A tab declares the scope levels it supports and the host shows its own global-only notice elsewhere (2b, FR-040); slot fields in a tab follow the host's rule (Global only on the product, 193 FR-127). We reject Magento's per-field *Use Default Value* controls inside a contributed section: the editor's scope model is whole-editor, and a second model in tabs would contradict it. |
| P6 | **Conditional visibility** by returning an empty fragment (Medusa) or inside the modifier (Magento). | **Reject.** A panel that renders nothing still costs its chunk and leaves an empty tab. We narrow with data before render: presence, `requiredPermission` and `match` on string props (FR-011). |
| P7 | **Operator rearrangement** (Medusa's Layout Composer). | **Not now.** Out of scope; operators already arrange declared form fields (193 form layout). Tab order is the host's slot plus `weight` (OQ-3). |
| P8 | **Merging into the host's form definition or entity** (Magento XML merge, Sylius form type extension with an entity override). | **Reject.** It changes core's form and entity, which Principle XV forbids. Host-record data lives in the contributing module's storage and reaches the host only through declared slot anchors (193). |

## R1 — Generalise the record-tab zone; do not add a second mechanism

**Decision.** The record-tab zone of 183 (`RECORD_TAB_ZONE_NAMES`, `recordTabComponent`,
`useRecordTabZone`) is the mechanism. This feature adds a host declaration, `scopes`, tab
attribution in the save session, an unsaved marker, a panel remount key and a slot anchor. It adds
no new contribution kind, hook or registry.

**Rationale.** 183 already solved the hard parts: presence and permission decided before any chunk
loads, lazy counts, collisions, per-contribution error boundaries, and a check that reads the render
and contribution sites. SC-004 of 183 promised that a second host would need one enum member, one
hook call and one splice. What it lacks is what an *editor* needs, and each gap is additive. The
issue asks for one mechanism, not two (`opportunity.detail.tabs` stays on it).

**Alternatives rejected.**

- *A `<RecordTabsHost>` component that owns the strip.* Hosts differ in what surrounds the strip
  (the product editor's scope bar and Scope map drawer, the organization's header Save, the order's
  sidebar column). A component that owns the strip would have to take all of that as props, or each
  host would wrap its own strip around it anyway. 183 chose a hook for this reason (its RT3).
- *Contributed tabs as sections of a declared form.* A declared form's sections are the owner's
  frozen identity (`contract-surface.md`, *Field key, section key*); a module cannot add one. A tab
  also holds things that are not fields (lists, actions).
- *Route-level tabs (`<RouteTabsZone>`) for record screens.* Each tab would be a page: the one Save
  could not span them, the scope switcher would have to be repeated, and the record would be re-read
  per tab.

## R2 — A host declaration in contracts

**Decision.** Each record-tab zone has a `RecordTabHostDeclaration` in
`packages/contracts/src/admin-contributions.ts`: host module, reserved ids, default tab, scope
levels, save session, slot-capable forms. `RECORD_TAB_HOSTS` maps every record-tab zone to its
declaration, typed `satisfies Record<RecordTabZoneName, RecordTabHostDeclaration>`, so a member
without a declaration, or a declaration without a member, is a `tsc` error.

**Rationale.** In 183 the host passes `reservedIds` as a hook option. That is invisible to the
check, so a contribution whose id collides with a host tab is found only at run time, by a warning
in development. Data in contracts is what `check:admin-zones` and `endora generate` can read
(the zone enum, the props map and the declared forms are already there). It also gives the kit what
it needs to apply `scopes` and the slot anchor without the host passing it each time.

**Alternatives rejected.**

- *Keep reserved ids as a hook option only.* No static collision detection (above).
- *Put it in the host module's manifest.* The manifest is the backend-facing declaration and is
  read by the composer; the zone enum and props live in contracts, and splitting a zone's facts over
  two files is two places to forget.
- *Derive reserved ids from the host's source (`TAB_IDS`).* Each host spells its tab list
  differently (`TAB_IDS`, `OPPORTUNITY_TABS`, `PROJECT_TABS`, inline arrays), and the retired
  aliases (`attachments`, `scopes`) are in a different constant. A derivation would be a heuristic.
  Instead, each host has a test asserting that its own tab ids and aliases equal its declaration's
  `reservedIds`.

## R3 — Naming

**Decision.** `<host>.<screen>.tabs`: `product.editor.tabs`, `order.detail.tabs`,
`organization.detail.tabs`, `customer.detail.tabs`, `quote_request.detail.tabs`,
`project.detail.tabs`, `task.detail.tabs`. `opportunity.detail.tabs` keeps its name.

**Rationale.** 183 RT1 fixed `<host>.detail.tabs`; the product editor's zones are all
`product.editor.*` (Z14, the host's own word for the screen). Generalising the rule to
`<host>.<screen>.tabs` covers both and keeps every existing name.

**Alternatives rejected.** *`product.detail.tabs`*: the screen is called the editor in every other
member and in the module's own copy.

## R4 — Placement and order *(OQ-3 = A, owner 2026-12-04)*

**Recommendation: A, one host-chosen slot.** Contributions order themselves by weight, then module
id. The host splices the run once. Default slot: after the host's content tabs, before its audit
trail tab (*History*, *Activity*), or last when it has none.

**Rationale.** It is 183's rule, it is what `opportunity.detail.tabs` does, and it keeps every host
free to reorder its own tabs. A placement field can be added to the tab declaration later as an
optional key (a `write`-direction widening, compatible).

**Alternatives** (for the owner): B, anchors to host tab ids, makes every host tab id a positional
contract; C, named groups per host, adds surface that no contributor has asked for yet.

## R5 — Layer 2a: telling the save session which tab a part lives on

**Decision.** `ZoneContributionInfo` (the context `renderPanel` provides) gains `tabId`. The save
session records it on each participant it registers (`ParticipantMeta.tab: string | null`) and
`useSaveSession()` gains `tabOf(partId): string | null`. A host's **Show** handler selects
`tabOf(partId)` when it is not `null`, before its existing zone mapping.

**Rationale.** All contributed tabs of a host share one zone, so the product editor's `tabOfZone`
cannot tell them apart. The participant is registered inside the panel's contribution context, which
is where the tab id is known. Everything else of 180's model holds: the store keeps a dirty
participant's draft, `validate` and `save` after its panel unmounts, so a tab switch loses nothing
and an unopened tab's part is never registered and never dirty.

**Alternatives rejected.**

- *Keep contributed panels mounted and hidden once opened* (as `RfqDetail`'s *Modify* tab and
  `CustomerDetail`'s *Profile* do). It costs every opened tab's requests and memory for the life of
  the page, and 180 R2 already keeps the draft without it.
- *Let the contributor pass its tab id to `useSaveParticipant`.* A second place to state a fact the
  kit already has; a typo would route **Show** to nowhere.

## R6 — Layer 2a: the unsaved marker on a contributed tab

**Decision.** `useRecordTabZone` reads the session snapshot when the host has one, and sets each
contributed tab's `unsaved` to the kit's `core` string (`recordTabs.unsaved`, EN and PL) while any
participant whose `tab` is that id is counted dirty. The host spreads it into `TabItem.unsaved`.

**Rationale.** `TabItem.unsaved` already exists and is what *Modify* (RFQ), *Profile* (customer)
and *Overview* / *Commerce* (organization) use. The kit has the data; the host must not compute it
per contribution.

**Alternative rejected.** *The contributor reports its own dirty state through a callback.* Two
sources of truth for one fact.

## R7 — Layer 2b: scope on the product editor *(OQ-4 for what is shown outside a tab's scopes)*

**Decision.** A contribution to a scoped zone may declare `scopes` (a subset of the host
declaration's levels that includes `global`). A tab that declares no `scopes` renders at every
level the host declares, with the level in its props (contract P3, FR-040). The product editor's zone props
carry `scope: ScopeRef`. `useRecordTabZone` takes the host's current level as an option and returns,
per tab, `availableAtScope`. The host renders its own global-only notice for a tab that is not
available at the current level.

**Recommendation for OQ-4: A, the notice alone.** It is what the editor does for its zone-backed
tabs (*Pricing*, *Channels*: `ProductEditor.tsx`, "the zone-backed tabs … take no read-only flag,
so they show the notice alone"). B would oblige every contributor to implement a read-only mode; C
moves the strip under the operator on every scope switch.

**Why `global` is required.** The notice offers *Edit at Global*. A tab that existed at a channel
but not at Global would need a different notice and a different jump; nobody has asked for one. The
constraint can be relaxed later (`write` widening).

**Session.** Unchanged: the product editor's session key includes the scope, so a participant
belongs to the scope it was opened at, and the guard asks before a scope switch (180 OQ-4 = A).

**Alternative rejected.** *A `scopes` declaration per field.* Path S slot fields are already Global
only on the product (193 FR-127); path P fields are the contributor's to scope, with the scope it
receives in its props.

## R8 — Write paths: layer 1 uses the contributor's own Command; layer 2b adds the host's `extensions`

**Decision.** Both paths exist, by layer: path P (the contributor's own Command) is layer 1's and
layer 2a's; path S (slot fields in the host Command's `extensions`) is layer 2b's. Neither is new.

| | Path P: contributor's own Command | Path S: host Command's `extensions` |
| --- | --- | --- |
| What it is for | the contributor's own records (rows, documents, its own settings for the record) | facts about the host record (one value per record) |
| Save | save-session participant (180) on a host with a session; immediate otherwise | in the host part of the one Save (193 FR-016) |
| Audit | the contributor's Command | the host's Command, through `noteAuditChanges` |
| Write permission | the contributor's route gate (`requireAdmin`), the panel's `writable` | `fieldSlotHook({ writePermissions })`, served as `slotPermissions` |
| Field rules | only if the contributor declares its own field set and form (FR-035) | yes, the host field set's rules apply in the host's Command |
| Hosts | all | hosts with a declared form: product, organization, customer, opportunity, project |
| Scope (product) | the panel's own, from `scope` in props | Global only |

**Rationale.** Each path already exists and is audited through the Command Bus (Principle XIII);
the feature only lets both live in a tab. Path P alone would push host facts into side records that
escape the host's audit and field rules; path S alone would forbid lists and actions in tabs and
leave the order, quote request and task screens with no editable tab at all. Under OQ-1 A or B,
path S in a tab waits; a module that needs a host-entity field before then places a slot in an
existing host section, as 193 already allows.

## R9 — Layer 2b: slot fields anchored to a contributed tab

**Decision.** `AdminFieldContributionSchema.anchor` gains a third variant,
`{ tab: string; position: 'start' | 'end' }`. The kit exports `ContributedTabFields` (from
`@endora-commerce/admin-kit/components`, beside `DeclaredFormSection`), which a contributed panel renders where it wants the fields;
it reads the host's `DeclaredFormProvider` from context and renders the module's slot fields
anchored to the current tab, in layout order (193 §5), through `FormField` or, on an inline host,
`InlineEdit` (193 §3.1). `useDeclaredForm` gains `tabOfKey(wireKey)` so a host can route a refusal
to the tab.

**Rationale.** Slot fields already carry the server path, the permission model and the field
rules. Only the place is new. Rendering through a kit component inside the panel lets a tab mix
slot fields with path-P content (R8).

**Host obligation.** A host whose declaration lists forms renders `renderPanel(id)` inside its
`DeclaredFormProvider` for that form, so the context is there. On the product editor that provider
already wraps the *Attributes* and *Media* tabs.

**Alternatives rejected.**

- *A contributed section key in the host's declared form.* Section keys are the owner's frozen
  identity (R1).
- *The kit renders the slot fields itself above the panel.* The contributor could not place its
  own content around them, and a tab of slot fields only would need a panel that renders nothing.

## R10 — Layer 2a: reload remounts the panel

**Decision.** `useRecordTabZone` takes a `panelKey` option. `renderPanel` keys the error boundary
on `${module}:${id}:${panelKey}`. A host passes the key it already bumps on reload
(`OrganizationDetail.tsx` passes `reloadKey` to its `AdminZone`; the product editor bumps one in
`reloadDiscarding`).

**Rationale.** After a `409`, the host discards every part (`session.discardAll()`), but a mounted
panel that read its data on mount keeps showing the old values. Remounting is the existing pattern.

## R11 — Hosts without a save session

**Decision.** The order, quote request and task screens have no one Save, and this feature does not
give them one. Their record-tab zones carry no `saveSession` prop; a contributed panel there writes
immediately (FR-012) and shows `ImmediateBadge`. The opportunity and project screens edit inline;
their record-tab zones carry no session either, and path S there uses 193's inline mode.

**Rationale.** 180 § *Zone hosts that do not change*: a host whose panels write nothing staged needs
no session. Adding a Save to the order detail would be a product change nobody asked for.

## R12 — Contract surface

**Finding.** Every change is additive:

| Change | Package | Direction | Compatible because |
| --- | --- | --- | --- |
| New members of `AdminZoneNameSchema` and `RECORD_TAB_ZONE_NAMES` | contracts | write (a contributor supplies a zone name) | accepted values widen. Neither is a row of `contract-surface.md` today; both have grown in most releases |
| New entries of `AdminZonePropsMap` | contracts | read | a new key; no existing entry changes |
| `RecordTabHostDeclaration`, `RECORD_TAB_HOSTS` | contracts | new export | nothing consumed it before |
| `RecordTabDeclarationSchema.scopes` (optional) | contracts | write | an optional field |
| `RecordTabDeclarationSchema.id` also accepts `<moduleId>.<localId>` (OQ-6 = C) | contracts | write | accepted values widen; plain ids stay valid, nothing is renamed |
| `TabItem.module` (optional, rendered as `data-module`) | admin-kit | write | an optional field |
| `AdminFieldContributionSchema.anchor` third variant | contracts | write | accepted values widen |
| `useRecordTabZone` options `scopeLevel`, `panelKey`; result fields `availableAtScope`, `unsaved` | admin-kit | call / read | optional options; added result fields |
| `ZoneContributionInfo.tabId`, `ParticipantMeta.tab`, `useSaveSession().tabOf` | admin-kit | read | added fields |
| `ContributedTabFields`, `tabOfKey` | admin-kit | new exports | — |

No method, type or literal is removed or narrowed, so no deprecation release, sanctioned break or
owner D-number is needed. admin-kit components are outside the list
(`contract-surface.md`, *Not on the list*).

**Consumers checked.** The commercial modules' checkout (2026-12-04): no use of record-tab zones, `RecordTabs`,
`recordTabComponent` or `RECORD_TAB_ZONE_NAMES`. Paid modules call `zoneComponent` on stack and
route-tab zones and read `AdminZoneProps` of three product-editor zones; none changes. The PIM
admin layers must still build after the product editor adoption (193 P-3,
`scripts/check-paid-admin-layers.sh`).

**OQ-7 = A (owner, 2026-12-04).** Zone names are compiled against by paid modules and instances, yet only
`tsc` protects them. Adding *admin zone name* (stable, identity), *zone props* (additive-only, read)
and *record-tab host reserved and default ids* (stable, identity) as rows, with the derivation in
`check:release-intent`, would make a rename a reported break. It is a policy change to the
convention, so the owner decides.

## R13 — Static checks: extend, do not add

**Decision.** Extend `check:admin-zones` (`backend/scripts/check-admin-zones.ts`) and
`check:admin-forms` (`backend/scripts/check-admin-forms.ts`, analysis in
`packages/cli/src/lib/admin-forms.ts`) and the registered-bundles test, rather than add a script.

**Rationale.** `check:admin-zones` already reads `useRecordTabZone` and `recordTabComponent` sites
(`ZONE_RENDERER_HOOKS`, `ZONE_CONTRIBUTION_HELPERS`) and the zone enum; the new findings are about
the same population. A second script would be a second derivation of the same population, which
`check-estate.md` warns against. Each new finding ships with a red proof and the check's read
disclosure, per `specs/conventions/check-estate.md`.

**New findings.**

| Layer | Check | Finding | Refuses |
| --- | --- | --- | --- |
| 1 | `check:admin-zones` | `record-tab-zone-wrong-renderer` | a record-tab zone rendered with `<AdminZone>` or `useAdminZone` |
| 1 | `check:admin-zones` | `record-tab-id-reserved` | a contribution's literal `tab.id` in the host declaration's `reservedIds` |
| 1 | `check:admin-zones` | `record-tab-id-duplicate` | two contributions to one zone with one literal `tab.id` |
| 2b | `check:admin-zones` | `record-tab-scopes-unscoped` | `scopes` on a zone whose host declaration has no scope levels, or `scopes` without `global` |
| 1 | `check:admin-zones` | `computed-tab-id` | a `tab.id` that is not a string literal |
| 1 | `check:admin-zones` | `record-tab-id-not-namespaced` | **warning only**: a contributed id without the `<moduleId>.` prefix (OQ-6 = C) |
| 1 | `check:admin-zones` | `record-tab-id-foreign-prefix` | a dotted id whose prefix is another module's id |
| 2b | `check:admin-forms` | `unknown-anchor-tab` | a slot `{ tab }` anchor naming a tab its module does not contribute to a host listing the slot's form |
| 1 | registered-bundles test | (existing missing-key finding) | a record-tab `labelKey` / `countLabelKey` absent from the contributor's `en.json` or `pl.json` |

The member ↔ declaration pairing is held by `tsc` (R2), so it needs no finding.

## R14 — `?tab=` on the order and quote request screens

**Decision.** Both screens move from local state to `?tab=`, replacing the history entry, with the
bare address meaning the default tab.

**Rationale.** FR-013 (a saved link to a contributed tab) needs an address. Every other record
screen already has one. The behaviour of an address without `?tab=` is unchanged.

## R15 — Tab-body zones *(OQ-5 = A, owner 2026-12-04)*

**Recommendation: A, keep.** `order.detail.payment`, `product.editor.channels`,
`product.editor.seo`, `organization.detail.sales` and `profile.security` are host tabs whose body a
module fills: the host owns the label, the position and the vocabulary, and decides that the tab
exists only while the zone has a contributor (Z15). That is a different contract from "a module adds
a tab", and `product.editor.seo` passes staging callbacks into the host's own write, which a
record-tab contribution cannot. Converting them would rename zones (a removal under the stable tier)
for no operator-visible gain. The documentation states when to use which.

## R16 — Tab ids: a namespacing convention, not a rule *(OQ-6 = C, owner 2026-12-04, revised from B)*

**Ruling: C.** `<moduleId>.<localId>` (`contracts/record-tab-hosts.md` RT7a) is the documented
convention for new contributed ids, because it shows where a tab comes from; the schema accepts it
beside 183's plain ids, and `check:admin-zones` warns on an id without it. `.` was chosen over `:`
because it is unreserved and `URLSearchParams` leaves it unencoded; `/` would read as a path.
Origin is visible whatever the id: the hook item's `module`, the kit's `data-module` attribute and
the check's listing. The Opportunity's `tasks` tab keeps `?tab=tasks` (saved links and bell entries
hold it) and is the one known warning. The earlier ruling B (required prefix, with a rename and
legacy-id rewrites) is withdrawn; it would have been a contract break the owner did not intend.
Collisions are refused by the check in the tree (R13) and resolved deterministically at run time
(183 FR-008).

## R17 — Adoption set *(OQ-2 = A, owner 2026-12-04)*

**Recommendation: A, R1 to R8**, in separate work packages so that R6 to R8 can move to the next
release without holding the rest. The inventory in `spec.md` gives the per-screen reasons. R9 to
R11 are configuration records or builders with no request for extension; FR-023 makes a later
adoption mandatory only for new strips.

## R18 — Proof without a production contributor

**Decision.** No production module gains a tab in this feature. Each host's adoption ships a test
with a test-only contributor (FR-027), on 180 SC-006's precedent. The product editor's off-state
integration test (193 P-6) passes unedited (T024); the host test carries both presence axes.

**Rationale.** YAGNI (Principle IV): the issue asks for the mechanism. A demo contribution in core
would be core naming a use case no customer asked for.
