# Feature Specification: Admin form extensions — field slots, deployment field overrides, control replacement

**Feature Branch**: `spec/193-admin-form-extensions`
**Created**: 2026-11-27
**Status**: Draft, ruled. The owner answered OQ-193-1 to OQ-193-6 on 2026-11-27, recorded as
**D-300** (*Owner rulings* below). The architect rulings are in `research.md` (R-1 to R-40); the
phase 2 rulings D-300.9 to D-300.16 (2026-11-27), the phase 3 to 9 rulings D-300.17 to D-300.67
(2026-11-28 and 29), the phase 10 ruling D-300.68 (2026-12-01), D-300.69, D-300.70, D-300.81,
D-300.82, D-300.83 to D-300.92 and D-300.93 (2026-12-02), the field-set rules ruling D-300.90
(2026-12-02, issue #2115, R-36), the issue #2129 ruling D-300.94 (2026-12-02, R-38) and the
import dry-run ruling D-300.95 (2026-12-03, issue #2156, R-39) and the self-registration ruling
D-300.96 (2026-12-17, issue #2023, R-40) are architect rulings too, recorded below. The owner's ruling on issue #2080 (D-300.71,
2026-11-30), its architect rulings D-300.72 to D-300.79 (2026-12-01) and the owner's answer to the
question it raised, OQ-2080-1 (D-300.80, 2026-12-01), are recorded below. No question is open. The
constitution amendments this feature drafted were approved by the owner: XV 4.6.0 on 2026-11-27,
merged in #2007, and XV 4.7.0 (the erasure and reversal sentences, R-29.2) on 2026-11-29, recorded
on #2039, which takes effect in the release after 0.113.0 (Governance step 4).
**Input**: Issue #2006, "Admin form extensions: field slots, deployment field overrides, control
replacement". The owner approved its direction, and the issue compares the approach with Magento 2,
Sylius and Medusa v2.

**Related**:
- `specs/176-command-hooks-outbox/`: `Command.extensions`, `beforeCommit` hooks, `noteAuditChanges`.
- `specs/178-extensible-columns/`: the D2 `?extensions=` admin read wire. Its OD-178-6 deferred the
  HTTP `extensions` body field until "a host form can carry zone-contributed fields". This feature
  is that form.
- `specs/187-side-table-extensions/`: side tables and read-port loaders. Its OR-10 deferred admin
  HTTP reads; D-300.1 reopens it narrowly.
- `specs/188-policy-points/`: the precedent for a per-package, per-point grant.
- `specs/189-command-middleware/`: `contracts/module-origin.md`, the trust tier (D-296).
- `specs/190-overlay-full-modules/`: the overlay admin layer, `contracts/overlay-admin-layer.md`.
- `specs/180-one-save-zone-editors/`: one Save per editor.
- `specs/175-buyer-input-custom-fields/`: a custom field's admin access level, which is a
  presentation setting and not access control.
- Issue #2005, notes as custom-field hosts. It is in progress and independent of this feature (R-16).

## Context

Measured on `origin/master` at `419ffad74` (2026-11-27):

- **Admin extension today is zones only.** `AdminZoneNameSchema` in
  `packages/contracts/src/admin-contributions.ts` is a closed list of places, and each place
  receives a few ids as props. A contribution renders a panel beside the host's form and has no part
  in it. It cannot add an input among the host's fields, take part in the host's validation, or
  change a host field.
- **The only per-field place is `product.editor.field.after`.** `catalog` mounts it beside each
  editable product field (`DetailsTab.tsx`, `ProductEditor.tsx` and `ProductAttributesTab.tsx` under
  `packages/modules/catalog/src/admin/`). The `fieldPath` prop names the field, with one of `name`,
  `description`, `categories`, `gallery`, `attachments` or `attributeValues.<key>`. It adorns a field
  and writes nothing. Four paid PIM modules in the commercial modules' checkout
  (`pim_akeneo`, `pim_ergonode`, `pim_pimcore`, `pim_unopim`) contribute a protection toggle to it
  and read `fieldPath`. Those strings are therefore field keys already, but no declaration says so.
- **Core forms are hand-written JSX.** `OrganizationCreate.tsx`, for example, holds a
  `<Label>`/`<Input>` pair for each field. No form declares its fields, so nothing can be anchored on
  a field, overridden or checked.
- **Writes already have an extension carrier.** `Command.extensions` (176) reaches the hooks on an
  action, and `columnExtensionHook` (178) writes D2 columns from it. No admin HTTP body carries
  `extensions` yet (OD-178-6). Hookable actions are declared by `organizations`, `projects`,
  `quote_requests`, `promotions`, `newsletter` and `related_payers`. They are not yet declared by
  `catalog`, `customers`, `customer_accounts` or `crm`.
- **Operator-defined fields are a different mechanism.** Runtime custom fields cover them (XIV, D0),
  rendered by `CustomFieldValuesPanel`. Their admin access level (`edit`/`read`/`hidden`) is a
  presentation setting and not access control (`specs/conventions/custom-field-writes.md`). This
  feature keeps that rule for every field it touches.
- **A deployment cannot change what a core form offers.** `customisation-ladder.md` § *Reserved,
  and deliberately unnumbered: contribution overrides* states that nothing of the kind exists.

The need, taken from the issue: a deployment adds a field defined in code at a chosen place in a
core form. It relabels, hides, reorders or tightens a core field. It swaps a field's input control
for a compatible one. It adds masks, derived values and conditional fields. It does all of this
without editing core and without a rule that the UI enforces and the API ignores.

## Owner rulings *(binding; D-300, recorded 2026-11-27)*

- **D-300.1 (OQ-193-1 = A)**: Slot values are read through the host's admin detail read. A
  side-table loader opts in with `adminReads: true`, and the host serves its value on
  `?extensions=<moduleId>`. This narrowly reopens 187 OR-10 for the adopting hosts.
- **D-300.2 (OQ-193-2 = A)**: An installed package may override another module's field only under a
  deployment grant per (field set, package), on 188's terms.
- **D-300.3 (OQ-193-3 = A)**: A tightened rule binds every operator, API-key and system write of the
  entity. It does not bind buyer self-service writes.
- **D-300.4 (OQ-193-4 = A)**: A tightened `required` does not apply retroactively. It is checked on
  create and on any write that changes or clears the field.
- **D-300.5 (OQ-193-5 = C)**: All five hosts adopt in one release: organization, project, customer,
  opportunity and the product editor. The hookable-action declarations that `customer_accounts`,
  `crm` and `catalog` lack are part of this feature, first in dependency order. The product editor is
  a full work package, and its four paid PIM contributors keep working (FR-082).
- **D-300.6 (OQ-193-6 = B)**: Business operators get a run-time screen for presentation overrides
  only: label, help, placeholder, order or section, hidden, and read-only (R-21). Anything that
  changes what the API accepts stays deployment code (XV).
- **D-300.7**: Principle XV is amended to state what a deployment may and may not adjust on a core
  form, and that operator overrides are presentation only (constitution 4.6.0, drafted on #2010's 4.5.0). Approved by the
  owner on 2026-11-27 and merged in #2007.
- **D-300.8** *(architect ruling, 2026-11-27, raised by WP-H3; within 176 §6, so no owner answer is
  needed)*: Each product write of a bulk edit runs as its own action, `product.bulk_update.item`. It
  is never declared hookable and is a rule-check-only writer. Module hooks on `product.update`
  therefore never see a bulk edit, on the inline path or the queued one, and its undo leaves no hook
  state behind. A module that must observe bulk edits and their undo listens to
  `product.updated.v1`, which both emit. An invariant that must bind bulk edits is a field rule.
  The reasoning is in R-22 § *The bulk edit (D-300.8)*.

### Phase 2 architect rulings *(D-300.9 to D-300.16, 2026-11-27, raised by WP-B and WP-D)*

None of these changes an owner answer, so none needs one. D-300.11 extends D-300.4's reasoning to
the other rule kinds and was accepted (owner, 2026-11-27; recorded on #2026). The reasoning and
the rejected alternatives are in R-24.

- **D-300.9** *(architect ruling, raised by WP-B)*: The effective forms are served at
  `GET /api/v1/admin/effective-forms`. `/api/v1/admin/forms` and `/:id` beneath it are the `forms`
  module's form list (`specs/170-forms-module/`), and a second owner of the path refuses the boot
  (`FST_ERR_DUPLICATED_ROUTE`). FR-023 and `contracts/field-overrides.md` §2 are amended (R-24.1).
- **D-300.10** *(architect ruling, raised by WP-B)*: A write is buyer self-service when its actor is
  a customer acting for itself (`kind: 'customer'`, no acting admin), or when it runs as, or below,
  a Command that declares `buyerSelfService: true`. An anonymous storefront request resolves to a
  `system` actor, which the check cannot tell apart from a worker or an integration callback, so
  the storefront's root Command states what it is. The registration Commands and the invitation
  acceptance set it, and every child Command they run (`customer_account.create` included)
  inherits it. The flag is honoured only on an actor with no acting admin whose kind is `system` or
  `customer`. On an admin or API-key actor, and under impersonation, it is ignored. Without the
  flag a `system` actor stays bound (R-24.2). *Amended by D-300.31:* the flag is set per call, by
  the caller that knows it is a buyer, not by the Command type. `createStandalone`'s options and
  `CustomerAccountMemberWritePort.create`'s input carry `buyerSelfService?: true`, and only the
  storefront callers pass it. Server code running as a `system` actor can therefore declare itself
  buyer self-service. The guard stops admin, API-key and impersonated actors only, so the flag is
  a statement that server code makes and review holds it to. *Amended by
  `specs/189-command-middleware/` D-296.14:* the Command's claim is no longer `true` but the grant
  the kernel mints for the action, for the module whose manifest lists it, so one module cannot
  claim another's action; the port options above keep their boolean and the owner puts its own
  grant on the Command.
- **D-300.11** *(architect ruling, raised by WP-B)*: D-300.4's non-retroactivity applies to every
  rule kind, not only to `required`. On an update a field is held to its rules only when the write
  changed or cleared it. `requiredWhen` is also held when the write changed a field its condition
  reads. A create holds every field it sets, and `required` on every field. The admin form holds the
  same set (R-24.3). *Clarified by D-300.94:* "its condition" is each module's own `requiredWhen`.
  Several modules' contributions on one field are held one by one, each on the fields it reads, and
  the field is required when any held one is true; one module's top-level `any` is one condition.
- **D-300.12** *(architect ruling, raised by WP-B)*: `required-not-fillable` is split by what each
  instrument can see. Composition refuses `hidden` on a field that is effectively required on a
  create form, with no exemption, because a hidden field is never submitted. `check:admin-forms`
  refuses `readOnly` there unless a `fieldBehaviours` entry of the module that sets `readOnly`
  targets the field on that form. The admin form submits a read-only field that a present
  derivation targets. No data flag is added (R-24.4).
- **D-300.13** *(architect ruling, raised by WP-B)*: `ModuleContext.fieldSets` and
  `ModuleContext.fieldFormats` are required members. They ship as `minor`, with a
  **Breaking change** paragraph in the platform changeset, as `entityExtensionLoaders` did (#1835,
  owner ruling on #1983) (R-24.5).
- **D-300.14** *(architect ruling, raised by WP-D)*: The layout algorithm (`contracts/field-slots.md`
  §5) has one implementation, `formLayout` in `@endora-commerce/contracts`, beside
  `evaluateFieldCondition`. Its step 1 is exported on its own as `applyFieldMoves`. The CLI check,
  the platform's effective-forms response and the admin kit all call it. Every comparison in it is
  by code point, never `localeCompare` (R-24.6).
- **D-300.15** *(architect ruling, raised by WP-D)*: WP-D's readings of `contracts/field-slots.md` §6
  are ratified, with two conditions. `unknown-anchor` names the cycle's members when it reports an
  anchor cycle. `duplicate-slot-key` also fires on disjoint forms when the contributions disagree on
  `type` or `writePermission` (R-24.7).
- **D-300.16** *(architect ruling, issue #2020)*: `inputControlIdRe` gains `_?`, the `defineFieldSet`
  comment is corrected, and `formOverrideGrants[].reason` is capped at 280. All three go into WP-D's
  merge request. The declaration-level refusals the spec did not list are kept and are now listed.
  `minLength > maxLength` stays a composition refusal (`override-contradiction`). The CLI reader of
  `formOverrideGrants` is WP-D's and is done (R-24.8).

### Phase 3 architect rulings *(D-300.17 to D-300.25, 2026-11-28, raised by WP-C and WP-B2)*

None of these changes an owner answer, so none needs one. The reasoning and the rejected
alternatives are in R-25.

- **D-300.17** *(architect ruling, raised by WP-C)*: Operator overrides on slot fields stay in scope
  (FR-091). The effective-forms response gains, per form, an optional `slots` array: the operator
  rows on slot keys (`<moduleId>.<key>`) of effectively present modules, carrying `label`, `help`,
  `position` and `hidden`. The kit applies them; `formLayout` honours `hidden` for a slot's wire key
  and keeps its anchor. When a row sets both `section` and `before` or `after`, the `before` or
  `after` wins. In the operator screen's detail response, slot rows have their own array. Their
  `status` and `position-fallback` are the server's, and `orphaned` is the screen's. A slot value is
  never required: `fieldSlotHook` refuses a schema that does not accept `{}`, so hiding a slot
  cannot make a create fail. The contracts, platform and `custom_fields` halves land in WP-L1, the
  kit and screen half in WP-L2. Nothing changes in WP-C (R-25.1).
- **D-300.18** *(architect ruling, raised by WP-C)*: The host's input honours `readOnly`. The kit
  does not wrap a field in `<fieldset disabled>`. The kit drops an operator change to a field it
  renders read-only, so what the form shows is what it submits (R-25.2).
- **D-300.19** *(architect ruling, raised by WP-C)*: The client rules check only what the
  field-rule check checks: the merged tightenings, `requiredWhen`, formats and the integer format.
  The core declaration's `required` and bounds remain the host's own validation, as before it
  adopted. `field-rules.md` §6's "the same effective rules" means exactly this (R-25.3).
- **D-300.20** *(architect ruling, raised by WP-C)*: On an edit form a derivation writes its target
  only while one of its `from` fields differs from its loaded value and the operator has not edited
  the target. When every `from` field is back at its loaded value, the target returns to its loaded
  value. Opening a record never rewrites a stored value. FR-044 and `field-rules.md` §4 are aligned
  (R-25.4).
- **D-300.21** *(architect ruling, raised by WP-C)*: The provider's plain GET is accepted. The
  browser's HTTP cache revalidates against the `ETag`. The route states that explicitly with
  `Cache-Control: private, no-cache`, and the kit never sets `If-None-Match` or a fetch `cache`
  mode itself (R-25.5).
- **D-300.22** *(architect ruling, raised by WP-B2)*: `loader-and-columns-on-one-host` refuses only
  a module whose loader **and** D2 columns both opt into `adminReads` on one host. Those are the
  only two that would answer one `extensions.<moduleId>` key. Columns without `adminReads` beside an
  `adminReads` loader are legitimate (R-25.6).
- **D-300.23** *(architect ruling, raised by WP-B2)*: The refusal stays at loader registration
  (rule L4). The column reader that the composition roots pass to the registry refuses to answer
  before the ORM configuration has recorded its declarations, so a reordering fails loudly instead
  of skipping L4 (R-25.7).
- **D-300.24** *(architect ruling, raised by WP-B2)*: An `adminReads` loader's value is an object
  keyed by field, or `null`. `ExtensionAttributesSchema`'s per-module value becomes
  `record<string, json> | null`, not any JSON value. A loader that answers anything else fails the
  read with `EntityExtensionLoaderOutputError` (R-25.8).
- **D-300.25** *(architect ruling, raised by WP-B2)*: A served module with no value for a record
  answers `null` under its key, as the 187 read ports do. An absent key still means that the module
  is not served there: not requested, not opted in, absent or switched off (R-25.9).

### Phase 4 architect rulings *(D-300.26 to D-300.34, 2026-11-28, raised by WP-E1)*

None of these changes an owner answer, so none needs one. D-300.28 and D-300.31 apply D-300.3 and
constitution 4.6.0 XV ("every write the Command Bus runs for that entity") to writes WP-E1 had left
unregistered. The reasoning and the rejected alternatives are in R-26.

- **D-300.26** *(architect ruling, raised by WP-E1)*: `name` accepts `validation`, as
  `contracts/form-field-declaration.md` §4 shows. `OrganizationConvertToCompanyHookData` gains
  `organization: OrganizationRecord`, the after-state, as `OrganizationUpdateHookData` carries it.
  This amends `specs/176-command-hooks-outbox/contracts/organization-hookable-actions.md` (#1057).
  176 FR-031 limits only the outbox, and hook data is additive-only, so the change is additive.
  The outbox data stays ids, codes and field names. The conversion's writer then projects `name`.
  `taxId` and `registeredAddress` stay presentation only: `taxId` because
  `organization.tax_id.change` carries no tax ID (R-9), and `registeredAddress` because a
  composite admits no tightening. `parentId` and `status` stay presentation only for now, because
  their other writers (the hierarchy moves, moderation) are not registered. Registering them as
  rule-check-only writers (D-300.27) is the route when a case asks for it. This goes into WP-E1
  (R-26.1).
- **D-300.27** *(architect ruling, raised by WP-E1)*: `organization.update`, the integration
  port's write, is a rule-check-only writer, and that is correct. FR-113 is widened: a Command that
  is not a declared hookable action may be a rule-check-only writer whether or not it is
  reversible (R-26.2).
- **D-300.28** *(architect ruling, raised by WP-E1; re-ruled after review)*: A merge is held to
  the survivor's rules, with no exception.
  - `organization.merge.start` becomes a writer of the outcome it fixes. Its hook data gains
    `survivor: { after, changed }`, the survivor's field values after the operator's choices,
    computed by the finalize's own rules. A chosen value that breaks a tightened rule is refused
    at start with `422 FIELD_RULE_VIOLATION`, before anything moves. A changed field whose
    `writePermission` the admin lacks is refused with `403 FIELD_WRITE_FORBIDDEN`. The e-mail
    union is not a choice but is held all the same, with its own remedy.
  - `organization.merge.finalize` becomes a rule-check-only writer, as the backstop. It runs in a
    system scope, so it is held to validation only.
  - The merge screen maps a refusal's `details[].path` onto that field's choice and offers the
    survivor's value.
  - `organizationCommandPort.startMerge` runs with the ambient actor (192 FR-062): an admin is
    held as on the screen, and a system actor is held to validation and, as FR-043 says, not to
    `writePermission`.
  - The up-front lock of a choice the admin may not make is a later improvement, not the control.

  This goes into WP-E1 (R-26.3).
- **D-300.29** *(architect ruling, raised by WP-E1)*: `DeclaredFormProvider` takes a **required**
  `form` prop, the form its `declared` controller was built for, and throws when the ids differ
  (in development and tests only, D-300.41).
  `check:admin-forms` reads that prop. `field-slots.md` §3 now shows the kit's real shape:
  `useDeclaredForm({ form, …, render })` plus `<DeclaredFormProvider form declared>`. This goes
  into WP-E1 (R-26.4).
- **D-300.30** *(architect ruling, raised by WP-E1)*: `composeModuleForTest` mounts an unsealed
  `FormRegistry` by default. It accepts one as an option and exposes it on the composed module, so
  that no adopter's unit test meets the "mounts no form registry" throw. This goes into WP-E1
  (R-26.5).
- **D-300.31** *(architect ruling, raised by the review of WP-E1)*: Personal-organization
  provisioning is held like any other write.
  - Every provisioning path runs one `organizations` Command, `organization.personal.provision`.
    It runs as a child of the caller's Command where there is one, and as a root Command
    otherwise: in the federated sign-in seam (under its system actor) and on the repair and
    detach paths. It is a rule-check-only writer, and it writes `name`, `status`, `vatStatus`,
    `registeredAddress` and `taxId` only, so no rule on another field can refuse it.
  - The storefront registration passes `buyerSelfService` on its `createStandalone` call, and the
    federated seam sets it on its root, so both are skipped (D-300.3, D-300.10 as amended). A
    system `createStandalone` call without the flag, the repair port and the operator's
    detach-to-personal are bound.
  - The writer reports only the derived `name` as what the actor chose. A fixed value is never
    checked against `writePermission`, so an operator's detach is never refused for
    `'vat_exempt'`. Validation still holds every field the writer writes.
  - A field declaration gains `systemValues`: the fixed values a system path writes (`vatStatus`
    `'vat_exempt'`). Composition refuses a tightening that rejects one
    (`rule-excludes-system-value`). With the writer's narrow `writes`, no deployment rule can
    refuse a provisioning on a value it did not derive from the person.

  This goes into WP-E1 (R-26.6).
- **D-300.32** *(architect ruling, raised by the review of WP-E1)*: Anonymisation is an erasure.
  It runs outside the Command Bus and is held to no rule, so XV's MUST does not reach it and erasure
  can never be refused. That rests on an existing Principle XIII deviation: the scrub writes and
  audits outside the bus under a `command-coverage-ignore` category the escape-hatch list does not
  recognise. The deviation is tracked in #2039, together with the owner question it raises. A
  scrubbed row that breaks a later rule is tolerated, as any stored value is (D-300.4). Moving the
  scrub onto the bus, as XIII requires, needs that owner decision first, and it must keep erasure
  unrefusable. No code change (R-26.7).
  *Superseded (T134, #2039):* constitution 4.7.0 XV's erasure carve-out (D-300.54) replaces the
  "outside the bus" reading. The scrub is the Command `organization.anonymized` on the bus, declared
  an erasure in `organizations`' field-set registration, so no narrowed rule refuses it and the bus
  audits it.
- **D-300.33** *(architect ruling, raised by WP-E1's implementation)*: The federated sign-in seam is
  now a Command, `customer_account.register_social`. It declares `buyerSelfService` and runs
  `organization.personal.provision` as its child. This is ratified as D-300.31's first branch (a
  child where there is a caller Command), and the seam is no longer a write outside the bus. The
  action is already listed in `customer_accounts`' manifest `buyerSelfServiceActions`, and nothing
  more is declared. It joins the D-300.10 roots in `contracts/hookable-writers.md` §1 and the T088
  inventory. Like `register_standalone`, it writes the `customer_account` record itself, so WP-E3
  registers both registration Commands as writers of the `customer_account` field set (R-26.8).
- **D-300.34** *(architect ruling, raised by WP-E1's implementation)*:
  `PersonalOrganizationService.provisionFor(em, input)` is removed. A public method that writes an
  Organization with no rule check and no audit is a standing XIII trap, whatever its comment says.
  The tests that used it run `provisionCommand(input, { child: true }).run({ em })` through a
  module-local helper beside them that the package does not export. This goes into WP-E1 (R-26.8).

### Phase 5 architect rulings *(D-300.35 to D-300.41, D-300.49, D-300.50; 2026-11-28; WP-P1)*

None of these changes an owner answer, so none needs one. D-300.42 to D-300.48 are WP-L1's
(Phase 6, below), so the two rulings this phase's review added are D-300.49 and D-300.50.
The reasoning and the rejected alternatives are in R-27.

- **D-300.35** *(architect ruling, raised by WP-P1; amended after review)*: A product field widens
  past presentation in the section work package that adopts it. That package registers every
  remaining bus writer of the field (D-300.27) in the same merge request, and the derived writer
  test of D-300.49 must pass.
  - WP-P2 (Content):
    - `product.duplicate` becomes a **scoped** rule-check-only `create` writer, with one
      projection per scope it copies (Global, each Channel, each Channel × language). A scoped
      `create` writer is admitted: every written key is held at every scope, and `required` binds
      the Global entry only (FR-124). A copied override is part of the create, so it is held to
      validation at its own scope. Its `changed` names only the keys the duplicate request itself
      supplies, as D-300.31 names only the actor-chosen keys. A copied value is not the actor's
      change, so `writePermission` never stops a duplicate, while validation holds every copied
      value (D-300.50).
    - `product.scoped_values.copy_to_channels` and `product.url_keys.update` become scoped
      rule-check-only writers.
    - `product.create` and `product.duplicate` list and project `urlKey`, the slug they derive.
      The derived slug is held to validation and kept out of `changed`, as provisioning's fixed
      values are (D-300.31), so it never meets `writePermission`.
    - `name`, `description` and `urlKey` then accept `validation` and `writePermission`, which is
      what US10 scenario 3 needs.
  - WP-P3 (Availability) registers `product.scopes.update` (scoped; hookable and rule-checked, and
    `product.bulk_update.scoped_status` as the bulk edit's rule-check-only writer: D-300.36 amended), and `status` then accepts
    `validation` and `writePermission`.
  - `audience`, `window`, `gallery` and `attachments` are composites and stay presentation only.
    So `catalog.product.merge_reassign`, `product.media.update`, `gallery_item.*` and
    `product_attachment.*` are ledgered as unregistered (`gallery.create` is a route's `auditEmit`
    row, not a bus write), as `field-rules.md` §2 allows. `attributeSetId` and `categories` stay
    presentation only until a case asks.
  - WP-P7 (attributes):
    - `ProductUpdateHookData` gains `changedAttributeKeys: readonly string[]` (additive), filled by
      `product.update` and `product.bulk_update.item`.
    - `catalogAttributeValueKeyPort.renameValueKey` stays as it is: a port write on the caller's
      `EntityManager`, outside the Command Bus, under the `command-coverage-ignore` that
      `specs/134-paid-module-extraction/` D12 records. It is ledgered `foreign` with that reason,
      and no rule can refuse it (D-300.50).
    - A language-scoped member (`{ "<lang>": value }`) is projected as
      `Object.values(map).flat()` with empty values (`undefined`, `null`, `''`) dropped. A
      language-scoped multiselect (`{ "<lang>": [..] }`) therefore projects as one flat array, and
      the check's element-wise length and pattern rules reach every language. An all-empty map
      projects as `[]`, which is empty for `required`.
    - `attributeValues.*` then accepts `validation`.
  - `product.content.update` (Page Builder content attributes, feature 172) is not a writer. Content
    attributes are stored in their own table and are no member of `attributeValues.*`.

  WP-P1 lists `urlKey` in `CREATE_WRITES` and projects it, ledgers `product.duplicate` and
  `renameValueKey` (`foreign`), and lists `product.content.update` among the Commands that write no
  field of the set (R-27.1, R-27.8).
- **D-300.36** *(architect ruling, raised by WP-P1)*: `product.scopes.update` writes the
  Channel and Channel × language `status`, and the channel `audience` and `window` of the product
  field set. `hookable-writers.md` §3.1 is corrected: it is not hookable, and it is a
  rule-check-only writer from WP-P3 (R-27.2). **Superseded in part by the amendment below
  (2026-12-02): the "not hookable" half no longer holds.**
- **D-300.36 amended** *(2026-12-02, with spec `202-product-visibility-rules`; owner approved the
  amendment going in with that branch; architect ruling verified in code)*: The only reason
  `product.scopes.update` was "not hookable" was that the bulk edit ran it inside a reversible run
  (D-300.8, FR-113). After master was merged into `202-product-visibility-rules`, the bulk edit's
  channel status runs as its own action, `product.bulk_update.scoped_status` (the same pattern as
  `product.bulk_update.item` against `product.update`). That action is never declared hookable and is a
  rule-check-only writer of `status` (scoped), listed in `catalog`'s `ruleCheckActions`. So:
  - `product.scopes.update` (the PATCH scopes route's Command) is a **hookable scoped writer** of
    `status`, `audience` and `window`, and is no longer in `ruleCheckActions`. Its hook data is
    `ProductStatusHookData & ProductScopedValuesHookData`. It is declared hookable
    (`beforeCommit`) by `202-product-visibility-rules` T049, which attaches that feature's
    reactivation hook to it. A hookable writer is still rule-checked (the platform forms kernel
    checks every registered writer), so no field rule is bypassable through PATCH scopes.
  - `product.bulk_update.scoped_status` is the rule-check-only writer for the bulk edit's
    `scopedStatus`. The intent of the original D-300.36 stands: field rules on `status` are enforced
    on the bulk channel status inside the undoable run, and a hook never binds a reversible write
    (FR-113).
  History is kept: the text above is what was ruled on 2026-11-27 to 2026-12-01.
- **D-300.37** *(architect ruling, raised by WP-P1)*: `product.edit` is listed in `catalog`'s
  `adminForms` by WP-P2, the first merge request in which a host renders it, because
  `check:admin-forms` refuses a listed form that nothing renders (`unrendered-form`). R-23's MR 1 is
  amended (R-27.3).
- **D-300.38** *(architect ruling, raised by WP-P1; amended after review)*: WP-P1's declarations
  are ratified, with one change, and `product-editor-adoption.md` §1 is aligned.
  - `attributeSetId` and `status` are not required, because create defaults them.
  - `urlKey`'s `maxLength` is 160.
  - `attributeValues.*` is declared `string` with `maxLength` 4000, the text attribute's cap. On a
    member, length bounds and `pattern` bind string values, including each language's value once
    WP-P7 projects a language map as an array. `options` binds string and number values, and
    `min`/`max` are not admitted.
  - **Changed:** `attributeValues.*` accepts `label`, `help` and `position` only, with no `hidden`
    and no `readOnly`. A member may be required by its attribute definition, which is data that
    composition cannot see, and core refuses an update that leaves a required attribute empty.
    Hiding a member, or making it read-only, could make a product uneditable, and XV forbids hiding
    a field core requires (R-27.4).
- **D-300.39** *(architect ruling, raised by WP-P1; amended after review)*: The treatment of
  `check-paid-admin-layers.sh` is accepted. It is in no CI job (`job: 'none'`), its read size is
  `READ_SIZE_DEFERRED`, an absent commercial modules' checkout is a notice with exit 0, and a checkout that is
  present but short stays exit 2.
  - The rule has one home, `specs/conventions/check-estate.md`.
  - The inventory states it as data: a new field, `absentPopulation: 'notice'`, which a test holds
    to `job: 'none'`, `readSize: 'deferred'` and a `READ_SIZE_DEFERRED` entry. The check keeps
    `vacuousGuard: 'exit-2'` for a present but short population.
  - P-3 says "in no CI job", not "CI-optional" (R-27.5).
- **D-300.40** *(architect ruling, raised by WP-P1)*: `expectFieldSetMatchesSchemas`' reading is
  confirmed. "Required on create" means the create must carry a value. A nullable key, an array
  with no minimum length, a key the create defaults, and a family member are not required.
  `form-field-declaration.md` §1 now says so (R-27.6).
- **D-300.41** *(architect ruling, amending D-300.29, owed from the #2037 review)*: A
  `DeclaredFormProvider` whose `form` and `declared` disagree throws when `import.meta.env.DEV` is
  true, which covers development and the test runner. In production it calls `console.error` naming
  both form ids and renders with `declared`'s form. #2037 (WP-E1) implements it, and it must also
  test the production branch (R-27.7).
- **D-300.49** *(architect ruling, raised by the review of WP-P1; specified after re-review)*:
  Writer completeness has an instrument. `accepts-unenforceable` refuses a server-enforced kind only
  when **no** registered writer lists the key (`seal.ts`). It cannot see a Command that was never
  registered, so the seal is not changed. Each field-set owner keeps a **derived** test instead.
  - **What it collects** from the owner's backend sources, whatever the `objectType`:
    - every action handed to the bus, from object literals with `action`;
    - the first argument of the named audited-write helpers (`#auditedWrite` in `catalog`);
    - parameter-borne actions, resolved through their call sites and defaults, and both branches
      of a ternary.
  - It excludes `auditEmit`, and it fails on an action it cannot resolve.
  - **The owner's published port methods** whose first parameter is an `EntityManager` are
    collected too.
  - **Classification.** Each action or method is one of three: a registered writer; ledgered
    with a reason (until a WP, or `foreign`); or listed as not a write of this field set, with a
    reason.
  - **Staleness** is checked against the full collected set.
  - WP-P1 adds it for `product`, and WP-E1 for `organization`. `form-field-declaration.md` §3 and
    `field-rules.md` §2 state what the seal checks and what the test checks (R-27.8).
- **D-300.50** *(architect ruling, raised by the review of WP-P1)*: The review's questions.
  - A tightened `urlKey` rule binds the slug derived on create and on duplicate (D-300.35).
  - A channel override copied by the duplicate is a create for FR-045, held to validation at its
    scope (D-300.35).
  - No attribute member may be hidden or made read-only, required or not (D-300.38; compare
    D-300.51 for the operator layer).
  - `renameValueKey` cannot be refused. It re-keys stored values without changing them, outside
    the bus, as `specs/134-paid-module-extraction/` D12 records, so XV, which binds the writes the
    Command Bus runs, does not reach it. No recognised `command-coverage-ignore` category quite
    fits it. The closest, "idempotent boot reconcilers/seeds (system-invariant repairs)", covers
    boot-time reconcilers, not a connector's runtime repair. So it is treated as the erasure is:
    tracked on #2039.
  - The duplicate's `changed` holds only the keys its request supplies (R-27.9).

### Phase 6 architect rulings *(D-300.42 to D-300.48, D-300.51, D-300.52; 2026-11-28; WP-L1)*

None of these changes an owner answer, so none needs one. D-300.49 and D-300.50 are WP-P1's
(Phase 5, above), so the two rulings this phase's review added are D-300.51 and D-300.52.
The reasoning and the rejected alternatives are in R-28.

- **D-300.42** *(architect ruling, raised by WP-L1; amended after review)*: The operator layer's
  audit entries record values, as R-21 and `operator-form-layout.md` §5 say. The layer carries no
  tenant data. That is the argument of `specs/conventions/audit-state.md` §5 and owner ruling O-2,
  and `@GlobalEntity` alone would not be. WP-L1's names-only state is replaced by each changed
  row's `fieldKey`, `labels`, `helps`, `placeholders`, `section`, `before`, `after`, `hidden`,
  `readOnly` and `version`, before and after (R-28.1).
- **D-300.43** *(architect ruling, raised by WP-L1; amended after review)*: Revert state lives in
  an operation row of `custom_fields`' own, `custom_field_form_layout_operations`, written in the
  same Command, as `catalog_bulk_operations` holds the bulk edit's. Nothing is reverted from the
  audit log, and nothing from a client.
  - The row's `version` is drawn from a sequence and is never reused. A revert record is keyed by
    the row's `id`, and compares `fieldKey`, `version` and content. So a recreated row, a rekeyed
    row and a row edited since are each a conflict, never overwritten or miscounted.
  - Restored content is re-validated, and a row that would now fail is a conflict
    (`no-longer-valid`).
  - `set` and `reset` answer and audit an `operationId`.
  - The entry point is `POST /api/v1/admin/custom-fields/forms/operations/:operationId/undo`,
    gated by `custom_fields:forms`, which runs `custom_fields.form_layout.undo`.
    - An unknown operation answers `404`.
    - A `partially_reverted` operation may be undone again.
    - A `reverted` one answers `409 FORM_LAYOUT_OPERATION_ALREADY_REVERTED`.
  - `undo` is a fourth action, listed in §5. It is not reversible.
  - The operation row also holds `requested_by_admin_user_id` and `undo_operation_id`. It is kept
    with no time limit.

  There is no generic audit-log undo (R-28.2).
- **D-300.44** *(architect ruling, raised by WP-L1)*: `set`'s semantics are confirmed. An entry is
  the row's whole operator state: an omitted kind is cleared, an empty entry deletes the row, and
  `version` 0 means no row. An unchanged row keeps its version and is not audited, and a `set` that
  changes nothing records nothing (R-28.3).
- **D-300.45** *(architect ruling, raised by WP-L1; restated after review)*: The precedence is
  WP-L1's: `hidden-required-field` first, then `override-not-accepted`, then
  `required-not-fillable`, with one code per path. A kind the field does not accept is refused as
  such, whatever the field's required-ness (R-28.3).
- **D-300.46** *(architect ruling, raised by WP-L1)*: Undeclared forms are confirmed. An undeclared
  form answers `404` on the detail and `422 unknown-form` on `set`. `reset` is allowed while rows
  remain, so that an operator can clear what a removed module left, and it answers
  `422 unknown-form` once there are none (R-28.3).
- **D-300.47** *(architect ruling, raised by WP-L1)*: When the live key already has a row, `rekey`
  leaves the alias row alone. The live row wins, the alias row is not applied, and the detail lists
  it as `orphaned` from then on, deletable through `reset` (R-28.3).
- **D-300.48** *(architect ruling, raised by WP-L1)*: The detail shape is confirmed.
  - `code` is an array with one entry per overriding module. `core` is `{ section, required }`, or
    `null` for a key the form does not declare.
  - A slot-shaped key of a module that is not composed is listed among the fields as `orphaned`.
    `orphaned` for a slot row of a composed module stays the screen's (D-300.17).

  `operator-form-layout.md` §2 is aligned (R-28.3).
- **D-300.51** *(architect ruling, raised by the review of WP-L1)*: No operator row can make a
  required field unfillable, whenever the field became required. `rowInForce` does not apply an
  operator `hidden` or `readOnly` on a field that is effectively required on a create form, and
  the detail lists such a row as `no-longer-accepted`. `set` refuses it (`required-not-fillable`),
  and `undo` re-validates (D-300.43). `operator-form-layout.md` §3 says "effectively required", as
  FR-091 does (R-28.4).
- **D-300.52** *(architect ruling, raised by the review of WP-L1)*: The `custom_fields` cache owns
  the 60-second TTL. `FormRegistry`'s effective-forms memo is keyed on the identity of the array
  `listAll()` returns, so SC-008's freshness is bounded by one TTL, not by the TTL plus the memo's
  age (R-28.5).

### Phase 7 architect rulings *(D-300.53 to D-300.58, 2026-11-29, raised by WP-E3)*

None of these changes an owner answer, so none needs one. D-300.54 includes a constitution text
for the owner's sign-off (Governance step 4), which this feature does not merge. The reasoning and
the rejected alternatives are in R-29.

- **D-300.53** *(architect ruling, raised by WP-E3)*: The form id is `customer_account.edit`. A form
  id is `<fieldSetId>.<form>`, and the field set keeps the id of the record its owner writes
  (`customer_account`, the `objectType` of its Commands). The custom-field host key `customer` is
  `custom_fields`' namespace, not the field set's. FR-080, `plan.md` and T048 are corrected
  (R-29.1).
- **D-300.54** *(architect ruling, raised by WP-E3; amended after review)*: Presentation kinds
  only on the `customer_account` set is accepted for now, because it is compliant: no field invites
  a server-enforced kind, so XV has nothing to bind on `customer_account.anonymized`. The XV erasure
  carve-out is drafted in R-29.2 as constitution 4.7.0 (MINOR). It names the module that owns the
  entity and the three server-enforced kinds it exempts. **The owner approved it on 2026-11-29**
  (T127, recorded on #2039), together with the reversal sentence, and set the timing: the release
  after 0.113.0. The amendment is on `docs/constitution-4.7.0`. Once that merges, a follow-up
  (T128) does three things: it declares `customer_account.anonymized` an erasure, it
  classifies the erasure as such in the derived writer test (D-300.49), and it widens the profile
  fields.
- **D-300.55** *(architect ruling, raised by WP-E3)*: A slot-only section is confirmed. `details`
  declares no core key, and the page renders the section only while a slot is in it. A form may
  declare a section with no core keys, which exists for slots (R-29.3).
- **D-300.56** *(architect ruling, raised by WP-E3; amended after review)*: `extensions` on the
  flat custom-field body is made unambiguous without a migration.
  - `custom_fields` refuses a new definition keyed `extensions` on the `customer` entity, in the
    create path and not in the shared key grammar (`CUSTOM_FIELD_KEY_RESERVED`).
  - The route decides from the customer definitions
    (`CustomFieldDefinitionReadPort.listForEntity('customer')`). If one is keyed `extensions`, the
    body key is that field, and a slot envelope answers
    `422 CUSTOM_FIELD_EXTENSIONS_KEY_TAKEN`. Otherwise `extensions` is the envelope whatever its
    value.
  - The upgrade note tells a deployment with such a field to retire it before using slots on the
    customer page.

  This goes into WP-E3 (R-29.4).
- **D-300.57** *(architect ruling, raised by WP-E3)*: "The profile route" is organizations'
  `PATCH /api/v1/admin/organizations/:id/members/:customerAccountId`, which now accepts
  `extensions`. That is confirmed. *Amended after review:* FR-013 now requires `extensions` on
  every admin route body that runs a writer of a declared form's field set, so the member create
  `POST`, which runs `customer_account.create`, accepts `extensions` too, additively. No screen
  sends it until a `create` form is declared, but an API caller may (R-29.5).
- **D-300.58** *(architect ruling, raised by WP-E3)*: `generated-list-forms.ts` dropping a form
  whose field set the root does not compose is confirmed. It is a test root's shortcut for a
  composition no deployment can reach, because the declaring module depends on the set's owner
  (FR-083). A form whose set *is* composed is never dropped (R-29.6).

### Phase 8 architect rulings *(D-300.59 to D-300.63, 2026-11-29, raised by WP-E4)*

None of these changes an owner answer, so none needs one. The reasoning and the rejected
alternatives are in R-30.

- **D-300.59** *(architect ruling, raised by WP-E4; re-ruled after the designer review of #2048)*:
  On an inline-edit host, each slot field saves inline like a fact, as the designer's review chose
  under R-30.1 item 9. The batch **Save added fields** is withdrawn.
  - A slot field shows in display mode, as text, with *Edit*. *Save* sends
    `PATCH { extensions: { <moduleId>: { <key>: value } } }` alone, under the host's concurrency
    token (`If-Match` on the Opportunity, the body's `version` on a Project), through the
    host's update and its 409 draft handling. *Cancel* sends nothing.
  - **A slot schema MUST accept every one-key slice**, and a cross-key refinement MUST live in the
    hook's `write`, which refuses with `422 FIELD_SLOT_INPUT_INVALID` through the builder that
    `field-slot-hook.ts` exports (`field-slots.md` §4). The kit already sends only changed slot
    keys (`submission.ts`), so no existing adopter changes.
  - **An inline host MUST lock** the host row before its hooks run, and MUST advance its
    concurrency token on every write, an `extensions`-only write included. A concurrent save of a
    different key therefore answers `409`.
  - **No stale values.** The PATCH honours `?extensions=` for the rendered modules, the 409 re-read
    passes it too, and the screen takes `extensions` from the response.
  - The admin kit gains an inline mode for `DeclaredSlotField`, wrapping its `InlineEdit`, specified
    in `field-slots.md` §3. It lands in WP-E4's merge request as a WP-C follow-up, with a `minor`
    admin-kit changeset.
  - An override's help sits behind a `HelpTip` beside the label, through a new `help` prop on
    `InlineEdit`. That covers the slot fields and the host's own facts.
  - `DeclaredFormNotices` renders outside the per-slot components in inline mode.
  - FR-016 is amended (R-30.1).
- **D-300.60** *(architect ruling, raised by WP-E4)*: Automatic creation for a placed Order or
  Quote Request stays `crm.opportunity.create`, held to every rule, as XV requires.
  - The derived title is held to validation and kept out of `changed`, as D-300.31 does with
    provisioning.
  - A refusal must not be lost: the subscriber catches `FIELD_RULE_VIOLATION`, records the outcome
    `refused-by-field-rule` with the document and the `details[]` at warn level, and completes, so
    it does not retry forever.
  - It notifies the Organization's default Sales Rep through a new notice kind,
    `opportunity_auto_create_refused`. The notice carries the document's kind, id and number, and
    links to the Order or Quote Request. This widens the notifier's "only an Opportunity number"
    rule to "only a document number" for this one kind. When there is no default Sales Rep, or
    `admin_notifications` is off, there is no notice, and the warn log is the record. The
    documentation says so.
  - The documentation tells a deployment that a `title` rule must admit
    "`<document number>` — `<organization name>`", and the number alone when the Organization has
    no name.
  - No new action, and no narrowing of `title` (R-30.2).
- **D-300.61** *(architect ruling, raised by WP-E4)*: `OpportunityHookData` gains `description`,
  `expectedCloseDate` and `manualValue`. This is additive hook data, on D-300.26's precedent, in
  process only, and the outbox type is unchanged. It is ratified (R-30.3).
- **D-300.62** *(architect ruling, raised by WP-E4)*: `crm.opportunity.assign`,
  `crm.opportunity.tag_set` and `crm.opportunity.merge_reassign` stay unregistered, so
  `assignedAdminUserId`, `tagIds` and `organizationId` stay presentation only. That is confirmed:
  `field-rules.md` §2 lets a bus write of a field that accepts no server-enforced kind stay
  unregistered. The three are ledgered with that reason in `crm`'s derived writer test (D-300.49),
  which WP-E4 adds. Registering them is the route when a case asks (R-30.4).
- **D-300.63** *(architect ruling, raised by the review of WP-E4)*: The opportunity create
  writer's projection returns `changed`: the non-empty `CREATE_WRITES`, minus `valueMode` when it
  equals its default (`manual`, `OpportunityService.create`), on D-300.31's pattern. Without it,
  every create would meet a deployment's `writePermission` on `valueMode` and answer `403`. Writing
  the default is not a choice that needs the permission. Choosing `computed` is (R-30.5). *(Amended
  2026-11-30: the ruling first named the default `computed`; the service's default is `manual`,
  which is what #2048 built against.)*

### Phase 9 architect rulings *(D-300.64 to D-300.67, 2026-11-29, raised by WP-E2)*

None of these changes an owner answer, so none needs one. The reasoning and the rejected
alternatives are in R-31.

- **D-300.64** *(architect ruling, raised by WP-E2)*: The `project` field set (owner `projects`)
  accepts presentation kinds only, and no project hook data changes. Its keys are `templateId`,
  `title`, `organizationIds`, `value`, `startOn`, `description`, `visibility` and `viewerIds`
  (the last on no form). `stages`, `members` and `customFieldValues` are not keys.
  - `project.create` has two sections: `details` (`templateId`, `title`, `organizationIds`,
    `value`, `startOn`, `description`) and `visibility` (`visibility`).
  - `project.edit` has one section, `overview` (`description`, `startOn`, `visibility`). It is
    declared with the detail swap (D-300.67).
  - `projects.project.create` and `.update` are registered with empty `writes`, so slots ride on
    them. `custom_fields_update` is not registered, because no route forwards `extensions` to it.
  - `projects`' derived writer test (D-300.49) ledgers the other writers of the set's fields as
    writes of fields that accept no server-enforced kind (D-300.62). Those are the eight
    `merge.finalize`, `merge.structure`, `visibility_set`, `viewers_set`, `organization_add`,
    `organization_remove`, `organizations_set` and `merge_reassign_organization`.
  - Widening a field on D-300.26's pattern is the route when a case asks (R-31.1).
- **D-300.65** *(architect ruling, raised by WP-E2)*: A PATCH that carries `extensions` runs
  `projects.project.update` even when it names no core field. `changedFields` is `[]` when no
  core value changes. With slot values, it takes the row lock and advances `version`, so
  `projects.project.update` is an inline host under `field-slots.md` §4. An empty `extensions: {}`
  carries no slot values; when core values are unchanged, the Command skips the Project's audit
  state, version bump and `project_value_changes` row. The host's concurrency token is the body's
  `version` (R-31.2).
- **D-300.66** *(architect ruling, raised by WP-E2)*: On update, `extensions` go to
  `projects.project.update` only, the first of the PATCH's four Commands, so a slot refusal leaves
  nothing written. On create, they go to `projects.project.create`. D-300.56's reservation does not
  apply, because both bodies nest custom fields under `customFieldValues`. FR-013's routes here are
  the admin `POST` and `PATCH`, the two that run a registered writer (R-31.3).
- **D-300.67** *(architect ruling, raised by WP-E2)*: WP-E2 lands the backend, `?extensions=` on
  the project detail `GET` and on the `PATCH`, the `project.create` declaration and the
  `ProjectCreate.tsx` swap. The detail swap, with `project.edit` and the inline slot fields, is a
  follow-up (T143) that waits for #2048. On `PROJECT_CHANGED`, its slot save re-reads the detail
  with `?extensions=` and keeps the draft. FR-080 requires `project.edit` in the same release, so
  T143 blocks the release, not WP-E2's merge (R-31.4).
- **D-300.69** *(architect ruling, raised by issue #2078)*: Extends D-300.23. The loader registry
  has two column readers. `columnExtensions` stays L4's reader, asked only for an `adminReads`
  loader, and both composition roots pass the refusing `recordedSchemaExtensions`, so the
  composition-level test of D-300.23 stands. `columnReadPermissions` is the only reader of L6's
  column half (`undeclared-read-permission` on a D2 column's `readPermission`), read at seal.
  `composeApp`, which configures its ORM before it composes, passes the refusing reader.
  `composeTestServer`, which is handed an ORM that is already open, passes it once that ORM
  recorded its declarations and an empty list otherwise: declarations are recorded while an ORM is
  configured, before it opens, so nothing can be recorded later and "none" is true there.
- **D-300.91** *(owner ruling, 2026-12-01, issue #2099, option (b))*: A slot field has one write
  permission and one read permission, and both are the server's. The write permission is the code
  the slot module's `fieldSlotHook({ writePermissions })` names for the key; the platform serves it
  to the admin as the effective forms' `forms[].slotPermissions`, and the kit renders the slot
  read-only exactly when that list names a code the session lacks. The read permission is the
  backend `adminReads` `readPermission` (D-300.69): in edit mode the kit renders a slot only when
  the host read served its module's `extensions` key, as an object or `null`, and while the read
  has not answered (`extensions` itself `null`) it renders read-only and unsubmitted; in create
  mode the write permission alone decides. The seal refuses a key a module's `fieldSlotHook`s guard
  on some of a field set's hooked actions and not on others (`partial-slot-write-permission`), so
  the one served code is what every writer of the set enforces. The slot contribution's
  `writePermission` and its #2078 `readPermission` are deprecated since 0.114.0 and ignored, still
  parsed until their removal under `specs/conventions/contract-surface.md`, and `check:admin-forms` warns
  `deprecated-slot-permission` on a contribution that sets either. `duplicate-slot-key` no longer
  compares `writePermission` (D-300.15). Option (a), a check comparing the contribution's code with
  the hook's map, was rejected: it would keep two declarations of one fact. Two behaviour changes
  follow and are in the 0.114.0 upgrade notes: a contribution code the hook does not enforce no
  longer greys a field out, and in edit mode a slot whose module the host read does not serve is no
  longer shown. *(Numbered D-300.91 because D-300.80 and D-300.90 are taken by other branches of
  this feature, #2121 and #2115.)*
- **D-300.70** *(architect ruling, raised by WP-P5)*: A hidden product field renders no
  `product.editor.field.after` mount. The mount is the `note` of the field's `EditorField` (R-23),
  so the field takes it along when hidden, as `description` has done since WP-P2 and `categories`
  does from WP-P5. FR-122 binds where a mount sits in the source, its props and the per-file counts,
  not whether it is present at runtime. A PIM protection toggle on a hidden field guards nothing,
  and comes back when the field is shown again.

### Phase 10 architect ruling *(D-300.68, 2026-12-01, raised by WP-F)*

This does not change an owner answer, so it needs none. The reasoning and the rejected alternatives
are in R-32.

- **D-300.68** *(architect ruling, raised by WP-F)*: The `/platform/form-extensions` screen reads
  `GET /api/v1/admin/form-extensions`. `_lifecycle` registers it beside `/command-hooks`, behind
  `platform.modules.read`. It answers, from the sealed form model with no presence filter, every
  declared form with its owner and declaring module, and each field's core declaration. Each field
  carries its code overrides, one entry per module with `origin`, `kinds` and `moduleEnabled` read
  live. A form whose owner or declaring module is off is listed and marked, not dropped. Slot fields
  come from the admin's bundled contributions, with their module's state from the presence
  projection. The operator layer is not on this screen. FR-023's single source is a rule about
  rendering, and this read is a report that no form renders from
  (`contracts/form-extensions-screen.md`).
- **D-300.81** *(architect ruling, raised by WP-P6)*: `gallery` and `attachments` are composites
  rendered as whole sections, so their renderer wraps the existing section component
  (`GallerySection`, `AttachmentsSection`), which is their "existing field component" under
  FR-121. `labelOverride` replaces the section's heading text and `helpOverride` is the section's
  `description` line; the per-item fields and the add, remove and reorder actions are unchanged.
  Each renderer stays in `ProductEditor.tsx` and returns the key's `product.editor.field.after`
  mount, unchanged and before its section, then the section, so P-2's counts hold and a hidden key
  renders no mount (D-300.70). `position` orders the two sections. When both are hidden, the Media
  tab is not shown and `?tab=media` lands on Details. D-300.38's declarations are unchanged
  (R-34.1).
- **D-300.82** *(architect ruling, raised by WP-P6)*: The product editor's sections belong to tabs:
  Details (`identity`, `content`, `availability`, `categories`), Media (`media`) and Attributes
  (`attributes`). An effective `position` is honoured only inside the tab of the field's declared
  section. A field moved to another tab keeps its declared section and order, and the editor
  shows a notice, as FR-123 does for a missing member. A slot placed on Media or Attributes
  renders after the last Details field, with the notice. The map is `catalog`'s; the form model
  and the operator layer are unchanged. Flagging such a move on the operator screen needs an
  additive section `group` in `@endora-commerce/contracts` reported as `position-fallback`, which
  is the route when a case asks (R-34.2).

### Issue #2080 rulings: the slot projection *(D-300.71 to D-300.80, 2026-12-01)*

D-300.71 and D-300.80 are the owner's. D-300.72 to D-300.79 are architect rulings that give it its shape, as the
issue listed it, and change no owner answer. The reasoning and the rejected alternatives are in
R-33. The one question that went beyond the ruling, OQ-2080-1, the owner answered as D-300.80.

- **D-300.71** *(owner ruling, 2026-11-30, issue #2080, option A)*: In the replacement pattern the
  platform sets the hidden core field from the slot's projection on write, so a replaced core field
  is never stale. Option B (refuse a slot-only write until the client sends the core field too) and
  option C (document that the core field may be stale) are not chosen. This supersedes the
  hand-written projection check of `contracts/field-replacement-pattern.md` §2 step 4 and US5's
  "needs no new mechanism".
- **D-300.72** *(architect ruling)*: The projection is declared on the slot's `fieldSlotHook`, as
  `projects: { fieldSet, mismatchCode, entries: [{ key, from, project, current }] }`
  (`contracts/field-slots.md` §4.1). `fieldSet` is the published declaration object, so `key` is
  type-checked as `FieldKeyOf<F>`, and `project`'s result as the new `FieldValueOf<F, K>`. The seal
  holds the rest: `projection-unknown-field`, `projection-unknown-slot-key`,
  `projection-never-written`, `projection-scoped-writer`, `projection-writer-not-derivable` and
  `projection-code-undeclared` (`contracts/field-overrides.md` §3). `project` returns `undefined`
  for "no projection", which is what a cleared slot usually answers (R-33.1).
- **D-300.73** *(architect ruling)*: There is no phase before `run` that can change a Command's
  input; both hook phases run after it. The Command Bus therefore gains a **projection step**, a
  platform step and not a hook phase, in `execute` after the extension claim and the buyer
  self-service guard and before `capture`. It parses the slice, derives the core values and hands
  them to the Command's new optional `fieldInput.derive`, which merges them into the input as if the
  caller had sent them. The owner consents per writer with `derivedInput: true` on its
  `ctx.fieldSets` writer. After `run`, an **agreement check** runs first in `beforeCommit`, then
  the field-rule check, which sees the derived value in the hook data and holds it to
  `validation`, `requiredWhen` and `writePermission` against the actor, as any written value. Two
  new `500` codes mark owner defects: `COMMAND_FIELD_INPUT_MISSING` and `FIELD_PROJECTION_INVALID`
  (R-33.2).
- **D-300.74** *(architect ruling)*: A caller that sends the core field with a value that disagrees
  with the projection, or sends the core field alone and disagrees with the stored slot value
  (`current`), is refused with `422 <mismatchCode>`. That is the slot module's own declared,
  translated code, as the fixture's `FORM_EXTENSION_FIXTURE_PROJECTION_MISMATCH` is today, with
  `details: [{ path: '<coreKey>' }]`. The fixture's refusal carries no `details`, and the platform
  adds this one entry. A matching value is accepted. A field-rule `422` or `403` on a derived key is
  reported at the slot's path `extensions.<moduleId>.<from>` with `projectedOnto: '<coreKey>'`.
  Precedence: the slice's `FIELD_SLOT_INPUT_INVALID`, then the mismatch, then the field-rule check
  (R-33.3).
- **D-300.75** *(architect ruling)*: The projection runs on the actions of the hook's `on` and
  nowhere else. On an action whose writer writes the core key it derives. On one whose writer does
  not, a slot value with a defined projection is refused with `422 FIELD_SLOT_INPUT_INVALID` at the
  slot's path, so a slot value is never stored without its projection. In the example overlay this
  refuses a dispatch policy on `organization.create`, which does not write `fulfilmentStrategy`.
  A `ruleCheckOnly` writer carries no `extensions`, and the seal refuses `derivedInput` on one.
  Writers of the core key outside `on` are D-300.80's (R-33.4, R-33.9).
- **D-300.76** *(architect ruling)*: Two projections onto one `<fieldSet>.<key>` are refused at
  composition (`projection-conflict`), whether they come from one module or two, whatever their
  `on` and their modules' presence (R-33.5).
- **D-300.77** *(architect ruling)*: Audit needs no new field. The derived value enters the input
  before `run`, so the owner's own audit state names the core key in `changedFields` when its value
  changed and does not name it otherwise, in the one entry that also names the slot key under
  `extensions` (R-33.6).
- **D-300.78** *(architect ruling)*: A slot module that is off derives nothing and checks nothing
  (presence per Command). The core field is written as in bare core, and switching the module back
  on rewrites nothing (XVII). A slot write whose projection changes the core value needs both the
  slot's `writePermissions` code and the core field's effective `writePermission`. The agreement
  check reads the stored slot value whatever the actor's module `readPermission` (#2078), and its
  refusal carries no value (R-33.7).
- **D-300.79** *(architect ruling)*: `expectFieldSetWriters` stays synchronous. For a `derivedInput`
  writer the kit checks only what needs no `run`: the Command has `fieldInput`, `sent()` answers
  the case's `derived.sent` (no key omitted, none outside the field set), and
  `derive(derived.refuses)` throws. The case's `derived` is required for such a writer. That
  `derive` reaches the projection's `after` and `changed` is proven by the owner's Command test,
  which runs the Command (T156). Making the helper asynchronous and adding an asynchronous sibling
  are rejected (R-33.8).
- **D-300.80** *(owner ruling, 2026-12-01, answering OQ-2080-1, option (b))*: At boot, the form
  registry seal refuses a slot projection unless every other writer of its core key is listed. A
  writer of the key outside the slot hook's `on`, any registered field-set writer whether hookable
  or rule-check-only, must appear in a new `unprojected: [{ action, reason }]` on the projection
  declaration (`projects`), and `reason` is a required, non-empty string. Two new seal refusals:
  `projection-unlisted-writer` (a writer of the core key is neither in `on` nor in `unprojected`)
  and `projection-unprojected-unknown` (an `unprojected` action is not a writer of that key, or is
  already in `on`). The divergence report lists each `unprojected` entry with its reason, so the gap
  is declared and visible. Nothing is refused at run time: those writers, such as
  `organization.merge.start` and `organization.merge.finalize`, behave as before (R-33.9).

### Phase 12 architect rulings *(D-300.83 to D-300.92, 2026-12-02, raised by WP-P7)*

None of these changes an owner answer, so none needs one. They are how FR-123 is built. The
reasoning and the rejected alternatives are in R-35. Before them, no member override reached a
form: the effective forms emitted declared keys only, the seal applied a member override to no form
unless it named `forms`, and a member anchor was refused at composition and dropped on the operator
layer.

- **D-300.83** *(architect ruling, raised by WP-P7)*: A family member is served in a new additive
  list, `forms[].members`, not in `forms[].fields`.
  - `fields` keeps one entry per declared key, and `section` and `order` stay a total order of the
    form's declared keys.
  - A member entry has no `section` and no `order`. It is rendered wherever its family's item is
    laid out, and its place among its siblings is the consumer's (D-300.85).
  - An entry carries `key`, `family`, `label`, `help`, `position`, `overriddenBy` and
    `operatorKinds`, and `validation` from WP-P7b (D-300.88).
  - A member is listed when a present code override or an operator row in force sets a kind on it
    for this form, and only when the form shows its family. The list is absent when no member has
    one, so a response with no member override is byte-identical and keeps its `ETag`.
  - The `GET /api/v1/admin/form-extensions` report lists member overrides too, as an additive
    `members` list on the family's field entry (`form-extensions-screen.md` §2).
  - Both are `minor` contracts changes (R-35.1).
- **D-300.84** *(architect ruling, raised by WP-P7)*: A member override with no `forms` applies to
  every form that shows its family, as an override of a declared key applies to every form that
  shows the key. `seal.ts` compares the form's keys with the declaration's key (`attributeValues.*`),
  not with the member key. This is how `check:admin-forms` already reads a slot anchored on a member
  (`field-slots.md` §6) (R-35.2).
- **D-300.85** *(architect ruling, raised by WP-P7)*: A member's `position` orders it among the
  members of its own family, and does nothing else.
  - **What is admitted.** `before` or `after` naming another member of the same family. The seal and
    the operator `set` refuse a member `position` that names a `section` (`unknown-section`), or
    that anchors on a declared key, on a member of another family, or on itself (`unknown-field`). A
    declared key anchored on a member is refused as before (`unknown-field`). Neither checks that
    the member exists, because members are data (FR-123).
  - **What is served.** The server chooses the position in force as it does for a declared key: the
    operator's when its row names a sibling, sorting as module `custom_fields`, and otherwise the
    code override's, with its module. A stored row whose member position cannot be honoured is
    dropped from the served position (`position-fallback`).
  - **Where it is applied.** In the consumer, which alone knows the live members. It calls the
    contracts' `applyFieldMoves` once, over one section holding the live members in the host's base
    order, with the served positions as moves. The admin kit's `declaredFamilyMembers` does this, so
    there is no second copy of §5 step 1 (D-300.14). `applyFieldMoves` ignores a move whose key or
    anchor is not live, and the consumer reports it (D-300.86).
  - **Slots.** An operator row on a slot may anchor on a member of a family the form shows, as a
    code slot may (`field-slots.md` §6). The slot is placed around the family's item. On
    `product.edit`, D-300.82 then moves it after the last Details field.
  - **The editor.** The base order is the order of `data.attributes`, which is the attribute set's
    order. Members never leave the Attributes tab (R-35.3).
- **D-300.86** *(architect ruling, raised by WP-P7)*: "No longer exists" is judged against every
  live attribute definition, not against the product's attribute set.
  - **Dormant, not missing.** A member whose attribute exists but is not in this product's set is
    dormant on that product. Nothing is rendered for it and no notice is shown. A member override is
    per attribute, and most products do not carry most attributes.
  - **The editor.** A member is live on the product when its key is in `data.attributes`. For each
    member key that a served entry names, as its target or its anchor, and that is not live, the
    editor asks `GET /api/v1/admin/catalog/attributes/:idOrKey` once per editor session. A `404`
    means the attribute no longer exists. Any other failure means "unknown", which gives no notice.
    No request is made when every named member is live.
  - **The operator screen.** The owner of a field set may register a source of the live members of
    each family it declares (`FieldSetRegistration.familyMembers`, beside its writers). `catalog`
    registers one for `attributeValues.*`, which reads the keys of the attribute definitions.
    `FormLayoutRegistry.liveFamilyMembers(formId, rows)` (optional; it reads only `rows` on `formId`) asks it only when the form has a row on a member,
    and `layoutForm` takes the answer as an optional third argument.
    - A member row whose member is not live is `orphaned`.
    - A member row anchored on a member that is not live carries `position-fallback`.
    - With no source, or when the source fails (logged, fail-open), member rows are judged as before.
  - **Not in the effective forms.** They do not judge existence, so their memo key is unchanged
    (R-35.4).
- **D-300.87** *(architect ruling, raised by WP-P7)*: The editor reports ignored members in the
  existing per-tab notice (`product-form-layout-notice`), and the Attributes tab now mounts it.
  - On the Attributes tab it adds one line per member override whose attribute no longer exists,
    and one line per member whose anchor no longer exists, under their own lead sentence.
  - It also lists the family's own item when a `position` moved it to another tab (D-300.82).
  - Each tab still shows at most one notice (R-35.5).
- **D-300.88** *(architect ruling, raised by WP-P7)*: WP-P7 is two merge requests, in this order.
  - **WP-P7a (presentation; T065 to T065e, T066)**: D-300.83 to D-300.87, D-300.89's label and
    help, and the adoption of `ProductAttributesTab.tsx`.
  - **WP-P7b (server rules; T113, T113a)**: `changedAttributeKeys`, the language-map projection, the
    widening of `attributeValues.*` to `validation`, D-300.89's refusal, and `members[].validation`
    served from the member's present contributions.
  - Plan row 7's "`product.attribute_values.rename_key` writer" is withdrawn: D-300.50 keeps
    `renameValueKey` a `foreign` ledger entry (R-35.6).
- **D-300.89** *(architect ruling, raised by WP-P7)*: The family's own key takes `label`, `help`
  and `position` as a whole-section composite does under D-300.81.
  - **Label and help.** On `attributeValues.*` they are the attribute grid's heading and its
    one-line description. With neither set, nothing is rendered for them, so FR-125's snapshot holds.
  - **No cascade.** They do not apply to members. Each member's label is its attribute
    definition's, unless a member override sets one.
  - **Validation (WP-P7b).** Once the family accepts `validation`, the seal refuses an override
    whose target is the family's own key and that sets `validation` (`override-not-accepted`, with
    the remedy "target `attributeValues.<code>`"). Members' types are data, and the field-rule
    check reads a value only at the key a rule names. No projection has a value at
    `attributeValues.*`, so a family-wide bound would bind nothing, and a family-wide `required`
    would refuse every create (R-35.7).
- **D-300.92** *(architect ruling, raised by the WP-P7b review, PR #2153)*: A family member's
  `validation` takes no `required`. The seal refuses an override whose target is a member
  (`attributeValues.<code>`) and whose `validation` sets `required`, with `override-not-accepted`
  and the remedy "make the member required where its owner keeps that, for an attribute its
  Required setting on the attribute set". `minLength`, `maxLength`, `pattern` and `format` are
  accepted as before.
  - **Why.** Whether a member applies to a record is data. A product whose attribute set lacks the
    attribute projects the member as absent, and a create holds every rule in force (D-300.11), so
    a member `required` would refuse every create, API-key upsert and duplicate of such a product,
    and the editor cannot add the key (`ATTRIBUTE_VALUE_REJECTED`). The owner already binds
    set-scoped presence through the attribute's Required flag.
  - **Rejected.** *A per-member applicability predicate or an out-of-set mark on the projection*:
    it duplicates the attribute's Required flag, needs the set's codes in the hook data, and adds a
    platform projection field for one owner.
  - **Changed members.** `changedAttributeKeys` compares values canonically, so key order is no
    change. A changed member is held across all its languages: the member is one key (D-300.35).
  - **Types.** A length or pattern bound binds text values only; a number, boolean or date member
    is never held to one. This is documented, not warned at the seal: attribute types are data.

### Field-set rules architect ruling *(D-300.90, 2026-12-02, raised by issue #2115)*

This does not change an owner answer, so it needs none. The reasoning and the rejected alternatives
are in R-36.

- **D-300.90** *(architect ruling, issue #2115, option (b) narrowed)*: The effective forms carry,
  beside `forms`, an optional `fieldSets`: one entry `{ id, fields }` per field set whose owner is
  effectively present, listing each core key on which at least one server-enforced kind is in
  force, `{ key, validation?, requiredWhen?, writePermission?, overriddenBy }`. The values are
  exactly the ones `forms[].fields` carries for the same key: the merged conjunction of present
  modules' tightenings, the disjunction of their `requiredWhen` (several are served as one
  `{ any: [...] }`, so the field is required when any of them holds), and the owner's or else the
  deployment's `writePermission`. `overriddenBy` lists only the server kinds. The operator layer
  adds nothing (D-300.6), and presentation kinds are never served here. A set with no such key has
  no entry, and the key is absent when no set has one. Slot keys are never listed: a slot's write
  permission is the per-form `slotPermissions` (D-300.91). `fieldSets` is computed in the same
  build, under the same memo, `ETag` and provider as `forms`. The admin kit exposes it as
  `useEffectiveFieldRules(fieldSetId)`, for a surface that edits a field set's core keys without
  being a declared form. Such a surface works out read-only from its own session permissions and
  checks the client rules with `clientFieldViolations` over the keys it holds. It evaluates a
  `requiredWhen` only when every leaf names one of those keys, and otherwise leaves it to the
  server. The first consumer is the organization member dialog, for `customer_account` `email`,
  `firstName` and `lastName`. FR-083 is unchanged; the declared member form (option (a)) is
  rejected in R-36. *Amended by D-300.94:* each field also carries `requiredWhenConditions`, one
  condition per present module's contribution, and the combined `requiredWhen` is deprecated. A
  surface applies the "every leaf names one of its keys" rule to each served condition on its own.

### Issue #2129 architect ruling *(D-300.94, 2026-12-02, raised by issue #2129)*

This does not change an owner answer, so it needs none. The reasoning and the rejected alternatives
are in R-38.

- **D-300.94** *(architect ruling, issue #2129, option (a))*: The effective forms serve, on each
  field in `forms[].fields` and `fieldSets[].fields`, `requiredWhenConditions`: every present
  module's `requiredWhen` on that key, one per contribution, in module order, each exactly as
  declared and without de-duplication; absent when none is in force. The combined `requiredWhen`
  stays, deprecated since 0.114.0: a single contribution as declared, several as `{ any: [...] }`.
  It is left out when that combination would break `FieldConditionSchema`'s depth or leaf caps,
  since wrapping adds a level and sums the leaves; composition no longer refuses such contributions
  (`override-conflict`), because each is within the caps on its own. The admin kit reads
  `requiredWhenConditions`, or, from a server that serves no list, the combined key as one
  condition. On an edit it holds a condition when the field was touched or when a field that
  condition reads changed, as the server's check does (D-300.11, FR-045), and requires the field
  when any held condition is true. A surface under D-300.90 judges each condition on its own.

### T072 architect ruling *(D-300.93, 2026-12-02, raised by T072)*

- **D-300.93** *(architect ruling, raised by T072)*: A bulk-import row that a field rule refuses
  carries the rule's `details[]` (path, code, params) on its row error, with
  `code: 'FIELD_RULE_VIOLATION'` and, where a cell maps to the path, the CSV `column`, as an
  additive optional `details` on `BulkImportRowError`. It is not listed in `fieldErrors`, which
  reports a refused cell whose row still applied; a rule refusal writes nothing for the row
  (SC-002, US scenario 4; R-37). **Amended by D-300.95:** ~~A dry run does not hold field rules:
  `importProducts` with `dryRun` plans the rows (`planScopedImport`) without running the Command,
  so the field-rule check, a `beforeCommit` hook, never runs and *Check file* passes a row the real
  import refuses. This is a known limit, not part of this ruling.~~ The dry run now runs the
  field-rule check; what it still does not hold is stated in D-300.95.

### Issue #2156 architect ruling (D-300.95)

*(2026-12-03, raised by issue #2156.)* This does not change an owner answer, so it needs none. The
reasoning and the rejected alternatives are in R-39.

- **D-300.95** *(architect ruling, issue #2156, option (1))*: The products import's *Check file* dry
  run runs the platform's field-rule check itself, and reports a refused row exactly as the real
  import does: a row error with D-300.93's `code` and `details[]` (each with its CSV `column`), and
  no `fieldErrors` for the row.
  - **Platform.** The public `CommandBus` gains an additive method,
    `checkFieldRules(probe: FieldRuleProbe): Promise<void>`, and the
    `@endora-commerce/platform/commands` barrel exports it with its `FieldRuleProbe` type
    (`action`, optional `hookAction`, `objectType`, `objectId`, `data` — what the Command's
    `hookData` would return — and optional `buyerSelfService`). There is no new port and no new
    subpath. It repeats `execute`'s order up to the check, and does nothing else: resolve the actor,
    failing closed without a tenant; check `hookAction`; refuse an undeclared `buyerSelfService`;
    run the projection step's `derive` with no extensions and, where that derives a run, its
    agreement check on a non-transactional read fork; then run the field-rule check of the hook
    key, given the projection. It runs no `admit`, no module hook, no audit entry, no outbox row
    and no event. A refusal is the `HttpError` the real run throws: `422 FIELD_RULE_VIOLATION` or
    `403 FIELD_WRITE_FORBIDDEN`.
  - **Catalog.** `scoped-values-import.ts` builds one plan for both paths, `planImport`: the
    loaded state, `planIntegrationCells`, `withoutUnchangedCells`, then the hook scopes.
    `runScopedImport` and `planScopedImport` both use it, so the dry run drops unchanged cells as
    the Command does. An unchanged re-import of a value stored before the rule existed is therefore
    not refused (D-300.11, FR-114). `planScopedImport` asks `checkFieldRules` for
    `product.scoped_values.import` with that hook data, inside the same `try` as the real run, so
    `ruleRefusalOf` builds the row error. Where the Command would apply nothing, it throws
    `NothingApplied` before `beforeCommit`; in that case the check is skipped.
  - **import_export.** The products adapter and `ImportReport.errors` pass `code` and `details`
    through. The admin *Check file* result labels each detail's column with the `_lifecycle`
    `fieldRules.<code>` sentence. It prefers `code` over parsing `reason`. It shows a fixed note:
    the check applies field rules, and checks of other modules run only on import.
  - **Stated limits.** The dry run still does not run other modules' `beforeCommit` hooks. It
    does not ask `admit` middleware. It does not check URL-key availability: a taken key is
    reported as `URL_KEY_TAKEN` on the real run only.

### Issue #2023 architect ruling (D-300.96)

*(2026-12-17, raised by issue #2023.)* This does not change an owner answer, so it needs none. The
reasoning and the rejected alternatives are in R-40.

- **D-300.96** *(architect ruling, issue #2023; amends D-300.33's WP-E3 consequence and R-26.8)*:
  `customer_account.register_standalone` and `customer_account.register_social` write the account
  through a child `customer_account.create`, as `organization.register` does, and are no longer
  writers of the `customer_account` field set.
  - **Order.** The caller prepares the creation outside the transaction (the password is hashed
    there, and the account id assigned). The root then runs `organization.personal.provision` for
    the prepared id, and then runs the prepared `customer_account.create` with the personal
    Organization and its *Administrator* role, both as its children on its one transaction.
    `register_standalone` keeps its own e-mail pre-check, so a taken address is refused `409`
    before anything is provisioned.
  - **Field rules.** The child is the registered writer, so the field-rule check runs on it. It
    carries no `buyerSelfService` grant of its own and inherits the root's through the bus lineage,
    so the callers bound are the same as before: the storefront registration and the federated
    sign-in are skipped, a system `createStandalone` that does not declare the claim is bound.
    The two registrations leave `customerAccountFieldSetRegistration.writers`, and
    `customer_accounts` lists no `ruleCheckActions`. `buyerSelfServiceActions` is unchanged.
  - **Hooks.** A module's `customer_account.create` hooks run on both registrations: a
    `beforeCommit` refusal rolls back the account and its personal Organization, and each
    present `afterCommit` handler gets an outbox row whose `organizationId` is the personal
    Organization. The registrations stay not hookable; `createStandalone`'s `extensions` are not
    forwarded to the child.
  - **Audit-log entries.** The child records its `customer_account.create` entry beside the
    root's, with the same request id. Only the root's entry carries `buyerSelfServiceCaller`
    (issue #2250).
  - **Password.** A preparation may say that no password was chosen (module-local,
    `{ passwordChosen: false }`), and the federated sign-in's account keeps `passwordSetAt` null
    (issue #222). The published `CustomerAccountCreatePreparation` is unchanged.

## User Scenarios & Testing *(mandatory)*

### User Story 1: A module adds its own field to a core form (Priority: P1)

A module author, whether a core module, an installed package or a deployment's overlay module,
contributes a field to the organization form, for example an "ERP customer number" placed after the
tax ID. The value is stored in the module's own side table and saved by the form's one Save, in the
same transaction as the organization.

**Why this priority**: This is the most common request, and the other stories build on its
machinery: declared field keys, the layout engine and the `extensions` write path.

**Independent Test**: A fixture overlay contributes one slot field to `organization.edit` and
`organization.create`. An operator creates an organization with the field filled and then edits
it. The side-table row exists after create, the audit entry lists the field name, and switching the
module off removes the field without changing anything else.

**Acceptance Scenarios**:

1. **Given** a module that declares a slot anchored `after: taxId` on the organization field set and
   a `beforeCommit` hook on `organization.create` and `organization.admin_patch`, **When** an
   operator opens the create form, **Then** the field renders directly after the tax ID, with its
   label taken from the contributing module's own bundle.
2. **Given** that form filled in, **When** the operator saves, **Then** one request carries the core
   fields and `extensions.<moduleId>`, one Command writes the organization and the side-table row,
   and one audit entry records `extensions.<moduleId>.changedFields`.
3. **Given** a value the module's schema refuses, **When** the operator saves, **Then** nothing is
   written, and the error appears on the slot field.
4. **Given** the contributing module is switched off, **When** any operator opens the form, **Then**
   the field is absent, the request carries no `extensions.<moduleId>`, and the organization's
   create, update, response and audit entry are byte-identical to a deployment without the module.
5. **Given** two modules anchored `after: taxId` with the same weight, **When** the form renders,
   **Then** the order is the documented tie-break (module id, then field key) on every render and
   every process, and the form-extension check reports the pair as `ambiguous-slot-order`.
6. **Given** a slot anchored on a key the field set does not declare, **When** the admin build or
   `endora generate` runs, **Then** it refuses with `unknown-anchor`, naming the field set, the key and
   the declared keys.

---

### User Story 2: A deployment adapts a core field within what the field accepts (Priority: P1)

A deployment's overlay module relabels "Tax ID" to "NIP", adds help text, moves "Parent
organization" into another section, hides an optional field it never uses, and makes an optional
phone field required with at most 20 characters.

**Why this priority**: It is the second half of the issue's core need. Without it, field slots
leave every core field as it is.

**Independent Test**: The fixture overlay declares five overrides on the organization field set.
The form renders them. An API `PATCH` that breaks the tightened rule is refused with the same field
error the form shows. Switching the overlay module off restores the core form and the core rules.

**Acceptance Scenarios**:

1. **Given** an override `label` on `taxId` whose key is in the overlay's own bundle in `en` and
   `pl`, **When** an operator opens either organization form, **Then** the label is the overlay's
   text in the operator's language.
2. **Given** an override `hidden` on a field the field set declares required, **When** the platform
   composes, **Then** composition is refused with `hidden-required-field`, naming the field set, the
   field and the module.
3. **Given** an override of a kind the field does not list in `accepts`, **When** the platform
   composes, **Then** composition is refused with `override-not-accepted`, listing what the field
   accepts.
4. **Given** a tightened rule `required` plus `maxLength: 20` on an optional field, **When** an
   operator saves the form without it, a script calls the admin API without it, an import row lacks
   it, or a port call omits it, **Then** each is refused with `422 FIELD_RULE_VIOLATION`, naming the
   field, in the caller's language, and nothing is written.
5. **Given** an override that loosens a core rule, such as a `maxLength` above the core maximum or an
   option outside the core enum, **When** the platform composes, **Then** it is refused with
   `override-loosens-rule`.
6. **Given** two modules of one deployment overriding the `label` of one field, **When** the platform
   composes, **Then** it is refused with `override-conflict`, naming both. Two tightened validation
   rules on one field compose by conjunction, and a pair that no value can satisfy is refused with
   `override-contradiction`. *Note (issue #2030):* which pairs that covers is `contracts/field-rules.md`
   §1, as #2030 amended it. Several formats or several patterns on one field are not refused: each
   holds on its own, and whether a value can pass them all is not decided at composition.
7. **Given** a `hidden` or `readOnly` override, **When** an API caller writes that field, **Then** the
   write is accepted exactly as core accepts it. Hiding and read-only are presentation and never
   access control (FR-062).

---

### User Story 3: A deployment replaces a field's input control (Priority: P2)

A deployment renders a customer's phone with the platform's `tel` control and a contact address with
`email`. It also tries to put a `number` control on a string field.

**Why this priority**: The value is high and the cost is low once overrides exist. It is a P2
because the field must accept the `control` override first.

**Independent Test**: Overrides `control: 'platform.tel'` on a string field and `control:
'platform.number'` on another string field. The first renders and enforces the `tel` format on the
server. The second is refused at composition.

**Acceptance Scenarios**:

1. **Given** a string field that accepts `control`, **When** a deployment overrides it with
   `platform.email`, **Then** the form renders the e-mail control, and every write path refuses a
   value that is not an e-mail address with `422 FIELD_RULE_VIOLATION` (code `format`).
2. **Given** a string field, **When** a deployment overrides it with `platform.number`, **Then**
   composition is refused with `control-type-mismatch`, naming the control's output type and the
   field's value type.
3. **Given** a control a module contributes, declared with an output type and a format that its
   backend registers a validator for, **When** a deployment selects it, **Then** it renders, and the
   server enforces the format. A control that claims a format no validator is registered for is
   refused at composition with `format-without-validator`.
4. **Given** the module that contributes a selected control is switched off, **Then** the field falls
   back to its core control, and the format that control implied is no longer enforced. The override
   behaves as if the module were not installed.

---

### User Story 4: Field behaviour holds on every write path (Priority: P2)

A deployment masks a postal code as `NN-NNN`, pre-fills a field from another field, shows "Reason"
only when status is `blocked`, and makes "Reason" required in that case.

**Why this priority**: Behaviour without a server counterpart creates the drift the issue
criticises in Magento and Sylius. The rule that it must hold on the server is the point of the story.

**Independent Test**: The overlay declares a `requiredWhen` rule on a core field and a mask on
another. An API write that breaks `requiredWhen` is refused, and the masked value is stored as the
control emitted it.

**Acceptance Scenarios**:

1. **Given** `visibleWhen: { field: 'status', op: 'equals', value: 'blocked' }`, **When** status is
   anything else, **Then** the field is not rendered, and its value is not sent, so the stored value
   is kept.
2. **Given** `requiredWhen` with the same condition, **When** any write path saves `status: blocked`
   without the field, **Then** it is refused with `FIELD_RULE_VIOLATION` (code `required`). The form
   evaluates the same condition with the same evaluator and shows the error before it submits.
3. **Given** a derivation that pre-fills field B from field A, **When** the operator has not edited
   B, **Then** B follows A in the form. The server does not recompute B. A derivation is a suggestion
   and not an invariant (R-11). An invariant is a validation rule.
4. **Given** a mask with an accompanying `pattern`, **When** an import writes a value that breaks
   the pattern, **Then** it is refused. A mask without a `pattern` constrains the UI only, and the
   override declaration says so (FR-044).

---

### User Story 5: A deployment changes a core field's value type through the replacement pattern (Priority: P2)

A deployment needs a core field's value as a structured value, for example a free-text "Industry"
as a select from the deployment's own list, or a single text as two parts. It follows the documented
**field replacement pattern** (`contracts/field-replacement-pattern.md`). It does not change the
core type.

**Why this priority**: It closes the most common reason for forking a core form. The cost is
documentation, a worked example and one platform mechanism, the slot projection (FR-017,
D-300.71). Without the mechanism the hidden core field goes stale, because the form never submits
it.

**Independent Test**: The example overlay applies the pattern to one optional core field. The core
field is hidden. The new field is slotted where the core field was and stored in the overlay's side
table. The platform fills the core field with the projection, so core search and export keep
working. An API write whose core value disagrees with the projection is refused.

**Acceptance Scenarios**:

1. **Given** the pattern applied, **When** an operator edits the record, **Then** they see one field,
   the new one, in the core field's place.
2. **Given** the projection declared, **When** the record is saved with the new value only, **Then**
   the core field holds the projection of the new value, written in the same Command, and the one
   audit entry names the core field in `changedFields` when its value changed (D-300.77).
3. **Given** the projection declared, **When** an API caller sends the core field with a value that
   disagrees with the projection of the new value it also sends, or sends the core field alone and
   it disagrees with the stored new value, **Then** the write is refused with the overlay's own code
   at the core field's path, and nothing is written. A matching value is accepted (D-300.74).
4. **Given** a rule on the core field (for example a `writePermission` the operator lacks), **When**
   the operator changes the new value so that its projection changes the core value, **Then** the
   write is refused as a write of the core field would be, and the refusal is shown on the new field
   (D-300.73, D-300.74).
5. **Given** the overlay module switched off, **When** the core field is written, **Then** it is
   written as in bare core, and nothing is derived or checked (D-300.78).
6. **Given** a required core field, **When** a deployment tries the pattern, **Then** `hidden` is
   refused (FR-021). The guide shows the required-field variant instead: the core field is read-only
   and derived from the new field, and it is not hidden. The server projection derives the same
   value, so the client's derived value is accepted when it matches.

---

### User Story 6: Who may do what is enforced, not documented (Priority: P1)

A core module may contribute fields only to its own forms or by an owner's invitation, which the
field set is. An installed package may contribute slot fields, and it may override another module's
field only under a deployment grant (D-300.2). A deployment may override any core field within
`accepts`. A field may require a write permission, which the server enforces.

**Why this priority**: The trust tiers are what make US1 to US5 safe to offer at all.

**Acceptance Scenarios**:

1. **Given** an installed package that declares `formOverrides`, **When** the deployment's
   `divergence.ts` grants it no override on that field set, **Then** composition is refused with
   `PackageFormOverrideNotGrantedError`, naming the package, the field set and the grant field.
2. **Given** a core module that declares an override on another module's field set, **When** the
   platform composes, **Then** it is refused with `foreign-override`. Core changes another core
   module's form by editing the owner, never by overriding it.
3. **Given** a field with `writePermission: 'customers:credit'`, **When** an admin without that code
   changes the field through the form, the API or an import, **Then** the write is refused with
   `403 FIELD_WRITE_FORBIDDEN`, naming the field. The form renders that field read-only for that
   admin. An unchanged value in the same request is not a refusal.
4. **Given** the deployment's overrides, **When** the divergence report is generated, **Then** it
   lists each override with the module that declared it, the field it targets, its kind and the
   deployment's reason.

---

### User Story 7: An operator can see how a deployment changed a form (Priority: P3)

A platform administrator opens *Platform → Form extensions* and sees, for each declared form, its
fields, the active overrides with their module and origin, and the slot fields with their module.
A module that is switched off shows as "switched off".

**Acceptance Scenarios**:

1. **Given** `platform.modules.read`, **When** the administrator opens the screen from the sidebar
   or with ⌘K "Form extensions", **Then** it lists every declared form, read-only.
2. **Given** a module that declares an override and is switched off, **Then** its override is listed
   as switched off, and the form renders without it.
3. **Given** a form whose field set's owner, or whose declaring module, is switched off, **Then** the
   form is still listed, with its fields and overrides, and marked as not rendered, naming the
   module (D-300.68).
4. **Given** a module that contributes a slot field and is switched off, **Then** its slot field is
   listed under the form as switched off.

---

### User Story 8: A business operator adjusts a form's presentation at run time (Priority: P2)

An administrator holding `custom_fields:forms` opens *Custom fields → Form layout*, picks
"Organization: edit", relabels "Tax ID" in English and Polish, moves "Parent organization" into
another section, hides an unused optional field, and marks a field read-only. No deploy is needed.
Each change is an audited Command and can be undone.

**Why this priority**: D-300.6. It lets the business tune a form without a developer. It is a P2
because the mechanism (US1, US2) has to exist first.

**Independent Test**: Through the screen, relabel, move, hide and set read-only on four fields of
`organization.edit`. The form shows the changes in every running process within the invalidation
bound. An API write to the hidden and the read-only field is accepted unchanged. Undoing the Command
restores the previous layout.

**Acceptance Scenarios**:

1. **Given** a field whose `accepts` lists `label`, **When** the operator saves a relabel, **Then** the
   form shows it in the operator's language. A relabel MUST carry text for every supported admin
   language. The screen refuses to save with one language missing.
2. **Given** a field that core declares required, **Then** the screen offers no *Hide* control. A
   request that tries anyway is refused with `422 FORM_LAYOUT_OVERRIDE_INVALID` (code
   `hidden-required-field`).
3. **Given** a deployment-code override that already sets the label, **When** the operator opens the
   field, **Then** the screen shows the code value as the current default, names the deployment module
   that set it, and lets the operator override it. *Reset* returns to the code value, not to core.
4. **Given** a deployment-code override that hides a field, **Then** the screen shows the field as
   hidden by the deployment, and the operator cannot unhide it.
5. **Given** a field that does not accept `position`, **Then** the field cannot be dragged.
6. **Given** an operator without `custom_fields:forms`, **Then** the screen is read-only. The write
   routes answer `403`, and the palette action "Form layout" is hidden.
7. **Given** an operator override on a field whose host module is switched off, **Then** the screen
   lists the override as belonging to a switched-off module and keeps it. Switching the module back
   on restores it.
8. **Given** an operator override on a key that the owner renamed (an alias), **Then** at the next
   boot the platform rewrites the override to the live key with an audited system Command. After the
   alias is removed, a row that still names it is shown as orphaned, ignored by the form, and can be
   deleted.

---

### User Story 9: Every adopted host declares its writers (Priority: P1)

`customer_accounts`, `crm` and `catalog` publish hookable actions for the Commands that write their
field sets. Field-rule checks and slot hooks can then reach every write path, as they do for
`organizations` and `projects` (D-300.5, FR-110).

**Acceptance Scenarios**:

1. **Given** the published refs, **When** a module registers a `beforeCommit` hook on
   `customer_account.update_profile`, `crm.opportunity.update` or `product.update`, **Then** it runs
   inside the Command and can veto the write, under 176's semantics.
2. **Given** a write that a stored-revert undo reverses, for example each product write of a product
   bulk edit, **Then** it runs under its own action, which is not hookable (176 §6). That action is
   registered as a **rule-check-only writer**, so a tightened rule still binds it, while module and
   slot hooks cannot attach to it (FR-113, D-300.8).
3. **Given** a module with a `beforeCommit` or `afterCommit` hook on `product.update`, **When** an
   operator bulk-edits products and then undoes the edit, **Then** the hook runs for neither. Each
   product write and each undone product emits `product.updated.v1` (D-300.8).

---

### User Story 10: The product editor adopts without a rewrite (Priority: P1)

The product editor adopts section by section. Its existing `EditorField` renderers, including scope
handling, are kept inside `DeclaredFormSection`. The `product.editor.field.after` mounts stay where
they are, with the same props. The four PIM modules render their protection toggles unchanged
(FR-082, FR-120 to FR-127).

**Acceptance Scenarios**:

1. **Given** no override and no slot, **When** the adopted editor renders at any scope, **Then** its
   accessible structure (the roles, names and order of the fields, sections and zone mounts) equals
   the pre-adoption snapshot.
2. **Given** a deployment override relabelling `name`, **When** the editor renders at a channel
   scope, **Then** the label applies at every scope, and scope inheritance is unchanged.
3. **Given** a tightened `maxLength` on `name`, **When** any writer saves a scoped value over the
   limit, at any scope, **Then** it is refused. A tightened `required` binds the global value only,
   because an absent scoped value means the value is inherited (FR-124).

---

### Edge Cases

- **A slot anchored on a field that an override hides.** The slot renders in the hidden field's
  place. This is how the replacement pattern positions its field (R-4).
- **A section-anchored slot in a section an override emptied.** The section renders when it holds at
  least one visible field, so the slot keeps it visible.
- **An override that moves a field into a section another form of the field set lacks.** Refused at
  composition with `unknown-section`. Sections are declared per form.
- **A condition that names a field another module contributes.** Refused with
  `condition-foreign-field`. A condition may name core fields of the field set and the declaring
  module's own slot fields, which are the only values the server-side check can see (R-11).
- **A field whose declared writers do not all project it.** That field cannot accept `validation`,
  `requiredWhen` or `writePermission`. An `accepts` list that names one of them is refused on the
  owner's side with `accepts-unenforceable` (`contracts/form-field-declaration.md` §3), because the
  platform cannot enforce the rule on every write.
- **A switched-off slot module whose operator still has the form open.** Save answers
  `422 COMMAND_EXTENSION_UNCLAIMED` for that key. The form refreshes presence, drops the field with
  the notice the save session already shows for a switched-off participant, and keeps the operator's
  other changes staged.
- **A deployment that tightens `required` on a field that existing records lack.** The rule does not
  apply retroactively (D-300.4). A write that does not touch the field succeeds, and a write that
  clears it is refused.
- **Buyer self-service writes, such as storefront registration.** Not bound (D-300.3). An anonymous
  registration runs under a `system` actor, so its root Command declares `buyerSelfService: true`
  and its children inherit it (D-300.10).
- **A deployment adds `maxLength` to a field that existing records exceed.** An update that does not
  touch the field succeeds. An update that sets it must satisfy the rule (D-300.11).
- **An operator and a deployment override set the same label.** The operator's wins. Reset returns to
  the deployment's value (FR-094).
- **An operator override survives a deploy that removes `label` from a field's `accepts`.** The
  removal goes through a deprecation release (R-2). In the removal release, the row is ignored and
  shown as `no-longer-accepted`.
- **A field key renamed by its owner.** The old key remains a deprecated alias for one release, and
  overrides and anchors on it are warned (FR-071).
- **A product field with keys from a family (`attributeValues.<key>`).** An override or anchor may
  name one member of the family, for example `attributeValues.color`. The member is validated against
  the attribute definitions at render time and in the operator screen, not at composition, because
  attributes are data (FR-123).

## Requirements *(mandatory)*

### Field sets and forms

- **FR-001**: `@endora-commerce/contracts` MUST publish `defineFieldSet` and `defineAdminForm`
  (`contracts/form-field-declaration.md`). A **field set** belongs to one host entity of one owning
  module. It declares field keys, each with a value type, required-ness, core bounds and `accepts`.
  An **admin form** names a field set, its sections in order, and the keys each section shows in
  order.
- **FR-002**: Field-set ids and form ids MUST be declared in the owner's contracts file beside the
  host's Zod schemas, and listed in the owner's manifest (`fieldSets`, `adminForms`). A form id the
  admin renders that no manifest lists, or a listed form no host renders, MUST be refused by the
  form-extension check (`unrendered-form`, `undeclared-form`), on `check:admin-zones`' terms.
- **FR-003**: Every declared field's value type and core bounds MUST agree with the host's write
  contract (the create and update body schemas). A test helper, `expectFieldSetMatchesSchemas`,
  holds the agreement in the owner's tests.
- **FR-004**: A host form that adopts a declared form MUST render its own fields through the
  admin-kit layout primitive (`DeclaredFormSection`, `contracts/field-slots.md` §3). That primitive
  applies the effective overrides, slots and conditions, so an adopting host does not implement any
  of them itself.
- **FR-005**: Field keys, section keys, field value types and `accepts` MUST be contract surface
  under `specs/conventions/contract-surface.md`, with the rows `contracts/form-field-declaration.md`
  §5 adds.

### Field slots

- **FR-010**: `AdminContributions` MUST gain `fields`. A slot field names the field set and,
  optionally, the forms. It also carries a module-local key, a value type, an anchor (a field key or
  a section key), a position (`before`/`after` for a field, `start`/`end` for a section), an integer
  weight, an optional `requiredPermission` for rendering, an optional `writePermission`, and a
  component factory. The key on the wire is `<moduleId>.<localKey>`. The module id is the registry
  entry's key and is never a declared field (D-142).
- **FR-011**: The layout order MUST be deterministic: core keys in declared order after overrides,
  then the slots on each anchor and position by `(weight, moduleId, localKey)`. A slot may anchor on
  a core key, a section, or a slot field of its own module. It MUST NOT anchor on another module's
  slot.
- **FR-012**: The form-extension analysis (`packages/cli/src/lib/admin-forms.ts`) MUST run in this
  repository as `check:admin-forms`, judged for bare core and for each deployment on disk, and in an
  instance from `endora generate`. It MUST refuse `unknown-field-set`, `unknown-form`,
  `unknown-anchor`, `foreign-slot-anchor`, `position-anchor-mismatch`, `duplicate-slot-key` and
  `slot-owner-not-a-dependency`. It MUST also refuse `required-not-fillable` for a field that is
  effectively required on a create form while read-only there with no derivation (D-300.12). It MUST
  report `ambiguous-slot-order` as a warning.
- **FR-013**: A slot field's value MUST travel in the host Command's `extensions.<moduleId>`, as an
  object keyed by local key. Every admin route body that runs a writer of a declared form's field
  set MUST accept an optional `extensions` object (at most 8 module keys) and forward it to the
  Command (D-300.57), which makes this feature the follow-up OD-178-6 named. A key no present hook
  module claims MUST be answered by the existing `422 COMMAND_EXTENSION_UNCLAIMED`.
- **FR-014**: The contributing module MUST write the value with a `beforeCommit` hook on the host's
  hookable actions, into its own side table (187) or its own D2 columns (178), and report the field
  names with `noteAuditChanges`. The platform MUST publish `fieldSlotHook(…)` on `./kernel`. It
  validates the slice against the module's Zod schema, refusing with `422 FIELD_SLOT_INPUT_INVALID`
  and paths `extensions.<moduleId>.<key>`. It enforces `writePermission`, writes through the
  module's callback, and notes the changes.
- **FR-015**: The form MUST read slot values from the host's admin detail read (D-300.1). A
  side-table loader MAY declare `adminReads: true`. Each adopting host's admin detail route MUST
  serve `?extensions=<moduleId>[,…]` from D2 columns or `adminReads` loaders, omitting an absent or
  switched-off module's key. A served module with no value for a record MUST answer `null` under its
  key (D-300.25). An `adminReads` loader's value MUST be an object keyed by field, or `null`
  (D-300.24). A module MUST NOT serve both D2 columns and a loader under one key on one host. That
  means both opting into `adminReads`, and composition refuses it at loader registration
  (`loader-and-columns-on-one-host`, D-300.22, D-300.23).
- **FR-016**: A slot field MUST NOT be a save-session participant. Its value is part of the host's
  one request, folded into the host part (`specs/conventions/module-admin-surfaces.md` § *Zone-panel
  editors save once*, item 3). On a host whose screen saves each fact on its own instead of through
  one Save (the Opportunity, `specs/158-crm-opportunity-inline-editing/`), each slot field
  inline-edits like a fact. Its own *Save*
  sends the host's update with `extensions` carrying that one key alone, under the host's
  concurrency token (D-300.59).
- **FR-017** *(issue #2080, D-300.71 to D-300.80)*: A slot module MAY declare, on its
  `fieldSlotHook`, a projection of one of its keys onto a core key of the field set
  (`contracts/field-slots.md` §4.1). The platform MUST then, in the host's own Command and before
  `capture` and `run`, set the core field to the projection of a slot value the write carries, so
  that the derived value is held to the field's effective rules against the actor (FR-041 to
  FR-045) and named in the one audit entry's `changedFields` when it changed. It MUST refuse, with
  the slot module's declared code at the core key's path, a write whose core value disagrees with
  the projection of the slot value sent, or, when none is sent, with the stored one, and MUST
  accept a matching value. It MUST refuse a slot value with a defined projection on an action
  whose writer does not write the core key. Composition MUST refuse two projections onto one core
  key, a projection onto a writer that has not opted in with `derivedInput`, and a projection that
  leaves a writer of its core key outside `on` unlisted in `unprojected` (D-300.80). A slot module
  that is off MUST derive and check nothing (XVII).

### Deployment field overrides

- **FR-020**: `ModuleManifestSchema` MUST accept `formOverrides`, an array of pure-data overrides
  (`contracts/field-overrides.md` §1). Each override targets one `fieldSet.fieldKey`, optionally
  narrowed to named forms, and carries any of `label`, `help`, `placeholder`, `position`, `default`,
  `readOnly`, `hidden`, `control`, `validation`, `visibleWhen`, `requiredWhen` and `writePermission`,
  plus a required `reason`.
- **FR-021**: Composition MUST refuse each of these, before the first module registers:
  `override-not-accepted`, `hidden-required-field`, `override-loosens-rule`, `override-conflict`
  (two modules set one presentation attribute of one field), `override-contradiction`,
  `unknown-field`, `unknown-section`, `control-type-mismatch`, `format-without-validator`,
  `condition-foreign-field`, `default-on-hidden`, `required-not-fillable` (a field that is
  effectively required on a create form while being hidden there; the read-only case is
  `check:admin-forms`', FR-012, D-300.12),
  `foreign-override`, `override-owner-not-a-dependency` and `rule-excludes-system-value` (a
  tightening rejects a value the field declares in `systemValues`, D-300.31). Each refusal MUST
  name the module, the field set, the field and the remedy.
- **FR-022**: The tightened `validation` vocabulary MUST be: `required`, `minLength`, `maxLength`,
  `min`, `max`, `pattern`, `options` (a subset of the core enum) and `format`. Each value MUST be
  checked against the core bounds, and only a narrowing is admitted.
- **FR-023**: `_lifecycle` MUST serve `GET /api/v1/admin/effective-forms` (D-300.9). It returns
  the effective overrides of every declared form, filtered by presence and computed from the
  composition (§2 of `contracts/field-overrides.md`). It is gated by an authenticated admin with no
  permission code, on `/api/v1/admin/module-presence`'s terms. It answers an `ETag` and
  `Cache-Control: private, no-cache` (D-300.21). The admin MUST take every override it renders from
  it and MUST NOT bundle a second copy. No form renders from any other read; FR-072's report read
  is not a rendering source (D-300.68).
- **FR-024**: The admin MUST refresh the effective forms whenever it refreshes module presence, and
  after any operator-layout write. The server MUST compute them per process from the composition, the
  effective presence and the operator layer. The memo MUST be invalidated by
  `b2b:form-layout:changed`, which is announced after every committed operator-layout Command, with a
  TTL bound if a subscription is lost (FR-097).
- **FR-025**: An override's `label`, `help` and `placeholder` MUST be keys relative to the declaring
  module's bundle, present in `en` and `pl`. `help` follows the 280-character budget and `hint`
  follows the 80-character budget of `specs/conventions/module-i18n.md`.

### Input controls

- **FR-030**: `@endora-commerce/contracts` MUST publish `PLATFORM_INPUT_CONTROLS`, the data half of
  the admin-kit controls. Each entry has an id `platform.<name>`, an output value type and an optional
  format. `@endora-commerce/admin-kit` MUST supply their components.
- **FR-031**: A module MAY declare `inputControls` in its manifest (data) and the matching
  `controls` in its admin layer (component). The form-extension check MUST refuse a declaration
  without a component, and a component without a declaration.
- **FR-032**: A control MAY replace a field's control only when its output value type fits the
  field's value type under the compatibility table (`contracts/input-controls.md` §2). Otherwise
  composition refuses with `control-type-mismatch`.
- **FR-033**: A control's format MUST be enforced on every write path that the field's writers
  cover. Platform formats (`email`, `tel`, `url`) are validated by the platform. A module format
  `<moduleId>.<name>` MUST have a validator registered with `ctx.fieldFormats(…)` by its declaring
  module, and is otherwise refused with `format-without-validator`.

### Field behaviour and server enforcement

- **FR-040**: `@endora-commerce/contracts` MUST publish the field-condition schema and one pure
  evaluator, `evaluateFieldCondition`. The admin form and the server-side check MUST both call it.
- **FR-041**: The platform MUST enforce `validation`, `requiredWhen`, control formats and
  `writePermission` in a **field-rule check**. It runs in the `beforeCommit` phase of every action a
  field set lists as a writer, before any module hook, over the projection of the writer's hook data
  that the field set declares (`contracts/field-rules.md` §2). It reads hook data, writes nothing,
  and is exempt from hook ordering.
- **FR-042**: A violation MUST refuse the Command with `422 FIELD_RULE_VIOLATION` and `details: [{
  path: '<fieldKey>', code, params }]`, worded per entry in the request's language, with an optional
  `message` key from the declaring module's bundle. A refused Command writes nothing and records no
  audit entry.
- **FR-043**: `writePermission` MUST be checked only for fields whose value the Command changed,
  comparing the projection's before-state with its after-state. It is checked against the admin's
  permissions (the kernel's `AdminPermissionChecker`) or an API key's scopes. Until a key's scopes
  reach the Command, a bound API key that changes such a field is refused (R-12). A violation
  refuses with `403 FIELD_WRITE_FORBIDDEN`. A system actor is not subject to it.
- **FR-044**: Masks and derivations MUST be admin-layer code (`AdminContributions.fieldBehaviours`)
  that constrains the UI only. A mask MUST declare in the override, as data, whether it has a
  server-side `pattern`. A derivation MUST pre-fill only while the operator has not edited the target
  in this form session, and the server MUST NOT recompute it. (A slot projection, FR-017, is a
  server write declared on the backend, not a derivation; it does not run an admin-layer `derive`.)
  On an edit form it MUST write the target
  only while one of its `from` fields differs from its loaded value, and the target MUST return to its
  loaded value when none does, so opening a record never rewrites a stored value (D-300.20). A
  read-only field that a present derivation targets is submitted with its derived value
  (D-300.12).
- **FR-045**: The field-rule check MUST bind every operator, API-key and system write, and MUST skip
  buyer self-service writes (D-300.3): a customer acting for itself, or a write run as or below a
  Command that declares `buyerSelfService: true` under an actor with no acting admin (D-300.10). On
  create every rule MUST be checked. On an update a field MUST be checked only when the update
  changes or clears it, and `requiredWhen` also when the update changes a field its condition reads
  (D-300.4, D-300.11). *Clarified by D-300.94:* "its condition" is each contribution's own; each
  module's `requiredWhen` is held on the fields it reads. A scoped writer is held at every scope it writes, and `required` at the
  global value only (FR-124). A create's `changed` may name only the actor-chosen keys, so
  `writePermission` meets those alone (D-300.31).

### Trust tiers, presence and permissions

- **FR-050**: Slot fields MUST be open to every origin, on the terms zone contributions are open on
  today: the slot module depends on the field set's owner.
- **FR-051**: `formOverrides` MUST be honoured from origin `deployment`, and from origin `package`
  only under a `formOverrideGrants` entry in the deployment's `divergence.ts` (per field set, per
  package, with a reason), following 189 `contracts/module-origin.md` §5. Origin `core` MUST NOT
  override another module's field set (D-300.2).
- **FR-052**: Every slot, override, control and behaviour of a module that is not effectively present
  MUST be absent everywhere, as if the module were never installed (XVII). The form renders the core
  field, the server enforces the core rules, and the effective-forms response omits the module.
- **FR-053**: Switching a module off MUST keep its side-table data (187 FR-061). It MUST NOT change
  the host's own writes, responses or audit rows.
- **FR-060**: A field set MAY declare `writePermission` on a core field. A deployment override MAY
  add one where the field accepts `writePermission`. Neither MAY remove one.
- **FR-061**: The form MUST render a field read-only when the operator lacks its `writePermission`,
  as a mirror of FR-043. For a slot field that is the code the server enforces, served as
  `slotPermissions`, and never one only the contribution names (D-300.91).
- **FR-062**: `hidden`, `readOnly` and `visibleWhen` MUST be presentation. No API endpoint may read
  them to accept, refuse, filter or answer anything. Per-field read access control is out of scope.

### Divergence, introspection and documentation

- **FR-070**: `DivergenceKind` MUST gain `form-override` and `form-override-grant`. Slot fields are
  the module's own surface (`notRecorded`), and the hooks behind them are already `command-hook`
  divergences.
- **FR-071**: A field key the owner renames MUST stay accepted as a deprecated alias for one release.
  Overrides and anchors that name an alias MUST be warned during that release and refused after it.
- **FR-072**: The admin shell MUST add a read-only `/platform/form-extensions` screen, gated by
  `platform.modules.read`, with a palette action declared by `_lifecycle` (XVI). The screen reuses
  the policy-points screen's primitives (IX). It reads `GET /api/v1/admin/form-extensions`, which
  `_lifecycle` MUST serve behind the same code, with switched-off modules' declarations listed and
  marked rather than dropped; slot fields come from the admin's bundled contributions
  (`contracts/form-extensions-screen.md`, D-300.68).
- **FR-073**: The Docusaurus site MUST gain `architecture/admin-form-extensions.md` and its Polish
  translation, covering the guide, the replacement pattern and the trust table.
  `customisation-ladder.md` MUST replace its *Reserved, and deliberately unnumbered* section with
  this mechanism's rung, in both languages.

### Core form adoption

- **FR-080**: One release MUST adopt all five hosts (D-300.5): `organization.create` and
  `organization.edit` (`organizations`), `project.create` and `project.edit` (`projects`),
  `customer_account.edit` (rendered by `customers` over the `customer_account` field set of
  `customer_accounts`; D-300.53), `opportunity.create` and `opportunity.edit` (`crm`), and
  `product.edit` (`catalog`).
- **FR-081**: A host MUST NOT adopt a form until each writer that FR-041 relies on is a declared
  hookable action with `beforeCommit`, or a rule-check-only writer (FR-113).
- **FR-082**: The product field set MUST keep the existing `fieldPath` strings as its keys, so
  `product.editor.field.after` and its four external contributors are unchanged (R-16).
- **FR-083**: An admin form MAY be declared by the module whose screen renders it, which differs from
  the field set's owner when the screen and the entity have different owners (`customers` /
  `customer_accounts`). The declaring module MUST depend on the field set's owner.

### Operator form layout (D-300.6, R-21)

- **FR-090**: `custom_fields` MUST own the operator layer. That means the table
  `custom_field_form_layout_overrides` (one row per form and field key, platform-global), its
  Commands, its routes and its screen. A migration scaffolded with `migration:new` creates the table.
- **FR-091**: An operator override MUST carry only the kinds `label`, `help`, `placeholder`,
  `position` (section, before or after), `hidden` and `readOnly`. Each kind MUST be in the field's
  `accepts`. `hidden` MUST NOT be set on a core-required field, and neither `hidden` nor `readOnly`
  may be set on a field that is effectively required on a create form. The operator layer cannot
  see a derivation, so this refusal has no exemption (D-300.12). Slot fields accept `label`, `help`,
  `position` and `hidden`. The effective forms serve a present module's slot rows to the kit, which
  applies them (D-300.17).
- **FR-092**: `label`, `help` and `placeholder` MUST be per-language maps over the supported admin
  languages (`en`, `pl`), all present. Each is at most 200 characters, and `help` follows the
  280-character budget. For a language added to the platform later, the field falls back to the code
  value, or to core. It never falls back to another language. *Amended by issue #2599: the map takes
  any translation language, only `en` is required, and a reader whose language has no text sees the
  English one (`pickOperatorText`) before the code value.*
- **FR-093**: Writes MUST be Commands: `custom_fields.form_layout.set` (one form, a batch of fields)
  and `custom_fields.form_layout.reset` (one form, some or all fields). Both MUST be reversible
  (pre-state captured per row in an operation row, undo with a conflict report through
  `custom_fields.form_layout.undo` and its route) and audited with before and after, values
  included (D-300.42, D-300.43).
- **FR-094**: Precedence, per field and kind, MUST be core < deployment code (and granted packages)
  < operator, for `label`, `help`, `placeholder` and `position`. `hidden` and `readOnly` MUST only
  add: an operator cannot unhide or make writable what code hid or made read-only. Reset MUST remove
  the operator layer only.
- **FR-095**: The permission `custom_fields:forms` ("Manage form layout") MUST gate the write routes.
  `custom_fields:read` gates the read routes. Both are registered following
  `specs/conventions/module-admin-surfaces.md`, with labels in `en` and `pl`.
- **FR-096**: The screen MUST live at `/custom-fields/forms` and `/custom-fields/forms/:formId`, with
  the palette action "Form layout". It MUST show, per field, the core value, the code value (with its
  module) and the operator value, the kinds the field accepts, and locks with reasons. It MUST reuse
  the kit's reorder, `FormField`, `EditorSection` and save-session primitives (IX).
- **FR-097**: After commit, the Command MUST announce `b2b:form-layout:changed`. Every process drops
  its effective-forms memo, and the in-process operator-layer cache has a 60-second TTL as the bound
  when a subscription is lost.
- **FR-098**: An operator override on a field set whose owner is not effectively present MUST be
  ignored by the effective forms and kept. `custom_fields` is non-deactivatable, so the layer itself
  is never switched off.
- **FR-099**: During a key's deprecation release, `custom_fields` MUST rewrite rows that name the
  alias to the live key, once, at boot, through the system Command
  `custom_fields.form_layout.rekey`. After the alias is removed, a row on an unknown key MUST be
  ignored and listed as `orphaned`, and a row whose kind is no longer accepted MUST be ignored and
  listed as `no-longer-accepted`. Both can be deleted from the screen.
- **FR-100**: Operator overrides MUST NOT change what any API endpoint accepts, refuses or answers.

### Hookable writers for the remaining hosts (D-300.5, R-22)

- **FR-110**: `customer_accounts` MUST publish `CUSTOMER_ACCOUNT_HOOKABLE_ACTIONS` (`create`,
  `updateProfile`, `customFieldsUpdate`) in `packages/contracts/src/customer-account-hooks.ts`, with
  both phases, hook data that carries the after-state record and `changedFields`, and names-only
  outbox data.
- **FR-111**: `crm` MUST publish `OPPORTUNITY_HOOKABLE_ACTIONS` (`create`, `update`) in
  `opportunity-hooks.ts`.
- **FR-112**: `catalog` MUST publish `PRODUCT_HOOKABLE_ACTIONS` (`create`, `update`,
  `scopedValuesSave`, `scopedValuesImport`) in `product-hooks.ts`. *(D-300.36 amended, 2026-12-02:
  `product.scopes.update` is also declared hookable, by `202-product-visibility-rules` T049.)* The scoped-value hook data carries
  `{ productId, scope, after, changedFields }` per saved scope.
- **FR-113**: A write that a stored-revert undo reverses MUST NOT run under a hookable action
  (176 §6). This includes a per-record Command that a reversible parent operation composes, not
  only a Command that is itself reversible. Such a write MUST run under an action of its own that is
  never declared hookable. It MAY be registered as a rule-check-only writer,
  `ctx.fieldSets(... { ruleCheckOnly: true })`, which admits the field-rule check alone, and then
  it MUST supply `hookData`. Undo actions are not writers. In `catalog`, each product write of a
  bulk edit runs as `product.bulk_update.item`, a rule-check-only writer, on the inline and the
  queued path alike, and never as `product.update`. The summary entry `product.bulk_update` is an
  audit row, not a Command, and is not a writer (D-300.8). Any other Command that is not a declared
  hookable action MAY likewise be a rule-check-only writer, reversible or not. In `organizations`,
  `organization.update` (the integration port's write), `organization.merge.finalize` and
  `organization.personal.provision` are, so that a rule binds the port, the merge and the
  provisioning as it binds the form and the API (SC-002, D-300.27, D-300.28, D-300.31).
- **FR-114**: Each new action MUST have `expectHookableCommand` tests, be listed in its owner's
  manifest `hookableActions`, and be announced in a changeset (additive).

### Product editor adoption (D-300.5, R-23)

- **FR-120**: `PRODUCT_FIELD_SET` MUST declare the editor's fields with the keys FR-082 fixes, plus
  `type`, `attributeSetId`, `urlKey`, `status`, `audience` and `window`, and the key family
  `attributeValues.*`.
- **FR-121**: The editor MUST adopt section by section, each in its own merge request. Each section's
  `DeclaredFormSection` renderer MUST wrap the existing field component: the `EditorField` (scope,
  inheritance, view and `globalOnly` unchanged), or, for a composite rendered as a whole section,
  that section's component (D-300.81), rather than replace it.
- **FR-122**: Every existing `product.editor.field.after` mount MUST stay, at its current place,
  with its current props (`productId`, `fieldPath`, `scope`, `languageCodes`, `saveSession`). The
  per-file mount counts that the module-owned-surface test holds MUST stay unchanged.
  A hidden field renders no mount at runtime (D-300.70).
- **FR-123**: A family member (`attributeValues.<code>`) MAY be the target of an override or an
  anchor. Composition validates only the family. The operator screen and the editor check the member
  against the live attribute definitions, and ignore a member that no longer exists, with a notice.
  A member is served in `forms[].members` (D-300.83) and applies to every form that shows its family
  (D-300.84). Its `position` orders it among its siblings only (D-300.85). Existence is judged
  against every attribute definition, and a member outside the product's set is dormant
  (D-300.86).
- **FR-124**: For scoped writers, bounds, `pattern`, `format` and `options` MUST apply to the value at
  every scope it is saved at. A tightened `required` MUST bind the global value only.
- **FR-125**: An accessible-structure snapshot of the editor, taken before adoption at global,
  channel and locale scope, MUST equal the adopted editor with no override, after every section's
  merge request.
- **FR-126**: Each catalog merge request MUST typecheck and build the four paid PIM modules' admin
  layers against the built packages (read-only, the commercial modules' checkout). A failure blocks the merge.
- **FR-127**: The product slot-field write path MUST be `product.update` and `product.create`. Slot
  fields are global-scope only in this feature.
- **FR-128**: A product field's effective `position` MUST apply only within the editor tab of its
  declared section. A move to another tab is ignored, with a notice (D-300.82).

### Key Entities

- **Field set**: the declared, typed fields of one host entity: keys, value types, bounds,
  required-ness, `accepts`, `writePermission`, and the writers that project it. It is owned by the
  host's module.
- **Admin form**: a layout over one field set, with ordered sections and ordered keys. A field set
  may have several forms, such as create and edit.
- **Slot field**: a field a module contributes to a field set's forms. It has a value type and an
  anchor, it is rendered by the module's component, and it is written by the module's hook.
- **Field override**: data that changes how one core field is offered or tightens how it is
  validated. It is declared by a deployment module, or by a granted package.
- **Input control**: a component with a declared output value type and an optional format.
- **Operator layout override**: a row owned by `custom_fields`, one per form and field. It holds
  presentation kinds only, with per-language text, and is written by reversible audited Commands.
- **Field condition**: a small boolean expression over the field values of one form, evaluated by
  one shared function on the client and on the server.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A deployment adds a coded field to the organization form, persisted atomically and
  audited, with **zero** edits under `packages/modules/organizations/`.
- **SC-002**: For every tightened rule in the fixture overlay, the same input is refused with the
  same `details[].code` through the form, the admin API, an import row and a port call (4 of 4 paths).
- **SC-003**: Every refusal in FR-012 and FR-021 has a red test that names its code, and **0** of
  them can reach a running process: they fail at build or at composition.
- **SC-004**: With the fixture overlay switched off, the organization's create and update responses
  and audit rows are byte-identical to bare core, and the form shows no field of it.
- **SC-005**: The same deployment produces the same layout order on every render and in every
  process. A shuffled-registration test gives an identical order.
- **SC-006**: Adopting the organization forms leaves the existing admin behaviour unchanged: the
  organization admin tests pass without edits other than the render-path swap. The four PIM modules'
  `product.editor.field.after` contributions compile and render unchanged.
- **SC-007**: The effective-forms response adds at most one request per admin session refresh. It is
  fetched once, beside module presence, and never per form.
- **SC-008**: An operator layout change is visible in every running process within 60 seconds, and
  within one request when pub/sub is healthy. It is undoable, and an API write to the same fields is
  unchanged by it.
- **SC-009**: All five hosts ship in one release with the 4-path parity test (SC-002) passing for
  each, and the four PIM modules build unchanged against it.

## Open questions

OQ-193-1 to OQ-193-6 were answered by the owner on 2026-11-27 and are recorded above as D-300.
`research.md` R-21 to R-23 rule on everything the answers left to the architect. No question is
open. The one issue #2080 raised was answered:

- **OQ-2080-1** *(raised by issue #2080's design, 2026-12-01)*: answered by the owner on 2026-12-01
  with option (b), recorded as D-300.80. Options (a) and (c) are rejected in R-33.9.

## Assumptions

- `0.113.0`'s MikroORM 7 move, 187's loaders (merged in #1967 and #1991) and 189's `ModuleOrigin`
  are on `master` before implementation starts.
- The storefront is out of scope. Buyer forms keep `customerInput` custom fields (175).
- Operator-defined fields remain runtime custom fields (XIV, D0). Placing custom-field definitions
  at anchors is a possible follow-up and is not part of this feature.
- A deployment that needs a value-type change that several deployments share asks for a core change
  under the breaking-change rules. The replacement pattern is for one deployment's need
  (`contracts/field-replacement-pattern.md` §5).
