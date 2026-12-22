# Research — Admin form extensions (193)

Architect rulings R-1 to R-24 (R-22 also carries D-300.8, and R-24 carries D-300.9 to D-300.16,
the phase 2 architect rulings). Each one gives the decision, the reasons for it, and the
alternatives that were rejected. On 2026-11-27 the owner answered OQ-193-1 to OQ-193-6; the answers
are recorded as **D-300** in `spec.md`. R-21 to R-23 design what D-300.5 and D-300.6 require.

Measured against `origin/master` at `419ffad74`.

## R-1: Field sets are declared in contracts, beside the write schemas

**Decision.** Each host entity that offers form extensions declares a **field set** with
`defineFieldSet` in `@endora-commerce/contracts`, in the owner's domain file family (for example
`packages/contracts/src/organization-form.ts`, beside `organization-hooks.ts`). It also declares one
or more **admin forms** with `defineAdminForm`, which are layouts over that field set. Both are plain
data plus TypeScript literal types. The owner's manifest lists them (`fieldSets`, `adminForms`) so
that composition and the CLI can read them without loading backend or admin code, the reason 187
R-1 gives for `extends`.

**Rationale.** Principle II puts every cross-package shape in contracts. A field key is consumed by
the owner's admin, by other modules' admin layers and manifests, by the platform's composition
checks and by the server-side rule check, so it crosses every boundary in the system. A literal
union of keys makes an anchor or override on an unknown key a type error in the contributor's own
build, before any check runs.

**Rejected.**
- *A server-driven form schema that every module may modify* (Magento's UI-component XML plus data
  providers). The final form becomes unknowable statically, conflicts resolve as last-writer-wins,
  and it violates XV's "no silent conflict".
- *Deriving keys from the JSX.* A rendered form is not a declaration, and two forms of one entity
  would disagree about what a key means.
- *Deriving keys from the Zod body schema alone.* The schema carries types and bounds but not
  sections, order, `accepts` or writers. FR-003 holds the two in agreement instead.

## R-2: Field keys are contract surface

**Decision.** `contracts/form-field-declaration.md` §5 adds rows to
`specs/conventions/contract-surface.md`:

- Field-set id and form id: **frozen**, identity.
- Field key and section key: **stable**, identity.
- Value type: **stable**, read.
- `accepts`: **stable**, write. Widening is compatible; narrowing needs a deprecation release.
- Platform control ids: **stable**, identity.
- Format ids: **additive-only**.

A renamed key keeps the old one as a `deprecatedAliases` entry for one release (FR-071).

**Rationale.** An overlay anchored on `taxId` breaks silently if `taxId` becomes `vatNumber`.
`contract-surface.md` already governs exactly this kind of identifier that a consumer names, such
as hookable action ids and policy-point ids.

**Cost to core modules, stated plainly.** Adopting a form makes its keys a promise. Renaming or
removing one costs a deprecation release and an upgrade-note line. Changing a value type is a new
key. Narrowing `accepts` is a deprecation. Adding a field is free. The owner takes this cost per
form when it adopts, and the cost is why adoption is per form and opt-in (R-16) rather than
platform-wide.

## R-3: Slot fields are a new contribution kind, not zones

**Decision.** `AdminContributions` gains `fields: AdminFieldContribution[]`. A slot is parameterised
by `(fieldSet, forms?, anchor, position)`, which are data. The zone enum stays closed.

**Rationale.** `AdminZoneNameSchema`'s contract rejects a name computed from a field path, because
the two-way rendered-or-refused check compares names. A slot is a different thing: it takes part in
the host's value, validation, layout and Save, while a zone renders beside the form. Using zones for
slots would need one zone member per field, which is the openness the closed enum refuses.

**Rejected.**
- *Generalising `product.editor.field.after` to every form.* That zone adorns a field and writes
  nothing (protection toggles). Keeping adornment and input separate keeps the four PIM modules
  unchanged (FR-082).
- *Render hooks with integer priorities* (Sylius Twig Hooks). They render well, but persistence
  lives elsewhere and drifts from the rendering. Here the slot declaration and the hook that persists
  it belong to one module and are checked together (R-5).

## R-4: Ordering is relative, with a deterministic tie-break; conflicts are reported, not resolved silently

**Decision.**
- A slot anchors on a core field key, a section key, or a slot of its own module. A field anchor
  takes `before` or `after`, and a section anchor takes `start` or `end`.
- Order within one (anchor, position) is `(weight, moduleId, localKey)` ascending.
- A slot anchored on a field hidden by an override renders in that field's place. This is how the
  replacement pattern positions its field, with no extra position kind.
- The check reports two slots from different modules with equal `(anchor, position, weight)` as
  `ambiguous-slot-order` (a warning). Unknown anchors and foreign-slot anchors are refusals.

**Rationale.** XV requires either a refusal or "one documented, explicit precedence rule". The
tie-break is that rule, so equal weights are legal. The warning makes the authors aware without
blocking an instance that combines two independent packages.

**Rejected.**
- *Absolute `sortOrder` integers* (Magento). They couple every author to every other author's
  numbers, and nothing reports a collision.
- *Anchoring on other modules' slots.* It would create chains across packages, so one package's
  rename breaks another's layout.
- *A `formSlotOrder` override in `divergence.ts`.* No case needs it yet, given weights and the
  tie-break (IV). It can be added later on `commandHookOrder`'s precedent.

## R-5: Slot values travel in `extensions` and are written by the slot module's hook

**Decision.** The form sends `extensions: { <moduleId>: { <localKey>: value } }` in the host's own
create or update request. The host forwards it to `Command.extensions` (176). The slot module writes
it with a `beforeCommit` hook on the host's hookable actions, using `fieldSlotHook` (FR-014), into
its own side table (187) or its own D2 columns (178). The host's admin create and update body
schemas gain an optional `extensions` field. That is the HTTP field 178's OD-178-6 deferred "until a
host form can carry zone-contributed fields", and this feature is that form.

**Rationale.** Everything is already built: the carrier (176), the unclaimed-key refusal, the
atomic create (187 OR-4), one audit entry with `extensions.<moduleId>.changedFields`, and presence
skipping. The host's version check covers the extension write because it runs in the same
transaction. The XIII thin layer is untouched.

**Rejected.**
- *The slot saves itself through its own route*, as a save-session participant. That means two
  Commands and two audit entries for one operator Save, a window in which the host row exists
  without the slot row, and no atomic create.
- *Host-owned generic JSON columns for extension values.* That would put another module's data in a
  core table and violate XV's schema rungs.

## R-6: Reading slot values (D-300.1, as recommended)

**Ruled A.** A side-table loader opts into admin reads (`adminReads: true`),
and the adopting host's admin detail route serves the value on `?extensions=<moduleId>`
(`ExtensionsQuerySchema`, already used by `organizations` for D2). 187 R-17 recorded the
implementation, the collision rule and the estimated cost (one module may not serve both D2 columns
and a loader under one key on one host), and its rationale for deferral was that no admin consumer
existed. This feature is that consumer. The ruling belongs to the owner because it reopens OR-10.

## R-7: Overrides are manifest data, enforced by the server and served to the admin

**Decision.** A deployment's overlay module declares `formOverrides` in its manifest. The
declaration is pure data. Composition validates it (FR-021). The server enforces its rules (R-9),
and `GET /api/v1/admin/effective-forms` serves the effective presentation to the admin. Code-bearing behaviour,
such as masks and derivations, lives in the admin layer as `fieldBehaviours`, and it constrains the
UI only (R-11).

**Rationale.** One declaration, read by both ends, cannot disagree with itself. This is the issue's
core criticism of Magento, where a hidden field still validates, and of Sylius, where form, template
and entity drift. A manifest is readable without loading code, so composition can refuse it before
anything registers, and an overlay module's presence gates it with no extra wiring (XVII).

**Rejected.**
- *Overrides in `divergence.ts`.* That file records what a deployment did and grants what it
  allows. Overrides need label keys resolved in a bundle, and a declaring module whose presence
  gates them. `divergence.ts` belongs to no module, so its overrides could never be switched off.
- *Bundling overrides into the admin build only.* The server would need a second copy to enforce
  the rules, and the frontends would hard-code presence (XVII forbids that).
- *A runtime Settings source* for the deployment layer. D-300.6 adds an operator layer for presentation only (R-21). The code shape is kept pure data so that a source of this
  kind can be added later.

## R-8: What a field accepts, and how overrides combine

**Decision.**
- Each field declares `accepts`: a subset of `label`, `help`, `placeholder`, `position`, `default`,
  `readOnly`, `hidden`, `control`, `behaviour`, `visibleWhen`, `validation`, `requiredWhen` and
  `writePermission`. The helper `PRESENTATION_OVERRIDES` covers the first ten.
- `hidden` is refused on a field that core declares required (`hidden-required-field`).
- `default` is refused together with `hidden` (`default-on-hidden`). A default only pre-fills a
  visible create form, and a hidden field is never sent.
- A presentation attribute of one field has at most one overriding module per deployment
  (`override-conflict`).
- Validation tightenings compose by conjunction. Each one only narrows, so the conjunction is still
  a narrowing. An unsatisfiable pair, such as `minLength > maxLength` or an empty options
  intersection, is refused as `override-contradiction`. *Note (issue #2030):* the refused pairs are
  those of `contracts/field-rules.md` §1, as #2030 amended it. Several formats or several patterns
  on one field are not refused; each holds on its own.

**Rationale.** The owner opts each field in, so the owner keeps control of its contract (XV:
"contract-gated overrides"). Conjunction is safe because no tightening can loosen another, while
presentation has no meaningful merge.

**Rejected.**
- *Every field accepting everything by default.* A field whose writers do not project it cannot be
  enforced (R-9), and a field with domain meaning, such as `status`, should not be relabelled into
  something else.
- *Last-writer-wins for presentation.* XV forbids it.

## R-9: The server enforces the rules in a field-rule check inside the hook stage

**Decision.**
- The owner lists the field set's **writers**: each hookable action that writes the entity, with a
  projection from its `beforeCommit` hook data to `{ before, after, changed }` over the field keys
  (`contracts/field-rules.md` §2). It is registered with `ctx.fieldSets([…])`.
- For each writer, the platform runs one **field-rule check** first in that action's
  `beforeCommit` phase, before any module hook. The check evaluates the effective tightened rules,
  `requiredWhen`, the formats and `writePermission` against the projection.
- On any violation it throws `422 FIELD_RULE_VIOLATION` (or `403 FIELD_WRITE_FORBIDDEN`), and the
  transaction rolls back.
- The check reads hook data, writes nothing, and is therefore exempt from 176's ordering rule.
- A field that some writer does not project cannot accept `validation`, `requiredWhen` or
  `writePermission` (`accepts-unenforceable`).

**Rationale.** Every write path (the admin UI, the admin API, imports, ports and workers) runs the
owner's Command (XIII), so a check on the Command cannot be bypassed. This is the issue's "imports,
ports and the API cannot bypass it". Running it at the `beforeCommit` position reuses 176's
machinery: the uncommitted after-state, the rollback, and `HttpError` propagation. It adds no bus
stage.

Exempting it from ordering is sound. Hooks may not change the owner's state (176 §5), so the check
sees the same projection wherever it runs, and a refusal rolls back whatever ran before it. Without
the exemption, every override would force a `commandHookOrder` entry against every unrelated hook
on the action (`UnorderedCommandHooksError`).

`organization.tax_id.change` shows the coverage rule at work. Its hook data deliberately carries
no tax ID (audit-state list 1), so it cannot project `taxId`, and `taxId` therefore accepts
presentation overrides only, unless the owner adds the value to the hook data.

**Rejected.**
- *An `admit` command middleware.* It runs before the Command and sees no merged state, and it
  cannot know the record's after-state on a partial update.
- *Each host calling a validator by hand in its service*, as custom fields' `validateAndMerge`
  works. That makes enforcement depend on developer discipline per host, which is the failure XIII
  was written against.
- *Ordinary module hooks registered on the overlay's behalf.* They would hit the ordering refusal
  described above.

**Constitution.** The check is a declared refusal inside a declared hookable action, and it writes
nothing, as XIII's middleware sentence requires of `admit`. On the owner's instruction (D-300.7),
XV is amended (4.6.0, drafted on top of #2010's 4.5.0, approved by the owner on 2026-11-27, merged
in #2007). The amendment adds
"declared form extensions" to the bounded surface, and adds one bullet stating what a deployment may
and may not adjust on a core form, and that operator overrides are presentation only.

## R-10: Input controls declare an output type; the fit is checked at composition

**Decision.**
- `PLATFORM_INPUT_CONTROLS` in contracts holds the data half: `platform.text`, `platform.textarea`,
  `platform.email`, `platform.tel`, `platform.url`, `platform.number`, `platform.integer`,
  `platform.decimal`, `platform.switch`, `platform.select`, `platform.multiselect`,
  `platform.date`, `platform.country` and `platform.color`. Each entry has an `outputType` and an
  optional `format`. Admin-kit supplies the components.
- A module may declare `inputControls` in its manifest and `controls` in its admin layer, checked
  two ways.
- The fit is checked against `contracts/input-controls.md` §2. A control fits when its output type
  equals the field's value type, or when it is a `string`-output control with a format on a `string`
  field. A select fits a string or enum field and implies an `options` tightening. Every other pair
  is refused.
- Formats are platform formats (`email`, `tel`, `url`) or module formats, which need a validator
  registered with `ctx.fieldFormats`.

**Rationale.** A control decides what the value looks like, so an incompatible control would write
values the core contract refuses, or worse, values it accepts with a different meaning. Checking the
fit at composition turns a runtime surprise into a build refusal (XV). A control's implied validation
must also hold on the server, so a format without a server validator is refused rather than
trusted.

**Rejected.**
- *Controls that transform the value on the server* (normalise a phone number, for example). 189's
  rule that nothing transforms a Command's input applies in spirit. A control may normalise
  client-side, and the server validates only.
- *Free-form control-to-type mapping declared by each control.* The table is the contract, and a
  control does not get to decide that it fits.

## R-11: Behaviour: conditions are shared data; masks and derivations are UI-only code

**Decision.**
- **Conditions** (`visibleWhen`, `requiredWhen`) are a closed vocabulary: `equals`, `notEquals`,
  `in`, `isEmpty`, `isNotEmpty`, combined with `all`, `any` and `not`, with a depth of at most 4 and
  at most 16 leaves. One evaluator, `evaluateFieldCondition` in contracts, is a pure function with no
  dependency, and the form and the server both call it.
- A condition names core keys of the same field set, or the declaring module's own slot keys,
  because those are the only values the server-side check sees: the projection, and the module's own
  extension slice.
- **Masks** are admin code. A mask that must hold on the server pairs with a `validation.pattern` in
  the manifest override. The stored value is what the control emitted.
- **Derivations** are admin code that pre-fills the target while the operator has not edited it.
  The server never recomputes a core field. A deployment that needs an invariant writes a validation
  rule, or for its own slot field, computes the value in its own hook.

**Rationale.** The issue's rule is "every rule that must hold has a server-side counterpart". A
condition is a rule, so it is data with one evaluator. A mask or a derivation is an input aid and
not a rule. Pretending otherwise would need a server-side code path that rewrites core input, which
XV's bounded surface does not offer: a hook "extends the owner's write and never replaces it".

**Rejected.**
- *A general expression language* (JSON-logic or JavaScript strings). It is a new runtime
  dependency or an `eval`, and it far exceeds what the cases need (IV).
- *Server-side derivation of core fields.* It replaces the owner's write.
- *Conditions over other modules' slot fields.* The server cannot see another module's extension
  slice.

## R-12: Per-field write permission is server-side; hiding and read-only are presentation

**Decision.** `writePermission` is checked by the field-rule check, only for fields the Command
changed, using the kernel's `AdminPermissionChecker.hasPermission` for an admin actor and the key's
`scopes` for an API-key actor. A system actor is exempt, because it holds no permissions, the same
as with `requireAdmin`. The form renders a field read-only for an admin who lacks the permission.
`hidden`, `readOnly` and `visibleWhen` are never read by any endpoint (FR-062). Per-field **read**
access control is out of scope.

**Rationale.** The issue states that hiding is presentation and never access control. That
matches 175's ruling that a custom field's admin access level is a convenience and not access
control. A field that must be protected needs a permission the server checks, and it gets one.
Checking only changed fields keeps a full-record `PATCH` from an admin without the permission
working when it carries the stored value unchanged.

**Rejected.**
- *Read-only as enforcement.* An API caller cannot be told apart from the panel, which is 175's
  SD-2 argument.
- *Per-field read permissions in this feature.* That would change what every admin read, export and
  search returns per role, which is a separate feature with a far larger blast radius.

**API-key actors (T-B6, recorded by WP-B, T026).** No resolution exists. `CommandActor` carries no
API-key id and no scopes; the key's scopes live on `request.actor`, which `auth` decorates and no
code inside a Command can reach (the tenant context keeps only `{ kind: 'api_key', id }`, and the
Command Bus maps it to an actor with neither). So:

- A **bound** key (actor kind `api_key`) that changes a field with an effective `writePermission`
  is refused `403 FIELD_WRITE_FORBIDDEN`, with `details[].reason: 'api-key-scopes-unresolved'`
  (`FIELD_WRITE_FORBIDDEN_REASONS` in `@endora-commerce/contracts`). The refusal fails closed; a
  write that leaves the field unchanged is not affected.
- An **unbound** key acts in the system scope (feature 062, FR-020), so the Command sees a
  `system` actor, which is exempt as every system actor is. The platform cannot tell it apart
  from a worker.
- The tightened rules themselves (`validation`, `requiredWhen`, formats) bind every API-key write;
  only the permission question is unresolved.

Lifting the refusal needs the key's scopes on the Command's actor (or a request-scoped accessor
the check may read), which is a change to `auth`, the tenant context and `CommandActor`, outside
this feature.

## R-13: Trust tiers (D-300.2 rules the package row: A, grant only)

**Decision.** The capability table, using 189 `contracts/module-origin.md`'s words:

| Capability | core | deployment | package |
| --- | --- | --- | --- |
| slot fields on another module's field set | yes, by the field set's invitation | yes | yes |
| `formOverrides` on its **own** field set | not applicable (it edits its own declaration) | yes | yes |
| `formOverrides` on another module's field set | **no** (`foreign-override`) | yes, within `accepts` | only under a `formOverrideGrants` entry (D-300.2) |
| `inputControls` / `fieldFormats` | yes | yes | yes |
| `fieldBehaviours` on another module's field | no | yes, within `accepts.behaviour` | under the same grant as overrides |

Grants follow 189 §5 exactly. They name the package by module id **and** installed package name,
they grant one field set, they never change origin, and they are refused when misdirected (core or
deployment) or stale. A grant that no override and no behaviour of its package uses is refused by
`check:admin-forms` and `endora generate` (`unused-grant`), not at boot: the owner ruled so on
2026-12-01, because the boot never sees behaviours (issue #2098, `contracts/field-overrides.md` §4).

The behaviour row is enforced by those two checks (`foreign-behaviour`, `behaviour-not-granted`,
`behaviour-not-accepted`) and at run time by the admin kit, which applies a behaviour only from the
owner, on the module's own slot field, or from a module in the effective form's `behaviourModules`
(the deployment's modules and the granted packages, while present), and only on a target that
accepts `behaviour` (issue #2098).

**Rationale.** This is the ladder's "uninvited" row. The field set's `accepts` list is the owner's
invitation, and the deployment owns its instance. A core module that changes another core module's
form is an edit to the owner, because core is one product.

## R-14: Off-state

**Decision.** Everything a module contributes is gated on its effective presence: slots, overrides,
controls, formats, behaviours and grants. The server computes the effective forms from the
composition and `effectiveState`. The admin removes slots and controls through the existing
presence predicate (`isSurfaceVisible`) and takes overrides only from the server. A selected control
whose module is off falls back to the field's core control, and its format is no longer enforced,
because the declaring override counts as absent. A slot module's side-table rows are kept (187
FR-061).

**Rationale.** XVII says that off means absent on all four surfaces, and it forbids hard-coding
presence in frontends. A deployment's tightened rule that survived switching its module off would be
behaviour from a module that is "not installed".

## R-15: The field replacement pattern (documented, no new mechanism)

**Decision.** `contracts/field-replacement-pattern.md` documents it. It is a new field of the wanted
type (a slot field stored in a side table or D2 columns, or an operator custom field). The core field
is hidden if it is optional, or kept read-only and derived if it is required. The new field is
slotted `after` the core field. Its values are written through `extensions` and a hook. Optionally,
the core field is filled with a compatible projection: the form derives it, and the deployment's
hook refuses a write whose core value disagrees with the projection of the new value. Where several
deployments need the wider type, the core type changes, through the breaking-change rules.

**Rationale.** Changing a core field's type per deployment would fork the contract that migrations,
ports, search, exports and other modules rely on (XV). The pattern uses only the mechanisms above,
and the projection keeps core features working.

**Rejected.**
- *A `type` override.* It would fork the contract.
- *Writing the projection from the hook through `ctx.run` of the owner's Command.* The same action
  may not appear twice in one hook chain (176 `COMMAND_HOOK_CYCLE`). An `afterCommit` port write is
  possible, but it is eventual and produces a second audit entry. The guide names it as the fallback
  when the form cannot compute the projection.

## R-16: Which core forms first, what adoption costs, and what the commercial modules' checkout needs

**Findings.**

| Form | Host module | Hookable writers today | D2 / side-table read wire | One Save | Size of the JSX to adopt |
| --- | --- | --- | --- | --- | --- |
| Organization create and edit | `organizations` | `organization.create`, `organization.admin_patch`, `organization.set_custom_field_values` and three more | `?extensions=` (D2) on detail and list | yes (180 WP-7) | `OrganizationCreate.tsx` 12.9 KB; detail editable sections only |
| Project create and edit | `projects` | eight actions (`PROJECT_HOOKABLE_ACTIONS`) | none | partial | `ProjectCreate.tsx` 33.1 KB |
| Customer detail | `customers` / `customer_accounts` | **none** | none | yes | `CustomerDetail.tsx` 27.6 KB |
| Opportunity create and edit | `crm` | **none** | none | n/a | `OpportunityCreatePage.tsx` 17.3 KB |
| Product editor | `catalog` | **none** | none | yes (scope-aware) | `ProductEditor.tsx` 99.7 KB plus tabs; scoped values per channel and locale |

**Decision (D-300.5 = C, overriding the recommended A).** All five hosts adopt in one release.
Inside the release they are sequenced by dependency. Organizations goes first and proves the
mechanism. Projects needs only adoption. Then `customer_accounts`, `crm` and `catalog` declare their
hookable writers (R-22), and customer and opportunity adopt after that. The product editor adopts
last, section by section (R-23). Its field set keeps the existing `fieldPath` strings as keys:
`name`, `description`, `categories`, `gallery`, `attachments`, and the key family
`attributeValues.<key>`.

**What adoption costs a core module, per form.**
1. A field-set and form declaration in contracts, plus manifest entries.
2. The form's fields rendered through `DeclaredFormSection`, with renderers keyed by field key. This
   is a render-path swap, and the behaviour must stay unchanged (SC-006).
3. Writer projections registered with `ctx.fieldSets`, plus `expectFieldSetMatchesSchemas` and
   `expectFieldSetWriters` in its tests.
4. The `extensions` body field on its admin create and update routes, and the `?extensions=` read
   wire (D-300.1).
5. Its keys becoming contract surface (R-2).

**The commercial modules' checkout, read-only.** Fifteen modules were read: `autopay`, `comarch_xl`, `dhl_parcel`,
`infakt`, `inpost`, `ksef`, `paypal`, `payu`, `pim_akeneo`, `pim_ergonode`, `pim_pimcore`,
`pim_unopim`, `stripe`, `tpay` and `wfirma`.
- None ships a field into a core form, and none would need form keys to keep working.
- Their zone contributions are to `payment_method.list.integrations` (5),
  `product.editor.details.before` (4), `product.editor.pricing.before` (4),
  `product.editor.field.after` (4), `delivery_method.list.integrations` (2),
  `order.shipments.tab.actions` (2), `ledger.section.tabs` (2), `order.shipment.row.actions` (1) and
  `invoice.detail.after` (1).
- The four PIM modules read `fieldPath` on `product.editor.field.after` and pass it to admin-kit's
  `FieldProtectionToggle`. FR-082 keeps those strings unchanged, so no paid module needs a change.
- The likely future consumer is a PIM module wanting synced product fields read-only. That would be
  a granted package override (D-300.2) once the product field set exists.

**No breaking change is needed.** The owner's ruling on #1983 prefers early breaks while adoption is
low, but only where a break is necessary. One break was considered: aligning the product keys with
write-model names (`categories` to `categoryIds`). It was rejected as unnecessary. The projection
maps keys to the write model, and renaming would break four external modules for a cosmetic gain.
Every contract change here is additive: an optional `extensions` body field, optional manifest
fields, new contribution arrays and new hookable actions.

## R-17: i18n

**Decision.** A slot field's label, help and errors come from the contributing module's bundle. An
override's `label`, `help`, `placeholder` and `message` keys come from the declaring module's bundle.
All of them are relative keys in flat `en` and `pl` bundles, and `registered-bundles-shape.test.ts`
covers them as manifest-declared keys. `FIELD_RULE_VIOLATION`, `FIELD_WRITE_FORBIDDEN` and
`FIELD_SLOT_INPUT_INVALID` are platform error codes declared by `_lifecycle` and translated under
`errors.<CODE>`. Their per-entry sentences (required, too long, not an option, invalid e-mail, and
so on) are worded by the backend in the request's language. This is case 1 of `module-i18n.md`: the
backend can resolve the reader's language, so it translates and ships the code beside the sentence.
Platform control labels come from the `core` bundle.

## R-18: Caching (revised for D-300.6)

**Decision.** The effective forms are computed from three inputs: the composition, which is fixed
for a process; the effective presence; and the operator layer, which is data. Each process keeps one
memo, keyed by the presence snapshot and an operator-layer generation counter.

- **Presence** reaches every process through the existing lifecycle pub/sub
  (`b2b:module:state-changed`).
- **The operator layer** is a small table, at most one row per form and field. Each process loads
  it whole into an in-process cache. After its Command commits, `custom_fields` announces
  `b2b:form-layout:changed`. Every process then bumps the generation and drops the cache, the same
  way `SalesChannelAccessCache` publishes after a write (D-93). A process whose subscription is lost
  is stale for at most the cache's 60-second TTL and never serves a wrong rule. No server-enforced
  rule comes from this layer, so a stale entry is a presentation lag only.
- **No shared Redis layer.** The table is read whole in one query, so a second shared copy would buy
  nothing (IV).
- The admin refetches `GET /api/v1/admin/effective-forms` when presence refreshes and after its own layout
  write. The response carries an `ETag`, which is a digest of the response.

**Rationale.** Presence already has an invalidation channel, and the operator layer gets the
existing write-then-announce pattern. Neither gets a second cache keyed on the same fact (D-100).

## R-19: Tenant scoping, Settings, palette, permissions, audit

- **Tenant scoping.** Overrides are deployment-wide, not per organization. They carry no tenant data,
  and the effective-forms response is the same for every admin. Slot data lives in side tables
  classified to follow their host (187 OR-9). A per-organization form variant was rejected, because
  presentation differing per tenant has no current case (IV).
- **Settings.** D-300.6 adds the operator layer (R-21). It is a table, not the settings store.
  Deployment overrides remain code.
- **Command palette.** `_lifecycle` declares one action, "Form extensions", for
  `/platform/form-extensions`, gated by `platform.modules.read`. `custom_fields` declares one
  action, "Form layout", for `/custom-fields/forms`, gated by `custom_fields:read` (XVI). Slot fields
  add no routes.
- **Permissions.** There is one new code, `custom_fields:forms` (R-21). The descriptor route has no code, on
  `/module-presence`'s reasoning. Slot modules and overrides name codes their own manifests declare,
  or codes the platform vocabulary holds. Composition refuses a `writePermission` that names an
  unknown code (`unknown-permission`).
- **Audit.** Slot writes are noted in the host's single audit entry (176). A field-rule refusal
  writes nothing and audits nothing, as a refused `admit` does. Override declarations are code and
  are not writes.

## R-20: Mapping to Magento 2, Sylius and Medusa v2

| Requirement | Magento 2 | Sylius | Medusa v2 | This design |
| --- | --- | --- | --- | --- |
| Add a coded field to a core form (FR-010) | UI-component XML merged across modules, plus `DataProvider` modifiers: **replaced** | `FormTypeExtension::buildForm()->add()`: **replaced** | No equivalent (widgets only around forms): **deliberately exceeded** | Slot field anchored on a declared key |
| Order fields (FR-011) | `sortOrder` integers, last writer wins: **avoided** | Twig Hooks integer priorities: **avoided** | n/a | Relative anchors, `(weight, moduleId, key)` tie-break, ambiguity reported |
| Know the final form statically | Impossible (modifiers run at runtime): **avoided** | Partly (form type plus template): **avoided** | n/a | Declared field sets plus a build-time check |
| Persist the added value (FR-013, FR-014) | Extension attributes plus a plugin on the repository's `save`: **replaced** | Doctrine entity extension or trait plus migration: **avoided** (it changes core entities) | `additional_data` to workflow hooks: **adopted in spirit** | `extensions.<moduleId>` to a `beforeCommit` hook, written to the module's own side table |
| Hide a core field (FR-020) | `visible=false` in XML; the field still validates if required: **avoided** | `->remove()` in a form extension; the entity constraint still fires: **avoided** | Not possible | `hidden` only on optional fields, refused at boot otherwise |
| Relabel, help, placeholder | XML `label`/`notice` in any module: **replaced** | Translation override: **adopted** (bundles) | Not possible | Declared override with keys in the deployment's bundle |
| Swap the input control (FR-032) | `formElement` / `component` change in XML, unchecked: **replaced** | `->add('x', OtherType::class)`, unchecked: **replaced** | Not possible | Control registry with output types, fit checked at boot |
| Tighten validation (FR-022) | XML `validation` rules, client-side only unless duplicated in PHP: **avoided** | Validation groups and constraints on the entity: **adopted in spirit** (server) | Workflow hook validation: **adopted** | Tightening-only rules from one declaration, enforced in the Command |
| Conditional visibility and required-ness (FR-040) | `imports`/`exports`/`listens` JS links, client-only: **avoided** | JS in templates: **avoided** | n/a | One condition vocabulary, one evaluator for client and server |
| Any module may change any field | Yes: **avoided** | Yes, via form extensions: **avoided** | n/a | Owner's `accepts`; deployment tier; packages by grant only |
| Change a core field's type | Plugins plus EAV backend-type change: **avoided** | Override the entity mapping: **avoided** | Not possible | Replacement pattern; core change for shared needs |
| Per-deployment full screen replacement | Layout override of the whole form: **kept available** (190) | Template override: **kept available** | Custom route: **kept available** | Overlay admin layer (190) stays the escape hatch, at the cost of re-doing every core change |

## R-21: The operator layout layer (D-300.6)

**Scope: the presentation kinds a business operator may set.** These are `label`, `help`,
`placeholder`, `position` (section, before or after), `hidden` and `readOnly`. Each one is limited to
what the field's `accepts` lists. A core-required field can never be hidden, and nothing may be made
unfillable (`required-not-fillable`). Tightened validation, `requiredWhen`, `control`, `default`,
`writePermission`, masks and derivations stay deployment code. Each of these either changes what the
API accepts, which XV reserves to the deployment, or is code.

- **`readOnly` is included.** It is presentation in the same sense as a custom field's admin access
  level `read`, which operators already set (175, OD-8). The screen states that the setting does not
  restrict the API, and links to permissions for real protection.
- **`default` is excluded.** It is not unsafe, but a per-type value editor with type checks is not
  worth its cost for a pre-fill (IV). It can be added later because the shape is open.

**Owner and storage.** The layer belongs to `custom_fields`. Its table is
`custom_field_form_layout_overrides`, platform-global (`@GlobalEntity`, like
`custom_field_definitions`). Each row holds `id`, `form_id`, `field_key`, `labels jsonb`,
`helps jsonb`, `placeholders jsonb`, `section`, `before`, `after`, `hidden`, `read_only`, `version`
and `updated_at`, with a unique key on (`form_id`, `field_key`).

- **Why `custom_fields`.** An operator thinks of "fields" as one subject, and `custom_fields` already
  owns the operator's field-definition screen and the per-locale label design (XIV: reuse the
  design). It is also non-deactivatable, so the layer cannot be switched off with its owner while
  forms still depend on it. That removes an off-state case instead of handling it.
- **Rejected: the settings store.** Settings are manifest-declared scalar codes, scoped per channel.
  One JSON blob per form would mean one concurrency token and one coarse audit diff for every field
  on the form, and an undo per blob.
- **Rejected: a new module.** It would split one operator subject across two screens and two
  activation controls, with no domain boundary between them.
- **Rejected: `_lifecycle`.** That is platform surface (D-160.11), and the layer is business data.

**Composition.** The platform declares the port `FormLayoutOverrideSource` in contracts
(`Container name: formLayoutOverrideSource`), and `custom_fields` provides it. `FormRegistry`
resolves it lazily when computing the effective forms. Because `custom_fields` is non-deactivatable,
the port is always present. If the port is nonetheless missing in a composition, the layer is empty
and the forms fail open to code and core, which only affects presentation.

**Precedence.** For each field and kind: core < deployment code (and granted packages) < operator,
for `label`, `help`, `placeholder` and `position`. The operator is the business owner of how the
form reads, and deployment code sets the default. `hidden` and `readOnly` are monotone: an operator
may add them but not remove what code set. Code may hide a field as part of the replacement pattern,
and an operator who unhid it would get two fields for one value.

- **What the screen shows.** It shows each layer with its source module, and offers *Reset to
  deployment value* or *Reset to core* depending on which layer is underneath.
- **Rejected: code always wins.** That makes the business ask a developer to change a label the
  deployment once set.
- **Rejected: a `lockedForOperators` flag on code overrides.** No case needs it (IV).

**Validation.** The same `FormRegistry` rules apply on write: `override-not-accepted`,
`hidden-required-field`, `required-not-fillable`, `unknown-field` and `unknown-section`. They run
inside the Command, and a refusal answers `422 FORM_LAYOUT_OVERRIDE_INVALID` with
`details[].code`. Positions are validated against the form after code overrides. If code later moves
the anchor field away, the operator position falls back to the code position, and the screen shows a
notice.

**i18n.** Each text is a map with an entry for every language in `SUPPORTED_LANGUAGES` (`en` and
`pl`), and all entries are required. This is operator content (`module-i18n.md`: per-language columns,
never a bundle), served by the effective-forms response as
`{ source: 'operator', text: { en, pl } }`, and the admin picks the reader's language. A language
added later has no entry, so the field uses the code or core label in that language rather than
another language's text. This is the rule a setting description already follows (issue #1522).

**Commands and audit.**

- `custom_fields.form_layout.set` takes one form and a batch of field rows, under per-row `version`
  optimistic concurrency.
- `custom_fields.form_layout.reset` takes one form and some or all of its keys.
- `custom_fields.form_layout.rekey` is the system Command of FR-099.
- `set` and `reset` are reversible: the pre-state is captured per row, and undo is all-or-nothing per
  row with a conflict report (XIII). The audit state is the row before and after. Label text is
  operator content and not personal data, so it is recorded. *Made precise by R-28:* the pre-state
  lives in an operation row (`custom_field_form_layout_operations`), and the undo is a fourth
  Command, `custom_fields.form_layout.undo`, behind its own route.
- After commit, the Command announces `b2b:form-layout:changed` (R-18).

**Off-state.** When a field set's owner, or the rendering module of a form, is not effectively
present, its rows are ignored and kept, and the screen lists them as belonging to a switched-off
module. Switching the module back on restores them. An override that targets a slot field of an
absent module behaves the same way.

**Renamed keys.** During a deprecation release, a row on an alias is rewritten to the live key at
boot. This is idempotent, uses one system Command per affected form, and is audited. A row whose
alias the owner removed before any boot rewrote it becomes `orphaned`: it is ignored by the effective
forms, shown in the screen and deletable there. A row holding a kind the field no longer accepts is
`no-longer-accepted` and is treated the same way. Rewriting at read time instead was rejected,
because it would keep the alias alive in data after the code had dropped it.

**Permissions and palette.** The new code is `custom_fields:forms`, "Manage form layout". The routes
are `GET /api/v1/admin/custom-fields/forms` and `GET /api/v1/admin/custom-fields/forms/:formId`
(gated by `custom_fields:read`), and `PUT /api/v1/admin/custom-fields/forms/:formId` and
`POST /api/v1/admin/custom-fields/forms/:formId/reset` (gated by `custom_fields:forms`). The palette
action "Form layout" targets `/custom-fields/forms` and is gated by `custom_fields:read`.
`check:action-route-permissions` and the permission inventory cover all of them.

## R-22: Hookable writers for `customer_accounts`, `crm` and `catalog` (D-300.5)

Measured actions:

| Host | Commands that write the field set | Declared hookable here | Notes |
| --- | --- | --- | --- |
| `customer_account` | `customer_account.create`, `customer_account.update_profile`, `customer.custom_fields.update` | all three, both phases | the `customers` screen writes through `customer_accounts`' port (feature 075) |
| `opportunity` | `crm.opportunity.create`, `crm.opportunity.update` | both | the custom-field port runs `crm.opportunity.update` |
| `product` | `product.create`, `product.update`, `product.scoped_values.save`, `product.scoped_values.import` | all four | scoped hook data is per scope (FR-112) |
| `product` | `product.bulk_update.item`, one per product of a bulk edit (inline and queued) | **no**; rule-check-only writer (FR-113, D-300.8) | the queued run is reversible, and 176 §6 forbids hooks on a reversed write. `product.bulk_update` itself is a summary audit row, not a Command |

**The rule-check-only writer.** The field-rule check writes nothing, so it does not break undo, which
is the reason 176 keeps hooks off reversible Commands. It can therefore run on a reversible Command,
and only it can. This holds because its registration path (`ctx.fieldSets`) is the platform's own and
is not `ctx.commandHooks`. Undo restores the previous values and is not a writer, so a rule added
after a bulk edit cannot block undoing it.

Each Command named in the table must be verified as non-reversible before it is declared hookable
(tasks T002, T006, T008). A Command found to be reversible becomes rule-check-only instead.

Hook data follows 176 §6 and audit-state list 1 for the outbox. The `beforeCommit` data may carry the
after-state record, as `OrganizationUpdateHookData` does.

### The bulk edit (D-300.8)

**What WP-H3 found.** The table originally listed `product.bulk_update` as a reversible Command.
That was wrong. Measured on WP-H3 (`753b15f16`):
- `product.bulk_update` is a summary row that `CatalogBulkUpdateService.recordSummaryAudit` writes
  straight to the audit port (`packages/modules/catalog/src/backend/services/catalog-bulk-update.service.ts`).
  It is not a Command.
- The field writes are one `product.update` Command per product, through
  `CatalogAdminService.updateProductAudited`. The queued run (`BulkOperationService`, above
  `BULK_ASYNC_THRESHOLD`) wraps them in a revert snapshot, so once `product.update` is hookable, a
  hook fires on every product of a reversible edit.
- The undo is **one** Command, `product.bulk_update.undo` (`objectType: 'bulk_operation'`). It
  restores columns with `em.assign` and scope rows with `restoreScopedStatus`
  (`bulk-operation.service.ts`, `#undoCommand`). It runs no `product.update`, so a hook never sees
  the revert. After commit it emits `product.updated.v1` for each restored product.
- The bus picks hooks by `command.action` alone (`packages/platform/src/commands/command-bus.ts`,
  `execute` and `runBeforeCommitHooks`). A run has no way to opt out.

So the guarantee in 176 §6 was being broken. A `beforeCommit` hook's side rows stayed behind after an
undo, and so did the external effect of an `afterCommit` handler. None of this reached a test,
because the undo never runs a hookable action.

**Decision.** Each product write of a bulk edit runs under its own action,
`product.bulk_update.item`. The action has the same `run`, audit state, event and `hookData` as
`product.update`, and no `outboxData`. It is never declared hookable and is registered as a
rule-check-only writer. This holds on the inline path and the queued one, and whichever fields the
edit touches. The undo is unchanged.

**Rationale.**
- *No new mechanism.* The rule-check-only writer already exists in this design (FR-113, field-rules
  §2/§5), and so does the composition refusal of hooks on an undeclared action. The change is one
  action string chosen by the caller and one service method.
- *176 §6 holds by construction.* No action that a reversible run executes can carry a module
  hook, so an undo cannot leave hook state behind. The field-rule check still binds bulk edits
  (D-300.3), and because it writes nothing, undo stays honest.
- *One rule a hook author can state.* "`product.update` hooks never see bulk edits" is predictable.
  Splitting by reversibility, with hooks on the inline path (≤ `BULK_ASYNC_THRESHOLD`) or on
  non-revertible fields and none on a queued revertible run, would make the hook's coverage depend on
  selection size. A test with 20 products would pass, and production with 500 would behave
  differently. A veto would therefore not be an invariant on either variant, and the narrow variant
  hides that.
- *A symmetric observation channel already exists.* `product.updated.v1` is emitted by every
  forward product write and by the undo for every restored product. A hook only ever sees the
  forward half.
- *Audit history improves rather than degrades.* `RecordHistory`
  (`packages/admin-kit/src/components/record-history/RecordHistory.tsx`) reads entries by object,
  not by action, so a product's history still lists the write, labelled as a bulk edit. Recent
  Activity lists `product.update` and `product.bulk_update` (`catalog/src/manifest.ts`
  `recentActivity`). Per-product bulk rows stop flooding the card, and the summary row stands for
  the run, as it was meant to. No reader in this repository or in the commercial modules' checkout filters on the
  `product.update` string for anything other than a label or that card.

**Costs accepted.**
- From this release, an audit-log query for `--action=product.update` no longer returns per-product
  bulk writes. Rows written before the release keep `product.update`, so they are not rewritten.
  This is called out in the catalog changeset.
- A `beforeCommit` veto on `product.update` does not bind bulk edits. That was already true of every
  reversible write under 176, and the field rule is the instrument that does bind them.

**Rejected.**
- *(A) Accept hooks inside a bulk edit and let the undo be "another edit".* This rests on a false
  premise: the undo writes no `product.update`. Routing the undo through per-product `product.update`
  children would make every hook a potential refusal of the undo. A tightened `required` on a
  cleared field would refuse a revert to the old empty value (D-300.4). Because a child failure rolls
  back the whole undo Command, the per-record conflict reporting (054 FR-006/FR-007) would turn into
  all-or-nothing. It also only makes hook state "follow" for hooks that are pure functions of
  product state. That is not a property 176 asks of a hook, and nothing can check it.
- *(C) A platform rule-check-only run mode for a hookable action.* It changes the bus at its
  hottest point (`execute`). It is also a per-run hook bypass, so the field-rule check would be the
  only thing holding it to its purpose, and any owner could set it on any run. A separate action
  gives the same effect, and the composition refusal already holds it.
- *(D) `product.bulk_update` as a parent Command with per-product children, and hooks gated by
  lineage.* A parent Command is one transaction. The queued run deliberately commits each product
  on its own (no batch abort, progress counters, thousands of products). Gating by lineage is also a
  platform change, to `Lineage` and hook selection, made for a single caller.
- *(E) Keep the hooks, and mark the operation not reversible whenever a present module hooks
  `product.update`.* Every deployment with a product slot field registers such a hook (FR-112,
  `fieldSlotHook`), so 193's main use case would switch off 054's undo. Exempting slot hooks would
  mean a new hook classification on the bus.

**Guard against recurrence.** A test asserts that a bulk run, both inline and queued, executes no
action from `PRODUCT_HOOKABLE_ACTIONS`. A product write that a later feature adds to the bulk edit
then fails that test until it is given a non-hookable action, which covers, for example, archive or
restore being declared hookable in the future.

## R-23: How the product editor adopts without a big-bang rewrite

**Constraints.**
- `ProductEditor.tsx` is 99.7 KB.
- Fields are scope-aware: `EditorField` handles the view, inheritance and `globalOnly` across
  global, channel and locale scope.
- There are twelve `product.editor.field.after` mounts, read by four external modules.
- The editor already runs one scope-aware Save (180).

**Strategy: a strangler, section by section.**

1. **Declare first, change nothing (MR 1).** Add `PRODUCT_FIELD_SET` and `product.edit` to
   contracts, the manifest (amended by D-300.37: the form is listed in WP-P2) and `ctx.fieldSets`,
   covering the writers and the scoped projection. No render change yet. Its tests are
   `expectFieldSetMatchesSchemas` and `expectFieldSetWriters`, plus the pre-adoption
   accessible-structure snapshots at three scopes (FR-125), which are recorded now.
2. **Wrap, don't replace (MR 2 to MR 6, one per section).** Adopt in this order: *Content* (`name`,
   `urlKey`, `description`), *Availability*, *Identity*, *Categories*, *Media* (`gallery`,
   `attachments`). Each `DeclaredFormSection` renderer returns the existing `EditorField` unchanged,
   with its `note={<AdminZone name="product.editor.field.after" …/>}`. The kit supplies only the label,
   help, placeholder, order, visibility and slots around it.
   `EditorField` gains optional `label`, `help` and `readOnly` inputs from the kit, so the scope
   logic stays in `catalog`.
3. **Attributes last (MR 7).** The `attributeValues.*` family is rendered by
   `ProductAttributesTab.tsx` from attribute data. Overrides and anchors name a family member, which
   is validated at render time (FR-123).
4. **Untouched.** Pricing, SEO, channels and content-editor zones stay as they are. They are tabs
   and zones, not fields.

**Tests, after every MR.**
- The three-scope accessible-structure snapshot matches (FR-125).
- `batch-fifteen-surfaces.module-owned-surface.test.tsx` mount counts are unchanged (FR-122).
- The existing catalog editor tests pass unedited.
- The four PIM admin layers typecheck and build against the built packages (FR-126).
- The 4-path parity test (SC-002) passes for `product.update` and `product.scoped_values.save`.
- Off-state: with the fixture overlay off, the editor matches the snapshot.

**Sequencing inside the release.** The catalog hookable actions (R-22) land first. The product
adoption starts after organizations has merged, so the kit primitives it wraps are already proven
on a smaller host. The product MRs run in parallel with the customer and opportunity adoptions,
because they touch disjoint files.

**Risks.**
- *The scope interplay is subtler than wrapping.* Overrides at the editor level are presentation and
  apply at all scopes. Rules apply per scope (FR-124). Nothing changes inheritance.
- *A PIM contributor depends on DOM position.* The mounts stay inside the same `EditorField` `note`
  slot, so their position does not move.
- *The release slips because of the product editor.* Every MR leaves the editor shippable, so the
  release can stop after any section with a partly adopted editor. The unadopted sections simply
  accept no overrides, and the spec calls this out as the cut line rather than as a defect.

## R-24: Phase 2 rulings (D-300.9 to D-300.16, architect rulings, 2026-11-27)

WP-B (platform, `packages/platform/src/kernel/forms/`) and WP-D (CLI and check,
`packages/cli/src/lib/admin-forms.ts`, `backend/scripts/check-admin-forms.ts`) raised eight points
before their merge requests opened. Each ruling below prefers the least machinery. None changes an
owner answer. R-24.3 extends D-300.4's reasoning and was accepted
(owner, 2026-11-27; recorded on #2026).

### R-24.1: The effective-forms path (D-300.9)

**Decision.** `GET /api/v1/admin/effective-forms`, registered by `_lifecycle` beside
`/api/v1/admin/module-presence`.

**Rationale.** `/api/v1/admin/forms` and `/api/v1/admin/forms/:id` belong to the `forms` module
(`packages/modules/forms/src/backend/routes/routes.forms.ts`). `_lifecycle`'s own admin paths are
flat nouns (`module-presence`, `command-hooks`, `command-outbox`), and `effective-forms` is one too.
It names what the response is: the forms after every layer, not the declarations.

**Rejected.**
- *`/api/v1/admin/forms/effective`.* It sits in another module's namespace, next to that module's
  `/:id`. It reads as a form called `effective`, and it would still be served while `forms` is
  switched off.
- *`/api/v1/admin/module-presence/forms`.* It couples two responses with different caches and
  ETags.
- *`/api/v1/admin/form-extensions`.* That is the name of the read-only screen (FR-072), which may
  need a read of its own.

### R-24.2: Telling a buyer's anonymous write from a system write (D-300.10)

**Measured.** No anonymous actor kind exists, by design
(`packages/platform/src/tenancy/resolve-tenant-context.ts`, "There is no anonymous kind"). An
unauthenticated request gets `systemTenantContext('actor:none')` from
`packages/platform/src/kernel/actor-tenant-context.ts`, and `actorFromContext`
(`packages/platform/src/commands/actor.ts`) maps it to `kind: 'system'`. That is the same actor as a
worker's. `organization.register`, the standalone registration
(`customer-account-register-standalone.command.ts`) and the invitation acceptance run that way.
`organization.register` runs `customer_account.create` as a child through `ctx.run`, on the same
actor. WP-B skips only `kind: 'customer'` with no admin, so a deployment that tightens a
`customer_account` or `organization` field would refuse storefront registration. That contradicts
D-300.3 and T042 ("`register` is listed and skipped for buyer actors").

**Decision.** `Command` gains an optional `buyerSelfService?: true`. The Command Bus carries it in
the lineage it already keeps for child Commands (`Lineage.ancestors` in `command-bus.ts`), so a child
inherits it from any ancestor. It reaches the field-rule check as
`FieldRuleCheckContext.buyerSelfService: boolean`. The check skips a write when the actor is a
customer acting for itself, or when the flag is set and the actor has no acting admin and is
`system` or `customer`. The flag is ignored on `admin` and `api_key` actors and under
impersonation, so setting it on an operator path cannot exempt that path. Without the flag a
`system` actor stays bound. The storefront roots that run a field-set writer anonymously set it.
`organization.register` sets it in WP-E1, and `customer_account.register_standalone` sets it in
WP-E3. The invitation acceptance (`invitation-service.ts` in `organizations`) is a root
`customer_account.create` run through `CustomerAccountMemberWritePort.create`, the same port the
admin member create uses. That port's input therefore gains an optional `buyerSelfService?: true`,
which it puts on the Command (WP-E3). `organizations` passes it from the acceptance only (WP-E1).
WP-E3 also adds a test listing every storefront route that reaches a field-set writer, so that a
new one cannot go unmarked.

**Rationale.** The Command that the storefront route runs is the one place that knows it is a
buyer's write, and it is server code. One optional member on a published interface is additive.
Children inherit it from the lineage the bus already threads, so `customer_accounts` never names
`organizations`' action.

**Rejected.**
- *Infer it from the tenant context's `reason === 'actor:none'`.* The reason is a free-text audit
  string, and every unauthenticated route has it, including payment and integration callbacks. A
  PIM webhook writing products would then escape rules that D-300.3 says bind it.
- *A new `anonymous` actor kind.* Tenancy refuses one on purpose. It would change the audit
  columns, every `kind` switch and the tenant guard, all for one check.
- *A per-writer `selfService` flag in `ctx.fieldSets`.* `customer_account.create` is written by the
  admin member create (bound) and the registration child (not bound). One action cannot carry both
  answers.
- *Keep WP-B's fail-closed behaviour.* It refuses a buyer's registration because of an
  operator-side rule, which is the exact case D-300.3 excludes.

**Amended (D-300.31, R-26.6).** The flag is set per call by the caller that knows it is a buyer,
not by the Command type: the storefront registration is a `createStandalone` call, so
`createStandalone`'s options carry `buyerSelfService?: true`, as
`CustomerAccountMemberWritePort.create`'s input does.

**Amended (`specs/189-command-middleware/` D-296.14, R-25).** `Command.buyerSelfService` is the
grant the kernel mints per listed action for the module whose manifest lists it, asked with
`ctx.buyerSelfServiceGrant(action)`; a bare `true` is refused `COMMAND_BUYER_SELF_SERVICE_UNBOUND`.
The port options and inputs above stay boolean, and the owner puts its own grant on the Command.

### R-24.3: Non-retroactivity covers every rule kind (D-300.11)

**Decision.** WP-B's reading is confirmed. On an update the check holds a field only when the write
changed or cleared it, for bounds, `options`, `pattern` and `format` as for `required`. One
correction: `requiredWhen` is also held when the write changed a field its condition reads. A
create holds every field. The admin form holds the same set (`field-rules.md` §6).

**Rationale.** D-300.4 keeps a rule added after the data from making existing records uneditable.
The literal §5 step 4 would do exactly that for every other kind. Suppose a deployment adds
`maxLength: 50` to a name and an organization has a 60-character name. That organization could not
have its phone changed until someone shortened the name, and a bulk edit
(`product.bulk_update.item`) would fail on rows it did not touch. Every value a write sets still
satisfies the rule, which is what D-300.3's "binds every write" needs. The `requiredWhen` correction
closes a hole in WP-B's version. A write that switches `country` to a value that makes `vatId`
required, while leaving `vatId` empty, is the write that creates the violation, so it has to be held.

**Rejected.**
- *The literal step 4 (check every present value of `after`).* It is retroactive in all but name.
- *`requiredWhen` held only when the target changed (WP-B as built).* That lets a write create a
  violation it never has to answer for.

**Owner decision.** This extends the owner's D-300.4 from `required` to every kind. Accepted
(owner, 2026-11-27; recorded on #2026).

### R-24.4: Where `required-not-fillable`'s derivation exemption lives (D-300.12)

**Measured.** The exemption depends on `fieldBehaviours`, which only the admin layer has. The admin
layer's data half (`AdminFieldBehaviourSchema` in `packages/contracts/src/admin-forms.ts`) carries
`target` and `forms` only. Whether the lazy factory exports a `mask` or a `derive` is not readable
without evaluating it. `field-slots.md` §3 also left hidden and read-only fields out of the
submission. With that rule even a real derivation could not fill a required create field, which
breaks the replacement pattern (`field-replacement-pattern.md` §2 step 3).

**Decision.** Split the refusal by instrument, with no data flag.
- Composition (WP-B) refuses `hidden` on a field that is effectively required on a create form,
  with no exemption. A hidden field is never submitted, derived or not.
- `check:admin-forms` (WP-D) refuses `readOnly` there unless a `fieldBehaviours` entry of the module
  that sets `readOnly` targets the field on that form. A mask on a read-only field does nothing, so
  such an entry is a derivation in practice.
- The admin kit (WP-C) submits a read-only, visible field that a present derivation targets, with
  its derived value.
- The operator layer (WP-L1) refuses both kinds on such a field with no exemption, because it
  cannot see a derivation.

**Rationale.** Each instrument refuses what it can see, and nothing is declared twice. The check
already reads manifests (core required-ness, tightened `required`, `readOnly` overrides) and the
admin registries (`fieldBehaviours`). The remaining gap is a behaviour entry that is a mask on a
read-only required field. The server's required refusal answers it on the first create, so it is
visible, not silent.

**Rejected.**
- *A data flag on the override (`derived: true`).* The server would trust a claim it cannot verify,
  and the check would still need to verify it. That is two declarations of one fact.
- *Move the whole refusal, `hidden` included, into the check.* Composition can refuse `hidden`
  without the admin layer. Moving that half out would weaken the stronger instrument for nothing.

### R-24.5: Required `ModuleContext` members (D-300.13)

**Decision.** `fieldSets` and `fieldFormats` stay required. The platform changeset is `minor` and
carries a **Breaking change** paragraph worded as #1835's (`.changeset/1835-platform-entity-extension-reads.md`).

**Rationale.** `entityExtensionLoaders` set the precedent, and the owner prefers making breaks early
while adoption is low. The break reaches only a hand-written `ModuleContext` double, and there is
none in this repository or in the commercial modules' checkout. `major` is refused in `0.x`
(`specs/conventions/release-intent.md`).

**Rejected.** *Optional members.* Every caller would write `ctx.fieldSets?.(…)`, which silently
skips a registration where the method is absent. That is the silent partial write that
`CommandContext.run`'s comment refuses.

### R-24.6: One layout implementation (D-300.14)

**Measured.** The algorithm exists twice already, and WP-C would add a third. WP-D has `formLayout`
in the CLI. WP-B's `effective-forms.ts` has its own `move()` for step 1, and its ordering differs:
it applies operator moves after code moves rather than per key, and it sorts with `localeCompare`.

**Decision.** `formLayout` and its input and output types move to
`packages/contracts/src/admin-forms.ts`, beside `evaluateFieldCondition`. Step 1 is exported on its
own as `applyFieldMoves`. The CLI imports it, `effective-forms.ts` replaces `move()` with it, and
the kit calls `formLayout` with the server's order and no moves. The effective move of a key is the
operator's when one is set, else the code override's (two code moves on one key are already
`override-conflict`). An operator move sorts as module `custom_fields`. Every comparison is by code
point. `FORM_LAYOUT_VECTORS` is run by the contracts' own test. The CLI keeps its
shuffled-registration test over the analysis.

**Rationale.** The function is pure (no `node:` or `typescript` import) and is the normative
algorithm. Contracts is where the shared evaluator already lives, so all three readers get the same
answer by construction, not by vectors.

**Rejected.** *Two or three copies held against `FORM_LAYOUT_VECTORS`.* Vectors only find the drift
they enumerate. The two copies that exist already disagree on a case the vectors do not cover.

### R-24.7: `check:admin-forms`' readings of `field-slots.md` §6 (D-300.15)

**Decision.**
- (a) `position-anchor-mismatch`, meaning a field anchor with `start`/`end` or a section anchor with
  `before`/`after`, is ratified.
- (b) `unknown-anchor` is ratified. It also fires for an anchor the field set declares but a target
  form does not show, and for a cycle of own-slot anchors, whose finding must name every slot in the
  cycle. A family member counts as shown where the form shows the family.
- (c) `duplicate-slot-key` firing only on overlapping forms is ratified, with one condition. Two
  contributions of one key on disjoint forms must agree on `type` and `writePermission`, because
  they share one wire key, one hook schema and one write gate. Otherwise the finding fires.

**Rationale.** In (b) a slot whose anchor is absent from a form renders nowhere on that form, which
is the failure the code exists for. A cycle is the same failure with no absent key. A new code
would add nothing beyond the message. For (c), a module legitimately anchors one field differently
on a create form and an edit form whose sections differ. Disagreeing types under one key are not
legitimate.

**Rejected.** *A separate `slot-anchor-cycle` code*, which would be one more code for the same
remedy. *`duplicate-slot-key` regardless of forms*, which forces one anchor across forms that do not
share keys.

### R-24.8: Issue #2020 (D-300.16)

**Decision.**
1. `inputControlIdRe` gains `_?`, so it agrees with `moduleIdRe` and `moduleFieldFormatRe`.
2. The `defineFieldSet` comment stops claiming that a form naming an unknown key is a type error.
3. The declaration-level refusals the spec did not list (an override that sets no kind, an empty
   `in`, an empty `all`/`any`) are kept and are now listed in `field-overrides.md` §1.
   `minLength > maxLength` is not refused at declaration. Composition's `override-contradiction`
   judges satisfiability once, over every module's conjunction, and a lone override's contradiction
   is that conjunction's one-module case (`contradictionOf` in WP-B's `rules.ts`).
4. `formOverrideGrants[].reason` is capped at 280, the same as `FieldOverride.reason`.
5. The CLI reader of `formOverrideGrants` is done in WP-D (`divergence-artefacts.ts`).

Items 1, 2 and 4 go into WP-D's merge request, which already changes `@endora-commerce/contracts`
and carries its changeset. None of them is breaking: item 1 widens an input, and item 4 tightens a
field that no release has shipped yet (WP-A, #2018, merged after 0.112.0).

**Rejected.** *A separate contracts PR now.* It would mean a third PR and a third changeset on the
file WP-D is already amending, for three lines.

## R-25: Phase 3 rulings (D-300.17 to D-300.25, architect rulings, 2026-11-28)

WP-C (admin kit, `packages/admin-kit/src/lib/forms/`, `components/declared-form/`,
`components/controls/`, PR #2032) raised five points, and WP-B2 (admin reads,
`packages/platform/src/kernel/schema-extensions/reads.ts`,
`kernel/entity-extensions/registry.ts`) raised four. Each ruling below prefers the least
machinery. None changes an owner answer.

### R-25.1: Operator rows on slot keys (D-300.17)

**Measured.** FR-091 and `operator-form-layout.md` §1 and §2 admit operator rows on slot keys
(`label`, `help`, `position`, `hidden`), and R-21 § *Off-state* says how they behave when the slot's
module is off. `effective-forms.ts` serves core fields only, and its header says that an operator
row on a slot key "is the kit's to apply". The kit, though, receives nothing but
`EffectiveFormsResponse`, so no WP has a path for those rows. The server does not know which slots
exist, because slots are admin contributions (R-3). Two more facts constrain the design:
`formLayout` (`packages/contracts/src/admin-forms.ts`) applies `hidden` to core keys only, and
filtering a hidden slot out of its input would also drop the own-module slots anchored on it.

**Decision.** Slot overrides stay in scope. The response carries the rows, and the kit applies them.
- `EffectiveFormsResponseSchema.forms[]` gains `slots?: EffectiveSlotOverride[]`, where absent
  means none. Each entry is `{ key, label?, help?, position?, hidden, operatorKinds }`. `key` is the
  wire key `<moduleId>.<localKey>`. `label` and `help` are `EffectiveText` with
  `source: 'operator'`. `position` is `{ section?, before?, after? }`. Slots have no code layer
  (`formOverrides` targets core keys), so every value is the operator's.
- The platform (`effective-forms.ts`) serves a row as a slot row when its key is not a core key or a
  declared family member of the set, its prefix is an effectively present module, and the form's
  owner is present. A row that holds a kind outside `SLOT_OPERATOR_KINDS`
  (`['label', 'help', 'position', 'hidden']`) is `no-longer-accepted` and is not served. A
  `before` or `after` that names no core key the form shows after code moves, or a `section` the
  form does not declare, is dropped from the served `position` (`position-fallback`).
- `custom_fields.form_layout.set` admits a slot key when it matches
  `<moduleIdRe>.<slotFieldKeyRe>` with a composed module id, its kinds are in
  `SLOT_OPERATOR_KINDS`, and its position names a core key or a section of the form. It cannot tell
  whether the module contributes that slot. The operator screen, which reads the admin
  contributions, lists a row on an undeclared slot as `orphaned`. The kit ignores an entry for a
  slot it does not render.
- The kit replaces the slot's label and help with the operator text in the reader's language, with
  no fallback to another language (FR-092). A hidden slot goes into `formLayout`'s `hidden` by its
  wire key. A position becomes the slot's anchor: `before` or `after` k becomes
  `{ field: k, position }`, and `section` alone becomes `{ section, position: 'end' }`. The slot
  keeps its `weight`. When a row sets both `section` and `before` or `after`, the `before` or
  `after` wins, because the anchor key's section is implied. A section that disagreed with it could
  not be honoured anyway.
- **In the screen's detail response** (`operator-form-layout.md` §2), slot rows have their own
  `slots` array, since the server has no core, code or accepts data for them. `status` (`active`,
  `owner-absent`, `no-longer-accepted`) and the `position-fallback` notice are computed by the
  server, by the same checks it applies to core rows. `orphaned` is computed by the screen, which
  alone can see the slot contributions.
- **A slot value is never required.** If an operator hid a slot whose write hook required its key,
  every create of the host would fail: the kit omits the hidden key, and the hook refuses the slice
  without it. For core fields D-300.12 refuses the equivalent. Slots get the cheaper guarantee:
  `fieldSlotHook` refuses, during registration, a `schema` for which `safeParse({})` fails. Its
  contract already says "every key optional (a partial write)" but did not enforce it. With that
  refusal, `hidden` on a slot is always safe and needs no required-ness check anywhere.
- `formLayout` honours `hidden` for a slot's wire key the way it does for a core key. It emits
  nothing for that slot, but the slot's anchor stays, so the own-module slots anchored on it still
  render. `FORM_LAYOUT_VECTORS` gains that case.

**Where it lands.** The contracts schema, `SLOT_OPERATOR_KINDS`, the `formLayout` line and its
vector, `effective-forms.ts`, the `fieldSlotHook` refusal, the `set` validation and the detail
response's `slots` array all go in WP-L1. WP-L1 produces the rows and
already depends on WP-B, and the corrected `effective-forms.ts` header goes in with it. The kit's
application goes in WP-L2, because WP-L2 depends on WP-C, and its live preview
(`operator-form-layout.md` §6) is a `DeclaredFormSection` that has to show the rows. WP-C changes
nothing. Without rows its behaviour is already correct.

**Rationale.** The owner's D-300.6 gives operators run-time control of how a form reads, and on a
form where a package contributes several fields, hiding or relabelling one of them without
switching the package off is that control's main use. The cost is one optional array, one line in
the shared layout function and a key-shape check on write. The server stays unaware of slots, and
because every kind involved is presentation (FR-100), a row it cannot fully verify cannot change
what an API accepts.

**Rejected.**
- *Rule slot overrides out of scope.* That narrows FR-091 and R-21, both written under the owner's
  D-300.6, to save a few lines, and it leaves the business asking a developer to hide a package's
  field.
- *Make slots manifest data so the server can validate them.* That would add a second declaration
  of every slot (manifest and admin layer) and a reconciliation between them, to verify
  presentation rows that the screen can already classify.
- *A `required` flag on slot contributions, refused for operator `hidden`.* Only the screen could
  see the flag, because slot contributions are admin data. The server's `set` would still accept
  the row, so the instrument that has to be safe could not be. It also adds a declaration kind.
- *Accept the risk.* A presentation setting would then be able to stop every create of a host,
  which FR-100's "presentation only" rules out.
- *Let the kit read the operator rows from `custom_fields`' own routes.* `custom_fields:read` gates
  those routes, but every admin renders forms, and FR-023 gives the admin exactly one source for
  overrides.

### R-25.2: Who enforces `readOnly` (D-300.18)

**Measured.** `DeclaredCoreField` passes `readOnly` to a `{ label, input }` renderer and to a
replacing control. The platform controls (`components/controls/PlatformControl.tsx`) put
`readOnly` on the text, number and textarea inputs, and `disabled` on the switch, select,
multi-select, country and colour controls, where HTML has no read-only state. That split is
correct and stays. `declaredFormSubmission` already leaves a read-only field out of
`core`, so a host input that ignored `readOnly` cannot send its value. It can, however, show an
edited value that the Save then silently discards, because `setCore` and `setSlot` accept the
change.

**Decision.** The host's input honours `readOnly`, as the contract says. The kit adds no
`<fieldset disabled>`, and it drops a change made by the operator to a key it renders read-only
(core or slot). The value stays as loaded. In development the kit warns once per key, naming the
form and the key, so that the host renderer that ignored the prop is visible. A change made by the
form itself (a derivation, a `default`) is unaffected, because D-300.12 relies on a derived
read-only value.

**Rationale.** Read-only and disabled are different states for assistive technology and for the
keyboard (`.claude/skills/ux-laws/SKILL.md` §4: every interactive element keyboard-reachable, and
4.5:1 text contrast). A read-only input stays in the tab order, keeps its value readable and
selectable at full contrast, and is announced as read-only. `<fieldset disabled>` removes every
native control in it from the tab order and announces them as unavailable, and browsers render them
dimmed. A keyboard or screen-reader user would then skip the very value the field exists to show.
It would also be incomplete enforcement. Radix pickers are `button` and `div` widgets that a
fieldset only partly disables, and the `{ field }` renderer and the product editor's `EditorField`
draw their own structure. Inside `FormField`'s `group` mode it would nest one fieldset in another,
which changes how the group is announced. Dropping the change at the kit's one write path enforces
the state for every renderer and makes the screen tell the truth about what Save will send.

**Rejected.**
- *`<fieldset disabled>` per field.* It has the accessibility cost above and does not reach custom
  widgets.
- *`aria-readonly` on the spread control props.* The attribute is not allowed on `button`, which
  is how the pickers render, so axe (`aria-allowed-attr`) would fail for exactly the hosts it was
  meant to help.

### R-25.3: Client rules and the core declaration (D-300.19)

**Measured.** The field-rule check (`field-rule-check.ts`, `field-rules.md` §5) checks only what
is in force from other modules: merged tightenings, `requiredWhen`, formats and the integer format
implied by `platform.integer`. A core `required` or core bound is the host's write schema, which
answers `422 VALIDATION_ERROR` before any hook runs. `EffectiveField.validation` is that merged
conjunction, not the core declaration.

**Decision.** Confirmed. "The same effective rules" in `field-rules.md` §6 means the rules the
field-rule check evaluates. The core declaration's `required` and bounds stay the host's own client
and server validation. The kit shows the core `required` marker but does not check it. §6 now says
so in words.

**Rationale.** Parity is with the check that would refuse the write. Re-checking the core in the kit
would duplicate each adopting host's existing validation and change its messages, timing and order
on adoption, which D-300.5's "adopt without changing behaviour" rules out.

**Rejected.** *The kit also checks core `required` and bounds.* That creates two client validators
per field, with different message keys, that the host would have to reconcile.

### R-25.4: Derivations on an edit form (D-300.20)

**Measured.** The kit derives on an edit form only once a `from` field differs from its loaded value,
which is what WP-C states. The contract's "while untouched" says nothing about edit forms, and read
literally it would re-derive on open and rewrite a stored value that the operator never chose to
change. One defect remains in WP-C. If the operator changes a `from` field and then changes it back,
the derivation stops running, because no `from` field differs any more. The target keeps the value
derived from the intermediate input, and Save sends it.

**Decision.** WP-C's reading is confirmed and completed. On an edit form a derivation writes its
target while (a) the operator has not edited the target in this session, and (b) at least one of its
`from` fields differs from its loaded value. When (a) holds and (b) stops holding, the target returns
to its loaded value. On a create form only (a) applies. FR-044 and `field-rules.md` §4 now say this.

**Rationale.** The target is then always a function of what the operator actually changed: either
the derivation of the current inputs, or the stored value when the net change to the inputs is
none. A round trip of a `from` field therefore leaves the record as stored, which the form's own
dirty tracking and the unsaved-changes prompt also expect.

**Rejected.**
- *Re-derive on open.* That rewrites stored data without any operator action.
- *Stay armed after the first change.* A round trip would then still rewrite the target with
  `compute(loaded inputs)`, which need not equal the stored value, for example after a manual edit
  made before the derivation existed.

### R-25.5: The provider's GET and the ETag (D-300.21)

**Measured.** `registerEffectiveFormsRoutes` (`packages/platform/src/lifecycle/routes.admin.ts`)
sends a strong `ETag` (a SHA-256 digest, quoted) and answers `304` to a matching `If-None-Match`.
It sends no `Cache-Control`, and nothing in `http/server.ts` adds one. The kit's `apiClient` uses
`fetch` with the default cache mode and treats any status other than 2xx as an error. With an
`ETag`, no `Cache-Control` and no `Last-Modified`, a browser has no heuristic freshness, so it
stores the response and revalidates it with `If-None-Match` on every request. Today that works by
default and not by statement. A shared cache in front of a cookie-authenticated admin API is
otherwise unconstrained.

**Decision.** Accepted, with one header. The route sends `Cache-Control: private, no-cache`, which
makes store-and-always-revalidate normative and keeps shared caches out. The kit does not set
`If-None-Match` or a fetch `cache` mode itself. A hand-set conditional header would make a `304`
reach `apiClient`, which would treat it as an error, and the kit would have to keep its own copy of
the body. The header goes in WP-C's merge request, with an assertion in
`routes.admin.forms.test.ts` and a `patch` platform changeset, because the provider depends on it.
The same change removes the route's stale note that the path was "pending the architect's ruling"
(D-300.9 ruled it).

**Rationale.** The browser's HTTP cache is the cache that already exists (IV). One header turns
behaviour that holds by default into behaviour the route states.

**Rejected.**
- *A manual `If-None-Match` with a body cache in the provider.* That duplicates the browser cache
  and adds `304` handling to `apiClient`.
- *`no-store`.* Every refresh would then download the full body, and the `ETag` would be useless.

### R-25.6: When `loader-and-columns-on-one-host` fires (D-300.22)

**Measured.** WP-B2's L4 refuses a module's `adminReads` loader only when the same module's D2
columns on the host's table also carry `adminReads`. `schemaExtensionReads` serves D2 columns only
under `adminReads` (178 OD-178-5), and a loader only under its own `adminReads`. 187 R-17 rule 1
names the collision as "two values under one `extensions.<moduleId>` key".

**Decision.** Confirmed. The refusal covers exactly the pair that would collide on the wire. A
module may keep D2 columns that it does not serve on admin reads, for example for list filters or
indexes, or during a move from columns to a side table, beside an `adminReads` loader. FR-015 now
says that "serve" means opting into `adminReads`.

**Rejected.** *Refuse any loader and columns pair on one host.* It forbids a legitimate layout to
prevent a collision that cannot happen, and the module's migration path from D2 to a side table
would then need a release in which it serves neither.

### R-25.7: When L4 is judged (D-300.23)

**Measured.** The registry reads `columnExtensions()` at each registration, and `composeApp` passes
`activeSchemaExtensions`. The ORM configuration fills it through `recordActiveSchemaExtensions`,
before `verifySchemaExtensions` and before any module registers. But
`schemaExtensionContextRecorded()` exists because "the initial empty context is not a statement
that nothing is declared, so a reader that would *act* on 'nothing declared' asks this first"
(review finding 8). L4 acts on "nothing declared" by admitting the loader. If the composition roots
were reordered, L4 would pass silently.

**Decision.** L4 stays at registration. The reader that `composeApp` and `composeTestServer` pass
as `columnExtensions` throws an internal error when `schemaExtensionContextRecorded()` is false.
The error names the ordering: the ORM configuration must record its declarations before modules
register. The registry calls the reader only for an `adminReads` loader, so a composition with none
never reaches it. One test composes through `composeTestServer` with a module that declares
`adminReads` columns and an `adminReads` loader on `organizations`, and expects the refusal.

**Rationale.** A registration-time refusal is reported at the call that caused it, as L1 to L3 are.
A post-seal check would read the same recorded context, so it gains nothing on ordering and adds a
second refusal phase to the registry. The guard turns the one way L4 can fail, silently, into a
loud failure.

**Rejected.** *A check after sealing.* It has the same dependency on the recorded context, and its
refusal is further from its cause.

### R-25.8: The type of a per-module value (D-300.24)

**Measured.** WP-B2 widens `ExtensionAttributesSchema`'s per-module value from
`record<string, json>` to any JSON value, and `AdminOrganization['extensions']` widens with it. The
only reader of this wire is the declared form: `flattenExtensions` in WP-C's `DeclaredForm.tsx`
reads `extensions.<moduleId>.<key>` and skips a non-object. `field-slots.md` §2 defines a slot's
value as `extensions.<moduleId>.<key>`. A D2 value is always an object. 187 R-17 priced the
widening as "to admit a loader's `T | null`" and did not require any JSON value.

**Decision.** Require object-valued loaders on admin reads. The per-module value becomes
`z.record(z.string(), z.json()).nullable()`, and `ExtensionAttributeMap` follows. In
`schemaExtensionReads`, a parsed loader value that is neither a plain object nor `null` fails the
read with `EntityExtensionLoaderOutputError`. The detail says that an `adminReads` loader answers an
object keyed by field, or `null`. The doc comment on `EntityExtensionLoaderEntry.adminReads` states
the same rule. A loader that does not opt into admin reads keeps any `T` on the 187 read ports.

**Rationale.** The wire exists for slot values, which are addressed by key. An array or scalar
under a module key could never reach a slot and would be dropped silently by the kit. One shape for
D2 and loader values keeps every typed reader at one narrowing (`null`) instead of a JSON switch.
This is narrower than WP-B2's widening and still within R-17's priced cost.

**Rejected.**
- *Any JSON value.* It is wider than any consumer can use, and it pushes a type switch onto every
  reader of `AdminOrganization['extensions']`.
- *Judge the loader's schema at registration.* A Zod schema's output type cannot be read reliably
  at run time. The parse that already happens per value is where the shape is known.

### R-25.9: A missing value (D-300.25)

**Decision.** Confirmed: `null`. A module that is served on the read, but has no row for a record,
answers `null` under its key, as the 187 read ports attach it. An absent key keeps 187 R-17 rule
2's meaning: the module is not served there (not requested, not opted in, absent or switched off).

**Rationale.** The two states are different and the client can use the difference: `null` means
"this module is here and the record has no value", absent means "this module is not here". The kit
treats both as an empty slot, and a diagnostic or a future reader can tell them apart. It also
matches the ports, so a module author learns one rule.

**Rejected.** *Omit the key.* That merges "no value" with "module off", which XVII keeps distinct
everywhere else on this wire.

## R-26: Phase 4 rulings (D-300.26 to D-300.34, architect rulings, 2026-11-28)

WP-E1 (`organizations`, the first adopter, branch `feat/193-e1`) raised five points. The review
of the first rulings (PR #2038) showed that the first D-300.28 contradicted constitution 4.6.0 XV,
so R-26.3 re-rules it, and R-26.6 and R-26.7 add the provisioning and anonymisation rulings that
review asked for. The code cited is
`packages/modules/organizations/src/backend/forms/organization-field-set.ts`,
`packages/contracts/src/organization-form.ts` and the merge and personal-organisation code on that
branch.

### R-26.1: What the organization field set invites (D-300.26)

**Measured.** WP-E1 invites server-enforced kinds on `vatStatus`, `orderConfirmationEmails` and
`fulfilmentStrategy` only, and its reading of I-5 is correct: a kind is invited only on a field that
every writer of it projects.
- `name`, `taxId` and `registeredAddress` are also written by `organization.convert_to_company`.
  Its hook data, `OrganizationConvertToCompanyHookData` in
  `packages/contracts/src/organization-hooks.ts`, is ids and codes only, so no projection can return
  them.
- `parentId` is also written by the hierarchy moves, and `status` by moderation. Neither is
  registered as a writer.

The ids-only rule on that hook data comes from the #1057 amendment of
`specs/176-command-hooks-outbox/contracts/organization-hookable-actions.md`: "ids, codes and field
names only (audit-state list 1), never the tax ID, name or address". It cites
`specs/conventions/audit-state.md` list 1. That convention governs audit state, though, not hook
data, and 176 FR-031 limits only the outbox. Hook data is handed in process to
`beforeCommit` hooks. The `afterCommit` delivery uses the separate outbox type
(`OrganizationConvertToCompanyOutbox`). `OrganizationUpdateHookData`, the admin PATCH's hook data,
already carries the full after-state `OrganizationRecord`, name, tax ID and address included.
`form-field-declaration.md` §4 shows `name` accepting `validation`. A deployment that caps an
organization's name at its ERP's length is the plainest case of a tightened core rule in issue
#2006.

**Decision.** `name` accepts `validation`, and this goes into WP-E1.
- `OrganizationConvertToCompanyHookData` gains `readonly organization: OrganizationRecord`, the
  after-state, as `OrganizationUpdateHookData` has it. Its doc comment drops "never the tax ID, the
  name or the address" and says instead that the outbox data stays ids, codes and field names. Hook
  data is additive-only (`specs/conventions/contract-surface.md`, the *Hook data* row), and a new
  member is additive, so the contracts changeset is a `minor` with an additive note.
  `OrganizationConvertToCompanyOutbox` does not change. The tax ID, name and address now reach the
  conversion's `beforeCommit` hooks, as they already reach `organization.admin_patch`'s. This
  amends 176's #1057 sentence, so WP-DOC adds a 176 addendum line beside T079's 178 and 187
  addenda, and WP-E1 updates the hook-data table in
  `packages/modules/organizations/docs/organizations.md`.
- `organization.convert_to_company`'s Command fills the member from the converted entity.
- The conversion's writer projects `name`, `vatStatus` and `registeredAddress` from it:
  `CONVERT_WRITES = ['name', 'registeredAddress', 'vatStatus']`, with `changed` from
  `changedFields` as now. `taxId` is not projected, because `organization.tax_id.change` still
  cannot project it (R-9). That keeps `taxId` presentation only, whichever writers carry it.
- `name`'s `accepts` gains `validation`. `registeredAddress` stays presentation only, because a
  composite field admits no tightening (`field-rules.md` §1). It is projected anyway, so that a
  later widening is a one-word change.
- `parentId` and `status` stay presentation only for now. Their other writers (the hierarchy
  moves, moderation) are not registered. That is not because they are unhookable: D-300.27 lets
  any Command be a rule-check-only writer, so registering them with hook data that projects the
  field is the route when a case asks for a rule on them. No case does yet (IV), and `accepts`
  may widen later.

**Rationale.** The hook-data restriction protects nothing that the admin PATCH's hook data does not
already expose to the same in-process hooks. Keeping it would hold back the canonical example on a
convention that does not apply to it. "Make the conversion a writer" and "give its hook data values"
are the same change here: the conversion already is a writer, and what it lacks is the values to
project.

**Rejected.**
- *Ship the narrow `accepts` and widen later.* Widening is additive (`accepts` may widen,
  form-field-declaration §5). It would still leave the first adopter unable to show the most
  requested tightening, and the hook-data change is about twenty lines.
- *Register the conversion as a rule-check-only writer as well.* It is a declared hookable action,
  and one action cannot be both. The values have to come through its hook data.
- *Add the tax ID to `organization.tax_id.change`'s hook data too.* No case asks for a tax-ID
  pattern, and the value is normalised before its bound applies (WP-E1's note on `taxId`), so a
  tightening there needs a design of its own (IV).

### R-26.2: `organization.update` as a rule-check-only writer (D-300.27)

**Measured.** `organizationCommandPort.update` (issue #1029) runs `organization.update`. That action
is not declared hookable, and it is not reversible. FR-113 introduced rule-check-only writers for
writes that a stored-revert undo reverses. If the port's write is not a writer at all, a rule binds
the form and the admin API but not the port, which fails SC-002's fourth path.

**Decision.** Confirmed. FR-113 and `field-rules.md` §2 are widened. Any Command that is not a
declared hookable action may be a rule-check-only writer, reversible or not. It supplies
`hookData` for the check alone, and no module hook may register on it. WP-E1 needs no code change.

**Rationale.** The mechanism already admits exactly what the port needs: the check, and no hook.
Reversibility was why the catalog writer had to be rule-check-only. It is not a condition of the
mechanism.

**Rejected.** *Declare `organization.update` hookable.* That would make the integration port a
hook surface, with an outbox type and `expectHookableCommand` obligations, when no module wants to
hook it. A slot cannot ride on it either, because the port carries no `extensions`.

### R-26.3: The merge is held (D-300.28, re-ruled)

**Measured.** The first ruling excluded `organization.merge.finalize` from the writers. Review
showed that this broke constitution 4.6.0 XV, which says "A rule that narrows validation MUST be
enforced on every write the Command Bus runs for that entity, never only in the form". It also
broke FR-045 and the owner's D-300.3 ("every operator, API-key and system write").
- The finalize is a bus Command (`objectType: 'organization'`, `merge-finalize.command.ts` on
  `feat/193-e1`). It writes `name`, `vatStatus`, `registeredAddress`, `fulfilmentStrategy`, `taxId`
  and `orderConfirmationEmails` on the survivor, and D-300.11 holds the fields a write changes.
- The merge is gated only by `organizations:merge`. Excluding it would have made it a route around
  a deployment's `writePermission` on `vatStatus` or `fulfilmentStrategy`. "Restrict the merge
  grant" means withdrawing the merge from those operators altogether.
- The choices are fixed at `organization.merge.start` (`MergeStartCommandInput.fieldChoices`). The
  participants' steps then run, and the finalize runs last (`specs/192-organization-merge/`
  FR-007, forward-only and resumable). A refusal that first appeared at finalize would leave a
  merge *needs attention* after every other module's records had moved.

**Decision.** The merge is held, with no exception. That needs no owner answer, because it is what
XV and D-300.3 already say.
- **At start.** `organization.merge.start` is already hookable with `beforeCommit`, and it becomes
  a writer (mode `update`) of the outcome it fixes. `OrganizationMergeStartHookData` gains
  `survivor: { after: Readonly<Record<string, unknown>>; changed: readonly string[] }`. That is the
  survivor's field values after the choices, with the union of the order-confirmation e-mails,
  computed by the same `effectiveFieldChoices` and union that the finalize applies, in one shared
  function. Hook data is additive-only and stays in process, so the outbox type does not change
  (R-26.1's reasoning). The writer projects that, and `writes` is the merge's offered fields. The
  field-rule check then runs at start:
  - a chosen value that breaks a tightened rule is `422 FIELD_RULE_VIOLATION`;
  - a changed field whose `writePermission` the admin lacks is `403 FIELD_WRITE_FORBIDDEN`;
  - in both cases `details[].path` is the field key, and nothing is recorded, frozen or enqueued.
- **What the merge screen shows.** The refusal is mapped onto the field's choice row by
  `details[].path`. The row reads the rule's message, or "You do not have permission to change this
  field", and offers *Keep the survivor's value*. Choosing it and starting again is the remedy.
  The preview still carries no choices, so the preview cannot refuse a choice; the start is the
  first place that sees one.
- **At finalize.** `organization.merge.finalize` becomes a rule-check-only writer (D-300.27). Its
  Command supplies hook data (`organization`, the survivor's after-state, and `changedFields`).
  This is the backstop XV requires, because a deployment could redeploy with a new rule while a
  merge is in flight. The merge runner runs the finalize inside `enterSystemScope`
  (`packages/platform/src/kernel/merge/runtime.ts`), so its actor is `system`, and its check is
  validation only. `writePermission` is decided once, at start, under the admin who chose. A
  refusal at finalize leaves the merge *needs attention*, as any failing step does (192 FR-007).
  This is a new cause of that state. The refusal's field and code are shown on the merge, and
  *resume* finalizes once the rule admits the value. The start-time check makes this need a rule
  change during a running merge.
- **The e-mail union.** `orderConfirmationEmails` is never a choice: the survivor always takes the
  union of both lists (192 `contracts/organization-merge.md`). It is in `survivor.changed` whenever
  the loser adds a recipient, and it is held like every other changed field, because XV binds the
  validation and the deployment's `writePermission` exists precisely to control who changes the
  recipients. The remedies differ from a choice row's:
  - a validation refusal (`format`, `pattern`, a bound) names the offending recipient's field. The
    operator corrects the loser's or the survivor's recipient list on its own page, where the same
    rule holds, and starts again;
  - a `writePermission` refusal means the merge adds recipients the admin may not change. The
    screen shows it on a read-only *Order confirmation e-mails (combined)* row, naming the
    permission, and the remedy is that an admin who holds it starts the merge.
- **`startMerge` on the port.** `organizationCommandPort.startMerge`, once it exists, runs with the
  ambient actor (192 FR-062). An admin is held exactly as on the screen. A system actor is held to
  validation and, as FR-043 says of every system write, not to `writePermission`.
- **Later improvement, not the control.** The merge screen could lock up front a choice the admin
  may not make. That needs the preview to carry each offered field's effective `writePermission`,
  which is a new read on the sealed registry. It is recorded as a follow-up issue. The server
  refusal above is the control, because a screen is never access control.
  - *Amendment (issue #2169, architect ruling, no ruling number).* T107 (#2094) locks the offered
    fields, but the e-mail union is never a choice, so it cannot be locked. The preview carries
    an additive, optional `orderConfirmationEmails: { writable, permission? }` beside `fields`.
    The admin route sends it only when the union is in `survivor.changed`, answered by
    `forbiddenFields` on the key `orderConfirmationEmails`, with `permission` only when
    `writable` is `false`; absent means not judged. When it is `false`, the screen shows the
    read-only combined row before the start, as a notice: Next and Merge stay enabled, and the
    start's `403` stays the control. Two shapes were rejected. A row in `fields` would present a
    non-choice as an offered field, and its code in `fieldChoices` would be refused `400` by the
    start body's closed enum. A refusal in `refusals` would make the preview's refusals depend on
    the actor, where they now describe the pair, and would disable Next.

**Rationale.** The values a merge copies are already stored, but the survivor's field changes, and
the operator chooses the change. That is an operator write, held like any other (D-300.11). Holding
it at start, where the choice is made, makes the refusal cost nothing. Holding it again at
finalize makes the MUST unconditional.

**Rejected.**
- *Exclude the merge (the first ruling).* It contradicts XV and D-300.3, and it opens a route
  around `writePermission`.
- *Check only at finalize.* A refusal would come after the participants' steps had moved records,
  and the merge would stop *needs attention* for a reason the start could have shown.
- *Check only at start.* XV binds every bus write of the entity, and the finalize is the one that
  writes it.
- *Ask the owner for a merge exception.* Nothing makes one necessary: the check fits both Commands
  with existing mechanisms.

### R-26.4: The provider's `form` prop (D-300.29)

**Measured.** `field-slots.md` §3 showed `<DeclaredFormProvider form={…} values={…} …>`.
`check:admin-forms` (`packages/cli/src/lib/admin-forms.ts`, `FORM_RENDERER`) reads the `form`
attribute of that element, or of its compiled `jsx(DeclaredFormProvider, { form })` twin, to know
which forms a host renders. WP-C shipped `useDeclaredForm({ form, … })` plus
`<DeclaredFormProvider declared>`, so the check could see no form. WP-E1 added an optional `form`
prop that throws when its id differs from `declared.formId`.

**Decision.** Keep WP-E1's prop and make it **required**. The mismatch throw stays.
`field-slots.md` §3 now shows the kit's real shape: renderers are given once to
`useDeclaredForm`, and the provider takes `form` and `declared`. The kit's own tests and its header
example pass `form`. The prop is unreleased API (WP-C merged after 0.112.0), and no consumer in
the commercial modules' checkout renders it yet, so requiring it breaks nothing published.

**Rationale.** The check reads JSX in source and in compiled packages alike, and the prop is the one
place both forms of a screen show. An optional prop would leave a host that forgot it to
`unrendered-form`, an error that is true but points away from the cause. Required makes the type
checker say it first. The two mentions of the form can only disagree by a developer error, which
the throw reports on the first render in any test.

**Rejected.**
- *Have the check read `useDeclaredForm({ form })` instead.* The hook call may sit in another
  component or file from the render, its options may be built elsewhere, and the merged check and
  its read-size records would change for no gain at run time.
- *Drop `declared` and have the provider build the controller from `form`.* The host needs the
  controller outside the provider (`validate`, `submission`, `applyError` in its Save handler).

### R-26.5: `composeModuleForTest` and the form registry (D-300.30)

**Measured.** `composeModuleForTest` (`packages/test-kit/src/module/index.ts`) builds its context
with no `formRegistry`. `ModuleContext.fieldSets` and `fieldFormats` throw "this composition root
mounts no form registry" when it is absent (`packages/platform/src/kernel/module-context.ts`).
Every adopter's `registerModule` calls `ctx.fieldSets`, so the first unit test that composes
`projects`, `customer_accounts`, `crm` or `catalog` through the helper would throw. WP-E1 fixed the
hand-built `composeModules` roots under `backend/test` with `generatedListForms`.

**Decision.** In WP-E1, `ComposeModuleForTestOptions` gains `formRegistry?: FormRegistry`. When it
is absent, the helper mounts `new FormRegistry()` and does not seal it, because sealing needs the
whole composition. `ComposedModule` exposes it as `formRegistry`, so that a test can assert what the
module registered. The test-kit changeset is a `minor`.

**Rationale.** The helper's promise is "compose one module the way a composition root does", and
both real roots mount a registry. One default in the shared helper replaces four identical fixes
in four work packages.

**Rejected.**
- *Each adopter passes a registry.* That is four copies of the same setup, and the fifth adopter
  meets the throw again.
- *Make `fieldSets` a no-op without a registry.* That reopens the silent partial registration
  D-300.13 refused.

### R-26.6: Personal-organization provisioning (D-300.31)

**Measured.** WP-E1's note said provisioning writes "fixed values outside the Command Bus". Review
showed that to be inaccurate.
- `PersonalOrganizationService.provisionFor` runs inside `customer_account.register_standalone`, a
  bus Command, on the caller's `EntityManager`.
- The name is derived from the first name, last name and e-mail (`personalName`), not fixed.
- `customerAccountCommandPort.createStandalone` is a published port that a system actor can call,
  and it is not buyer self-service.
- The storefront registration *is* a `createStandalone` call:
  `customers/src/backend/services/customer-registration-service.ts` calls it with no options. So a
  flag on the Command type would either bind the storefront or skip every system caller.
- Other paths reach the same service.
  - The federated sign-in seam in `customer_accounts` (`index.ts`) runs
    `withSystemScope(…, () => bus.run(() => emFactory().transactional(…)))`. `bus.run` is a scope,
    not a Command, so there is no root Command there.
  - The detach-to-personal path is `provisionPersonalOrganizationFor`, on its own
    `EntityManager`, which `customers`' `unassign` calls under the operator.
  - The repair path is `ensureForCustomerAccountId`, behind the published
    `personalOrganizationPort.ensureForCustomerAccount`, under whatever actor its caller has. Since
    D-178 it provisions only for an account written before that ruling.
- The fixed values are `status: 'active'`, `vatStatus: 'vat_exempt'`, `taxId: null` and a
  placeholder address. Of these, only `vatStatus` accepts a server-enforced kind (`options`).

**Decision.** Provisioning is a write like any other, and it is held.
- **One Command.** Every path runs `organization.personal.provision`, an `organizations` Command
  (mode `create`, hook data `{ organization: OrganizationRecord }`) registered as a rule-check-only
  writer (D-300.27). `writes` lists `name`, `status`, `vatStatus`, `registeredAddress` and `taxId`.
  The check holds only the keys a writer writes (`guardedKeys` in `field-rule-check.ts`), so a
  tightened `required` on `orderConfirmationEmails` or `fulfilmentStrategy`, which provisioning
  leaves empty, never reaches it.
  - Inside `register_standalone` it runs as a child through that Command's `run`, on the same
    transaction. The internal provisioning port that `organizations` hands `customer_accounts`
    therefore takes `{ em, run }` instead of `em`. As a child it answers `skipAudit`, because the
    caller's entry already records the account and its organisation. Registration's audit is
    unchanged.
  - The federated seam runs it as the root Command, under its system actor, inside the seam's
    transaction, with `buyerSelfService: true` set by the seam.
  - The repair (`ensureForCustomerAccountId`) and the detach-to-personal
    (`provisionPersonalOrganizationFor`) run it as a root Command with their caller's actor. Each
    records one names-only entry, because no caller entry covers them.
  - The stale `command-coverage-ignore` on `provisionFor` goes, because the write is now a Command.
- **Who is bound.** The lineage decides (D-300.10 as amended).
  - The flag is set per call. `createStandalone`'s options gain `buyerSelfService?: true`,
    following `CustomerAccountMemberWritePort.create`'s input (`hookable-writers.md` §1).
    `customers`' storefront registration passes it, and `register_standalone` puts it on the
    Command. This brings forward the `register_standalone` half of T088 into WP-E1, because the
    new writer would otherwise bind the storefront registration until WP-E3 landed.
  - The storefront registration and the federated sign-in are therefore skipped. A system
    `createStandalone` call without the flag is bound, and so are the repair and the detach.
  - Server code running as a `system` actor can declare itself buyer self-service. D-300.10's guard
    stops admin, API-key and impersonated actors only. The flag is a statement in server code, and
    the storefront-route inventory test of T088 is what holds it to the storefront.
- **`writePermission` and fixed values.** A root `create` has `changed` equal to every non-empty
  field, so the detach would refuse an operator who lacks a deployment's `writePermission` on
  `vatStatus`, for `'vat_exempt'`, a value the operator never chose. The provisioning writer
  therefore returns `{ after, changed: ['name'] }`. `name` is the one value derived
  from the person, and `changed` names what the actor chose. The check holds every written field to
  validation on a create whatever `changed` says (`touched = isCreate`), and it uses `changed` for
  `writePermission` only. XV binds validation, not `writePermission`. No platform change is needed,
  and a merge that chooses `'vat_exempt'` is still held, because its `changed` is the merge's.
  - A derived name that breaks a deployment's `name` rule therefore refuses that integration call
    or that detach with `422 FIELD_RULE_VIOLATION` on `name`. That is "every write", and the
    documentation (WP-DOC) tells a deployment that tightens `name` that personal organisations are
    named from the person.
- **System values.** `FieldDeclaration` gains `systemValues?: readonly unknown[]`, the fixed values
  that the owner's system paths write. Composition (`FormRegistry.seal`) checks each against the
  merged tightenings with the check's own `violationsOf`. If one fails, the deployment is refused
  with `rule-excludes-system-value`, naming the field, the value and the module. The organization
  field set declares `systemValues: ['vat_exempt']` on `vatStatus`. Without that refusal, a
  deployment narrowing `vatStatus`'s options would make every bound provisioning fail at run
  time. With it, the configuration is refused at boot. `status` accepts no server-enforced kind and
  needs no entry.

**Rationale.** The XV MUST holds without an exception. A refusal can only come from a rule the
deployment chose, on the one value the request supplied (the person's name). A fixed value can never
be refused, because composition will not admit a rule against it. A field provisioning does not
write is never held, because the check holds only written keys.

**Rejected.**
- *Keep provisioning unregistered.* It is a bus write, and its name is derived input, so this would
  contradict XV.
- *Register a writer on `customer_account.register_standalone`.* The field set's owner would then
  name another module's action. That inverts the dependency, and it would not cover the other
  paths.
- *Exempt personal organisations from `name` rules.* That is an exception XV does not give.
- *Skip `writePermission` platform-wide for a value in `systemValues`.* A merge that chose the
  loser's `'vat_exempt'` would then escape a deployment's `writePermission` on `vatStatus`. The
  exemption belongs to the writer whose value is fixed, not to the value.
- *Extend `systemValues` to the fields provisioning leaves empty.* The narrow `writes` already
  keeps them out of the check, with no declaration.

### R-26.7: Anonymisation (D-300.32)

**Measured.** `PersonalOrganizationService.anonymizeIfOrphaned` is the retention sweep's cascade
over a member-less personal organisation. It runs in `em.transactional`, outside the Command Bus,
and records its own entry through `auditLog.recordWithin` (`organization.anonymized`, null actor,
names and counts only). It writes:
- `name` = `ANONYMIZED_ORGANIZATION_NAME` (`'Deleted customer'`);
- `legalName` = `null`;
- `orderConfirmationEmails` = `[]`;
- `customFieldValues` = `{}`;
- `blockedReason` and `rejectedReason` = `null`;
- placeholder street, city and postal code, keeping the country;
- `deletedAt`, when not already set.

Its `command-coverage-ignore` reason, "a system-initiated scrub on a timer, audited below with the
null actor that fact deserves", is not one of the recognised escape-hatch categories
(`docs/docs/architecture/command-bus.md` § *Auditable write vs. escape hatch*). An erasure of a
durable domain record is an audited domain write, so this is a standing deviation from Principle
XIII, which is non-negotiable. It predates this feature and is tracked in #2039.

**Decision.** Anonymisation is an erasure. It stays outside the bus and is held to no rule, and
this feature changes nothing in its code.
- XV's MUST covers "every write the Command Bus runs", so XV itself needs no exception. That
  conclusion **rests on the XIII deviation above**. When the scrub moves onto the bus, as XIII
  requires, XV will bind it.
- A scrubbed row that breaks a rule added later is a stored value, and stored values are tolerated
  (D-300.4, D-300.11). The row stays editable in its other fields.
- Moving the scrub onto the bus therefore needs a decision first, which must keep erasure
  unrefusable. #2039 carries it as an owner question, with the recommendation: an explicit erasure
  carve-out in XV, worded so that an erasure Command a module declares as such is held to no
  narrowed validation rule and stays audited through the bus. `field-rules.md` §2 records this.

**Rationale.** Erasure is a legal obligation. A tightened rule must not be able to refuse it.
Outside the bus nothing can.

**Rejected.** *Declare the scrub's values as `systemValues` now.* That would refuse legitimate
company-name rules (a `minLength` of 20, a pattern) to protect rows that no write is checked
against. It would also forbid `required` on `orderConfirmationEmails`, which the scrub empties.

### R-26.8: What WP-E1's implementation of D-300.31 changed (D-300.33, D-300.34)

**The federated seam (D-300.33).** R-26.6 assumed the seam had no Command, so provisioning would be
its root. WP-E1 found that a root provision Command could not join the seam's transaction, because
a root run opens its own (`em.fork().transactional`), and the account and its organisation must
commit together (D-178). It made the seam a Command, `customer_account.register_social`, which
declares `buyerSelfService` and runs the provision as its child.
- **Ratified.** The outcome is the one D-300.31 asked for: the provision runs on the bus, it is
  skipped as buyer self-service, and it commits with the account. It is D-300.31's own first branch,
  a child where there is a caller Command. The seam stops being a write outside the bus, which XIII
  wanted anyway.
- **Declarations.** The action is already in `customer_accounts`' manifest
  `buyerSelfServiceActions`, the list that the bus honours the flag for. That is the declaration,
  and nothing else needs one. The action joins the D-300.10 roots in `hookable-writers.md` §1, and
  the T088 inventory test lists it among the callers that set the flag.
- **A consequence for WP-E3.** Both registration Commands write the `customer_account` record
  directly. Under XV as `field-rules.md` §2 words it, they are writers of the `customer_account`
  field set for every field that accepts a server-enforced kind. WP-E3 registers them as
  rule-check-only writers (they are skipped under the flag, and bound when a system caller omits
  it). *Amended by D-300.96 (R-40):* the two registrations write the account through a child
  `customer_account.create`, which is the registered writer; they are no longer writers, and
  `customer_accounts` lists no rule-check-only action.
- **Rejected.** *Make the provision a root that reuses the seam's `EntityManager`.* A root Command
  that joins a transaction it did not open would be a new bus mode, needed only to avoid a Command
  the seam should have had anyway.

**The test convenience (D-300.34).** `PersonalOrganizationService.provisionFor(em, input)` runs the
provision Command's `run` directly, outside the bus: no rule check, no audit. No production path
calls it.
- **Decision: remove it.** A public method on a service that writes an Organization while
  bypassing the check and the audit is a trap for the next caller, and its comment cannot stop one.
  The tests that used it (`personal-organization-service.link.test.ts`,
  `personal-organization-channel.test.ts`) call `provisionCommand(input, { child: true }).run({ em })`
  through a helper in a module-local, unexported test file beside them.
- **Rejected.** *Rename it (`provisionWithoutBusForTests`).* The name warns, but the bypass stays
  reachable from production code through the container.

**Blocked lifecycle tests.** The merge tests that need the database, namely (a) a rule added
mid-merge puts the merge in *needs attention* and *resume* completes it, and (b) a refused choice
leaves nothing frozen or enqueued, cannot run in WP-E1. The harness's
`useFieldRuleCheck` refuses a second rule source, and only a composed module can contribute a
tightening. They move to WP-G, whose `form_extension_fixture` composes a real tightening on the
organization set (T109). Test (a) changes the rule between start and finalize by switching that
fixture module off and on, which is the presence path a deployment has.

## R-27: Phase 5 rulings (D-300.35 to D-300.41, D-300.49, D-300.50; architect rulings, 2026-11-28)

WP-P1 (the product editor, declare first; branch `feat/193-p1`, head `7701389ce`) raised six
points, and the #2037 review owed one amendment to D-300.29. The code cited is
`packages/contracts/src/product-form.ts` and
`packages/modules/catalog/src/backend/forms/product-field-set.ts` on that branch.

### R-27.1: Which product writers are registered, and when (D-300.35)

**Measured.** WP-P1 registers `product.create`, `product.update`, the two scoped writers and the
bulk item, and gives every field presentation kinds only. Under I-5 that is correct, because each
field has a bus writer that is not registered:
- `product.duplicate` copies every field;
- `product.scoped_values.copy_to_channels` copies scoped values;
- `product.scopes.update` writes channel `status`, `audience` and `window`;
- `product.url_keys.update` writes `urlKey`, and so do `product.create` and `product.duplicate`,
  which allocate the slug (`catalog-admin.service.ts`, named as key writers in
  `url-key.service.ts`) while WP-P1's `CREATE_WRITES` does not list it;
- `product.media.update` and `gallery_item.*` write `gallery`, and `product_attachment.*` writes
  `attachments` (`gallery.create` is the gallery route's `auditEmit` row, not a bus write);
- `catalog.product.merge_reassign` writes `audience`;
- `catalogAttributeValueKeyPort.renameValueKey` re-keys member values on the caller's
  `EntityManager`, at Global, Channel and Channel × language, across many products. It is
  deliberately outside the Command Bus and unaudited, under the `command-coverage-ignore` that
  `specs/134-paid-module-extraction/` D12 records: its one caller is a connector's system repair,
  committed with `custom_fields`' definition rename and the connector's repair checkpoint;
- `product.content.update` writes a Page Builder content attribute (feature 172), which is stored in
  its own table and is no member of `attributeValues.*`.

The duplicate copies Global, Channel and Channel × language values, overrides of `name` and
`description` included. `product.create`'s projection is Global only, so reusing it would leave the
copied overrides unchecked. FR-045, FR-124 and US10 scenario 3 require a writer to be held at every
scope.

`ProductUpdateHookData.changedFields` names `attributeValues` alone, so neither `product.update`
nor the bulk item can project a member's change. US10 scenario 3 (a tightened `maxLength` on `name`
binds every writer) therefore cannot be met by WP-P1.

**Decision.** A field widens in the section work package that adopts it, and that merge request
registers its remaining writers.
- **WP-P2, Content.**
  - `product.duplicate` becomes a **scoped** rule-check-only `create` writer. Its Command supplies
    module-local hook data `{ product, categoryIds, scopes }`, where `scopes` is the copied scoped
    values in `ProductScopedValuesHookScope` shape. It is projected once per copied scope: Global
    carries the identity fields too. A scoped `create` writer is admitted, because
    `field-rule-check.ts` holds every written key on a create (`touched = isCreate`) and binds
    `required` to the Global entry only (`scope === null`), and the seal does not refuse the
    combination. A copied override is part of the create, so it is held at its own scope.
  - `product.create` and `product.duplicate` list `urlKey` in their `writes` and project the slug
    they derive. The slug is held to validation (XV binds every bus write) and kept out of
    `changed`, as D-300.31 keeps provisioning's fixed values out, so it never meets
    `writePermission`. A refusal on it surfaces as a form-level error on the create, because the
    create form does not show `urlKey`, and the remedy is a different name.
  - `product.scoped_values.copy_to_channels` and `product.url_keys.update` become scoped
    rule-check-only writers, projected like the scoped save: one entry per target scope.
  - `name`, `description` and `urlKey` then accept `validation` and `writePermission`.
  - US10 scenario 3 is met here, with the P-5 parity test.
- **WP-P3, Availability.** `product.scopes.update` becomes a scoped writer (hookable since the
  D-300.36 amendment, R-27.2; the bulk edit's channel status is the rule-check-only
  `product.bulk_update.scoped_status`), and
  `status` accepts `validation` (`options`) and `writePermission`.
- **Composites stay presentation only.** These are `audience`, `window`, `gallery` and
  `attachments`. A composite admits no tightening, and no case asks for a `writePermission` on one,
  so `merge_reassign`, `media.update`, `gallery_item.*` and `product_attachment.*` need no
  registration (`field-rules.md`
  §2: only bus writes of a field that accepts a server-enforced kind must be writers). They stay
  in the ledger with that reason. `attributeSetId` and `categories` likewise stay presentation only
  until a case asks.
- **WP-P7, attributes.**
  - `ProductUpdateHookData` gains `changedAttributeKeys: readonly string[]`. This is additive hook
    data, filled by `product.update` and the bulk item. Their projections then return the changed
    members. The diff is needed: without it an update cannot say which member it changed, and
    D-300.11 holds only changed fields.
  - `renameValueKey` is **not** made a writer, which reverses this ruling's first text. It stays
    outside the bus, as `specs/134-paid-module-extraction/` D12 records, and is ledgered `foreign`
    with that reason. See R-27.9 (d)
    for why no rule may refuse it.
  - A language-scoped member's value is `{ "<lang>": value }` (`attribute-commands.ts`), and
    `violationsOf` checks strings element by element and skips nested arrays (`rules.ts`). Every
    projection therefore returns such a member as `Object.values(map).flat()`, with `undefined`,
    `null` and `''` dropped. A language-scoped multiselect (`{ "<lang>": [..] }`) becomes one flat
    array, a blank language value does not trip `minLength` or `pattern`, and an all-empty map
    projects as `[]`, which is empty for `required`. No platform change is needed.
  - The duplicate and the copy project every member, and `attributeValues.*` then accepts
    `validation`.
- **`product.content.update` is not a writer.** It writes a content attribute's envelope in its own
  table, the product form never writes it, and no member key names it. It is ledgered with that
  reason.
- **WP-P1 now.**
  - `CREATE_WRITES` gains `urlKey`, projected from the created record.
  - The ledger gains `product.duplicate` (until WP-P2), and `renameValueKey` (`foreign`: outside
    the bus, `specs/134-paid-module-extraction/` D12). The not-a-field-set-write list gains
    `product.content.update` and the other product Commands that write no field of the set, each
    with its reason (R-27.8).
  - The derived writer test of D-300.49 lands with the ledger.

**Rationale.** Widening and registration answer to the same reviewer, in the same merge request,
next to the section whose screen shows the rule. One big registration in WP-P1 would widen nothing
the editor can yet show, and it would put five Commands' hook data into a merge request whose
contract is "change nothing".

**Rejected.**
- *Register everything in WP-P1.* That is the declare-first merge request, and nothing in it could
  exercise the rules.
- *Register the composites' writers too.* A composite cannot be tightened, so it would add
  registrations with no rule to enforce (IV).
- *Project the attribute family from the after-state alone.* The after-state shows every member,
  and without the diff every member would be held on every update. That is the retroactivity
  D-300.11 excludes.

**Rejected, added after review.** *Reuse `product.create`'s projection for the duplicate.* It is
Global only, so the copied overrides would escape the scope rule.

**A note on the bulk undo.** `product.bulk_update.undo` restores columns and scope rows from
`revertState`, and FR-113 says an undo is not a writer, so a rule added after a bulk edit cannot
block undoing it (R-22). That is a bus write of the entity, and XV says "every write the Command
Bus runs". The reading here is that an undo restores a state that was itself admitted, so it is a
reversal and not a write of new values, which is XIII's undo guarantee. If the owner rules on the
XV clarification #2039 asks for, the same sentence should cover undo.

### R-27.2: `product.scopes.update` (D-300.36)

**Decision.** `hookable-writers.md` §3.1 said it is "not in the product field set". It writes the
editor's Channel and Channel × language `status` (`product-scopes.service.ts`) and the channel
`audience` and `window`, so it is a writer of those keys. It is
not hookable, because the bulk edit's queued path is reversible (D-300.8). It becomes a
rule-check-only scoped writer in WP-P3, where `status` widens. The table now has a row of its own.

**Amended (2026-12-02, with spec `202-product-visibility-rules`; supersedes the "not hookable"
decision above).** The bulk path was the only reason for "not hookable". On the merged tree the bulk
edit's channel status runs as its own action, `product.bulk_update.scoped_status`
(`catalog-bulk-update.service.ts` into `product-scopes.service.ts` `writeStatusForBulkEdit`),
registered as a scoped rule-check-only writer of `status` (`product-field-set.ts`) and listed in
`catalog`'s `ruleCheckActions` (manifest). That is FR-113 and the seal's own fix hint ("run the write
under an action of its own"), the same pattern as `product.bulk_update.item` against `product.update`.
`product.scopes.update` (PATCH scopes) is now a hookable scoped writer of `status`, `audience` and
`window`, because `202-product-visibility-rules` T049 attaches a `beforeCommit` reactivation hook to
it. Hook data is `ProductStatusHookData & ProductScopedValuesHookData`. Hookable writers are still
rule-checked (`platform/kernel/forms` `types.ts`, `seal.ts`), so no field rule is bypassable through
PATCH scopes, and the original intent (rules enforced on the bulk channel status inside the undoable
run) is preserved. Superseded, not rewritten: the decision text above stays as the record.

### R-27.3: When `product.edit` is listed (D-300.37)

**Decision.** Confirmed: WP-P2. `check:admin-forms` refuses a listed form that no host renders
(`unrendered-form`), and in WP-P1 nothing renders `product.edit` through `DeclaredFormProvider`.
Listing it in the merge request whose host first renders it keeps the check honest without an
exemption. R-23's MR 1 is amended.

**Rejected.** *An `unrendered-form` exemption for a declare-first form.* That is an escape hatch
whose only user would be gone one merge request later.

### R-27.4: The declarations that depart from §1 (D-300.38)

**Decision.** Ratified, and §1 is aligned.
- `attributeSetId` and `status` are `required: false`. The create body may omit them, and create
  supplies the system Default Set and `inactive`. "Required" means the create must carry a value
  (D-300.40). A required field could not be hidden, which a deployment may legitimately want for
  a defaulted field.
- `urlKey` has `maxLength` 160, which is `PRODUCT_URL_KEY_MAX`, the write contract's bound.
- `attributeValues.*` is declared `string`, `maxLength` 4000 (`SCOPED_TEXT_ATTRIBUTE_MAX`). A
  member's real type is its attribute definition's, which is data, and composition cannot read
  data. The check applies a length bound or a pattern only to a string value (`violationsOf` tests
  each element's type), and `options` to any string or number. `min` and `max` are refused at
  composition on a `string` field. So on a member, length and pattern rules bind string values (a
  language-scoped member's every language once WP-P7 projects the map as an array), `options`
  binds string and number values, and a numeric range cannot be declared. That is conservative and
  true, and WP-P7 does not need a per-member type to widen the family. A numeric range on an
  attribute is a later, typed member declaration.
- **Changed after review: no `hidden` and no `readOnly` on the family.** The family is
  `required: false` and accepted `hidden`, but a member is required whenever its attribute
  definition says so. That is data, and core refuses an update that leaves a required attribute
  empty (`catalog-admin.service.ts`). A hidden or read-only member could therefore not be filled,
  and a product whose required attribute is empty would become uneditable from the form. XV
  forbids hiding a field core requires, and composition cannot tell which members core requires,
  so the family accepts `label`, `help` and `position` only. WP-P1 narrows the family's `accepts`.
  A per-attribute presentation setting belongs on the attribute definition, which already carries
  its own admin access.

**Rejected.** *Resolve a member's type per attribute at composition.* Attribute definitions are
operator data, so the composition would depend on the database.

### R-27.5: `check-paid-admin-layers.sh` (D-300.39)

**Measured.** It is the estate's first `job: 'none'` entry and its only `READ_SIZE_DEFERRED`
entry. When the commercial modules' checkout is absent it prints a notice and exits 0. When the checkout is present
but lacks a PIM layer, or a dependency this checkout has not built, it exits 2.

**Decision.** Accepted, as `product-editor-adoption.md` P-3 grants it. The rule has one home:
`specs/conventions/check-estate.md`, in the paragraph on an absent population outside the
repository. This section does not restate it.
- **The inventory states it as data.** A new `CheckEntry` field, `absentPopulation: 'notice'`, is
  set on this entry only. `check-inventory.test.ts` holds that an entry with it also has
  `job: 'none'`, `readSize: 'deferred'` and a `READ_SIZE_DEFERRED` entry, and that no other entry
  exits 0 on an absent population. `vacuousGuard: 'exit-2'` stays, because a present but short
  population is still exit 2.
- **Why the read-size record is not bent.** A `deferred` check calls no read-size reporter
  (`scripts/lib/read-size.sh`), so `check-read-sizes.ts` has no entry to hold it to. Its notice is
  its whole output on absence, which is exactly why the four conditions are required together.
- **P-3's wording.** "CI-optional" contradicted `job: 'none'`. It now reads "in no CI job".
- **Timing.** The paragraph names a script that exists only on `feat/193-p1`, so this ruling says
  "added by WP-P1", and the paragraph is true once WP-P1 merges.

**Rejected.** *Exit 2 when the sibling is absent.* Every contributor without the private checkout
would see a red local run for a precondition they cannot meet, and nothing could ever put it in a
job.

### R-27.6: `expectFieldSetMatchesSchemas`' "required" (D-300.40)

**Decision.** Confirmed. `form-field-declaration.md` §1's `required` is "required on create by
core", and the test-kit now reads it as "the create body must carry a value". So a key whose schema
admits `null`, an array with no minimum length (`[]` means none), a key the create defaults, and a
family member are not required. That is the same reading as `hidden-required-field` and
`required-not-fillable`, which exist to stop a field the create needs from being unfillable. §1's
comment now says it.

### R-27.7: The provider mismatch in production (D-300.41)

**Decision.** A `DeclaredFormProvider` whose `form` and `declared.formId` disagree throws when
`import.meta.env.DEV` is true, which covers development and the test runner. In production it calls
`console.error` with both ids and renders with `declared`'s form. The disagreement is a developer
error that the first render in any test reports, so a production throw would only turn a
mislabelled check reading into a broken admin screen. #2037 (WP-E1, still open) implements it and
tests the throw. It must also test the production branch, with `import.meta.env.DEV` stubbed to
false. `check:admin-forms` reads the `form` attribute only and does not compare it with the
controller, so the mismatch is not a check finding.

### R-27.8: How writer completeness is held (D-300.49)

**Measured.** `accepts-unenforceable` (`packages/platform/src/kernel/forms/seal.ts`) refuses a
server-enforced kind only when no registered writer lists the key. It cannot see a Command that was
never registered. `form-field-declaration.md` §3 said the refusal covers "a field some declared
writer does not project", which claims more than the seal does. On `feat/193-p1` the only guard
for completeness is a hand-kept ledger, `UNREGISTERED_WRITERS`, and it already missed
`product.create`'s and `product.duplicate`'s `urlKey` and `product.content.update`.

**Measured after re-review.** A walk for "Command literals with `objectType: 'product'`" cannot
pass on `feat/193-p1`, and it misses writers.
- `product.duplicate` has no such literal: it runs through `this.#auditedWrite('product.duplicate',
  'product', …)` (`catalog-admin.service.ts`).
- `product.update` and `product.bulk_update.item` share one literal whose `action` is a parameter,
  and archive and restore use a ternary.
- `catalog.product.merge_reassign` is `objectType: 'organization'` and `gallery_item.*` is
  `'gallery_item'` (`gallery.create` is the gallery route's `auditEmit` row), so a product-only
  walk would call them stale, and a future product-field write
  under another `objectType` would slip through.
- `auditEmit` records with `objectType: 'product'` (`packaging_unit.reorder`,
  `product_link.reorder`) are audit rows, not bus Commands.
- A port write on the caller's `EntityManager` (`renameValueKey`) is in no Command at all.

**Decision.** No seal change: the platform cannot enumerate a module's Commands. Each field-set
owner keeps a **derived** test beside its field-set registration, specified as follows.
- **Sources.** The owner's `src/backend/**/*.ts`, tests excluded.
- **Actions collected, whatever their `objectType`:**
  - the `action` of every object literal that is a Command (a property `action` beside `run`);
  - the first argument of the owner's named audited-write helpers, listed in the test (`catalog`:
    `#auditedWrite`). The test fails if a listed helper no longer exists;
  - for an `action` bound to a parameter, every string passed for it at the function's call sites
    in the owner's sources, and its default;
  - both branches of a ternary;
  - a named constant, resolved to its string.

  An `action` the walk cannot resolve fails the test with its file and line, so the walk cannot
  shrink silently.
- **Excluded:** `auditEmit` calls and `recordAuditFromContext`, which record audit rows without a
  bus run.
- **Port methods collected:** every method of the owner's published ports (`src/ports/`) whose
  first parameter is an `EntityManager`. Each must be ledgered `foreign` with its reason, or run a
  child Command that the walk collects. On `feat/193-p1` that is `renameValueKey` alone.
- **Classification, three lists, each entry with a reason:**
  1. a registered writer (`on.action` of `ctx.fieldSets`);
  2. ledgered: an unregistered writer of the set, with the WP that registers it or `foreign`;
  3. not a write of this field set: the Command writes no field of the set (in `catalog`,
     `product.delete`, `product.archive`, `product.restore`, `product.url_redirect.delete`,
     `product.content.update`, and the rest the walk finds).

  An action in none of them fails the test.
- **Staleness.** An entry in lists 2 or 3 that the full collected set does not contain fails the
  test (the two-way residue rule of `specs/conventions/check-estate.md`).
- **Floor.** The test prints how many actions and port methods it collected, and fails on zero.
- WP-P1 adds it for `product` (T120), and WP-E1 (#2037) adds it for `organization` with the same
  specification (T122).

`form-field-declaration.md` §3 now says what the seal checks (some registered writer lists the key)
and what the owner's test checks (every Command of the entity is a writer or ledgered).

**Rejected.**
- *A seal change.* The seal sees registrations, not sources.
- *A `check-*` script.* Each owner's test runs with its module's own suite and names that module's
  Commands, and a repository-wide check would have to know every entity's `objectType`.

### R-27.9: The review's three questions (D-300.50)

- **(a) Does a tightened `urlKey` rule bind the slug derived on create and duplicate?** Yes. Both
  are bus writes of the field, and XV binds every one. The slug is held to validation and kept out
  of `changed`, so it never meets `writePermission` (R-27.1, after D-300.31).
- **(b) Is a channel override copied by the duplicate a create for FR-045?** Yes. The duplicate
  creates a product, and every value it writes, at every scope, is a value of that new record. A
  create holds every key it writes, at each scope, and `required` binds the Global entry only
  (FR-124).
- **(c) May a required attribute's member be hidden?** No member may be hidden or made read-only,
  required or not. XV forbids hiding a field core requires, a member's required-ness is data that
  composition cannot see, so the family accepts no `hidden` and no `readOnly` at all (R-27.4).
  D-300.51 applies the same reasoning to the operator layer.
- **(d) Should a tightened rule be able to refuse `renameValueKey`?** No. It is a system repair
  with no actor, committed with `custom_fields`' definition rename and the connector's repair
  checkpoint, so a refusal could wedge the connector's repair for good. It moves stored values from
  one member key to another without changing any of them. It runs outside the Command Bus, under
  the `command-coverage-ignore` that `specs/134-paid-module-extraction/` D12 records. XV binds
  "every write the Command Bus runs for that entity", so it does not reach it, as with D-300.32's
  erasure. The moved values are stored values, and stored values that break a later rule are
  tolerated (D-300.4, D-300.11). The next write that changes one is held. This needs no carve-out,
  and none is claimed. It does rest, like D-300.32, on the write staying outside the bus.
  - **Its category.** None of the recognised `command-coverage-ignore` categories
    (`docs/docs/architecture/command-bus.md` § *Auditable write vs. escape hatch*) fits exactly.
    The closest is "idempotent boot reconcilers/seeds", whose parenthesis reads "system-invariant
    repairs, not operator writes". That category covers boot-time reconcilers and seeders, and a
    connector's runtime re-keying repair is neither.
  - **So both non-bus writes are treated the same way.** This one and the erasure of D-300.32 are
    tracked on #2039, where the case is already noted, and the owner decides there.
- **(e) What is `product.duplicate`'s `changed`?** Only the keys the duplicate request itself
  supplies, following D-300.31's pattern. Every copied value is held to validation at its scope
  (`touched = isCreate`). A copied value is not the actor's change, so `writePermission`, which
  `changed` feeds, does not stop an admin from duplicating a product whose copied fields they could
  not edit. Editing the copy afterwards is held as usual.

## R-28: Phase 6 rulings (D-300.42 to D-300.48, architect rulings, 2026-11-28)

WP-L1 (the `custom_fields` operator layer backend, branch `feat/193-l1`, head `c947da0d1`) raised
two points and asked for five of its decisions to be confirmed. The code cited is
`packages/modules/custom_fields/src/backend/commands/form-layout-commands.ts` and
`packages/platform/src/kernel/forms/operator-layout.ts` on that branch.

### R-28.1: Audit values (D-300.42)

**Measured.** WP-L1 records names only: field keys, versions, kinds, and the keys a position names.
`operator-form-layout.md` §5 and R-21 say "rows before and after", with label text.
`specs/conventions/audit-state.md` §5 puts platform-global records outside the names-only rule.

**Decision.** Values, as R-21 decided. The argument is that the layer carries no tenant data:
no organisation, customer or tenant-scoped record, only a deployment's form configuration. That
puts it under `audit-state.md` §5, read with owner ruling O-2, which keeps names-only for the
Organization *because* its values are a tenant's although it is `@GlobalEntity`. So `@GlobalEntity`
alone is not the reason. The operator's text is configuration content, not a tenant's value and not
personal data. WP-L1's before and after builders, and `FORM_LAYOUT_AUDIT_KEYS`
(`form-layout-commands.ts`) with its test, record per changed row `fieldKey`, `labels`, `helps`,
`placeholders`, `section`, `before`, `after`, `hidden`, `readOnly` and `version`. The same holds for
`reset` (after `null`) and for `undo`. `rekey` stays keys only, because it moves a row and changes
none of its content.

**Rationale.** The value of an audit entry for this table is "who changed this label from what to
what". A names-only entry answers only "someone changed it". The names-only rule exists so that
the global audit screen cannot show a tenant's data to a reader without reach into that tenant.
There is no tenant here.

**Rejected.** *Names only (WP-L1 as built).* It applies the tenant rule where its reason does not
hold, and it leaves an operator who overwrote a label with no record of what it said.

### R-28.2: Where revert state lives, and how undo is reached (D-300.43)

**Measured.** `set` and `reset` return `revert: RevertRecord[]` in their result and store nothing.
WP-L1 added `custom_fields.form_layout.undo`, which takes the revert records as its input and runs
`applyUndo`, and it has no route. `audit-state.md` §4 says a reversible Command keeps its
pre-state in its own operation row, never in the audit entry. The only undo affordance in the tree
is the bulk edit's (`catalog_bulk_operations`,
`POST /api/v1/admin/catalog/bulk-operations/:id/undo`; `docs/docs/architecture/command-bus.md`
§ *Reversibility & undo* drops the `/api/v1` prefix, which WP-DOC corrects). There is no generic
audit-log undo.

**Decision.**
- **Storage.** A `custom_fields` table, `custom_field_form_layout_operations` (`@GlobalEntity`),
  is written in the same Command as the change (`operator-form-layout.md` §1). It holds:
  - `revert_state` (`RevertRecord[]`, one per changed row);
  - `requested_by_admin_user_id`;
  - `undo_status`, `undone_at` and `undo_operation_id`, as `catalog_bulk_operations` has them;
  - `created_at`.

  It is kept with no time limit, because a save of a configuration screen is a few kilobytes. Its
  migration is scaffolded with `migration:new` in WP-L1. Since WP-L1's migration has not merged,
  it may be the same file.
- **Results.** `set` and `reset` answer `operationId` instead of `revert`, and their audit entries
  name it. A Command that changes nothing writes no operation.
- **Entry point.** `POST /api/v1/admin/custom-fields/forms/operations/:operationId/undo`, gated by
  `custom_fields:forms`, runs `custom_fields.form_layout.undo(operationId)`. The Command:
  - loads the operation row under a lock and runs `applyUndo` over its stored revert state;
  - reads each row **by its id** and compares `fieldKey`, `version` and content with `after`;
  - re-validates the content it would restore with `set`'s validation, and reports a row that
    would fail as `no-longer-valid` rather than restoring it;
  - sets `undo_status`, `undone_at` and `undo_operation_id`;
  - answers `{ operationId, undoStatus, reverted, conflicts }`.

  A `partially_reverted` operation may be undone again, retrying only its conflicted rows. A
  `reverted` one answers `409 FORM_LAYOUT_OPERATION_ALREADY_REVERTED` and records nothing, as the
  bulk edit's `BULK_OPERATION_ALREADY_REVERTED` does. An unknown id answers `404`. An undo is
  allowed while the form is undeclared or its owner absent, because those rows are ignored anyway.
  The undo announces `b2b:form-layout:changed` like the other writes.
- **Why the version never repeats.** WP-L1's version restarted at 1 for a recreated row, and its
  revert records were keyed by field key. That fails three ways:
  - an undo deletes a newer row that happens to sit at v1 again;
  - a `set` from a screen holding v1 of the deleted row overwrites the new one (a lost update);
  - after a `rekey`, the key reads as `{0, null}`, which `applyUndo`'s `matchesBefore` counts as
    reverted while the row lives on under the new key.

  So `version` is drawn from the sequence `custom_field_form_layout_version_seq` on every write
  and is never reused. That fixes the lost update, because a stale version can never match again.
  The revert record is keyed by the row's `id`, which survives `rekey` and is new for a recreated
  row, and that fixes the undo cases. Both are needed: the id alone cannot stop the lost update on
  `set`, whose entries name a key, and the sequence alone cannot see a row that moved.
- **The action list.** §5 lists `undo` as the fourth action: not reversible, audited with values.
  `check:action-route-permissions` covers palette actions only, so the route is held instead by the
  route contract test (T058, now five routes) and the permission-inventory test.
- **The screen (WP-L2).** After a save or a reset, the screen offers *Undo* for that operation, and
  shows the conflict report when the undo is partial.

**Rationale.** A revert state that only lives in a response can be lost, and an undo that accepts
revert records from a client would let any holder of `custom_fields:forms` write arbitrary
before-states. That is an injection path, not an undo. Server-side storage is what XIII's undo
guarantee means, and the bulk edit is the precedent to copy.

**Rejected.**
- *Revert from the audit entry.* `audit-state.md` §4 forbids it, and the entries are not the
  pre-state store.
- *A generic audit-log undo.* There is none, and building one belongs to no single feature.
- *Drop reversibility (FR-093).* The per-field *Reset to deployment value* cannot restore an
  operator's own earlier text, and with values in the audit (R-28.1) the operator could only
  retype it from the history.

### R-28.3: WP-L1's decisions (D-300.44 to D-300.48)

**Confirmed, and written into `operator-form-layout.md`.**
- **`set` is a whole-state write** (D-300.44). It is a `PUT`, so an entry stating the row's whole
  operator state is the honest reading. A partial patch would need a "clear" marker per kind.
  `version` 0 as "no row" keeps creation under the same optimistic check as an update. An unchanged
  row keeps its version, so a re-save of an unchanged form neither audits nor bumps versions that a
  second operator's open screen holds.
- **Precedence** (D-300.45, restated after review). The first text said "a required-ness refusal
  wins", but WP-L1's code (`operator-layout.ts`) runs `hidden-required-field`, then
  `override-not-accepted`, then the required-ness loop, which skips kinds already refused. The
  code's order is the ruling. `hidden-required-field` says why a core-required field cannot be
  hidden. After that, a kind the field does not accept is refused as `override-not-accepted`
  whatever its required-ness, because removing that kind is the first remedy. Only an accepted
  `hidden` or `readOnly` meets `required-not-fillable`. One code per path keeps `details[]`
  mappable onto a single control. No code change.
- **Undeclared forms** (D-300.46). The detail of an undeclared form has nothing to describe, so
  `404`. `set` on it is a write to nothing, so `422 unknown-form`. `reset` stays open while rows
  remain, because a removed module's rows would otherwise be undeletable.
- **A shadowed alias row** (D-300.47). When the live key already has a row, rewriting the alias row
  onto it would merge two operator states, and the live row is the newer intent. The alias row is
  therefore not applied, and the detail lists it as `orphaned` at once, not only after the alias is
  removed, so that the operator sees and deletes it. WP-L1's comment in `operator-layout.ts`
  ("becomes `orphaned` once the alias is removed") is corrected under T118.
- **The detail shape** (D-300.48). `code` is an array because two modules may set different kinds
  on one field (`override-conflict` is per kind). `core` is `{ section, required }`, or `null` for
  an orphaned key. A slot-shaped key whose module is not composed is a fact the server knows, so
  the server lists it as `orphaned` among the fields. That refines D-300.17, under which only the
  screen can call a slot row of a *composed* module orphaned.

### R-28.4: No row makes a required field unfillable (D-300.51)

**Measured.** `set` refuses an operator `hidden` or `readOnly` on an effectively required field.
A row can still become unfillable later: `readOnly` on a field that a module's tightened
`required` makes required once it is switched on, or a row restored by `undo`.
`operator-form-layout.md` §3 said "core-required never", which is narrower than FR-091's
"effectively required".

**Decision.**
- `rowInForce` does not apply an operator `hidden` or `readOnly` on a field that is effectively
  required on a create form, computed from the current composition and presence. The detail lists
  such a row as `no-longer-accepted`, deletable through `reset`.
- `undo` re-validates (R-28.2).
- §3 says "effectively required".

This is the approach WP-L1 is already implementing on #2044.

**Rejected.** *Delete such rows when a tightening module comes on.* A module switched off and on
again would destroy operator data, which XVII forbids.

### R-28.5: Freshness of the effective forms (D-300.52)

**Measured.** The `custom_fields` cache has a 60-second TTL, and `FormRegistry`'s memo also aged
out after 60 seconds measured from its compute time (`registry.ts`). A row could therefore reach
the response up to about 120 seconds late when a subscription was lost.

**Decision.** The cache owns the TTL. The memo is keyed on the identity of the array `listAll()`
returns, so it recomputes exactly when the cache reloads. Freshness on a lost subscription is then
bounded by one TTL, 60 seconds, as SC-008 means. This is WP-L1's approach on #2044.

**Rejected.** *Two TTLs, each halved.* That gives the same bound with two numbers to keep in step.

## R-29: Phase 7 rulings (D-300.53 to D-300.58, architect rulings, 2026-11-29)

WP-E3 (customers and customer_accounts, branch `feat/193-e3`, head `22729bee6`) raised six points.
The code cited is `packages/contracts/src/customer-account-form.ts`,
`packages/modules/customers/src/backend/routes.admin.ts` and
`backend/test/helpers/generated-list-forms.ts` on that branch.

### R-29.1: The form id (D-300.53)

**Decision.** `customer_account.edit`, as WP-E3 named it. `AdminFormDeclarationSchema` requires a
form id of `<fieldSetId>.<form>`. The set's id follows the record its owner writes: the Commands
are `customer_account.*` with `objectType: 'customer_account'`, the hookable actions are
`CUSTOMER_ACCOUNT_HOOKABLE_ACTIONS`, and the module is `customer_accounts`. The custom-field host
key `customer` (`validateAndMerge('customer', …)`) is a binding of `custom_fields`, a namespace of
its own. FR-080's `customer.edit` predates the schema rule, and FR-080, `plan.md` and T048 are
corrected.

**Rejected.** *Rename the set `customer`.* The id is a frozen identity (contract surface), and it
would name the set after a screen, and after another module's binding key, instead of after its
record.

### R-29.2: The customer erasure and the XV carve-out (D-300.54)

**Measured.** `customer_account.anonymized` is a bus Command, the retention sweep's erasure, and it
writes `email`, `firstName` and `lastName`. Unlike the organization scrub of D-300.32, it is
already on the bus, so XV's "every write the Command Bus runs" reaches it. WP-E3 therefore invites
no server-enforced kind on the set. Registering the erasure as a writer would make erasure
refusable, and inviting a kind without it would leave a bus write the rule does not bind.

**Decision.** Accepted as it stands, because it is compliant: with no server-enforced kind, there
is nothing for XV to bind. The cost is that no deployment can tighten a customer's profile fields
yet.

**Sequencing, and the owner's answer.** On #2039 the owner approved the carve-out in principle, to
be drafted with the change that moves the organization scrub onto the bus. This draft does not
reverse that answer. It is offered early only because the customer erasure is already on the bus.
T127 asked the owner one question: take the text now, or with the scrub move as first said.

**The owner's approval (2026-11-29, recorded on #2039).** The owner approved the recommendation:
- the erasure sentence as drafted below;
- **and** the optional reversal sentence;
- version 4.6.0 → 4.7.0 (MINOR);
- timing: the release after 0.113.0.

The amendment is on the branch `docs/constitution-4.7.0`, which merges after the 0.113.0 tag.
T128 follows that merge.

**Draft: constitution 4.6.0 → 4.7.0 (MINOR), Principle XV, the *Core forms* bullet.** After the
sentence "A rule that narrows validation MUST be enforced on every write the Command Bus runs for
that entity, never only in the form.", insert:

> The one exception is an erasure: a Command that the module owning the entity declares as removing
> or overwriting personal data to meet a legal or retention obligation. Narrowed validation,
> conditional required-ness and per-field write permissions never refuse an erasure, and the erasure
> still runs through the Command Bus and is audited (Principle XIII).

Sync Impact Report lines for the draft:

```
Version change: 4.6.0 → 4.7.0
Rationale: MINOR. Principle XV's enforcement sentence gains one stated exception: an erasure,
declared by the module that owns the entity, is not refused by a narrowed rule (validation,
requiredWhen, writePermission). This changes what a MUST covers, which earlier reports have
called "not PATCH". It is not MAJOR: no compliant work becomes non-compliant, and the erasure
stays under XIII.
Modified sections: XV. Untouched Core & Per-Deployment Overlay, the "Core forms" bullet.
Templates requiring updates: none.
```

- **Who may declare.** Only the module that owns the entity, so that an overlay or a package
  cannot exempt a write of another module's record. T128's mechanism is the owner's field-set
  registration, which only the owner may make (`foreign-field-set-registration`).
- **What it exempts.** The server-enforced kinds (`SERVER_ENFORCED_OVERRIDES` in
  `packages/contracts/src/admin-forms.ts`): `validation`, `requiredWhen` and `writePermission`.
  Presentation kinds are not enforced anyway.
- **On the bump.** MINOR, not PATCH. Governance reserves PATCH for wording that changes no meaning,
  and the earlier reports called every change to a MUST's coverage "not PATCH". **Rejected:**
  PATCH 4.6.1, which this draft first proposed.
- **The base may move.** `specs/188-policy-points/` FR-020 drafts its own XV amendment. If it lands
  first, this one chains from that version and keeps its text.
- **What is deliberately left out.** R-27.1 and R-27.9 (d) also found writes that move or restore
  stored values without changing them: the bulk undo, the operator layer's `rekey`, and catalog's
  `renameValueKey`. The owner approved an erasure carve-out only, so the draft covers erasure only.
  If the owner wants those covered too, the optional second sentence is: "A Command that restores a
  state this rule admitted, or moves stored values to a new key without changing them, is a
  reversal and not a write of new values." *The owner approved it on 2026-11-29, with the erasure
  sentence.*
  - **Its intended reading.** "A state this rule admitted" means a state the rule admitted when
    that state was written, not one the rule as it now stands would admit. So an undo restores a
    pre-state even if a rule tightened since would refuse it, and T128 and every later undo writer
    apply it that way. D-300.43's re-validation of restored operator-layout content is a separate
    check: it holds the operator layer's own presentation constraints (`set`'s validation), not a
    narrowed field rule, and it does not change.
- **After sign-off (T128).**
  - `customer_accounts` declares `customer_account.anonymized` an erasure, through a field-set
    registration entry `erasures: [ref]` that the seal accepts beside a server-enforced kind.
  - The derived writer test (D-300.49) gains a fourth class, "erasure".
  - The profile fields widen to `validation` and `writePermission` where every other writer
    projects them.
  - Two contract texts become stale and are amended with it:
    - `contracts/field-rules.md` §2's "the only writes held to nothing are outside the bus";
    - `form-field-declaration.md` §3's `accepts-unenforceable` row, which gains the erasure entry.
- **The organization scrub (T134).** When it moves onto the bus, as #2039 asks, it becomes an
  `organizations` erasure Command declared the same way, and D-300.32's "outside the bus" reading
  is retired.

**Rejected.**
- *Register the erasure as a writer now.* A deployment's rule could then refuse a legal erasure.
- *`systemValues` for the scrubbed fields*, #2039's other option. The scrubbed e-mail is
  `deleted+<id>@anonymized.invalid`, which is not a fixed value, so composition cannot check it.

### R-29.3: A slot-only section (D-300.55)

**Decision.** Confirmed. `CustomerDetail` edits no profile field, because the organization's member
dialog does, so the form's one section, `details`, declares no core key and exists for slots that
are saved with the page's custom fields in one request (FR-016). A section with an empty `keys` is
valid declaration data. `formLayout` drops a section with no item (`field-slots.md` §5 step 4), so
the section renders only while a slot is in it. That matches the page's behaviour, and no
placeholder is needed.

### R-29.4: `extensions` on the flat custom-field body (D-300.56)

**Measured.** `PATCH /api/v1/admin/customers/:id/custom-fields` has always taken the flat
custom-field bag, keyed by definition key. WP-E3 reads `extensions` as the slot envelope only when
its value is a plain object, on the ground that no customer custom-field value is an object
(`page_builder` is refused on this entity). That is correct today. But it leaves a definition keyed
`extensions` ambiguous on this route, and it would turn into a silent misreading the day an
object-valued field type reaches customers.

**Measured after review.** A definition's key cannot change after create:
`UpdateCustomFieldDefinitionRequest` omits `key` (`custom-field-definition-apply.ts`), and the only
rename is the connector-only `applyRenameKey`. Nothing migrates or checks stored definitions at
boot. So an upgrade note that says "rename it" could not be followed. As for scope:
- Organizations nest custom fields under `customFieldValues`, so `extensions` cannot collide there.
- Only two routes take a flat custom-field body: customers'
  (`customers/src/backend/routes.admin.ts`) and orders' (`orders/src/backend/routes.ts`).
- Orders host no declared form.

**Decision.** Migration-free, and scoped to the one host where the clash exists.
- **Create.** `custom_fields`' create path refuses a definition keyed `extensions` for the
  `customer` entity. The refusal sits in `createCustomFieldDefinitionSchema`'s refinement or the
  create service, never in the shared key grammar (`contracts/src/custom-fields.ts`), which the list
  response, the admin-kit filters and catalog's attribute keys reuse. The code is
  `CUSTOM_FIELD_KEY_RESERVED`. The admin pre-send check (`definition-draft.ts`) mirrors it, with an
  `en` and `pl` message. A host that later takes a flat body and a declared form joins the
  entity list in the work package that adopts it.
- **The route.** `PATCH /api/v1/admin/customers/:id/custom-fields` decides from the customer
  definitions `CustomFieldDefinitionReadPort.listForEntity('customer')` returns, from the shared
  definition cache:
  - if one is keyed `extensions` (a stored definition from before this release), the body key
    means that field, as before. A request that also carries slot values cannot be told apart
    from it, so the declared form sends none, and the route answers a slot envelope with
    `422 CUSTOM_FIELD_EXTENSIONS_KEY_TAKEN`;
  - otherwise `extensions` is the slot envelope whatever its value, and a non-object answers `422`
    through `EntityExtensionsInputSchema`;
  - `splitCustomFieldPatch` drops the plain-object test.
- **Upgrade note.** A deployment with a customer custom field keyed `extensions` keeps it working.
  To use slot fields on the customer page, it retires that field (deletes the definition, after
  copying its values into a new field if it needs them). `docs/docs/upgrading-an-instance.md` says
  so in `en` and `pl`, and `custom_fields/docs/custom_fields.md` names the reserved key in both
  languages.
- **The port paths are left open, deliberately.** `applyCreateDefinition` and
  `applyRenameDefinitionKey` (the connector and overlay paths of `custom_fields`) do not refuse the
  key. The only in-tree caller of `applyCreate` creates `product` definitions, and
  `applyRenameKey` has no caller outside the connector. A connector or overlay that does create a
  customer `extensions` key fails loudly rather than silently: every slot save on the customer page
  then answers `422 CUSTOM_FIELD_EXTENSIONS_KEY_TAKEN`. The upgrade note and `custom_fields.md`
  say so. Refusing it on the port paths too is a one-line follow-up if such a caller appears.
- **Orders.** Orders take a flat custom-field body too (`orders/src/backend/routes.ts`) and host no
  declared form yet. When orders adopt one, that work package adds `order` to the reserved-entity
  list (T137).
- **Why the break is allowed.** HTTP shapes are outside `specs/conventions/contract-surface.md`'s
  rows ("Not on the list, deliberately: … HTTP API shapes", line 75). The change refuses one new
  definition key on one entity, and it ships as a 0.x `minor` with a **Breaking change** paragraph,
  which `specs/conventions/release-intent.md` admits. The precedents are the #1223 entry in
  `packages/contracts/CHANGELOG.md`, a **Breaking change** to an HTTP refusal's `details` shown
  under a patch section, and commit `bfab5bd`, which changed the quote-requests admin list's HTTP
  shape the same way. The owner's guidance is to break early while adoption is low.

**Rejected.**
- *Reserve the key on every entity.* No other entity takes a flat body beside a declared form, and
  the shared grammar's other readers would inherit a rule that is not theirs.
- *Refuse stored definitions at boot, or migrate them.* That breaks a working field for a feature
  the deployment may not use.
- *Keep the value-type heuristic.* It is right today and wrong silently later.
- *An envelope body `{ values, extensions }`.* That breaks every caller of the route.

### R-29.5: The member routes (D-300.57)

**Decision.** Confirmed. The profile route is organizations'
`PATCH /api/v1/admin/organizations/:id/members/:customerAccountId`, which writes
`customer_account.update_profile` and now accepts `extensions`, forwarded to the Command, as every
adopting host's body does. It is additive.

*Amended after review.* The first text left the member create `POST` unchanged, which narrowed
FR-013 without amending it. FR-013 now reads "every admin route body that runs a writer of a
declared form's field set". The member `POST` runs `customer_account.create`, a writer of the set,
so it accepts `extensions` too, additively, and forwards them to the Command. No screen sends it
until a `create` form is declared, but an API caller or a port may, and the slot hooks then write
on create as they do on update.

### R-29.6: The shared test helper (D-300.58)

**Decision.** Confirmed. `generated-list-forms.ts` drops a form whose field set the root does not
compose. A root that composes `customers` without `customer_accounts` is reachable only in a test,
because `customers` depends on the set's owner (FR-083), so a real composition always has the set.
The filter is keyed on the set's id, so a form whose set is composed is never dropped, and every
refusal the seal makes about a composed set still fires.

## R-30: Phase 8 rulings (D-300.59 to D-300.63, architect rulings, 2026-11-29)

WP-E4 (`crm`, branch `feat/193-e4`, head `dca8dc0e7`) raised four points. The code cited is
`packages/modules/crm/src/backend/services/opportunity-service.ts` and
`opportunity-auto-create-service.ts` on that branch, and the Opportunity screen of
`specs/158-crm-opportunity-inline-editing/`.

### R-30.1: Slots on an inline-edit host (D-300.59)

**Measured.** The Opportunity screen saves each fact on its own
(`specs/158-crm-opportunity-inline-editing/`: `InlineEdit` per fact, each its own request under
`If-Match`). FR-016 assumed a host with one Save that slot values fold into. WP-E4 adds a **Save
added fields** button. It sends `PATCH { extensions }` alone under `If-Match`, which runs
`crm.opportunity.update` with no core change, so the slot hooks write and the one audit entry names
the slot fields. The button and its status region render only while a slot is present. `InlineEdit`
has no help slot, so an override's help is a line under the fact.

**Decision (first ruling, superseded below).** Accepted as FR-016's variant for a host with no one
Save, and FR-016 is amended.
- The slot values of the form save together through one explicit slot Save, never one request per
  slot field, so that a slot module's hook sees its slice at once and validates across its keys.
- The request carries the host's concurrency token. A `409` reloads the record and keeps the staged
  slot values, as the host does for a fact.
- The help line under a fact is acceptable presentation, if the control names it with
  `aria-describedby`.

**A designer review gates WP-E4's merge.** The screen gains a second kind of save affordance, so
consistency and state are the risk. `endora-commerce-designer` checks the screen against
`.claude/skills/ux-laws/SKILL.md`:
1. **Placement and grouping.** The slot fields and **Save added fields** sit together in one
   bounded region (Common Region, Proximity), and the button reads as that region's action, not
   the page's.
2. **One primary action.** The button is a secondary action of its region and is not styled as the
   page's primary CTA (Von Restorff, §7 item 1).
3. **States.** The button is disabled with a reason while nothing is staged, shows a pending state
   while saving (`aria-busy`), and reports success and failure in its status region
   (`aria-live="polite"`), worded per §6 item 3. A `409` names the conflict and offers reload.
4. **Unsaved changes.** Leaving the page with staged slot values triggers the existing
   unsaved-changes prompt (`use-unsaved-changes-prompt.ts`).
5. **Errors.** A refusal maps onto the slot field by `extensions.<moduleId>.<key>`, and focus moves
   to the first field in error.
6. **Help line.** It is tied to its control with `aria-describedby`, has 4.5:1 contrast, and
   follows the spacing rule (label to input tighter than field to field).
7. **Keyboard and targets.** The tab order runs fact, fact, slot fields, button. The focus ring is
   visible, and touch targets are at least 44 × 44 px.
8. **Copy.** "Save added fields" and its status sentences exist in `en` and `pl`, and the designer
   may rename the label.
9. **The alternative.** The designer may instead rule that each slot field inline-edits like a fact,
   with one request per field. That is consistent with `specs/158-crm-opportunity-inline-editing/`
   but splits a module's slice. If so, the designer's ruling comes back to the architect before
   WP-E4 changes course.

**Rejected.**
- *One request per slot field, by default.* A slot module validates its slice as one object
  (`fieldSlotHook`'s schema), and per-field writes would partially apply a module's change.
  *Withdrawn by the re-ruling below: a one-key slice is valid, and cross-key invariants belong in
  `write`.*
- *Fold slot values into each fact's save.* A fact's save would then send another module's
  unrelated values, which the operator did not edit there.

**Re-ruled after the designer review of #2048 (item 9 triggered).** `endora-commerce-designer`
preferred per-slot inline saving, for three reasons:
- consistency with `specs/158-crm-opportunity-inline-editing/`, where every other fact on the
  screen saves inline (Jakob);
- discoverability: the batch button appeared only after a change, at the sidebar's foot, far from
  the slots;
- the label "Save added fields" was internal wording.

The designer rejected a single page Save as well.

**Decision (replaces the batch Save).** Each slot field inline-edits like a fact.
- **Behaviour.** A slot field shows in display mode, as text, with *Edit*. *Save* sends
  `PATCH { extensions: { <moduleId>: { <key>: value } } }` alone, under `If-Match`, through the
  host's update, reusing `useOpportunityUpdate`'s 409 draft handling. *Cancel* drops the draft and
  sends nothing. The batch button, its status region and the unused `opportunity.extensions.save`,
  `saving` and `saved` keys are removed.
- **The earlier constraint, corrected.** It said a slot module validates its slice as one object,
  so values must not be split per field. That was too strong, and the first re-ruling's ground for
  dropping it was wrong too. `fieldSlotHook` checks only `safeParse({})` (D-300.17), so a schema
  with a cross-key `refine` can accept `{}` and still refuse `{ from }`. Hence a rule, in
  `field-slots.md` §4:
  - a slot schema MUST accept every one-key slice of its keys;
  - a cross-key invariant MUST live in the hook's `write`, checked against the stored row merged
    with the incoming key;
  - it refuses with `422 FIELD_SLOT_INPUT_INVALID`, `details[].path`
    `extensions.<moduleId>.<key>`, built with `fieldSlotInputInvalid(moduleId, [{ key, message }])`,
    which `field-slot-hook.ts` exports so that the shape is the platform's;
  - values that must always change together are one composite slot field.

  The kit already sends only changed slot keys (`admin-kit/src/lib/forms/submission.ts`), so a
  one-key slice could already reach any host, and no existing adopter changes.
- **Concurrency.** A merged-row check in `write` is race-free only if the host serialises the writes
  of one record. `crm.opportunity.update` takes `PESSIMISTIC_WRITE` and always bumps `version`, so
  two slot keys saved at once serialise, and the second answers `409`, keeping its draft.
  `field-slots.md` §4 therefore requires every host that offers the inline mode to lock the row
  before its hooks run and to advance its concurrency token on every write, an `extensions`-only
  write included. `organizations`' `admin_patch` takes no lock and checks `updatedAt`, which an
  `extensions`-only patch never moves, so it is not an inline host as it stands. **UX:** a
  concurrent save of a different key answers `409`, and the operator's draft is kept with the other
  writer's value reloaded, as a fact's is.
- **Fresh values.** The PATCH answered `opportunities.get` without `extensions`, the 409 re-read in
  `use-opportunity-update.ts` omitted `?extensions=`, and `OpportunityDetail.accept` kept the old
  `extensions`. A saved slot value, or another writer's, would then not show. Ruled:
  - the PATCH route honours `?extensions=` as the detail read does (`ExtensionsQuerySchema`);
  - `useOpportunityUpdate` passes the rendered modules on the PATCH and on the 409 re-read;
  - `accept` takes `extensions` from the answer.

  The alternative, a `reload()` after every slot save, costs a second round trip for the same
  result.
- **The admin-kit addition** is specified in `field-slots.md` §3.1, the inline mode:
  - display as text, by `type`, or the contribution's optional `display`;
  - the `InlineEditorProps` to `FormFieldControlProps` mapping;
  - the help behind a `HelpTip` beside the label (a new `help` prop on `InlineEdit`);
  - `DeclaredFormNotices` rendered outside the per-slot components;
  - no client rules;
  - the mapping of several `details[]` entries and of `403 FIELD_WRITE_FORBIDDEN`;
  - no unsaved guard, as with every fact.

  The first re-ruling's "display is the slot component with `readOnly: true`" is withdrawn, because
  it put a control next to a pencil while every fact shows text. The addition is a WP-C follow-up
  carried in WP-E4's merge request, its only consumer, with a `minor` admin-kit changeset (T135).

**The designer's re-check (T136).** I could not read the review of #2048 myself. The five points
below are the inline-edit concerns that review raised, as this ruling reconstructs them. The
coordinator should hold them against the review's own text.
1. **Display as text, Edit always visible.** `InlineEdit` gives the always-visible pencil named
   "Edit <label>". New: the text display by `type` (§3.1).
2. **Save, Cancel and keyboard.** `InlineEdit` gives Enter and Escape, focus into the control and
   back to *Edit*, and `aria-busy` while saving. Nothing is new.
3. **Errors.** `InlineEdit` gives one error sentence with `errorId`. New: several `details[]`
   entries joined in order, a cross-key entry shown on the saved field, and the
   `403 FIELD_WRITE_FORBIDDEN` sentence.
4. **Concurrency.** `useOpportunityUpdate` gives the 409 draft handling. New: the reload of slot
   values with `?extensions=` (above).
5. **Help and naming.** New: the help behind a `HelpTip` beside the label, its tip id referenced by
   *Edit* and the control. Help may be 280 characters against an inline budget of 80 (Selective
   Attention; the #2037 rule). `InlineEdit` gains a `help` prop that renders the `HelpTip`, used by
   the slot fields and by `OpportunityValue`, `AssigneeSection` and `TagsSection` for an override's
   help. As with every fact, there is no unsaved guard.

Two more points from the same review, outside the five:
- **The module notice.** In inline mode, `DeclaredFormNotices` renders outside any per-slot
  component, which returns nothing once its module is gone. A save refused with
  `COMMAND_EXTENSION_UNCLAIMED` shows the notice's sentence on the field it came from.
- **The create form** (`opportunity.create`), which is not an inline concern:
  - the host's own checks and `declared.validate()` run together, their errors are merged, and focus
    goes to the first invalid field;
  - the live region stays mounted, and focus moves to the message when no field claims the
    refusal;
  - tags becomes a `FormField`, or its `HelpTip` is linked to the control and `p.placeholder` is
    honoured.

**Superseded.** The batch-Save checklist above (items 1 to 8) no longer applies.

**Rejected.**
- *Keep the batch Save with the designer's minimum fixes.* It stays inconsistent with every other
  fact on the screen.
- *A single page Save.* The designer rejected it, and it would undo
  `specs/158-crm-opportunity-inline-editing/`'s model.

### R-30.2: Automatic creation for a document (D-300.60)

**Measured.** `createForDocument` runs `crm.opportunity.create` under the subscriber's system scope
with a derived title, "`<document number>` — `<organization name>`" cut to 200 characters. A
deployment's tightened `title` rule binds it, as D-300.31 binds provisioning. A refusal would throw
out of the subscriber, and the document would never get its Opportunity.

**Decision.** Hold it, and do not lose the refusal.
- XV binds every bus write, so the automatic create is held. The derived title is held to
  validation and kept out of `changed`, as D-300.31 does, so `writePermission` never applies to it.
- `createForDocument` catches `FIELD_RULE_VIOLATION`. It records the outcome
  `refused-by-field-rule` at warn level with the document kind, the document id and the
  `details[]`. It notifies the Organization's default Sales Rep (specified below) and returns.
  The subscriber completes, so nothing retries forever. An operator creates the Opportunity by
  hand once the rule or the data allows.
- WP-DOC states that a deployment's `title` rule must admit the derived title: "`<document
  number>` — `<organization name>`", or the number alone when the Organization has no name
  (`opportunity-auto-create-service.ts`).

**Rejected.**
- *A separate rule-check-only action for automatic creation.* It is still a bus write that XV
  binds, so it changes nothing except the action name.
- *Narrow `title` to presentation only.* It gives up the most obvious Opportunity tightening to
  avoid a refusal that only a deployment's own rule can cause.
- *Exempt automatic creation from rules.* That is an exception XV does not give, and #2039's
  erasure carve-out does not cover it.

**The notice, specified after review.** `CrmNotification` requires an `opportunityId`, links to
the Opportunity, and its rule says a notice names only an Opportunity number (`crm-notifier.ts`).
Here there is no Opportunity, so:
- **The new kind.** `opportunity_auto_create_refused`, with `{ documentKind, documentId,
  documentNumber, organizationId }` and no `opportunityId`.
- **The link.** It goes to the document's admin page: the Order for `order`, the Quote Request for
  `quote_request`. It is shown only while that module is present.
- **The rule's widening.** The "only an Opportunity number" rule is widened, for this one kind, to
  "only a document number". It keeps the rule's intent: a number, never a name or free text.
- **The copy.** The keys are `notifications.opportunityAutoCreateRefused.title` and `.body`, in
  `crm`'s `en` and `pl` bundles. The body names `{documentNumber}` and says that a field rule
  refused the automatic Opportunity.
- **No recipient.** `pickDefaultAssignee` may return `null`. Then no notice is sent, and the warn
  log is the record.
- **Notifications off.** When `admin_notifications` is off, the notice answers `not-present` and
  is dropped. The warn log is again the record.
- WP-DOC says both, so that a deployment that tightens `title` knows where to look.

### R-30.3: The additive hook data (D-300.61)

**Decision.** Ratified. `description`, `expectedCloseDate` and `manualValue` are added to
`OpportunityHookData` so that `crm.opportunity.update` and `create` can project them. Hook data is
in process and additive-only (`specs/conventions/contract-surface.md`, the *Hook data* row), so
this follows D-300.26. The outbox type does not change, so nothing new leaves the process.

### R-30.4: Three unregistered writers (D-300.62)

**Decision.** Confirmed. `crm.opportunity.assign` writes `assignedAdminUserId`,
`crm.opportunity.tag_set` writes `tagIds`, and `crm.opportunity.merge_reassign` writes
`organizationId`. Those fields accept presentation kinds only, so `field-rules.md` §2 lets the
writers stay unregistered. WP-E4 adds `crm`'s derived writer test to D-300.49's specification, with
the three ledgered under that reason. Registering any of them as a rule-check-only writer
(D-300.27) is the route when a case asks for a rule on its field.

### R-30.5: The create writer's `changed` (D-300.63)

**Measured.** `opportunity-field-set.ts` projects the create with no `changed`. On a create, the
check then counts every non-empty written key as changed. `valueMode` accepts `writePermission`,
and every create writes a value mode: its default `manual` (`OpportunityService.create`) when the
request names none. So under a deployment's `writePermission` on `valueMode`, every operator create
would answer `403`. (The automatic creation writes `computed`, but runs under the system actor, of
whom no permission is asked, FR-043.)

**Decision.** Ratified, as the WP-E4 agent was told. The create projection returns `changed` = the
non-empty `CREATE_WRITES` minus `valueMode` when it equals its default `manual`, on D-300.31's
pattern: `changed` names what the actor chose. Writing the default is not a choice the permission
guards, and choosing `computed` is. The derived title of an automatic create is likewise left out
(D-300.60). Validation still holds every written key (`touched = isCreate`). Tests:
- a create with the default `valueMode` and without the permission code answers `201`;
- a create setting `valueMode` to `computed` without the code answers `403`.

*Amended 2026-11-30.* This section and D-300.63 first named the default `computed`. The service's
default is `manual`, which #2048 built against (`opportunity-field-set.ts`, `DEFAULT_VALUE_MODE`), so
the text now says `manual`, and `computed` is the chosen value the permission guards.

**Rejected.**
- *A `requestedFields` hook-data member.* It would say exactly what the request named, at the cost
  of a new member on every create path for one field.
- *Remove `writePermission` from `valueMode`'s `accepts`.* It takes away the control a deployment
  is most likely to want on an Opportunity's value.

## R-31: Phase 9 rulings (D-300.64 to D-300.67, architect rulings, 2026-11-29)

WP-E2 (`projects`, T046 and T047) raised two points before writing code. The code cited is on
`master` at `669dc8fa3`: `packages/contracts/src/project-hooks.ts`,
`packages/contracts/src/projects.ts` (`CreateProjectBodySchema`, `UpdateProjectBodySchema`),
`packages/modules/projects/src/backend/services/project-service.ts` (`create`, `updateProject`),
`packages/modules/projects/src/admin/pages/ProjectCreate.tsx` and
`packages/modules/projects/src/admin/pages/project-detail/tabs/OverviewTab.tsx`.

### R-31.1: The project field set is presentation only (D-300.64)

**Measured.**
- `ProjectCreateHookData` is `{ projectId, stageId, templateId, organizationIds,
  changedCustomFields }` and `ProjectUpdateHookData` is `{ projectId, changedFields }`. Neither
  carries a value of `title`, `description`, `value`, `startOn` or `visibility`. Every
  `Project*Outbox` type is an alias of its hook-data type, so the two cannot diverge today without
  a split.
- Other bus writes reach the same fields. `projects.project.merge.finalize` writes `title`,
  `description`, `value`, `startOn` and `visibility`. `projects.project.visibility_set` and
  `.viewers_set` are not hookable. `organizationIds` is also written by `organization_add`,
  `organization_remove`, `organizations_set` and `merge_reassign_organization`.
  `projects.project.merge.structure` writes both `organizationIds` and `viewerIds`: it inserts the
  loser's `project_organizations` and `project_viewers` rows into the survivor
  (`project-merge-structure.command.ts`).
- So under I-5 no field can accept `validation`, `requiredWhen` or `writePermission` without new
  hook data. A `writePermission` read from `changedFields` alone does not suffice either:
  `expectFieldSetWriters` asks the projection for every listed key in `after`, and the create's hook
  data names no core field but `organizationIds` (`project-hooks.ts`), and no value of any.
- The admin detail edits only `description`, `startOn` and `visibility` (`OverviewTab.tsx`, three
  facts) plus the custom fields. `title` and `value` are set on create only.

**Decision.** Option (a), as WP-E2 leaned: a presentation-only field set, and no hook-data change.
- **The set.** `PROJECT_FIELD_SET` in `packages/contracts/src/project-form.ts`, id `project` (the
  `objectType` of its Commands, D-300.53's rule), owner `projects`. Its keys are the admin write
  contract's, field by field:

  | Key | Type | Accepts | Note |
  | --- | --- | --- | --- |
  | `templateId` | `reference` (`project_template`) | `label`, `help`, `placeholder`, `position` | create only |
  | `title` | `string`, bounds from `titleSchema` | `label`, `help`, `placeholder`, `position` | required, so never `hidden` |
  | `organizationIds` | `reference[]` (`organization`) | `label`, `help`, `position` | `[]` is an internal Project, so not required (D-300.40) |
  | `value` | `composite` | `label`, `help`, `position` | amount and currency; a composite admits no tightening |
  | `startOn` | `date` | `label`, `help`, `position` | |
  | `description` | `string`, bound from `descriptionSchema` | `label`, `help`, `position` | the mention editor; no `control`, which would drop mentions |
  | `visibility` | `enum` (`projectVisibilitySchema`) | `label`, `help`, `position` | |
  | `viewerIds` | `reference[]` (`admin_user`) | none | edited inside the visibility control; on no form, as `fulfilmentStrategyWarehouseOrder` |

  `required` follows D-300.40, held by `expectFieldSetMatchesSchemas` against both body schemas.
  `organizationIds` is a key the create body must name, but `[]` is a valid value, so under
  D-300.40 it is not required. If the helper refuses that, WP-E2 corrects the helper to D-300.40,
  with a test-kit changeset and a test for an array key with no minimum. The declaration does not
  flip to `required: true` to satisfy the helper.
  `stages` and `members` are not keys: they are collection editors with Commands of their own
  (`stage_*`, `member_set`), not fields. `customFieldValues` is not a key (D0). `accepts` may widen
  later, additively.
- **The create form.** `PROJECT_FORMS.create`, id `project.create`, mode `create`, in the page's
  current order (SC-006):
  - `details`: `templateId`, `title`, `organizationIds`, `value`, `startOn`, `description` (the
    first card, the Template first per #1564);
  - `visibility`: `visibility` (the visibility card).

  The Stages and Members cards stay host JSX outside the declared sections, and a slot is placed in
  `details` or `visibility` or against one of their keys.
- **The edit form** is declared in T143, with the detail swap (D-300.67): `project.edit`, one
  section `overview` with `description`, `startOn` and `visibility`, the order `OverviewTab`
  renders them. Its contracts entry and its manifest `adminForms` listing land together in the
  merge request that first renders it, on D-300.37's rule, so that `check:admin-forms` never sees
  a declared form nobody renders.
- **The writers.** `projects.project.create` and `projects.project.update` are registered with
  `writes: []`, projecting `{ after: {}, changed: [] }` on update and `{ after: {} }` on create.
  They hold nothing. They are registered because slots ride on them, as
  `organization.set_custom_field_values` is (`organization-field-set.ts`).
- **Overruled in part: `custom_fields_update` is not registered.** WP-E2 proposed registering it
  too. No route forwards `extensions` to it (D-300.66): the PATCH sends them to
  `projects.project.update`, and `projectCommandPort.setCustomFieldValues` carries none. A slot hook
  that listed it in `on` would never receive a slice, and nothing would say so. It writes the
  custom-field bag, which is not a field of the set, so the derived test lists it as no write of
  the set. Organizations registers its custom-field action because its custom-field route does
  forward `extensions`, which is not the case here.
- **The derived writer test** (D-300.49), beside the registration, to R-27.8's specification
  (T141):
  1. registered: `create`, `update`;
  2. ledgered, each "writes a field that accepts no server-enforced kind" (D-300.62):
     `merge.finalize`, `merge.structure`, `visibility_set`, `viewers_set`, `organization_add`,
     `organization_remove`, `organizations_set`, `merge_reassign_organization` (eight);
  3. not a write of the set: `custom_fields_update`, `merge.start` (it records the merge's
     choices and writes no Project field), and the rest the walk finds (the stage, member,
     attachment, link, note, close, reopen, delete, template and stage-alert Commands), each with
     its reason.

  The walk decides the final lists. An entry above that the walk shows to be wrong moves, with its
  reason.
- **Template-literal actions.** R-27.8 does not cover them, and `projects` has some.
  `dictionary-service.ts` builds `` `${actionPrefix}.create` ``, `.update`, `.delete` and
  `` `${actionPrefix}.${archived ? 'archive' : 'restore'}` ``, where `actionPrefix` is destructured
  from `this.definition`, whose type is `'projects.role' | 'projects.loss_reason'`. The two
  definitions are object literals in `role-service.ts` and `loss-reason-service.ts`. The walk
  resolves such an action as the product of every `actionPrefix` found in a definition object
  literal in the owner's sources and every suffix, with both ternary branches. It is held to the
  property's literal-union type: a prefix in the type but in no definition, or the reverse, fails
  the test. Any other template literal still fails as unresolvable. The ten results,
  `projects.role.{create,update,delete,archive,restore}` and
  `projects.loss_reason.{create,update,delete,archive,restore}`, are listed as no write of the
  set: they write dictionary rows, not a Project.

**Rationale.**
- Nothing in #2006, nor any deployment request on record, asks for a server-enforced rule on a
  Project field (IV). R-16 planned projects as adoption only.
- Option (b) is not small. It splits eight outbox aliases from their hook-data types, adds values
  to the create, update and `merge.start` hook data, registers `merge.finalize` as rule-check-only,
  and, for `organizationIds`, registers four more Commands. For `visibility` it registers two
  non-hookable Commands. That is WP-E1's D-300.26 and D-300.28 work again, for no case.
- O-1 (`specs/conventions/audit-state.md`, *Owner rulings*) does not decide this either way. It
  governs audit state, and D-300.26 already read that it does not reach in-process hook data. The
  ground for (a) is IV, not O-1. The doc comment on `project-hooks.ts` stays as it is.
- Widening is additive (`form-field-declaration.md` §5). The `writes: []` registrations mean a
  later widening only fills `writes` and the projection once the hook data carries the values.

**Rejected.**
- *(b) Widen `title` now*, on D-300.26 and D-300.61. That is the full cost above for a rule no one
  has asked for. It is the route when a case does ask: split the hook-data types from the outbox
  types, add the values to `create`, `update` and `merge.start`, make `merge.finalize`
  rule-check-only, and widen `accepts`.
- *A `writePermission`-only field projected from `changedFields`.* The writer helper asks for
  values in `after`, and the create's hook data names no core field but `organizationIds`, so a
  create would escape it.
- *Leave `create` and `update` unregistered and ledger them.* The slots ride on them, and
  registering them is the adoption step R-16 lists (item 3). With empty `writes` it costs nothing
  at runtime.

### R-31.2: An `extensions`-only PATCH runs `projects.project.update` (D-300.65)

**Measured.** `ProjectService.updateProject` runs up to four Commands in this order: `update`,
`custom_fields_update`, `visibility_set` and `viewers_set`. `update` runs when any of `title`,
`description`, `value` or `startOn` is *present* in the body (`fieldsChange`), changed or not, or
when `extensions` is supplied. Inside it, `claim` takes the row lock (`lockProject`) and checks
`version`. Core values are compared in their stored form; `bumped` advances the version only
when a core value or slot value changed, and `changedFields` may be `[]`. An empty
`extensions: {}` has no slot values. A no-op skips the Project's audit state and value-change row
as well as the version bump.

**Decision.** Confirmed. `projects.project.update` runs when `fieldsChange` holds **or**
`body.extensions` is present.
- An `extensions`-only PATCH runs it with `changedFields: []`. It takes the lock, checks and
  advances `version`, and the slot hooks write in its transaction. The audit entry names the slot
  fields through `noteAuditChanges`, and `changedFields` stays among the four core names.
- An empty envelope (`extensions: {}`) also runs it, but carries no slot values. If core values
  are unchanged, the Command skips the Project's audit state, value-change row and version bump.
- The `afterCommit` row of `projects.project.update` is written for such a save, with
  `changedFields: []`, as the type already admits. No outbox shape changes.
- The concurrency token is the body's `version` (`409 PROJECT_CHANGED`), not `If-Match`. D-300.59
  now says "under the host's concurrency token", as FR-016 already words it.
- With slot values, this makes `projects.project.update` an inline host under `field-slots.md` §4:
  it locks before its hooks run and advances `version` for the write.

**Rejected.** *A separate `projects.project.extensions_update` action.* It is a new hookable action
with an outbox type and its own obligations, and slot modules would have to register on it as
well as on `update`. One action that already locks and bumps serves both.

### R-31.3: Where `extensions` go (D-300.66)

**Decision.** Confirmed.
- **On update**, `extensions` go to `projects.project.update` only, whatever else the PATCH
  carries. The bus refuses an unclaimed key per action, so the envelope must reach one Command.
  `update` is also the first of the four, so a slot hook's refusal (`422 FIELD_SLOT_INPUT_INVALID`,
  `403 FIELD_WRITE_FORBIDDEN`) happens before `custom_fields_update`, `visibility_set` or
  `viewers_set` commits anything. The four run as separate bus runs, so a slot on a later one could
  leave a partial save.
- **On create**, `extensions` go to `projects.project.create`, the one Command of `POST /projects`.
  The slot hooks write in its transaction after the Project row exists.
- **D-300.56 does not apply.** Both project bodies nest custom fields under `customFieldValues`, as
  organizations do, so no definition key can collide with `extensions`. No reservation is added
  for `project`.
- **FR-013's routes are `POST /api/v1/admin/projects` and `PATCH /api/v1/admin/projects/:id`.**
  FR-013's "a writer of a declared form's field set" means a registered writer (`ctx.fieldSets`).
  The routes that run only ledgered Commands (`PUT …/organizations`, the merge routes) take no
  `extensions`, as crm's `assign` and `tag_set` routes do not (D-300.62).
- `projectCommandPort.update` and `.setCustomFieldValues` carry no `extensions`, as organizations'
  port carries none (D-300.27). No port change.

**Rejected.** *Send `extensions` to whichever Command runs first.* The action a slot hook must
register on would then depend on the body, so a slot module could not know where to register.

### R-31.4: What WP-E2 lands now, and the detail follow-up (D-300.67)

**Measured.** `slotSave: { mode: 'inline' }` (`field-slots.md` §3.1, T135) exists only on
`feat/193-e4` (#2048, in review). `OverviewTab.tsx` saves each fact through `InlineEdit` and
`useProjectUpdate`, which sends `{ …body, version }` and shows any refusal, `PROJECT_CHANGED`
included, as the field's error. It keeps the draft and does not reload.

**Decision.** Confirmed, with two additions.
- **WP-E2 lands now** (T141, T142, and T046 and T047 as narrowed):
  - the field set, the `project.create` form and the manifest entry for `project.create`;
  - the `create` and `update` registrations and the derived writer test;
  - `extensions` on both body schemas, routed per D-300.66, with the `extensions`-only rule of
    D-300.65;
  - the read wire: `?extensions=` on `GET /api/v1/admin/projects/:id` **and, added here, on
    `PATCH /api/v1/admin/projects/:id`** (`ExtensionsQuerySchema`), with `extensions` added to the
    project detail response additively. Both are backend, so they belong in WP-E2, and the
    follow-up then touches only the admin;
  - the `ProjectCreate.tsx` render swap. Its slots fold into the page's one Create (FR-016's
    default), and the `POST` body carries `extensions`.
- **The detail swap is T143**, after #2048 merges:
  - `project.edit` is declared (D-300.64) and listed in the manifest;
  - the three facts render through the declared form;
  - slot fields use the inline mode, whose `save` sends `{ extensions: { <moduleId>: { <key>:
    value } }, version }` with `?extensions=` for the rendered modules, and the screen takes
    `extensions` from the answer.
- **Added here: the 409 re-read.** §3.1 requires that a `409` keep the draft *and* reload the
  value. `useProjectUpdate` reloads nothing today, so after a `PROJECT_CHANGED` the screen keeps a
  stale `version` and every later save is refused until the page is reloaded. For the slot save,
  T143 re-reads `GET /api/v1/admin/projects/:id?extensions=…` on `PROJECT_CHANGED`, hands the
  result to `onChange` and keeps the draft with the conflict sentence.
- **The core facts share it.** `useProjectUpdate` has the same defect for the three facts: after a
  `409`, every later fact save is refused too. T143 therefore puts the re-read in one path, used by
  the slot save and by `useProjectUpdate`. The existing `OverviewTab` tests stay unedited (SC-006).
  A test that asserts the stale behaviour would be the one exception, and the merge request names
  it if it exists. New tests prove a fact saves after a `409`.
- **The release.** FR-080 (owner ruling D-300.5) requires `project.edit` in the same release, so
  T143 blocks the release, not WP-E2's merge. The instrument is T080, the release gate. It requires
  every FR-080 form to be declared and listed (`check:admin-forms`), `project.edit` included. T143
  is owned as a WP-E2 follow-up, and the dependency graph orders it after E4.

**Rejected.**
- *Hold WP-E2 until #2048 merges.* The backend, the read wire and the create form do not depend on
  the kit's inline mode, and holding them only stacks more on #2048.
- *Render the detail slots with the kit's one-Save mode in the meantime.* That is the batch Save
  that D-300.59 withdrew, and it would be built only to be removed.

## R-32: Phase 10 ruling (D-300.68, architect ruling, 2026-12-01)

WP-F (T070, T071) found that no existing read serves the `/platform/form-extensions` screen of
FR-072 and US7. The code cited is on `master` at `f7dbc6769`.

### R-32.1: The screen's read (D-300.68)

**Measured.**
- `GET /api/v1/admin/effective-forms` drops everything a switched-off module declares.
  `computeEffectiveForms` (`packages/platform/src/kernel/forms/effective-forms.ts`) skips a form
  whose owner or declaring module is absent. `formFields` keeps only present modules' overrides,
  and `formSlots` keeps only present modules' slot rows. US7 scenario 2 needs exactly what is
  dropped. The route is gated by `requireAdmin()` with no code, on `/module-presence`'s terms.
- `GET /api/v1/admin/custom-fields/forms[/:formId]` (`FormRegistry.layoutForms` and `.layoutForm`)
  also lists only present modules' code layers (`codeLayers` in `operator-layout.ts`). It is gated
  by `custom_fields:read`, not `platform.modules.read`, and it is `custom_fields`' route.
  `custom_fields` is non-deactivatable (`operator-form-layout.md` §6), so the screen would not
  vanish with it. The objection is ownership and gate, not presence.
- `GET /api/v1/admin/modules` lists switched-off modules but none of their declarations. FR-023
  forbids the admin a bundled copy of the overrides.
- Slot fields are admin contributions. `AdminContributionsProvider`
  (`packages/admin-kit/src/zones/AdminContributionsProvider.tsx`) holds every bundled layer's,
  unfiltered, and the server has no record of them (`effective-forms.ts` header).
- The sealed model holds everything the screen needs, presence-free. It has every form
  (`SealedForms.forms`), each field set's owner and declarations, and every override with its
  module, origin, resolved key, forms and kinds (`SealedOverride`). The seal refuses an ungranted
  `package` override (`PackageFormOverrideNotGrantedError`), so every `package` row is granted.
- 188's `PolicyPointsPage.tsx`, which FR-072 names as the model, is not on `master`.
  `CommandHooksPage.tsx` is, and 188 specifies its screen as that page's sibling.

**Decision.** The orchestrator's proposal is confirmed, with five amendments. The contract is
`contracts/form-extensions-screen.md`.
- **The read.** `GET /api/v1/admin/form-extensions`, registered by `_lifecycle` beside
  `/command-hooks`, behind `requireAdmin('platform.modules.read')`. It is computed by a pure
  `computeFormExtensions(sealed, isPresent)` beside `computeEffectiveForms`, over the sealed model
  with no presence filter. It is read-only, with no memo and no `ETag`.
- **The response.** Per form: `id`, `fieldSet`, `mode`, `owner` and `declaredBy`, each `{ module,
  moduleEnabled }`. Per field: `key`, declared `section`, `type`, `required` and `accepts`. Per
  field, one override entry per module: `{ module, origin, kinds, moduleEnabled }`. The schemas are
  in `packages/contracts/src/admin-forms.ts`, an additive change.
- **Forms whose owner or declaring module is off are listed**, marked by their modules'
  `moduleEnabled`. Each override keeps its own module's state (§3).
- **Slot fields stay client-side**, from `useAdminFormContributions()`, with their module's state
  from `useModulePresence()`.
- **The operator layer is not on this screen.** A sentence points to *Custom fields → Form layout*.

The five amendments to the proposal:
1. **`mode` and the declared `section` are added**, and with them the core declaration's `type`,
   `required` and `accepts`. "Its fields" (US7) is not useful as bare keys. Core fields carry no
   label key (`FieldDeclaration` has none, since the host renders its own label), so the
   declaration is what identifies a field to a reader. `accepts` shows what the owner invites
   beside what was taken. Each comes from the sealed model at no cost.
2. **Overrides are placed per form, by the rule `overriddenBy` uses.** Server-enforced kinds are
   listed on every form that shows the field, and presentation kinds only on the forms in the
   override's `forms`. They are grouped per module, as `overriddenBy` groups them. A flat
   per-field-set list would show a `hidden` on a form it does not touch.
3. **No `granted` flag**, unlike 188's plan. The seal admits no ungranted `package` override, so
   the flag would always equal `origin === 'package'`.
4. **FR-023 is scoped.** "The admin MUST take every override from it" was written for rendering.
   A second read that lists overrides would otherwise contradict it. FR-023 now says that no form
   renders from any other source, and that this read is a report.
5. **The test plan names a deactivatable owner.** `organizations` is non-deactivatable, so the
   off-owner case runs on `crm`'s opportunity forms. The off-override case runs on
   `form_extension_fixture`, which is on `master` with four `organization` overrides.

**Rationale.**
- *API-first (II).* The shape is a Zod schema in `packages/contracts` before the route, as every
  introspection read has (`CommandHookPlanResponseSchema`, 188's `PolicyPointPlanResponseSchema`).
- *XVII.* An off module "behaves as if never installed" toward business logic, the API that serves
  forms, and the rendered forms. The effective forms keep that. A platform introspection screen
  reporting the module as switched off is the sanctioned exception, the one `/platform/modules`,
  `/api-interceptors` and `/command-hooks` already make, under the restricted code
  `platform.modules.read`.
- *Ownership (I).* The read serves `_lifecycle`'s screen from the platform's own registry. It
  depends on no module and reads no table.
- *XVI.* The palette action `open-form-extensions` is declared by `_lifecycle`, as R-19 already
  planned.
- *IV.* There is no new dependency, no cache and no invalidation channel. The sealed model is
  frozen and presence is read live.
- *XI, XIII.* The read is deployment-wide with no tenant data (R-19). It is read-only, so no
  Command is involved.

**Rejected.**
- *A query parameter on the effective forms (`?includeAbsent=1`).* That route answers every admin
  with no code, so it would publish switched-off modules' declarations to all of them. It would
  also put a second response shape behind one memo and one `ETag`, and make the render source
  carry report fields.
- *Reuse `custom_fields`' form-layout reads, unfiltered.* They answer a different question (what
  the operator may set, and why the rest is locked), under a different code. They would make a
  `_lifecycle` platform screen depend on a domain module's route.
- *Add the declarations to `GET /api/v1/admin/modules`.* That would couple the module list to the
  forms model, and make its consumers parse the declarations of every form.
- *Serve slot fields from the server.* The server has no record of them: they are admin
  contributions (`effective-forms.ts`). Recording them would need a manifest copy of every slot and
  a reconciliation, which R-25 rejected for the same reason.
- *Show the operator layer here.* The operator layer has its own screen, its own code
  (`custom_fields:read`) and its own detail of locks and statuses (`operator-form-layout.md` §6).
  Showing it here would make this read call `formLayoutOverrideSource`, so its answer would depend
  on a table and on a domain module's port.
- *Show effective-form facts here*: a `control` that falls back because its module is off, a
  tightening dropped with its format's module, the effective position. That would make the screen a
  second renderer of the effective form. The Form layout screen shows the layered detail.
- *List overrides on fields that no form shows.* A server-enforced override on such a key is on no
  form, and a "fields on no form" section would serve that case alone. The divergence report
  (`form-override`, FR-070) is the complete inventory, and the screen says so.

## R-33: The slot projection (D-300.71 to D-300.80, issue #2080, 2026-12-01)

Issue #2080 was found while writing the WP-G fixture (#2079, T074). `contracts/field-replacement-pattern.md`
§2 told a deployment to hide an optional core field and have the form send its projection, and
`contracts/field-slots.md` §3 (D-300.12) says the admin kit never submits a hidden field. A slot-only
write was therefore accepted and left the core value stale. The owner ruled option A on 2026-11-30
(D-300.71). This entry gives it its shape. The code cited is on `master` at `7bc85aea5`:
`packages/platform/src/commands/command-bus.ts` (`execute`, `runBeforeCommitHooks`),
`packages/platform/src/commands/command.ts`, `packages/platform/src/commands/hooks/types.ts` and
`registry.ts`, `packages/platform/src/kernel/forms/field-slot-hook.ts`, `field-rule-check.ts`,
`seal.ts`, `registry.ts` and `types.ts`,
`packages/modules/organizations/src/backend/forms/organization-field-set.ts`,
`packages/modules/organizations/src/backend/commands/admin-patch-organization.command.ts`, and
`backend/src/apps/example/modules/form_extension_fixture/` (`backend.ts`, `hooks/profile.ts`,
`manifest.ts`) with its test `backend/test/integration/overlay/form-extension-fixture-replacement.test.ts`.

**Measured.**
- `CommandBus.execute` runs, in order: the admission, `assertExtensionsClaimed`, the
  buyer-self-service guard, `capture`, `run`, `hookData(result)`, the field-rule check, the module
  `beforeCommit` hooks, the audit entry, the event and the outbox rows. Both hook phases
  (`'beforeCommit'`, `'afterCommit'`) run after `run`. No phase can change a Command's input.
- The field-rule check reads only the hook data, through the writer's `project`, and the hook data
  is computed from `run`'s result. A value the owner did not write in `run` is invisible to it.
- The owner computes its audit state inside `run` (`organizationPatchAuditState(baseline, org)`),
  and the bus records `after` as returned. A value changed after `run` would be missing from
  `changedFields`.
- `Command` is a plain object built by a factory (`makeAdminPatchOrganizationCommand`), and its
  input is captured in a closure. The bus has no generic access to it.
- `fieldSlotHook` returns plain `CommandHookEntry` objects. It names no field set, and its `on` is
  hookable refs only.
- In the fixture, `checkDispatchProjection` refuses with `422 FORM_EXTENSION_FIXTURE_PROJECTION_MISMATCH`
  and no `details`. It refuses when `changedFields` includes `fulfilmentStrategy` and the policy in
  force (incoming, else stored) projects to a different value. T074's test asserts only the code.
- `fulfilmentStrategy` is written by `organization.admin_patch`, `organization.merge.start` and
  `organization.merge.finalize` (`MERGE_FIELD_SET_WRITES`), but not by `organization.create`
  (`CREATE_WRITES`). The fixture's slot hook is on `create` and `admin_patch`.
- No `readPermission` exists on `master`. Issue #2078 (`feat/2078-admin-reads-read-permission`,
  D-300.69) adds one on a slot module's admin reads.

### R-33.1: Where the projection is declared, and how the key is typed (D-300.72)

**Decision.** On `fieldSlotHook`, as `projects: { fieldSet, mismatchCode, entries }`. `fieldSet` is
the published declaration object (`ORGANIZATION_FIELD_SET`), so `key: FieldKeyOf<F>` is checked by
the compiler, and `project`'s result by a new `FieldValueOf<F, K>` in `admin-forms.ts`. The seal
holds what the types cannot: a live key (`projection-unknown-field`), a `from` in the schema's
shape (`projection-unknown-slot-key`), at least one writer of `on` writing the key
(`projection-never-written`), no scoped writer (`projection-scoped-writer`), the owner's opt-in
(`projection-writer-not-derivable`), and a declared code (`projection-code-undeclared`).
`project(null)` is asked for a cleared slot. `undefined` means "no projection", which lets the
fixture keep today's rule that a policy of `null` constrains nothing.

`fieldSlotHook` stamps the declaration on each entry it returns, as an optional `slotProjection`
member of the `beforeCommit` entry type. `CommandHookRegistry.seal` collects the declarations, one
per hook id, with the module id, and the form registry's seal reads them. The form registry seals
after the hook registry, so the order is already right.

**Rejected.**
- *A manifest declaration (`formOverrides` kind `projection`).* The projection is a function, and a
  manifest is data. It also splits one fact over two files, the hook's schema and the manifest.
- *A new `accepts` kind, so the owner invites projection per field.* A derived value is held to
  everything a sent value is, so a projection writes nothing an API caller could not write. The
  owner's consent that matters is the writer's (`derivedInput`, R-33.2), because that is where the
  owner's code changes.
- *A `target: '<fieldSet>.<key>'` string, as an override's.* The compiler would not check it, and
  the static divergence walk (#2081) does not need it: the `hidden` override is the recorded
  divergence, and the hook is already a `command-hook` entry.
- *A separate `ctx.fieldSlotProjections(…)`.* Two registrations would have to agree on the module,
  the slice schema and `on`.

### R-33.2: How the input changes before the field-rule check (D-300.73)

**Decision.** A platform **projection step** in `CommandBus.execute`, after the extension claim and
the buyer-self-service guard and before `capture`. It is not a hook phase. It parses each present
projecting module's slice, computes the derived values, compares any the caller also sent
(`fieldInput.sent()`), and hands the rest, once, to `fieldInput.derive(values)`. The owner's Command
merges them into its input, and its `run`, audit state, hook data, field-rule check and event all
see them as caller input. The owner opts in per writer with `derivedInput: true`, and the seal
refuses a projection onto a writer that has not.

After `run`, the **agreement check** runs first in `beforeCommit`, before the field-rule check. On
an update whose projection says the key changed and whose slice did not carry `from`, it reads
`current(ctx)` and compares. It runs after `run` because the stored slot value is best read after
the owner took its row lock, where the host has one (`field-slots.md` §4, *Concurrency*), and
because comparing the written value from the hook data needs no `sent()`.

The registry attaches the projections as it attaches the field-rule check:
`CommandHookRegistry.useFieldProjections(source)`, and the `FormRegistry` is the source
(`projectionStep(action)`, `agreementCheck(action)`). An action with no projection costs one map
lookup.

A `derive` that refuses a value (the owner parses with its route's schema) is a slot-module defect,
because `project` produced a value outside core's contract: `500 FIELD_PROJECTION_INVALID`, naming
the module, the hook and the key, never the value. A present projection reaching a Command without
`fieldInput` is `500 COMMAND_FIELD_INPUT_MISSING`, as `hookData` is `COMMAND_HOOK_DATA_MISSING`. The
seal and the owner's writer test (`expectFieldSetWriters`) hold both earlier.

**Rejected.**
- *A new general hook phase before `run` (`beforeRun`), where any hook may rewrite the input.* It
  changes 176's contract for every hookable action, it needs ordering between rewriting modules,
  and every owner would need a mutable input for every field. The projection is a narrow,
  declarative mapping that the platform applies and the seal can check for conflicts.
- *The slot's `beforeCommit` hook writes the core field through the owner's command port as a child
  Command.* The child records its own audit entry, so "one entry naming both" fails. A child
  `organization.admin_patch` under `organization.admin_patch` is also a hook cycle, which the bus
  refuses.
- *Set the column after `run`, through an owner `apply(em, record, values)`, then recompute the
  hook data.* The owner's audit state was already computed in `run`, so `changedFields` would miss
  the core key unless the audit were recomputed too. That is a second owner seam, and a worse one.
- *Do it in the host route, before it builds the Command.* That is not "in the same Command": the
  ports, imports and every other caller that forwards `extensions` would each have to remember.
- *Option B (refuse a slot-only write until the core field agrees)* and *option C (document the
  staleness)*: not chosen by the owner (D-300.71).

### R-33.3: The refusal, its path and precedence (D-300.74)

**Decision.** A disagreeing core value is refused with `422 <mismatchCode>`, the slot module's own
declared and translated code. The owner asked for "the same code and path as the fixture's
`checkDispatchProjection`". The code is the fixture's. The fixture has no path, so the platform adds
one `details` entry, at the core key, the value that disagrees. That is additive, and T074's
assertion holds. A rule violation on a derived key is reported at the slot's path with
`projectedOnto`, because the operator cannot see the hidden core field and the kit maps `details` by
path. Precedence: an invalid slice first (nothing can be derived from it), then the mismatch (the
input itself is contradictory), then the field-rule check (`403` before `422`, as today).

**Rejected.**
- *A platform code (`FIELD_PROJECTION_MISMATCH`).* It is not the code the owner named. A module
  code also lets the sentence name the slot ("change the dispatch policy instead").
- *The rule violation at the core key's path.* The kit would have no visible field to show it on.

### R-33.4: Which writers (D-300.75)

**Decision.** The writers of the hook's `on`, and only those, because only they receive the slot
value. On an action whose writer does not write the core key, a slot value with a defined
projection is refused at the slot's path. Otherwise the side row would hold a policy whose
projection was never written, which is the staleness D-300.71 forbids. `ruleCheckOnly` writers
carry no `extensions`. What happens on writers of the core key outside `on` went beyond the ruling,
so it was the owner's question OQ-2080-1, answered as D-300.80 (R-33.9).

**Rejected.**
- *Let the projection declare its own `on`, a subset of the hook's.* On the rest, the slot value
  would be stored without its projection, which is the same staleness.
- *Split the fixture's hook in two, one per action.* One module has one extension key per action.
  Two hooks of one module on `admin_patch` would each receive the whole slice, and a strict schema
  in each would refuse the other's key.

### R-33.5: Two projections onto one key (D-300.76)

**Decision.** Refused at composition, whatever the modules, their `on` and their presence. The seal
is presence-blind, as it is for `override-conflict`. One core field cannot be the projection of two
values, and which wins would depend on the order of the modules.

### R-33.6: Audit (D-300.77)

**Decision.** No new audit field. The derived value enters the input before `run`, so the owner's
audit state names it exactly as a sent value. A derived value equal to the stored one changes
nothing and is not named.

**Rejected.**
- *A `projectedFields` list under `stateAfter.extensions.<moduleId>`.* Nothing reads it, and the
  ruling asks only that `changedFields` names the core key (YAGNI).

### R-33.7: Off, permissions and reads (D-300.78)

**Decision.**
- **Off.** Presence is asked per Command, as for the hooks. The extension claim already refuses
  the slice of a module that is off. The core field is written as in bare core, and switching on
  rewrites nothing, because XVII makes off non-destructive both ways, and the owner's ruling says
  that the core field is then written as before.
- **`writePermission`.** The slot hook asks the slot key's code, and the field-rule check asks the
  core field's, of the same actor, on the derived value: "against the actor", as ruled. The guide
  advises one code, or codes held by the same roles.
- **`readPermission` (#2078, open).** The agreement check reads with `current` on the transaction,
  whatever the actor's read permission. It is a consistency check, as a uniqueness check is, and
  its refusal carries no value. Its only signal is the disagreement with a projection that, while
  the module is present, the actor already reads as the core value.

**Rejected.**
- *Reconcile the core field from every stored slot value when the module is switched back on.*
  That is a bulk write on activation, which XVII does not allow (off is non-destructive and
  reversible), and the ruling does not ask for it.

### R-33.8: What the writer test holds of `fieldInput` (D-300.79)

**Decision.** `expectFieldSetWriters` stays synchronous and checks only what needs no `run`: a
`derivedInput` writer's Command has `fieldInput`, `sent()` answers the case's `derived.sent`, and
`derive(derived.refuses)` throws. `derive` is called last, because it changes the Command. The
case's `derived` is required for such a writer, and writers without the flag are unchanged. That a
derived value reaches the projection's `after` and `changed` needs `run` and an `em`, so the
owner's Command test proves it (T156): it runs the Command through the bus and projects its hook
data with the registered writer.

**Rejected.**
- *(a) Make `expectFieldSetWriters` asynchronous.* Its five callers and a test-kit minor changeset
  would pay for a check that one writer needs.
- *(b) Add a separate asynchronous helper.* It would have one caller (Principle IV), and it needs an
  `em` fixture that the kit does not own.

### R-33.9: The writers of a projected key outside `on` (D-300.80, owner ruling)

**Decision.** The owner chose option (b) of OQ-2080-1. The projection declares
`unprojected: [{ action, reason }]`, and the form registry seal refuses a projection while any
registered writer of a projected key outside the hook's `on`, hookable or rule-check-only, is
missing from it (`projection-unlisted-writer`). It also refuses an `unprojected` entry that is no
writer of a projected key, is in `on`, or is listed twice (`projection-unprojected-unknown`).
`fieldSlotHook` refuses an empty `reason` when the module registers, as it refuses a schema that
refuses `{}`, because the seal's two codes are about which writers are listed, not about the text.
Nothing is refused at run time. The divergence walk reads `unprojected` from the `fieldSlotHook`
call as literals and carries it, sorted by action, on the hook's `command-hook` entries, and the
report shows each writer with its reason. In the example overlay, `organization.merge.start` and
`organization.merge.finalize` are listed.

**Rejected.**
- *(a) Leave the writers outside `on` alone, and let the guide name them.* A merge would make the
  core field disagree with the slot value while the module is on, and nothing in the composition
  or the divergence report would say so. D-300.71's "never stale" would hold only on the writers a
  deployment happened to hook.
- *(c) Run the agreement check on every writer of the core key, the rule-check-only ones
  included.* It needs `current` on any Command, and it refuses writes core needs: a merge that
  gives the survivor the loser's value against the survivor's slot value would fail.

## R-34: Phase 11 rulings (D-300.81, D-300.82; architect rulings, 2026-12-01)

WP-P6 (the product editor's *Media* section, branch `feat/193-p6-media`) raised two points before
it changed any code. Neither changes an owner answer. R-33 is taken by the open #2121.

### R-34.1: What a Media renderer wraps (D-300.81)

**Measured.** FR-121 asked each renderer to wrap "the existing `EditorField`". `gallery` and
`attachments` have none. Each is a whole `h2` section (`GallerySection`, `AttachmentsSection`):
per-item scoped fields (alt text, visibility, name, description), the gallery's three role fields,
and add, remove and reorder actions that apply at once at Global. Their
`product.editor.field.after` mounts are not an `EditorField` `note` either: each is a sibling
`<AdminZone>` before its section in `ProductEditor.tsx`, and P-2 counts two mounts in that file.
D-300.38 gives both keys `label`, `help`, `position` and `hidden`, with no `readOnly`.

**Decision.** The renderer wraps the section component, which is the key's existing field
component. The label override is the heading text, with the "Applies immediately" or "Global only"
badge kept, and the help override is the section's one-line description. The renderer lives in
`ProductEditor.tsx` and returns the mount, then the section, so P-2's count holds, the mount keeps
its place before its section, and a hidden key takes its mount along as D-300.70 has it. With both
keys hidden the Media tab has nothing to show, so it is not offered and `?tab=media` opens Details.

**Rejected.**
- *B: apply `label` and `help` to every per-item `EditorField`.* One override cannot name N rows:
  "Product photos" on each image's alt text would replace "Alt text of Image 1", which names the
  row, and the gallery's roles would carry it too.
- *C: narrow `gallery` and `attachments` to `hidden` alone.* It would change D-300.38's ratified
  declarations and need a contracts changeset, for no case that asks it. A relabelled section is
  a plain need, and the heading is the one place that names the key.

### R-34.2: Positions across tabs (D-300.82)

**Measured.** Every section adopted before WP-P6 is on the Details tab. `media` is on Media, and
`attributes` on Attributes. The form model, the operator layer and the kit's layout know nothing of
tabs. On `master`, the Media tab rendered no `DeclaredFormSection`, so a field moved there
(`name` with `section: 'media'`, or `after: 'gallery'`) was laid out where nothing rendered it, and
vanished from the editor. With Media adopted, the same move would put `name` on Media, outside a
field grid and away from the tab the editor's error navigation (`tabOfField`) sends the operator
to. A whole `h2` section moved into a Details section would nest inside another section's grid.

**Decision.** The editor's sections belong to tabs, and the map is `catalog`'s
(`src/admin/lib/product-form-tabs.ts`). An effective `position` is honoured only inside the tab of
the field's declared section. A field laid out on another tab is put back in its declared section,
before the first field declared after it there. A slot laid out on Media or Attributes renders after
the last Details field. Each tab shows one notice, which names every field or slot it kept and the
section the layout placed it in. The notice is already there when the tab loads, so it is a static
banner with no live role. The editor applies the map to the declared form's layout before
rendering it, so the kit and the contracts are unchanged.

A slot anchored on a field that was moved across tabs is laid out next to that field. When that
puts it on Media or Attributes, D-300.82's slot case applies: it goes after the last Details field,
with the notice, and does not follow the field back to its declared section. An admin-kit layout
hook in `useDeclaredForm` that would let a host rewrite the effective form before layout, so that
such a slot followed its field, is the route only if a second host or a real case asks for it. It is
not owed work.

**Rejected.**
- *B: allow moves across tabs.* Media would need a field-grid frame, slot status lines and a
  heading for fields that are not sections. The editor's tab navigation (`tabOfField`, the save
  summary's "Show", the scope map's links) would have to follow the effective layout instead of
  the declaration. A whole section moved into a field grid would also break the heading outline.
  All of that for a case nobody has asked for.
- *C: drop `position` from both keys and close `media` to incoming fields.* It would change
  D-300.38's declarations, and `accepts` constrains only the field being moved, so a Details field
  could still be moved onto Media. Closing the section would need a new composition rule.
- *Flag the move on the operator screen.* That needs a section `group` in
  `@endora-commerce/contracts`, so that the server can report it as `position-fallback`. It is
  additive, and it is the route when a case asks. Until then the editor's notice is what an
  operator sees.

## R-35: Phase 12 rulings (D-300.83 to D-300.92; architect rulings, 2026-12-02)

WP-P7 (the product editor's *Attributes* tab, FR-123) stopped before it changed any code, on
`master` at `ad386f6b8`. None of these rulings changes an owner answer. R-33 is taken by the open
#2121, and `master` has R-34.

**Measured on `master`.** No member override can reach the editor today:

- `computeEffectiveForms` (`packages/platform/src/kernel/forms/effective-forms.ts`, `formFields`)
  emits only the keys in `form.sections`. It emits `attributeValues.*` and never
  `attributeValues.color`, and it looks operator rows up by declared keys only.
  `contracts/field-overrides.md` §2 has no member entries.
- The admin kit drops a key the form does not declare
  (`packages/admin-kit/src/lib/forms/layout.ts`, `declaredFormSections`).
- The operator detail lists member rows (`operator-layout.ts`, `operatorLayoutDetail`).
- `seal.ts` builds `showing` from forms whose keys include the **member** key. That never happens,
  so a member override with no `forms` applies to no form.
- A code position anchored on a member is refused as `unknown-field`. An operator position anchored
  on a member is refused by `set`, and a stored one is dropped by `honouredPosition` as
  `position-fallback`.
- `applyFieldMoves` is the one layout implementation (D-300.14), and members sit in no section.
- The field-rule check (`field-rule-check.ts`) reads each rule's value at the key the rule names.
  The writers project members as `attributeValues.<code>` (`product-field-set.ts`, `recordValues`)
  and nothing at `attributeValues.*`.
- Attribute definitions are `@GlobalEntity` rows (`product_attributes` over
  `custom_field_definitions`). `GET /api/v1/admin/catalog/attributes/:idOrKey` answers `404` for an
  unknown key (`CatalogAdminService.getAttributeByIdOrKey`).
- The product read's `data.attributes` lists the attributes of the product's set, in set order. It
  is what `ProductAttributesTab.tsx` renders.

### R-35.1: Where a member is served (D-300.83)

**Decision.** In a new additive list, `forms[].members`, shaped like `forms[].slots`: what
survives the checks the server can make, applied by the consumer that knows the data. A member
entry has no `section` and no `order`.

**Rejected.**
- *A: member entries in `forms[].fields`.* `section` and `order` would have to be invented for keys
  that sit in no section: the family's section, plus an order that ties with the family's own entry
  or breaks the total order the kit sorts by. `readOnly`, `hidden` and `control` are required on
  `EffectiveField`, so every member entry would carry constants that look like answers. Every
  reader of `fields` would need to learn to skip members. The kit's `declaredFormSections` already
  drops undeclared keys, so an old kit would silently ignore them, but the organization, customer
  and opportunity forms' tests would see new entries for no reason.
- *C: member entries nested in the family's `fields` entry.* It keeps the members beside their
  family, but `EffectiveFieldSchema` is the shape of one key, and a nested list on it would be
  absent on every other field of every form. A form-level list, like `slots`, is the existing
  precedent.

The `form-extensions` report gets the same treatment, a `members` list on the family's field entry,
because D-300.68 promises that every module overriding a field is listed. Today, a member override
is in the divergence report and missing from the screen.

### R-35.2: Which forms a member override applies to (D-300.84)

**Decision.** Every form that shows its family, when `forms` is absent.

**Rejected.**
- *Require `forms` on a member override.* It would add a rule that a declared key does not have,
  and a deployment that names a member on one form would have to name every form again when a
  create form adopts the family.
- *Leave it as it is.* A member override with no `forms` is accepted by the seal and applied
  nowhere, and nothing reports it. That is a silent no-op.

### R-35.3: What a member position means (D-300.85)

**Measured.** On `product.edit`, `attributes` is the only section on the Attributes tab and holds
only the family. Under D-300.82, a member moved to any other section, or next to a declared key, is
moved to another tab, so the editor would ignore it. The only member move that can do anything on
the one form that shows a family is a move among siblings. FR-123 names a member as a possible
"anchor", and D-300.38 gives the family `position`.

**Decision.** A member position is `before` or `after` a sibling. The server picks the layer in
force, operator over code, as it does for a declared key, and it knows the mover's module, so the
moves sort as `applyFieldMoves` sorts them. The consumer applies them with `applyFieldMoves` over
one section of live members. That is the same function, so ties, chains of `after` and ignored
moves behave exactly as they do for declared keys. The admin kit wraps it as
`declaredFamilyMembers`, so the next host with a family does not re-derive it.

A served member position has no fallback to the code layer when the operator's anchor is gone.
The server cannot see that the anchor is gone, and the consumer is given one position per member.
The member keeps its base place, and the notice says why (D-300.87). That is FR-123's "ignore, with
a notice".

**Rejected.**
- *B: `section` only.* On `product.edit`, every section move of a member crosses tabs, so
  `position` would be accepted and never honoured. Dropping `position` from the family instead
  would change D-300.38's declaration for no case.
- *C: let a member anchor on a declared key, or a declared key on a member.* A member would become
  a layout item outside its family's renderer. That breaks "members sit in no section", and D-300.82
  would undo every such move on `product.edit` anyway.
- *D: a new ordering function beside `applyFieldMoves`.* That would be a second implementation of
  §5 step 1, which D-300.14 rules out.
- *E: order members on the server.* The server does not know which members exist (FR-123), so it
  cannot give a total order.

### R-35.4: "No longer exists" against what (D-300.86)

**Decision.** Against every live attribute definition. A member outside the product's set but
defined elsewhere is dormant on that product, with no notice.

- **The editor** asks `GET …/attributes/:idOrKey` per unresolved key, once per session. That
  happens only when a served member is not on this product, which is rare. It costs nothing when
  there is no member override (SC-007 is about the effective forms, which do not change). A failed
  read gives no notice, because a notice that claims something is gone has to be true.
- **The operator screen** has no product, so the server judges existence there. The field set's
  owner registers a source of live members. The platform does not learn what an attribute is, and
  `custom_fields` does not read `catalog`'s tables, which keeps I (module boundaries). The detail is
  read per request and is not memoised, so a per-request query on one global table needs no cache
  and no invalidation. The existing statuses `orphaned` ("names a removed key") and
  `position-fallback` already mean what is needed, so `FormLayoutDetailSchema` is unchanged.

**Rejected.**
- *Against the product's set.* Every product outside the set of a labelled attribute would carry a
  notice that is not true, since the attribute exists.
- *An `exists` flag in the effective forms.* Their memo is keyed on presence and the operator
  generation. Attribute definitions change at any time, so the memo would need a third key and a
  `catalog` pub/sub channel. That is a cache-invalidation path for a presentation notice.
- *The editor lists all attribute definitions (`GET …/attributes`).* The list carries every option
  of every attribute, which is heavier than a handful of single reads, and the handful is usually
  zero.
- *The operator screen calls `catalog`'s API.* `custom_fields`' screen would need to know a
  `catalog` route for one field set. The owner-registered source works for any field set with a
  family.

### R-35.5: The notice (D-300.87)

**Decision.** The existing per-tab notice, with its own lead sentence for member lines. The
Attributes tab mounts it as the Media tab does.

**Rejected.**
- *A separate banner.* Two stacked warnings on one tab say the same kind of thing: "the form layout
  asks for something the editor did not do". One banner, one `data-testid` and one place to look
  fits Hick's law and the per-tab rule D-300.82 set.
- *Reuse the `withinTab` lead sentence.* It says moves stay within a tab, which is not why a missing
  member is ignored.

### R-35.6: One merge request or two (D-300.88)

**Decision.** Two. WP-P7a (presentation) first, then WP-P7b (server rules).

- WP-P7a unblocks T065 and T066 and carries the FR-125 and P-2 gate. It touches contracts, the
  platform's forms, the admin kit, `custom_fields`' layout service and `catalog`'s admin.
- WP-P7b touches `catalog`'s backend writers and projections, `ProductUpdateHookData`, the parity
  test and the seal's family refusal. It must register every writer of the family before widening
  `accepts` (D-300.35). Its risk is the writer parity: `product.update` and the bulk item start
  listing the family once `changedAttributeKeys` lets them project a member's change
  (`product-field-set.ts` says why they do not list it today). That is unrelated to layout.
- P7a first, because P7b's `members[].validation` is one optional field on the entry P7a
  introduces. In the reverse order, P7b would have to introduce `members` or ship a member rule the
  admin cannot see.
- Both add a `minor` contracts changeset to `admin-forms.ts`, so they are serialised, not
  parallel. #2121 also edits `seal.ts`, `registry.ts`, `types.ts` and `admin-forms.ts`. Whichever
  merges second rebases.

**Rejected.** *One merge request.* It would be about twice the size of any WP-P section, mixing a
UI adoption gated by snapshots with a backend writer widening gated by parity. A failure in either
would hold the other.

### R-35.7: The family's own key (D-300.89)

**Decision.** `label` and `help` on `attributeValues.*` are the attribute grid's heading and
description, as D-300.81 gives a whole-section composite. `validation` on the family's own key is
refused once the family accepts it.

**Rejected.**
- *Cascade the family's label and help to every member.* Every attribute would be shown with one
  name.
- *Apply a family-wide `validation` to every member.* The members' types are data (boolean, number,
  multiselect, date and text), and the declared `string` type would make a bound or `pattern` on a
  boolean member meaningless. It would also need the field-rule check to expand a family rule over
  the projected members, a second code path for one key.
- *A new composition code.* `override-not-accepted` with a family-specific message and remedy says
  the same, and adds nothing to `FORM_COMPOSITION_CODES`.

### R-35.8: No `required` on a member (D-300.92)

**Decision.** The seal refuses `validation.required` on a family member (`attributeValues.<code>`)
with `override-not-accepted`; a member's presence is its owner's, for an attribute the Required
setting on the attribute set. Length, pattern and format bounds stay accepted: they bind only a
value the record holds, so a product whose set lacks the attribute is never refused by one.

**Rejected.**
- *(a) A per-member applicability predicate, or an out-of-set mark on the projection,* so that
  `required` binds only the records whose set holds the attribute. It duplicates the attribute's
  Required flag, needs the set's attribute codes in the hook data of every writer, and adds a
  platform projection field that one owner would use.

## R-36: Field-set rules for a surface that is not a declared form (D-300.90, architect ruling, 2026-12-02)

Issue #2115, a follow-up to #2105 item 2. Neither alternative changes an owner answer. R-35 is
taken by the open #2126 (D-300.83 to D-300.89), and D-300.91 by #2099's slot permissions.

**Measured.** The organization member dialog (`OrganizationMembersSection.tsx`) edits
`customer_account` `email`, `firstName` and `lastName`, and it is not a declared form. The only
form over that set, `customer_account.edit`, is `customers`' and has a slot-only `details` section
(D-300.55), so `computeEffectiveForms` served no entry for those keys and the dialog had no source
for the rules a deployment sets on them. A guarded field stayed editable and a narrowed rule was
met only on save. The server refused every such write, so this was a gap in the UX and not in
access control (constitution XV). The member create's writer names no `changed`, so the check
counts every key it writes with a value as changed (field-rules.md §5 step 5): a `writePermission`
on any profile key refuses a create by an operator who lacks it.

**Decision.** Option (b) of the issue, narrowed. The effective forms serve, beside `forms`, the
server-enforced kinds per field set while its owner is present, computed by the same
`effectiveValidation` as a form's field and therefore equal to it. A surface that holds a set's
core keys without being a declared form reads them through `useEffectiveFieldRules`. It works out
read-only from its own permissions and runs `clientFieldViolations` over its own keys, and it
evaluates a `requiredWhen` only when every leaf is one of those keys. Presentation kinds stay
form-level: they are layout decisions about a form, and a surface that is not a form has no layout
for them to describe. The operator layer sets no server kind (D-300.6), so it adds nothing. Slot
keys have no rule here; their write permission is per form (D-300.91).

**Rejected.**
- *(a) A declared member form, e.g. `customer_account.member`.* FR-083 requires the module that
  renders a form to depend on its field set's owner, and `customer_accounts` depends on
  `organizations`, the tenancy root, so `organizations` cannot take that dependency. Declaring the
  form from `customer_accounts` for a screen `organizations` renders would need an FR-083
  amendment, and a second ruling on whether a declaring module may be a non-renderer. Both
  are new rules for the same UX result.
- *Leave the documented gap.* The server keeps enforcing, and the operator learns of a rule only
  on save, as an error naming a field the dialog let them edit. The gap was documented on the
  organizations module page under #2105. Closing it costs one optional response key, computed with
  code that already exists.

## R-37: A field-rule refusal of an import row (D-300.93; architect ruling, 2026-12-02)

**Rejected.** *Listing it in `fieldErrors`*, which says the row's other cells applied, while a rule
refusal writes nothing for the row; *a follow-up issue*, which would leave SC-002 and US scenario 4
unmet on the import path.

## R-38: Each `requiredWhen` contribution served and held on its own (D-300.94, architect ruling, 2026-12-02)

Issue #2129, raised in the review of #2127. It changes no owner answer. D-300.93 and R-37 are taken
by #2154.

**Measured.** The server's field-rule check holds each module's `requiredWhen` on its own changed
fields (`field-rule-check.ts`, D-300.11, FR-045): a contribution is held when the write touched the
field or changed a field that contribution reads, and the field is required when any held one is
true. The effective forms served one contribution as declared and several as one
`{ any: [c1, c2] }`, and the admin kit held that whole condition as soon as any of its leaves
changed. With two modules on `lastName`, c1 reading `firstName` and c2 reading `email`, an edit that
changes only `firstName` while c1 is false and c2 is true was accepted by the server and blocked by
the client, on a record whose `lastName` was stored empty. From the served shape the kit could not
do better: a combined `{ any }` is indistinguishable from one module's own top-level `any`, which
the server holds as one condition.

The combination also broke the condition caps: wrapping two contributions adds a level and sums
their leaves, so two depth-4 contributions, or two of 9 and 8 leaves, make a combined condition
`FieldConditionSchema` refuses. On master that did not reach the endpoint: composition refused such
a pair at boot as `override-conflict` (`seal.ts`), so a deployment whose two modules were each
within the caps did not start. With the contributions served apart, that refusal is lifted.

**Decision.** Option (a) of the issue, exact. `EffectiveFieldSchema` gains
`requiredWhenConditions`, every present module's `requiredWhen`, one per contribution, in module
order, each as declared and without de-duplication, and `EffectiveFieldRuleSchema` picks it, so
`fieldSets[].fields` carries it too. The combined `requiredWhen` stays one release, deprecated since
0.114.0, served as before and left out only when the combination breaks the caps. The kit reads the
list, falling back to the combined key as one condition, as it does for `patterns`; it holds each
condition whose own leaves changed, or all of them when the field was touched, and requires the
field when any held one is true. `isEffectivelyRequired` is true when any condition is. A D-300.90
surface applies "every leaf is a held key" to each condition on its own. The shared vectors
(`REQUIRED_WHEN_CONTRIBUTION_VECTORS`) pin the two-module case, a single module's top-level `any`,
and two contributions that only fit the caps apart, for the server's check, the effective forms and
the kit.

**Rejected.**
- *(b) Split a top-level `any` in the kit and hold each element on its own.* Exact for several
  modules, but knowingly more lenient than the server when one module writes a top-level `any`,
  whose refusal then shows only on save. It also leaves the size-bound failure in place: the
  combined condition still has to fit the caps to be served at all.
- *Tell the contributions apart by `overriddenBy`.* One module may declare `requiredWhen` on a key
  in two overrides, so the number of modules naming the kind is not the number of contributions,
  and the served condition still cannot be split back into them.
- *Make the server hold the combined condition as one.* Stricter than today, and it would change
  D-300.11: a write changing a field that only one module's condition reads would hold every
  module's condition, refusing edits of records stored before a rule existed.

## R-39: The import dry run holds field rules (D-300.95; architect ruling, 2026-12-03, issue #2156)

**Question.** The products import's *Check file* step (`importProducts` with `dryRun`) plans each
row with `planScopedImport` and never runs `product.scoped_values.import`. Field rules (FR-113) are
enforced only on the Command Bus, in `beforeCommit`, so the dry run passes a row that the real
import then refuses with `FIELD_RULE_VIOLATION`. D-300.93 recorded this as a known limit.

**Decision.** Option (1): the dry run runs the platform's field-rule check itself. The public
`CommandBus` gains `checkFieldRules(probe)`, exported with `FieldRuleProbe` from the
`@endora-commerce/platform/commands` barrel. It repeats `execute`'s order up to the check and does
nothing else: the actor (fail closed), `hookAction`, the `buyerSelfService` declaration, the
projection step's `derive` and agreement check (on a non-transactional read fork), then the
check. It does not run `admit`, module hooks, the audit entry, the outbox or events. A refusal is
the same `HttpError` the real run throws, so `ruleRefusalOf` reports the row as it does on import.
Catalog builds the hook data for both paths with one builder, `planImport` (plan, drop unchanged
cells, hook scopes). Without it, a dry run would refuse an unchanged re-import of a value stored
before the rule, which breaks D-300.11 and FR-114. The stated limits: other modules' `beforeCommit`
hooks are not run, `admit` middleware is not asked, and URL-key availability is not checked.

**Rejected.**
- *(2) The real Command in a transaction that is always rolled back.* `CommandBus.run` always
  commits on its own fork: there is no caller-held transaction for it to join, so the bus would
  need a "roll back" mode on its write path. Even then, `observe` and `admit` middleware run
  outside the transaction and would escape the rollback. Module `beforeCommit` hooks may enqueue
  to BullMQ or call HTTP, and nothing rolls those back. The run also takes write locks (the scope
  version bump, `lockAndCheck` on URL keys), so a dry run would block real imports.
- *Exposing the registry or `fieldRuleCheck` through the kernel or `ModuleContext`.* A module
  would hold the check without the actor resolution, the `hookAction` and `buyerSelfService`
  guards and the projection step that the bus applies in front of it. Every caller would have to
  repeat that order, and each repetition could drift from the bus.
- *A DI port.* It adds a published contract, a registration and an off-state for what is one
  method on a class every module already resolves (`commandBus`). The ruling adds no new port.
- *Catalog re-implementing the rules.* The rules are deployment data, merged across modules by the
  platform's form registry. A copy in catalog would drift from the real check on the first rule
  kind it did not know.

## R-40: The self-registrations run `customer_account.create` as a child (D-300.96; architect ruling, 2026-12-17, issue #2023)

**Question.** `contracts/hookable-writers.md` §1 says the buyer self-registrations run
`customer_account.create` as a child Command. `organization.register` does, but
`customer_account.register_standalone` and `customer_account.register_social` wrote the account row
themselves. A module's `customer_account.create` hooks therefore never ran on a storefront
registration or a first federated sign-in, and no outbox row was written for them.

**Decision.** Both registrations take a prepared `customer_account.create` and run it as a child
after `organization.personal.provision`, the shape of `organization.register`. The preparation
runs outside the transaction: it hashes the password and assigns the id, which the provisioning
records as the account link before the row exists (`specs/191-membership-join-requests/` R-10).
The child's single-owner check passes on the same `EntityManager`. The child is the field-set
writer, carries no grant and inherits the root's buyer-self-service claim, so the field rules bind
exactly the callers they bound before. The registrations are no longer writers and leave
`ruleCheckActions`. Each root keeps its own audit entry; only the root's entry names the caller.
A module-local preparation option, `passwordChosen: false`, keeps the federated account's
`passwordSetAt` null without changing the published preparation type.

**Rejected.**
- *Make the registrations hookable actions of their own.* A hook author would have to hook three
  actions to see every account creation, and the field set would keep two writers that duplicate
  the create's projection. The contract already names `customer_account.create` as the action.
- *Keep the registrations as rule-check-only writers beside the child.* The row is written once, by
  the child, and the field-rule check would run twice on one write, once with the root's projection
  and once with the child's.
- *Give the child the buyer-self-service grant.* The grant would then be carried by a Command the
  caller did not claim for, so a system `createStandalone` without the claim would no longer be
  bound. Inheriting through the lineage is the mechanism D-300.10 states.
