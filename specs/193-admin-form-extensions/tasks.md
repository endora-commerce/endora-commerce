# Tasks: Admin form extensions (193)

**Input**: `plan.md` (work packages and phases), `spec.md` (FR-001 – FR-127, D-300), `contracts/`.
**Tests first (Principle III).** In each work package, the tasks marked **[T]** are red tests. Write
each one, watch it fail, and then do the implementation tasks after it. `[P]` marks a task that can
run in parallel with others in the same phase (different files). Each work package is one merge
request, unless it says otherwise. Run `pnpm run build:packages` before running any test.
Regenerate artefacts (`composer:generate`, `manifests:generate`, `pnpm install --lockfile-only`) in
the merge request that changes their inputs.

## Phase 1: Hookable writers and contracts (H1, H2, H3, A run in parallel)

### WP-H1 `customer_accounts` (FR-110, FR-114, `contracts/hookable-writers.md` §1)
- [x] T001 [T][P] `packages/contracts/src/customer-account-hooks.test.ts`: refs, action strings, phases. Done in #2022.
- [x] T002 [T][P] In `customer_accounts`' command tests, `expectHookableCommand` for `customer_account.create`, `customer_account.update_profile` and `customer.custom_fields.update`. Also a test proving that none of the three is reversible. Done in #2022.
- [x] T003 [T][P] Port test: `customerAccountCommandPort` forwards `options.extensions`, and an unclaimed key answers 422 `COMMAND_EXTENSION_UNCLAIMED`. Done in #2022.
- [x] T004 Add `packages/contracts/src/customer-account-hooks.ts` and export it from the barrel. Done in #2022.
- [x] T005 Add `hookData` and `outboxData` on the three Commands. Add the manifest `hookableActions`, the port `options`, and a changeset. Done in #2022.

### WP-H2 `crm` (FR-111, FR-114, §2)
- [x] T006 [T][P] Add `opportunity-hooks.test.ts`, the `expectHookableCommand` tests for `crm.opportunity.create` and `.update`, a test proving both are not reversible, and the port forwarding test. Done in #2021.
- [x] T007 Add `opportunity-hooks.ts`, the Command data, the manifest entries, `opportunityCommandPort` options, and a changeset. Done in #2021.

### WP-H3 `catalog` (FR-112, FR-113, FR-114, §3)
- [x] T008 [T][P] Add `product-hooks.test.ts`, and `expectHookableCommand` tests for `product.create`, `product.update`, `product.scoped_values.save` and `product.scoped_values.import`, with per-scope hook data. Add a test proving the four are not reversible. Done in #2024.
- [x] T009 [T][P] Tests that every product write of a bulk edit, inline and queued, runs as `product.bulk_update.item` and never as an action in `PRODUCT_HOOKABLE_ACTIONS`. The tests also cover that the action supplies `ProductUpdateHookData` and emits `product.updated.v1`, that it records the audit state of `product.update`, that a hook registered on it is refused at composition, and that a `product.update` hook runs for neither the bulk edit nor its undo (D-300.8). Done in #2024.
- [x] T010 Add `product-hooks.ts`, the Command data, the manifest entries, `catalogProductCommandPort` options, and a changeset. Done in #2024.

### WP-A contracts (FR-001, FR-005, FR-010, FR-020, FR-022, FR-030, FR-040, FR-051, FR-070, FR-083, FR-091)
- [x] T011 [T][P] Add `packages/contracts/src/admin-forms.test.ts`: the `defineFieldSet` and `defineAdminForm` literal-key types (`expectTypeOf`), and the Zod twins accepting and refusing each shape from `form-field-declaration.md` §1–§3. Done in #2018.
- [x] T012 [T][P] Add `admin-forms.vectors.ts` and condition-evaluator tests covering every operator, `isEmpty` semantics, and the depth and leaf caps. Done in #2018.
- [x] T013 [T][P] Schema tests for `FieldOverrideSchema`, `FieldValidationTighteningSchema`, `InputControlDeclarationSchema`, the `PLATFORM_INPUT_CONTROLS` and `FIELD_FORMATS` shapes, `AdminFieldContributionSchema`, `AdminFieldBehaviour`, and `EffectiveFormsResponseSchema` with `EffectiveTextSchema`. Done in #2018.
- [x] T014 [T][P] `modules.ts` tests for the manifest fields (`fieldSets`, `adminForms`, `formOverrides`, `inputControls`), `formOverrideGrants`, and the `DivergenceKind` members. Done in #2018.
- [x] T015 Implement `admin-forms.ts`. It holds the types, schemas, evaluator, vocabularies, `OPERATOR_KINDS`, `FIELD_RULE_CODES`, the `FormLayoutOverrideSource` port (`Container name:`) and `FORM_LAYOUT_CHANGED_CHANNEL`. Done in #2018.
- [x] T016 Add `AdminContributions.fields`, `.controls` and `.fieldBehaviours` in `admin-contributions.ts`. Add the manifest fields, grants and divergence kinds in `modules.ts`. Done in #2018.
- [x] T017 [P] Add the test-kit `expectFieldSetMatchesSchemas`. Its red test comes first, in `packages/test-kit`. Done in #2018.
- [x] T018 Add a changeset for contracts (additive). Done in #2018.

## Phase 2: Platform and check (B and D run in parallel)

### WP-B platform (FR-011 (server half), FR-014, FR-021 – FR-024, FR-033, FR-041 – FR-045, FR-050 – FR-053, FR-060, FR-113, FR-124)
- [x] T019 [T] `packages/platform/src/forms/seal.test.ts` with one red case per refusal code in `field-overrides.md` §3 and `form-field-declaration.md` §3, including the origin and grant cases (`foreign-override`, `PackageFormOverrideNotGrantedError` and the `InvalidFormOverrideGrantError` causes). Done in #2028.
- [x] T020 [T] `field-rule-check.test.ts` covering:
  - every `FIELD_RULE_CODES` entry;
  - conjunction merging;
  - `requiredWhen`;
  - the actor skip for buyer self-service (D-300.3);
  - `required` checked on create and on writes that change or clear the field only (D-300.4);
  - `writePermission` checked on changed fields only, with the system actor exempt;
  - scoped writers (FR-124);
  - a `ruleCheckOnly` writer;
  - the skip when no rule applies.
  Done in #2028.
- [x] T021 [T] Hook-runner test: the check runs before every module hook, ignores `commandHookOrder`, raises no `UnorderedCommandHooksError`, and a refusal rolls back with no audit entry and no outbox row. Done in #2028.
- [x] T022 [T] `fieldSlotHook` tests: an absent slice is a no-op; an invalid slice gives `FIELD_SLOT_INPUT_INVALID` with its paths; a write without permission gives `FIELD_WRITE_FORBIDDEN`; `noteAuditChanges` is called. Done in #2028.
- [x] T023 [T] Format validator tests from the shared vectors, plus `ctx.fieldFormats` registration and `format-without-validator`. Done in #2028.
- [x] T024 [T] Contract test for `GET /api/v1/admin/effective-forms` (D-300.9). It covers the response schema, presence filtering, layering core → code → operator through a stub `FormLayoutOverrideSource`, `operatorKinds`, the ETag, and a memo that changes on a presence change and on a `b2b:form-layout:changed` message. Done in #2028.
- [x] T025 Implement `forms/registry.ts`, `seal.ts`, `field-rule-check.ts`, `formats.ts` and `effective-forms.ts`. Add `ctx.fieldSets` and `ctx.fieldFormats` to `ModuleContext`, classify them in `SEAM_CLASSIFICATION` (own surface), and publish `fieldSlotHook` on `./kernel`. Done in #2028.
- [x] T026 T-B6: resolve an API-key actor's scopes for `writePermission`. Write the red test first. If no resolution exists, refuse with a documented code and record that in research R-12. Done in #2028: no resolution exists; a bound API key is refused `403 FIELD_WRITE_FORBIDDEN`, `reason: api-key-scopes-unresolved`, recorded in research R-12.
- [x] T027 Add the route in `lifecycle/routes.admin.ts`; the `FIELD_RULE_VIOLATION`, `FIELD_WRITE_FORBIDDEN` and `FIELD_SLOT_INPUT_INVALID` codes; the `fieldRules.*` sentences in `_lifecycle`'s `en` and `pl` bundles; and the subscription to `FORM_LAYOUT_CHANGED_CHANNEL`. Done in #2028.
- [x] T028 [P] Add the test-kit `expectFieldSetWriters`, with its red test first. Done in #2028.
- [x] T029 Add a changeset for the platform. Done in #2028.

### WP-D CLI and check (FR-002, FR-012, FR-031, FR-070)
- [x] T030 [T][P] `packages/cli/src/lib/admin-forms.test.ts` with one red case per finding code in `field-slots.md` §6, and a shuffled-registration layout determinism test (SC-005). Done in #2031.
- [x] T031 [T][P] Divergence derivation tests for `form-override` and `form-override-grant`. Done in #2031.
- [x] T032 Implement `admin-forms.ts` and wire it into `endora generate`. Done in #2031.
- [x] T033 Add `backend/scripts/check-admin-forms.ts` and `check:admin-forms`, plus the `check-inventory.test.ts` entry, the `endora check` estate entry (`package`/admin), the `check-read-sizes.ts` band, the companion test, the `quality` job, and the `[admin-forms] read:` line. Done in #2031.
- [x] T034 Add the derivation in `lib/divergence.ts`. Done in #2031.

## Phase 3: Read wire and kit (B2 and C)

### WP-B2 admin reads (FR-015)
- [x] T035 [T] `reads.test.ts`: the loader is consulted when `adminReads` is set; omitted when `adminReads` is absent; omitted when the module is off; called once per module; `loader-and-columns-on-one-host` is refused.
- [x] T036 Implement `adminReads` and loader consultation in `schema-extensions/reads.ts`, and pass the loader registry in `compose-app.ts`.

### WP-C admin-kit (FR-004, FR-011, FR-016, FR-032 (client), FR-044, FR-052, FR-061, FR-062)
- [x] T037 [T] Layout algorithm unit tests (`field-slots.md` §5), shared with T030's vectors. Done in #2032.
- [x] T038 [T] `DeclaredFormSection` tests covering:
  - overrides applied (label from a bundle, and from operator text in the reader's language);
  - hidden and read-only;
  - `visibleWhen`;
  - slots rendered and filtered by presence and permission;
  - a module control falling back when its module is off;
  - client rule errors from the vectors;
  - server `details` mapped by path, including `extensions.<moduleId>.<key>`;
  - submission split into core fields and `extensions`, with hidden and read-only fields omitted;
  - the switched-off slot notice.
  Done in #2032.
- [x] T039 [T] Accessibility (axe) check of a declared form with slots. Done in #2032.
- [x] T040 Implement `lib/forms/`, `components/declared-form/` and `components/controls/` (platform controls wrapping the existing kit inputs, labels from the `core` bundle), and the effective-forms provider beside `getModulePresence`. Done in #2032.
- [x] T041 Run a read-only check of the commercial modules' consumers of the kit and the contracts (a grep of the commercial modules' checkout). This feature only adds API, and nothing is tightened. Done in #2032.

## Phase 4: First adopter

### WP-E1 organizations (FR-013, FR-080, FR-081; SC-001, SC-002, SC-004, SC-006)
- [x] T042 [T] `expectFieldSetMatchesSchemas(ORGANIZATION_FIELD_SET, …)` and `expectFieldSetWriters` for `create`, `admin_patch`, `set_custom_field_values` and `register`. `register` is listed and skipped for buyer actors.
- [x] T043 [T] Contract tests:
  - `POST` and `PATCH /api/v1/admin/organizations` with `extensions` produce an atomic create with a fixture side row and one audit entry with `changedFields`;
  - an unclaimed key gives 422;
  - `?extensions=` serves an `adminReads` loader;
  - a hidden field is still writable through the API (I-9).
- [x] T044 [T] Admin tests: the existing `OrganizationCreate` and `OrganizationDetail` tests pass unedited after the render swap.
- [x] T045 Add `packages/contracts/src/organization-form.ts`, the manifest entries, `ctx.fieldSets`, the body fields, and the render-path swap. Regenerate artefacts.

T042, T044 and T045 are done in #2037 (merged 2026-11-28). T043 is ticked for what #2037 tests, the
atomic `POST` with a fixture side row and one audit entry, and the `422` for an unclaimed key. Three
of its bullets are open and are T144 to T146:
- the `PATCH` half is tested only as the `422` refusal, because the fixture hooks
  `organization.create` alone (`admin-organization-extensions.contract.test.ts`): T144;
- the only `?extensions=` test on organizations (`extension-attributes.test.ts`, from #1792)
  covers D2 columns, not a B2 `adminReads` loader: T145;
- nothing tests that a hidden field stays writable through the API (I-9): T146.

## Phase 5: Remaining adopters and the operator layer (in parallel)

### WP-E2 projects
- [x] T046 [T] Field-set, writer and contract tests, including `?extensions=` on the project detail read and on the `PATCH`, and tests showing the existing `ProjectCreate` tests are unchanged (narrowed by D-300.67; the writer and wire specifics are T141 and T142).
- [x] T047 Add `project-form.ts` (the `project` set and `project.create`, D-300.64), the manifest entry for `project.create`, the writers, the body fields, the read wire, and the swap of `ProjectCreate.tsx`. The detail swap and `project.edit` are T143 (D-300.67).

### WP-E3 customers / customer_accounts (FR-083)
- [x] T048 [T] Field-set and writer tests for the `customer_account` set (owner `customer_accounts`) and the `customer_account.edit` form (declared by `customers`), including the dependency check. Contract tests for `PATCH /api/v1/admin/customers/:id/custom-fields` and the profile route with `extensions`. A test that the existing `CustomerDetail` behaviour is unchanged. `expectFieldSetWriters` cases for `customer_account.register_standalone` and `customer_account.register_social` as rule-check-only writers: skipped under `buyerSelfService`, bound for a system caller that omits it (D-300.33, R-26.8). Done in #2046.
- [x] T049 Add `customer-account-form.ts`, the manifests of both modules, the writers on the H1 actions, `register_standalone` and `register_social` as rule-check-only writers of the `customer_account` set (D-300.33, R-26.8), the read wire, and the swap. Done in #2046.

### WP-E4 crm
- [x] T050 [T] Field-set, writer and contract tests for the opportunity create and update routes with `extensions`, and a test that the existing UI is unchanged. Done in #2048.
- [x] T051 Add `opportunity-form.ts`, the manifest, writers, the read wire, and the `OpportunityCreatePage.tsx` and detail swap. Done in #2048.

### WP-P1 product editor, declare first (FR-120, FR-125, FR-126, `contracts/product-editor-adoption.md`)
- [x] T052 [T] Record `ProductEditor.adoption-snapshot.test.tsx`: the accessible structure at global, channel and locale scope, recorded against the current editor (green now, held from here on).
- [x] T053 [T] `expectFieldSetMatchesSchemas(PRODUCT_FIELD_SET)`, plus `expectFieldSetWriters` for the four hookable writers (scoped) and `product.bulk_update.item` as rule-check-only.
- [x] T054 Add `scripts/check-paid-admin-layers.sh` (read-only typecheck and build of the PIM admin layers in the commercial modules' checkout against the built packages; exit 0 with a notice when they are absent). Document running it in the catalog MR template note.
- [x] T055 Add `product-form.ts` (the keys from §1), the manifest, `ctx.fieldSets`, and the module-local key-to-`fieldPath` map. Make no render change.

### WP-L1 custom_fields operator layer, backend (FR-090 – FR-095, FR-097 – FR-100)
- [x] T056 [T] Command tests for `custom_fields.form_layout.set`:
  - every `FORM_LAYOUT_OVERRIDE_INVALID` code;
  - `language-missing`;
  - the version conflict 409;
  - reversible undo with a conflict report;
  - audit before and after.
- [x] T057 [T] `reset` and `rekey` tests: an alias row is rewritten once at boot by a system actor, idempotently; then the `orphaned` and `no-longer-accepted` statuses.
- [x] T058 [T] Route contract tests for the five routes in `operator-form-layout.md` §2 (the undo route included, D-300.43), the permission gates, and the precedence statuses (`code-hidden`, `code-read-only`, `position-fallback`, `owner-absent`).
- [x] T059 [T] Invalidation test: after commit, the local cache drops, a message is published on `b2b:form-layout:changed`, and a second process's memo changes. A lost subscription is bounded by the TTL.
- [x] T060 [T] Permission inventory (`custom_fields:forms`), labels in `en` and `pl`, and `check:action-route-permissions` for the new action.
- [x] T061 Scaffold the migration with `pnpm --filter backend run migration:new`. Add the `@GlobalEntity` entity, the Commands, the routes, the `FormLayoutOverrideSource` provider, the cache and invalidation, the manifest permission and errors, and the i18n entries.

## Phase 6: Product sections, screens, fixture

### WP-P2 to P6 product sections (FR-121, FR-122, FR-124; one MR each, in order: Content, Availability, Identity, Categories, Media)
- [x] T062 [T] For each section, a test that a label, hidden or read-only override and a slot apply to that section at all three scopes.
- [x] T063 Swap each section to `DeclaredFormSection` with renderers wrapping `EditorField` (`labelOverride`, `helpOverride`, `presentationReadOnly`), keeping the existing `note` zone mounts.
- [x] T064 Gate for each MR: T052 snapshots green; `batch-fifteen-surfaces.module-owned-surface.test.tsx` unedited and green; existing catalog editor tests unedited and green; `check-paid-admin-layers.sh` run and recorded.
- [x] T064a [T] (WP-P6) The editor's tab map (D-300.82, FR-128): `catalog`'s `PRODUCT_FORM_SECTION_TABS` puts `identity`, `content`, `availability` and `categories` on Details, `media` on Media and `attributes` on Attributes. A position is honoured within a tab only: a field moved across tabs keeps its declared section and order, and a slot laid out on Media or Attributes renders after the last Details field, each with a notice on the tab that shows it. This is the regression test of a field that a move onto Media made vanish.

### WP-P7a product attributes family, presentation (FR-123; D-300.83 to D-300.89, R-35)

One merge request, before WP-P7b (D-300.88). Tests first. Each [T] task is red before T066 starts.
#2121 edits `seal.ts`, `registry.ts`, `types.ts` and `admin-forms.ts` too: rebase on whichever
merges first.

- [x] T065 [T] Contracts (`packages/contracts/src/admin-forms.test.ts`,
  `admin-forms.layout.test.ts`, `admin-forms.vectors.ts`):
  - `EffectiveFormsResponseSchema` parses a response with no `members` (unchanged) and one with
    `members`.
  - `EffectiveMemberSchema` refuses a `position` with both `before` and `after`, with neither, or
    with a `section`.
  - `FormExtensionsFieldSchema` parses an optional `members`.
  - One new `FORM_LAYOUT_VECTORS` vector: a member chain over one section, two `after` moves on one
    anchor, and one move on an anchor not in the section, which is ignored (`field-slots.md` §5,
    D-300.85).
- [x] T065a [T] Seal (`packages/platform/src/kernel/forms/seal.test.ts`):
  - A member override with no `forms` applies to every form that shows `attributeValues.*`, and to
    no form that does not show it (D-300.84).
  - A member `position` `after` a sibling is accepted.
  - A member `position` with `section` is `unknown-section`.
  - A member anchored on a declared key, on itself, or on a member of another family is
    `unknown-field`.
  - A declared key anchored on a member is still `unknown-field`.
  - Two modules setting `label` on one member of one form is `override-conflict`.
  - A `familyMembers` key that is not a family of the registered set is `unknown-field`
    (D-300.86).
- [x] T065b [T] Effective forms and the report (new
  `packages/platform/src/kernel/forms/effective-forms.members.test.ts`, `form-extensions.test.ts`):
  - `members` carries a code `label` and `help` for a member, and the operator's over the code's.
  - The served `position` is the operator's sibling anchor with `module: 'custom_fields'`, else the
    code override's with its module.
  - A stored operator member row with `section`, or anchored on a declared key, has its position
    dropped, and the code override's applies.
  - A member of a family the form does not show is not served.
  - An absent declaring module's override is not served.
  - A member row holding `hidden` is not in force, and is not served.
  - `members` is absent when there is none, and the response and its `ETag` are byte-identical to
    `master`'s for every existing fixture.
  - `fields` never carries a member key.
  - The form-extensions report lists member overrides under the family's field entry, not filtered
    by presence.
- [x] T065c [T] Operator layer (`packages/platform/src/kernel/forms/operator-layout.test.ts`,
  `packages/modules/custom_fields/src/backend/services/form-layout.service.test.ts`):
  - `validateOperatorLayout` gives a member position with `section` `unknown-section`, and a member
    anchored on a declared key, on itself or on another family's member `unknown-field`. It admits a
    sibling anchor, and a slot row anchored on a member.
  - `honouredPosition` honours a member's sibling anchor and a slot's member anchor.
  - `layoutForm(formId, rows, live)`:
    - a member row not in `live` is `orphaned`;
    - a member row whose anchor is not in `live` carries `position-fallback`;
    - with `live` absent, the detail is as on `master`;
    - with the owner absent, the row is `owner-absent`, and the source is not asked.
  - `liveFamilyMembers`:
    - asks the source only when the form has a member row;
    - asks it once per call;
    - answers `undefined` and logs a warning when the source throws.
  - The service passes the live members to `layoutForm`.
- [x] T065d [T] Admin kit (new `admin/test/kit/kit-declared-family-members.test.ts`):
  - `declaredFamilyMembers({ effective, family, live })` returns `live` unchanged with no effective
    form or no `members`.
  - It applies served positions through `applyFieldMoves`, and runs T065's vector.
  - It returns the entry per live member.
  - It lists as `unresolved` every member key that a served entry names, as target or anchor, and
    that is not in `live`.
- [x] T065e [T] Catalog (`packages/modules/catalog/src/backend/forms/product-field-set.test.ts`,
  new `packages/modules/catalog/src/admin/lib/product-form-members.test.ts`, new
  `admin/test/modules/catalog/product-editor-attributes-declared-form.test.tsx`,
  `product-form-tabs.test.ts`):
  - `productFieldSetRegistration.familyMembers['attributeValues.*']` answers the attribute
    definitions' keys, prefixed.
  - The pure member notice model: a target or anchor that is unresolved and answered `404` is
    missing; one answered otherwise, or not asked, is not.
  - In the editor, with an effective form serving `attributeValues.color`, at Global, channel and
    language scope:
    - the member's label and help are overridden;
    - `size` placed `after` `color` renders after it;
    - the `product.editor.field.after` mount per member keeps its props;
    - a member outside the product's set but defined makes one request for the session, answered `200`, and renders nothing and shows no notice;
    - a member answered `404` makes one request for the session and shows a notice line naming its
      code;
    - an anchor answered `404` leaves the member in its set order, with a notice line;
    - a request that fails with `500` shows no notice;
    - the family's `label` and `help` render a heading and a description, and nothing with neither;
    - the family moved to `content` stays on Attributes with the kept line;
    - a slot anchored on a member renders after the last Details field with the Details notice
      (D-300.82).
- [x] T066 Implement WP-P7a, then run the T064 gate: T052 snapshots (FR-125), the module-owned
  surface test (P-2), the existing catalog editor tests unedited, and `check-paid-admin-layers.sh`
  recorded.
  - **Contracts** (`packages/contracts/src/admin-forms.ts`): `EffectiveMemberSchema`,
    `forms[].members`, `FormExtensionsFieldSchema.members`, the vector.
  - **Platform** (`packages/platform/src/kernel/forms/`):
    - `seal.ts`: `showing` by `field.key`; the member position rules; the `familyMembers` keys
      checked.
    - `layout-rows.ts`: a `familyOf` helper, and `honouredPosition(set, form, row)` member-aware.
    - `effective-forms.ts`: `formMembers`, beside `formSlots`.
    - `operator-layout.ts`: member validation, and the third `layoutForm` argument.
    - `form-extensions.ts`: `members`.
    - `types.ts`: `FieldSetRegistration.familyMembers`.
    - `registry.ts`: keep the sources, and `liveFamilyMembers` on `FormLayoutRegistry`.
  - **custom_fields**: `form-layout.service.ts` passes the live members.
  - **Admin kit**: `declaredFamilyMembers` in `packages/admin-kit/src/lib/forms/layout.ts`, exported
    from `index.ts`.
  - **Catalog**:
    - `backend/forms/product-field-set.ts`: `familyMembers`, through the attribute read service on
      a forked `EntityManager`.
    - `admin/lib/product-form-members.ts`: pure.
    - `components/editor/DetailsTab.tsx`: the `attributeValues.*` renderer replaces `NOT_ADOPTED`;
      `KEY_LABELS` gains `attributeValues.*` → `productEditor.tab.attributes`;
      `FormLayoutTabNotice` gains the member lines on `attributes`.
    - `components/ProductAttributesTab.tsx`: the family renderer and the mounts stay in this file
      (P-2).
    - `pages/ProductEditor.tsx`: the Attributes tab through `DeclaredFormProvider`.
  - **i18n**, catalog `en` and `pl`:
    - `productEditor.formLayout.membersIgnored`: "The form layout names attributes that no longer
      exist, and the editor ignores those settings." / "Układ formularza wskazuje atrybuty, które
      już nie istnieją, więc edytor pomija te ustawienia."
    - `productEditor.formLayout.memberMissing`: "{key}: no attribute has this code any more." /
      "{key}: żaden atrybut nie ma już tego kodu."
    - `productEditor.formLayout.memberAnchorMissing`: "{field} stays in its place: the form layout
      puts it next to {key}, and no attribute has this code any more." / "{field} zostaje na swoim
      miejscu: układ formularza umieszcza to pole obok {key}, a żaden atrybut nie ma już tego
      kodu."
  - **Changesets**: `minor` for contracts, platform and admin-kit; `patch` for catalog and
    custom_fields.
  - Run `pnpm run build:packages` before the admin tests.

Notes on T065 to T066, as built:
- The member vector is marked `family` in `FORM_LAYOUT_VECTORS`; the platform's effective-forms
  layout test skips it, because composition would refuse its absent anchor and members are never
  laid out by the server.
- T064 gate: the T052 snapshots, `batch-fifteen-surfaces.module-owned-surface.test.tsx` and the
  existing catalog editor tests pass unedited. `check-paid-admin-layers.sh` exited 0 with its notice
  (the commercial modules' checkout absent).

### WP-L2 operator screen (FR-096; US8)
- [x] T067 [T] Screen tests:
  - layers shown with their sources;
  - locks with reasons;
  - no hide control on a required field;
  - per-language inputs, and a save refused when a language is missing;
  - reset per layer;
  - read-only without `custom_fields:forms`;
  - one Save session.
  Done in #2085.
- [x] T068 [T] Palette coverage, bundle-shape and axe tests. Done in #2085.
- [x] T069 Add `FormLayoutPage.tsx`, `FormLayoutEditorPage.tsx`, the routes, the sidebar entry, the `actions.openFormLayout` palette action, and the bundles. Done in #2085.

### WP-F platform screen (FR-072; US7; `contracts/form-extensions-screen.md`, D-300.68)
- [x] T070 [T] The tests of `contracts/form-extensions-screen.md` §5:
  - `FormExtensionsResponseSchema` in `packages/contracts/src/admin-forms.test.ts`;
  - `computeFormExtensions` in `packages/platform/src/kernel/forms/form-extensions.test.ts`: every sealed form listed, forms with an off owner or declaring module included and marked, off modules' overrides listed with `moduleEnabled: false`, presentation kinds only on the override's `forms` and server kinds on every form, one entry per module, alias targets under the live key, `{ forms: [] }` before the seal;
  - the route in `routes.admin.forms.test.ts`: `platform.modules.read`, no `ETag`, the operator layer never called;
  - the contract test on Postgres, `backend/test/contract/_lifecycle/form-extensions.contract.test.ts`: `form_extension_fixture`'s overrides listed on and off, and `crm`'s forms listed while `crm` is off, against the effective forms that omit both;
  - the screen test `admin/test/modules/platform/FormExtensionsPage.test.tsx`: switched-off modules are listed for overrides, slot fields and forms ("Not rendered"); the origin and kind badges come from `defineEnumLabels`; the grant note on `package` rows; the Form layout link only with `custom_fields:read`; empty, loading and error states; axe;
  - the palette coverage test `admin/test/components/AppShell.palette-form-extensions.test.tsx`.
  Done in #2106.
- [x] T071 Add the schemas to `packages/contracts/src/admin-forms.ts` (additive), `computeFormExtensions` and `FormRegistry.formExtensions()`, `registerFormExtensionsAdminRoutes` (`GET /api/v1/admin/form-extensions`, registered by `_lifecycle` in its own `ctx.ungatedRoutes` beside the command-hook plan, when the root composes a form registry), `FormExtensionsPage.tsx` with `form-extensions-api.ts`, the `/platform/form-extensions` route and AppShell entry, the `_lifecycle` palette action `open-form-extensions`, the `en` and `pl` entries in `_lifecycle`'s bundles, and changesets for contracts, platform and admin-shell (`minor`). Done in #2106.

### WP-G example overlay (US1 – US5; SC-001, SC-002, SC-004)
- [x] T072 [T] 4-path parity integration test: form, admin API, import row and port, for each fixture rule on organization and one rule on `product.update` and `product.scoped_values.save`. Organization: `form-extension-fixture-parity.test.ts`. Product: `form-extension-fixture-product-parity.test.ts`, on the fixture's `product.name` `maxLength` 120, `product.update` at Global and `product.scoped_values.save` at Channel × language. No products-import row and no `catalogProductCommandPort` method runs either action, so the import row and, for the scoped save, the port call are held on `product.scoped_values.import`, the registered writer of the same field at the same scope; the product editor runs no client check and writes no name through `product.update`, so its path is its own `PUT …/scoped-values` at the scope shown. The import row's refusal carries the same `details[]` (`name` / `too_long`) on its row error, with the CSV column (D-300.93). Issue #2156 (D-300.95, R-39): the import's *Check file* dry run reports the same row error through `CommandBus.checkFieldRules`, held in the same file; with the fixture off it refuses nothing, and an unchanged re-import of a name stored before the rule is not refused.
- [x] T073 [T] Off-state integration test on the deployment database (template `overlay-notes-fixture-off-state.test.ts`): responses and audit rows byte-identical to bare core; switching back on restores everything. Done in #2079.
- [x] T074 [T] Replacement-pattern test: the core field is hidden, the slot sits in its place, and a projection mismatch is refused. Done in #2079; the projection-mismatch refusal in #2121.
- [x] T109 [T] (WP-G, moved from WP-E1's T100) Merge lifecycle on the database, over `form_extension_fixture`'s organization tightening: a refused choice at start leaves nothing recorded, frozen or enqueued; a tightening that comes into force between start and finalize (the fixture switched on mid-merge) leaves the merge *needs attention*, and *resume* completes it once the fixture is off or the value is admitted (D-300.28, R-26.8). Done in #2079.
- [x] T075 Add `backend/src/apps/example/modules/form_extension_fixture/` with its manifest, side table (migration via `migration:new`), `fieldSlotHook`, overrides, `divergence.ts` reasons, admin layer and bundles. Done in #2079.

## Phase 7: Documentation and closure (WP-DOC; FR-073)
- [x] T076 Add `docs/docs/architecture/admin-form-extensions.md` and its Polish twin. Cover the guide, the trust table, the replacement pattern, the operator layer and the permissions anchor. Done in #2096.
- [x] T077 In `customisation-ladder.md` (en and pl), replace the *Reserved, and deliberately unnumbered* section. Done in #2096.
- [x] T078 Add the contract-surface rows in `specs/conventions/contract-surface.md`. Add a *Form extensions* host-adoption checklist in `module-admin-surfaces.md`. Done in #2096.
- [x] T079 Add the addenda for 178 OD-178-6 (closed) and 187 OR-10 (narrowly reopened by D-300.1). Add the upgrade note (additive), and confirm the constitution 4.6.0 sign-off is recorded. Done in #2096.
- [x] T080 Release verification: `pnpm -r run typecheck`, `pnpm -r run lint`, `pnpm --filter '!backend' run test`, `check:admin-forms`, the permission inventory and palette coverage per deployment, and `workflow_dispatch` of `backend-suite.yml` (D-198). Every FR-080 form is declared and listed in its host's manifest `adminForms` (`check:admin-forms`), `project.edit` (T143) included; the release does not ship while one is missing (D-300.67).
  Done 2026-12-03. Local half on master `6266eebf2`: `pnpm -r run typecheck` 0 errors; `pnpm -r run lint`
  0 errors (36 warnings, all unused `eslint-disable` directives or `no-console`); `pnpm --filter '!backend' run test` 2871 files, 33245
  tests, 0 failed, palette coverage 17/17 over core, `acceptance` and `example`; `check:admin-forms`
  `compositions=3 refusals=0 warnings=0 unreadable=0`, the eight FR-080 forms declared and listed in their
  hosts' `adminForms`, `project.edit` included; `check:action-route-permissions` 0 violations;
  permission inventory 25/25 bare and with `DEPLOYMENT=example`; `test:unit:fast` 9209 passed. The
  remaining spec 193 work landed after it (#2160, #2154, #2168, #2173). `backend-suite.yml` on master:
  run 47206759809 on `7b78bde32` (the nightly master run after batch 1 and the one-click fix #2196, D-198), all seven jobs green.

## Phase 2 ruling follow-ups (D-300.9 to D-300.16, R-24)

These are added to the work package named on each line. WP-D merges before WP-B, because WP-B
imports `applyFieldMoves` from WP-D's contracts change.
- [x] T081 [T] WP-D: move `formLayout` and its types into `packages/contracts/src/admin-forms.ts` as `formLayout` and `applyFieldMoves`, with code-point comparisons. `FORM_LAYOUT_VECTORS` moves to the contracts test, and the CLI imports the function (D-300.14). Done in #2031.
- [x] T082 [T] WP-D: `required-not-fillable` in `check:admin-forms`, covering a `readOnly` override on an effectively required create-form field with no `fieldBehaviours` entry of the same module on that form (D-300.12). Also: name the cycle members in `unknown-anchor`, and fire `duplicate-slot-key` on disjoint forms when `type` or `writePermission` differ (D-300.15). Done in #2031.
- [x] T083 [T] WP-D: the #2020 contracts fixes, which are `_?` in `inputControlIdRe`, the `defineFieldSet` comment and `formOverrideGrants[].reason` `.max(280)` (D-300.16). Done in #2031.
- [x] T084 [T] WP-B: `Command.buyerSelfService`, inherited through the bus lineage and passed as `FieldRuleCheckContext.buyerSelfService`, with the honour rule of D-300.10. Done in #2028.
- [x] T085 [T] WP-B: `requiredWhen` is held when a field its condition reads changed (D-300.11). Done in #2028.
- [x] T086 [T] WP-B: composition's `required-not-fillable` refuses `hidden` only (D-300.12). `effective-forms.ts` uses `applyFieldMoves` with per-key effective moves (D-300.14). The route moves to `/api/v1/admin/effective-forms` (D-300.9; done). The changeset gets a **Breaking change** paragraph (D-300.13). Done in #2028.
- [x] T087 [T] WP-C: client rules hold the same set as the server on edit forms (D-300.11). A read-only field that a present derivation targets is submitted (D-300.12). The layout comes from the contracts' `formLayout` (D-300.14). Done in #2032.
- [x] T088 [T] WP-E1 and WP-E3: `buyerSelfService` on `organization.register`; on the standalone registration through `customerAccountCommandPort.createStandalone`'s new `buyerSelfService?: true` option, passed by `customers`' storefront registration only (brought forward into WP-E1 by D-300.31, T103); on the federated sign-in seam's root (T103); and on the invitation acceptance through `CustomerAccountMemberWritePort.create`'s new optional input. The flag is per call, and a server-side `system` caller could set it, so add a test that lists every storefront route reaching a field-set writer and every caller passing the flag (D-300.10 as amended). Done in #2037 and #2046; the invitation acceptance now reaches `customer_account.create` through `CustomerAccountCommandPort.create`, since #2107 removed `CustomerAccountMemberWritePort.create`.
  - Status note (WP-E1, #2037): the invitation flag is split. The caller half ships in WP-E1: `organizations`' invitation acceptance passes `buyerSelfService: true` to `CustomerAccountMemberWritePort.create`. The consumer half, `customer_accounts` honouring that input, is WP-E3. The inventory test (`backend/test/unit/kernel/buyer-self-service-inventory.test.ts`) lists every source that sets or carries the flag; it cannot see a flag spread in under another name.
  (partial: every caller passing the flag is done and listed with its storefront route in `buyer-self-service-inventory.test.ts` (#2037, #2046); no test lists every storefront route that reaches a field-set writer.)
- [x] T089 [T] WP-L1: an operator `hidden` or `readOnly` on an effectively required create-form field is refused with no exemption (D-300.12).

## Phase 3 ruling follow-ups (D-300.17 to D-300.25, R-25)

These are added to the work package named on each line.
- [x] T090 [T] (WP-C, #2032) an operator change to a key the kit renders read-only (core or slot) is dropped and warned once per key in development, and a derived or defaulted value is not dropped (D-300.18). Done in #2032.
- [x] T091 [T] (WP-C, #2032) on an edit form a derivation whose `from` field changes and then changes back returns its target to the loaded value, and the submission omits the target (D-300.20). Done in #2032.
- [x] T092 [T] (WP-C, #2032) `GET /api/v1/admin/effective-forms` answers `Cache-Control: private, no-cache` (assert in `routes.admin.forms.test.ts`, `patch` platform changeset), and the route's stale "pending the architect's ruling" note goes (D-300.21). Done in #2032.
- [x] T093 [T] (WP-C, #2032) `flattenExtensions` types a module's value as `Record<string, unknown> | null`, following D-300.24. Done in #2032 (the type is held by the type-check of the hosts that pass `ExtensionAttributeMap`; no runtime case for a `null` slice).
- [x] T094 [T] (WP-L1) `EffectiveSlotOverrideSchema`, `SLOT_OPERATOR_KINDS` and `forms[].slots` in contracts; `formLayout` honours `hidden` for a slot's wire key, keeping its anchor, with a `FORM_LAYOUT_VECTORS` case; `effective-forms.ts` serves slot rows (presence, `no-longer-accepted`, `position-fallback`) and its header is corrected; `custom_fields.form_layout.set` admits slot keys per `operator-form-layout.md` §2, where `before`/`after` wins over `section`; the detail response's `slots` array carries `status` and the `position-fallback` notice; `fieldSlotHook` refuses a schema that does not accept `{}` (D-300.17).
- [x] T095 [T] (WP-L2) the kit applies `forms[].slots` (label and help in the reader's language only, hidden, position to anchor), and the screen computes `orphaned` for an `active` slot row that no present, permitted slot contribution of the form declares (D-300.17). Done in #2085.
- [x] T096 [T] (WP-B2, #2033) the `columnExtensions` reader passed by `composeApp` and `composeTestServer` throws before `schemaExtensionContextRecorded()`; a `composeTestServer` test refuses a module with `adminReads` columns and an `adminReads` loader on `organizations` (D-300.22, D-300.23). Done in #2033.
- [x] T097 [T] (WP-B2, #2033) `ExtensionAttributesSchema`'s per-module value is `z.record(z.string(), z.json()).nullable()` and `ExtensionAttributeMap` follows; a non-object, non-null `adminReads` loader value fails the read with `EntityExtensionLoaderOutputError`; the `adminReads` doc comment and the contracts changeset say so (D-300.24). `null` for a record with no value stays (D-300.25). Done in #2033.

## Phase 4 ruling follow-ups (D-300.26 to D-300.32, R-26)

T098 to T104 go into WP-E1 (branch `feat/193-e1`) before it merges. T105, T106 and T108 are
WP-DOC, and T107 is a follow-up issue. The XIII deviation behind D-300.32 is #2039.
- [x] T098 [T] (WP-E1) `OrganizationConvertToCompanyHookData.organization` (after-state `OrganizationRecord`), filled by `organization.convert_to_company`, with the outbox data unchanged; `CONVERT_WRITES = ['name', 'registeredAddress', 'vatStatus']`; `name` accepts `validation`; an `expectFieldSetWriters` case and a parity test refusing a tightened `name` on the conversion; an additive contracts changeset. Update the ids-only hook-data table in `packages/modules/organizations/docs/organizations.md` (the `convert_to_company` row) and note there that the tax ID, name and address now reach the conversion's `beforeCommit` hooks, as they already reach `admin_patch`'s (D-300.26). Done in #2037.
- [x] T099 [T] (WP-E1) No new code: `organization.update` stays a rule-check-only writer under the widened FR-113, held by the existing test `registers organization.update as rule-check-only` (`organization-field-set.test.ts:144` on `feat/193-e1`) (D-300.27). Done in #2037.
- [x] T100 [T] (WP-E1) The merge is held (D-300.28). `OrganizationMergeStartHookData.survivor: { after, changed }`, computed by one function shared with the finalize (`effectiveFieldChoices` plus the e-mail union); `organization.merge.start` registered as an `update` writer over it; `organization.merge.finalize` registered as a rule-check-only writer, its Command supplying `{ organization, changedFields }` hook data (it runs in the merge runner's system scope, so validation only). Tests: a chosen loser value that breaks a tightened rule is refused at start with `422 FIELD_RULE_VIOLATION` and nothing recorded; a changed field without the admin's `writePermission` is `403 FIELD_WRITE_FORBIDDEN`; a union that adds a recipient is held the same way; `startMerge` with an ambient admin is held like the screen, with a system actor to validation only; a rule added between start and finalize leaves the merge *needs attention* and *resume* completes once it admits the value. The merge screen maps `details[].path` onto the choice row, with its message and *Keep the survivor's value*, and shows a union refusal on a read-only *Order confirmation e-mails (combined)* row naming the remedy (correct the recipient list, or an admin holding the permission starts the merge). Update the `OrganizationMergeStartHookData` comment in `packages/contracts/src/organization-hooks.ts` (no longer "ids and the source code only") and the merge section of `packages/modules/organizations/docs/organizations.md` (start's new 422 and 403 refusals; a rule refusal as a new cause of *needs attention*). Replace the header's "merge is not a writer" paragraph. Its two database-level lifecycle tests (a refused choice leaves nothing frozen or enqueued; a rule coming into force mid-merge leaves it *needs attention*, then *resume*) are T109 in WP-G; T100 carries their unit-level proofs only. Done in #2037.
- [x] T101 [T] (WP-E1) `DeclaredFormProvider`'s `form` prop is required; the kit's header example and tests pass it; a test for the mismatch throw (D-300.29). Done in #2037.
- [x] T102 [T] (WP-E1) `composeModuleForTest` mounts an unsealed `FormRegistry` unless `options.formRegistry` is given and exposes it as `formRegistry`; a test-kit test composes a module that calls `ctx.fieldSets`; a `minor` test-kit changeset (D-300.30). Done in #2037.
- [x] T103 [T] (WP-E1) Provisioning is held (D-300.31). `organization.personal.provision`, a rule-check-only `create` writer with `{ organization }` hook data, `writes: ['name', 'status', 'vatStatus', 'registeredAddress', 'taxId']`, projecting `{ after, changed: ['name'] }`. Run by every provisioning path: as a child of `register_standalone` through its `run` (the internal provisioning port takes `{ em, run }`), answering `skipAudit`; as the root Command in the federated sign-in seam (`customer_accounts/src/backend/index.ts`, under its system actor, `buyerSelfService: true` set by the seam); as a root Command with the caller's actor in `ensureForCustomerAccountId` (the published `ensureForCustomerAccount` repair port) and `provisionPersonalOrganizationFor` (detach-to-personal), each recording one names-only entry. Remove the stale `command-coverage-ignore` on `provisionFor`. `createStandalone`'s options gain `buyerSelfService?: true`, and `customers`' `customer-registration-service.ts` passes it. Tests: storefront registration and federated sign-in skipped; a system `createStandalone` without the flag, the repair and the detach refused on a tightened `name` the derived name breaks; the detach never refused for `writePermission` on `vatStatus`; a tightened `required` on `orderConfirmationEmails` never refuses provisioning. Done in #2037; the federated sign-in runs as `customer_account.register_social` with the provisioning as its child, as D-300.33 ratifies.
- [x] T104 [T] (WP-E1) `FieldDeclaration.systemValues` in contracts; `FormRegistry.seal` refuses `rule-excludes-system-value`; `vatStatus` declares `systemValues: ['vat_exempt']`; a red test narrowing `vatStatus` options without `vat_exempt` (D-300.31). Remove the header's "provisioning and anonymisation are outside the bus" paragraph and state D-300.32 (anonymisation is an erasure, held to nothing). Done in #2037.
- [x] T105 (WP-DOC) `admin-form-extensions.md` (en and pl): every bus write is held, the merge is refused at start, personal organisations are named from the person, and `systemValues` refusals. Done in #2096.
- [x] T106 (WP-DOC) A 176 addendum line beside T079's: D-300.26 and D-300.28 add values to the in-process hook data of `organization.convert_to_company` and `organization.merge.start`, amending the #1057 sentence of `specs/176-command-hooks-outbox/contracts/organization-hookable-actions.md`. The outbox types are unchanged. Done in #2096.
- [x] T107 (follow-up issue) The merge screen locks up front a choice the admin may not make, which needs the preview to carry each offered field's effective `writePermission` (D-300.28). The preview's offered fields carry `writable` (`organizationMergePreviewFieldSchema`), answered by the form registry's new `FieldWritePermissionReader.forbiddenFields` through the composed permission checker, over the field-set keys taking the loser's value changes (`MERGE_FIELD_SET_KEYS`, proved against `mergedSurvivorFields`: `fulfilmentStrategy` covers its warehouse order, and `legalName`, `customerGroupId` and `creditInheritanceMode` write no key). The screen locks such a row to the survivor's value and says why; `422` stays judged at start. Tests: the contract test on the `example` deployment's `vatStatus` guard (holder, non-holder, the start agreeing, the guard's module off) and the admin test of the locked row. Done in issue #2094. The e-mail union, never a choice, carries its own optional `orderConfirmationEmails: { writable, permission? }` when it changes the survivor's list, shown as a notice on the read-only combined row before the start (research.md amendment); done in issue #2169.
- [x] T108 (WP-DOC) A 192 addendum line beside T106's: `organization.merge.start`'s hook data gains `survivor` and the Command gains the `422 FIELD_RULE_VIOLATION` and `403 FIELD_WRITE_FORBIDDEN` refusals; `organization.merge.finalize` stays not hookable but is a rule-check-only writer, and a rule refusal is a new cause of *needs attention*. This amends `specs/192-organization-merge/contracts/organization-merge.md` (the start's hook data and the finalize's "Hookable: no" row) (D-300.28). Done in #2096.

## Phase 5 ruling follow-ups (D-300.35 to D-300.41, D-300.49, D-300.50, R-27)

- [x] T110 [T] (WP-P2) Register `product.duplicate` as a **scoped** rule-check-only `create` writer (module-local hook data `{ product, categoryIds, scopes }`, one projection per copied Global, Channel and Channel × language scope, the derived `urlKey` held to validation and kept out of `changed`), and `product.scoped_values.copy_to_channels` and `product.url_keys.update` as scoped rule-check-only writers; widen `name`, `description` and `urlKey` to `validation` and `writePermission`; remove those writers from the ledger; the P-5 parity test refuses a tightened `name` `maxLength` on every writer at every scope, the duplicate's copied channel override included, and a tightened `urlKey` pattern on the slug that create and duplicate derive (US10 scenario 3, D-300.35, D-300.50).
- [x] T111 [T] (WP-P2) List `product.edit` in `catalog`'s manifest `adminForms` in the merge request that first renders it through `DeclaredFormProvider` (D-300.37).
- [x] T112 [T] (WP-P3) Register `product.scopes.update` as a scoped rule-check-only writer of `status`, `audience` and `window`; widen `status` to `validation` and `writePermission` (D-300.35, D-300.36). *Amended 2026-12-02 (D-300.36 amended, with `202-product-visibility-rules`): `product.scopes.update` is registered as a hookable scoped writer, and the bulk edit's channel status as the rule-check-only `product.bulk_update.scoped_status`; the checkmark stands for the rule-check registration, not for "not hookable".*
- [x] T113 [T] (WP-P7b, after WP-P7a merges; D-300.35, D-300.50, D-300.88, D-300.89) Tests
  first, each red before T113a:
  - **Hook data** (`packages/modules/catalog/src/backend/forms/product-writers.test.ts`):
    `ProductUpdateHookData.changedAttributeKeys` names exactly the member codes a `product.update`
    and a `product.bulk_update.item` changed, and is `[]` when none changed.
  - **Projection** (`product-field-set.test.ts`):
    - Every projection returns a language-scoped member as `Object.values(map).flat()`, with
      `undefined`, `null` and `''` dropped. A multiselect map becomes one flat array, and an
      all-empty map becomes `[]`.
    - `product.update` and the bulk item list `attributeValues.*` and put
      `attributeValues.<code>` in `changed` for each changed key only.
    - The duplicate and the copy project every member.
  - **Parity** (`product-field-rules-parity.test.ts`, P-5): a member `validation` (`maxLength`, and
    `pattern` on each language's value) is refused on every registered writer of the family, at
    every scope it writes. A member takes no `required`: the seal refuses it (D-300.92).
  - **Ledger**: `renameValueKey` stays a `foreign` ledger entry, not a writer (D-300.50), and the
    derived writer test passes (D-300.49).
  - **Seal** (`packages/platform/src/kernel/forms/seal.test.ts`): `validation` on
    `product.attributeValues.*` itself is `override-not-accepted` with the member remedy
    (D-300.89). The same on `attributeValues.color` is accepted. `required` on a member is
    `override-not-accepted` with the owner remedy, and `pattern` on one is accepted (D-300.92).
  - **Contract** (`backend/test/contract/catalog/attribute-field-rules.test.ts`): with `maxLength`
    and `pattern` on an attribute the product's set lacks, the admin create, the API-key upsert
    create and the duplicate succeed (D-300.92).
  - **Changed members**: `changedAttributeKeys` compares values canonically, so a language map
    re-sent with its keys reordered is no change (D-300.92).
  - **Effective forms** (`effective-forms.members.test.ts`): `members[].validation` is the merged
    conjunction of the member's present contributions, and is listed on every form that shows the
    family.
  - **Editor** (`admin/test/modules/catalog/product-editor-attributes-declared-form.test.tsx`): a
    `422 FIELD_RULE_VIOLATION` at `attributeValues.color` is shown on the `attribute:color` field
    (`editorFieldPathOf`). Client-side checks follow what WP-P2 gave `name`, with no new path.
- [x] T113a (WP-P7b) Implement T113:
  - **Contracts**: `ProductUpdateHookData.changedAttributeKeys` (`packages/contracts/src/product-hooks.ts`)
    and `attributeValues.*` `accepts` gaining `validation` (`product-form.ts`), with one additive
    contracts changeset.
  - **Catalog**: the update and bulk-item Commands fill `changedAttributeKeys`.
    `product-field-set.ts` gains the language-map flattening in `recordValues` and the scoped paths,
    lists the family on `UPDATE_WRITES` and `BULK_ITEM_WRITES`, and removes the comment that says
    neither projects a member.
  - **Platform**: in `seal.ts`, the family-key `validation` refusal. In `effective-forms.ts`,
    `formMembers` serves `validation`.
  - **Docs**: `product-editor-adoption.md` §1's "once WP-P7 projects" wording becomes present
    tense.
  - **Gate**: P-5 green, and `check-paid-admin-layers.sh` recorded.
  - Done on `feat/193-p7b-rules` (built on WP-P7a's branch, #2138). Also: the derived writer test's
    I-5 assertion skips a `foreign` ledger entry, which is outside the bus (D-300.50); a contract
    test on a real database, `backend/test/contract/catalog/attribute-field-rules.test.ts`, holds
    the update and the bulk item; the editor maps a `422 FIELD_RULE_VIOLATION` from the scoped save
    onto any field it shows, `name` included. `check-paid-admin-layers.sh` ran with no
    the commercial modules' checkout (notice, exit 0).
- [x] T114 [T] (WP-E1, #2037) #2037 implements the `form`/`declared` mismatch behaviour (throw when `import.meta.env.DEV`, `console.error` naming both ids otherwise) and tests the throw; it adds a test for the production branch with `import.meta.env.DEV` stubbed false (D-300.41). Done in #2073.
- [x] T115 `check-estate.md` paragraph on an absent out-of-repository population (D-300.39); `product-editor-adoption.md` §1 and `form-field-declaration.md` §1 aligned (D-300.38, D-300.40). Done in `spec/193-p1-rulings`.
- [x] T120 [T] (WP-P1) `CREATE_WRITES` lists `urlKey`, projected from the created record and kept out of `changed`; `attributeValues.*` accepts `label`, `help` and `position` only. The derived writer test per R-27.8: it collects every action `catalog`'s backend sources hand the bus, whatever the `objectType` (Command object literals, the first argument of `#auditedWrite`, parameter-borne actions through their call sites and defaults, both ternary branches, resolved constants), excludes `auditEmit` and `recordAuditFromContext`, fails on an unresolvable action, and collects the published port methods whose first parameter is an `EntityManager`. Three lists with reasons: registered writers; ledgered (`product.duplicate`, `product.scoped_values.copy_to_channels`, `product.url_keys.update` until WP-P2, `product.scopes.update` until WP-P3; `catalog.product.merge_reassign`, `product.media.update`, `gallery_item.*` and `product_attachment.*` as composite writes — `gallery.create` is the route's `auditEmit` row, which the walk excludes; `renameValueKey` `foreign`, 134 D12); not a write of the set (`product.delete`, `product.archive`, `product.restore`, `product.url_redirect.delete`, `product.content.update`, and every other product Command, each with its reason). It fails on an action in no list, on a stale entry against the full set, and on zero collected (D-300.35, D-300.38, D-300.49).
- [x] T121 [T] (WP-P1) `CheckEntry.absentPopulation: 'notice'` on the `check-paid-admin-layers.sh` entry; `check-inventory.test.ts` holds such an entry to `job: 'none'`, `readSize: 'deferred'` and a `READ_SIZE_DEFERRED` entry, and refuses it anywhere else (D-300.39).
- [x] T122 [T] (WP-E1, #2037) The same derived writer test for `organization`, to the same specification (R-27.8): every action `organizations`' backend sources hand the bus, whatever the `objectType`, its audited-write helpers and parameter-borne actions resolved, `auditEmit` excluded, its `EntityManager`-first port methods collected; three lists with reasons (registered; ledgered; not a write of the set, such as moderation, the hierarchy moves and `tax_id.change` for fields that accept no server-enforced kind), staleness against the full set (D-300.49). Done in #2073.

## Phase 6 ruling follow-ups (D-300.42 to D-300.48, D-300.51, D-300.52, R-28)

- [x] T116 [T] (WP-L1, #2044) Audit values: `set`, `reset` and `undo` record each changed row's `fieldKey`, `labels`, `helps`, `placeholders`, `section`, `before`, `after`, `hidden`, `readOnly` and `version`, before and after; `FORM_LAYOUT_AUDIT_KEYS` (`form-layout-commands.ts`) and its test change with it; `rekey` stays keys only (D-300.42).
- [x] T117 [T] (WP-L1, #2044) `custom_field_form_layout_operations` (`@GlobalEntity`, columns per `operator-form-layout.md` §1: `revert_state`, `requested_by_admin_user_id`, `undo_status`, `undone_at`, `undo_operation_id`, `created_at`; no retention limit), written by `set` and `reset` in the same Command, which answer and audit `operationId`; `version` drawn from the sequence `custom_field_form_layout_version_seq` on every write and never reused; revert records keyed by row `id` with `before`/`after` = `{ fieldKey, version, content } | null`; `custom_fields.form_layout.undo(operationId)` compares by id, `fieldKey`, `version` and content, re-inserts a deleted row only into a free (form, key) slot, re-validates restored content (`no-longer-valid`), retries a `partially_reverted` operation, answers `404` for an unknown and `409 FORM_LAYOUT_OPERATION_ALREADY_REVERTED` for a reverted operation, and announces `b2b:form-layout:changed`; the route `POST /api/v1/admin/custom-fields/forms/operations/:operationId/undo` gated by `custom_fields:forms`, held by the route contract test (T058) and the permission-inventory test. Tests: the three failures of R-28.2 (undo after recreate, lost update after recreate, undo after rekey) each a conflict, a full undo, a partial undo retried, a second undo answering 409, and no route accepting revert records from a client (D-300.43).
- [x] T118 [T] (WP-L1, #2044) The detail lists an alias row shadowed by a live row as `orphaned` at once, and the effective forms do not apply it; correct the `operatorLayoutRekeys` comment in `operator-layout.ts` (D-300.47); tests for D-300.44 to D-300.46 (the precedence as built) and D-300.48.
- [x] T119 [T] (WP-L2) After a save or a reset, the screen offers *Undo* for that operation and shows the conflict report on a partial undo (D-300.43). Done in #2085.
- [x] T123 [T] (WP-L1, #2044) `rowInForce` does not apply an operator `hidden` or `readOnly` on a field effectively required on a create form, from the current composition and presence; the detail lists it as `no-longer-accepted`; a test switches a tightening module on and off over such a row (D-300.51).
- [x] T124 [T] (WP-L1, #2044) `FormRegistry`'s effective-forms memo is keyed on the identity of the array `listAll()` returns, and the cache alone owns the 60-second TTL; a test shows a row reaching the response within one TTL after a lost subscription (D-300.52).
- [x] T125 (WP-DOC) `docs/docs/architecture/command-bus.md` § *Reversibility & undo* names the operator-layout operation store beside `catalog_bulk_operations`, and corrects the bulk-edit undo path to `/api/v1/admin/catalog/bulk-operations/:id/undo` (D-300.43). Done in #2096.

## Phase 7 ruling follow-ups (D-300.53 to D-300.58, R-29)

- [x] T126 [T] (WP-E3) `custom_fields` refuses creating a definition keyed `extensions` on the `customer` entity (`CUSTOM_FIELD_KEY_RESERVED`), in `createCustomFieldDefinitionSchema`'s refinement or the create service, not in the shared key grammar; the admin pre-send check in `custom_fields/src/admin/lib/definition-draft.ts` mirrors it with `en` and `pl` messages; `PATCH /api/v1/admin/customers/:id/custom-fields` decides from `CustomFieldDefinitionReadPort.listForEntity('customer')` (the shared definition cache): a stored definition keyed `extensions` keeps the key and answers a slot envelope with `422 CUSTOM_FIELD_EXTENSIONS_KEY_TAKEN`, otherwise `extensions` is the envelope whatever its value (`422` for a non-object), and the plain-object test goes; `packages/modules/custom_fields/docs/custom_fields.md` and `docs/i18n/pl/docusaurus-plugin-content-docs/current/modules/custom_fields.md` name the reserved key and say that the port paths (`applyCreateDefinition`, `applyRenameDefinitionKey`) do not refuse it; `docs/docs/upgrading-an-instance.md` and `docs/i18n/pl/docusaurus-plugin-content-docs/current/upgrading-an-instance.md` carry the note "to use slots on the customer page, retire a customer field keyed `extensions`"; a changeset with a **Breaking change** paragraph (D-300.56). says that the port paths `applyCreateDefinition` and `applyRenameDefinitionKey` do not refuse the key.) Done in #2072 (docs; the refusal itself shipped with WP-E3).
- [x] T127 (owner) Answered on #2039 on 2026-11-29 (08:01): the XV erasure sentence and the reversal sentence of R-29.2 are approved, as constitution 4.6.0 → 4.7.0 (MINOR), taking effect in the release after 0.113.0. The amendment is its own PR (#2055, merged 2026-11-30) and is not merged by this feature (D-300.54).
- [x] T128 [T] (after T127; unblocked: #2055 merged 2026-11-30, after the 0.113.0 tag) `customer_accounts` declares `customer_account.anonymized` an erasure (`erasures: [ref]`, owner-only); the seal admits it beside a server-enforced kind; the derived writer test (D-300.49) gains a fourth class, "erasure"; the profile fields widen to `validation` and `writePermission` where every other writer projects them; amend `contracts/field-rules.md` §2 ("the only writes held to nothing are outside the bus") and `form-field-declaration.md` §3's `accepts-unenforceable` row (D-300.54). Done in #2088.
- [x] T134 [T] (with #2039's scrub move) `organizations`' personal-organisation scrub becomes an erasure Command on the bus, declared as T128 declares the customer's; D-300.32's "outside the bus" reading is retired (D-300.54). The Command keeps the audit action `organization.anonymized` (mechanism change, not behaviour; as #1822 and #2088).
- [ ] T137 [T] (the WP that adopts a declared form on orders) Add `order` to the entities on which a new definition keyed `extensions` is refused, and read `extensions` on the flat order custom-field body as the customers route does (D-300.56).
  (a) reserved on `order` in #2245; (b) reading `extensions` on the order body stays deferred to the WP that adopts a declared form on orders.
- [x] T138 [T] (WP-E3 follow-up) While a stored customer definition is keyed `extensions`, `CustomerDetail` renders its slot fields read-only, with a notice that links to the upgrade-note anchor in `upgrading-an-instance.md` (`en` and `pl`), so the page does not offer a save the route will refuse (D-300.56). Done in #2095.
- [x] T139 [T] (WP-E3) `POST /api/v1/admin/organizations/:id/members` accepts an optional `extensions` object and forwards it to `customer_account.create`; a contract test with a slot module writing on create (D-300.57, FR-013). Done in #2046.

## Phase 8 ruling follow-ups (D-300.59 to D-300.63, R-30)

- [x] T129 (WP-E4, gate) `endora-commerce-designer` reviewed the slot Save of #2048 and preferred per-slot inline saving (R-30.1 item 9); re-ruled in D-300.59. A re-check of the inline slot fields follows in T136.
- [x] T130 [T] (WP-E4) Each slot field inline-edits like a fact through the kit's inline mode (`field-slots.md` §3.1): `PATCH { extensions: { <moduleId>: { <key>: value } } }` under `If-Match`, *Cancel* sending nothing, `useOpportunityUpdate`'s 409 draft handling reused; the PATCH route honours `?extensions=`, and `useOpportunityUpdate` passes the rendered modules on the PATCH and on the 409 re-read, with `OpportunityDetail.accept` taking `extensions` from the answer; `crm.opportunity.update` keeps `PESSIMISTIC_WRITE` and bumps `version` on an `extensions`-only write; the **Save added fields** button, its status region and the `opportunity.extensions.save`, `saving` and `saved` keys removed; an override's help behind a `HelpTip` beside the label through `InlineEdit`'s new `help` prop, on the slot fields and on `OpportunityValue`, `AssigneeSection` and `TagsSection`. Tests: the saved value is shown after save; another writer's value is shown after a `409`; a concurrent save of a different key answers `409` (D-300.59). Done in #2048.
- [x] T131 [T] (WP-E4) `createForDocument` catches `FIELD_RULE_VIOLATION`, records `refused-by-field-rule` at warn with the document and `details[]`, and completes; it notifies the default Sales Rep through the new kind `opportunity_auto_create_refused` (`{ documentKind, documentId, documentNumber, organizationId }`, no `opportunityId`, linking to the Order or Quote Request, the notifier's number rule widened to "only a document number" for this kind), with `notifications.opportunityAutoCreateRefused.title` and `.body` in `crm`'s `en` and `pl` bundles; no notice when `pickDefaultAssignee` returns `null` or `admin_notifications` is off; the derived title kept out of `changed`. Tests: a tightened `title` rule completes the subscriber and sends the notice; no assignee and notifications off each leave only the warn log (D-300.60). Done in #2048.
- [x] T132 [T] (WP-E4) `crm`'s derived writer test to D-300.49's specification, with `crm.opportunity.assign`, `tag_set` and `merge_reassign` ledgered as writes of fields that accept no server-enforced kind (D-300.62). Done in #2048.
- [x] T133 (WP-DOC) A deployment's `title` rule must admit "`<document number>` — `<organization name>`", and the number alone when the Organization has no name; a refused automatic creation is in the warn log, and notified only while a default Sales Rep exists and `admin_notifications` is on (D-300.60). Done in #2096.
- [x] T135 [T] (WP-C follow-up, in WP-E4's merge request) The inline mode of `field-slots.md` §3.1: `useDeclaredForm`'s optional `slotSave: { mode: 'inline', save }`; `DeclaredSlotField` wraps `InlineEdit` with display as text by `type` (or the contribution's optional `display`), the `InlineEditorProps` → `FormFieldControlProps` mapping, `InlineEdit`'s new `help` prop rendering a `HelpTip` beside the label (its tip id referenced by *Edit* and the control), `DeclaredFormNotices` rendered outside the per-slot components with a `COMMAND_EXTENSION_UNCLAIMED` refusal shown on its field, no client `validate`, several `details[]` joined, a cross-key entry on the saved field, the `403 FIELD_WRITE_FORBIDDEN` sentence, and no unsaved guard; `fieldSlotInputInvalid` exported from `field-slot-hook.ts`; tests for each; a `minor` admin-kit changeset and a platform changeset (D-300.59). Done in #2048.
- [x] T136 (WP-E4, gate) `endora-commerce-designer` re-checks before merge: the inline slot fields against R-30.1's five points (help behind a `HelpTip`); the module notice outside the per-slot components; and the create form: host checks and `declared.validate()` run together with merged errors and focus on the first invalid field, the live region stays mounted with focus moving to the message when no field claims the refusal, and tags is a `FormField` or its `HelpTip` is linked and `p.placeholder` honoured (D-300.59). Done in #2048 (re-check rounds in bdd2dfbb9 and ea520d544; no written sign-off on the PR).
- [x] T140 [T] (WP-E4) The opportunity create projection returns `changed` = the non-empty `CREATE_WRITES` minus `valueMode` when it equals its default `manual` (`OpportunityService.create`). Tests: a create with the default `valueMode` and without the `writePermission` code answers `201`; a create setting `valueMode` to `computed` without the code answers `403` (D-300.63). Done in #2048 (spec amended to `manual`).

## Phase 9 ruling follow-ups (D-300.64 to D-300.67, R-31)

T141 and T142 go into WP-E2. T143 is a WP-E2 follow-up that waits for #2048 (WP-E4) and blocks the release under FR-080, which T080 holds. T144 to T146 are WP-E1 follow-ups for the open bullets of T043.
- [x] T141 [T] (WP-E2) `PROJECT_FIELD_SET` (id `project`, owner `projects`) with the keys, types and presentation-only `accepts` of R-31.1 (`viewerIds` with none), and `PROJECT_FORMS.create` (`project.create`: `details`, then `visibility`); `expectFieldSetMatchesSchemas` against `CreateProjectBodySchema` and `UpdateProjectBodySchema` (`organizationIds` not required, D-300.40); `projects.project.create` and `.update` registered with `writes: []` and `expectFieldSetWriters` cases for both; `custom_fields_update` not registered. `projects`' derived writer test to R-27.8's specification: registered `create` and `update`; ledgered the eight `merge.finalize`, `merge.structure`, `visibility_set`, `viewers_set`, `organization_add`, `organization_remove`, `organizations_set` and `merge_reassign_organization`, each as a write of a field that accepts no server-enforced kind (D-300.62); the template-literal actions of `dictionary-service.ts` resolved as R-31.1 specifies (each `actionPrefix` of a definition object literal in `role-service.ts` and `loss-reason-service.ts`, held to the property's literal-union type, times each suffix `create`, `update`, `delete`, and both ternary branches `archive` and `restore`), any other template literal failing as unresolvable; every other action the walk collects, `custom_fields_update`, `merge.start` and the ten `projects.role.*` and `projects.loss_reason.*` actions included, as no write of the set, each with its reason; staleness and the zero floor. A seal test refusing `validation` on `title` with `accepts-unenforceable` (D-300.64).
- [x] T142 [T] (WP-E2) `extensions: EntityExtensionsInputSchema.optional()` on `CreateProjectBodySchema` and `UpdateProjectBodySchema`, forwarded to `projects.project.create` and to `projects.project.update` only; `updateProject` runs `update` when `fieldsChange` holds or `body.extensions` is present; `?extensions=` (`ExtensionsQuerySchema`) on `GET` and `PATCH /api/v1/admin/projects/:id`, with `extensions` on the detail response; an additive contracts changeset. Tests: an `extensions`-only `PATCH` advances `version`, writes the fixture side row, records one entry naming the slot field, and hands the hook `changedFields: []`; a second `PATCH` with the old `version` answers `409 PROJECT_CHANGED`; a slot refusal on a `PATCH` that also changes custom fields and visibility leaves both unchanged; a `POST` with `extensions` writes the side row in the create's transaction; an unclaimed key answers `422 COMMAND_EXTENSION_UNCLAIMED`; `?extensions=` serves an `adminReads` loader on both the `GET` and the `PATCH` (D-300.65, D-300.66, D-300.67).
- [x] T143 [T] (WP-E2 follow-up, owner WP-E2; after #2048 merges; blocks the release under FR-080, held by T080) Declare `PROJECT_FORMS.edit` (`project.edit`, section `overview`: `description`, `startOn`, `visibility`) and list it in the manifest in the same merge request; `OverviewTab` renders the three facts through `DeclaredFormProvider` and the slot fields through `slotSave: { mode: 'inline', save }` (`field-slots.md` §3.1); `save` sends `{ extensions: { <moduleId>: { <key>: value } }, version }` with `?extensions=` for the rendered modules and hands the answer to `onChange`; on `PROJECT_CHANGED` it re-reads `GET /api/v1/admin/projects/:id?extensions=…`, hands that to `onChange`, and keeps the draft with the conflict sentence. The re-read is one path, shared with `useProjectUpdate`, so the three core facts re-read after a `409` too (R-31.4). Tests: the saved slot value is shown after save; another writer's value and the new `version` are shown after a `409`; a core fact saves after a `409` without a page reload; the existing `OverviewTab` tests pass unedited, unless one asserts the stale behaviour, which the merge request then names (SC-006) (D-300.64, D-300.67). Done in #2074.
- [x] T144 [T] (WP-E1 follow-up, T043's first bullet) The fixture slot module also hooks `organization.admin_patch`; a contract test: `PATCH /api/v1/admin/organizations/:id` with `extensions` writes the fixture side row in the patch's transaction and records one audit entry whose `changedFields` names the slot field; an `extensions`-only `PATCH` does the same. Done in #2073.
- [x] T145 [T] (WP-E1 follow-up, T043's third bullet) A contract test: `GET /api/v1/admin/organizations/:id?extensions=<fixture>` serves a B2 `adminReads` loader's value under `extensions.<fixture>`, `null` for a record with no value, and the key absent for a module not requested. Done in #2073 (through a probe reader, as the projects and crm tests do; `compose-app.ts` handing the real loader registry over is not exercised, see #2073).
- [x] T146 [T] (WP-E1 follow-up, T043's fourth bullet) A contract test: with a deployment override hiding a field of `organization.edit` (I-9), `PATCH /api/v1/admin/organizations/:id` naming that field still writes it, and the effective form still serves it hidden. Done in #2073.

## Issue #2080: the slot projection (D-300.71 to D-300.80, R-33)

Three merge requests, in order: **SP1** (contracts, platform, test-kit), **SP2** (`organizations`),
**SP3** (the example overlay and the docs). SP3 also needs WP-G's fixture (#2079), which is on
`master`. T160 implements the owner's answer to OQ-2080-1 (D-300.80). Run `pnpm run build:packages` before
every test run, and rebuild the edited package before the next MR's tests.

### WP-SP1 contracts, platform and test-kit (FR-017; `contracts/field-slots.md` §4.1, `field-rules.md` §2 and §5, `field-overrides.md` §3)
- [x] T147 [T][P] `packages/contracts/src/admin-forms.test.ts`: `FieldValueOf<F, K>` by `expectTypeOf` over a literal field set with one key of each `FieldValueType` (`enum` gives the union of its `options`; `string`, `reference`, `date` and `datetime` give `string`; `integer` and `decimal` give `number`; `boolean`; the array types give arrays; `composite` gives `unknown`), and `FieldValueOf<typeof ORGANIZATION_FIELD_SET, 'fulfilmentStrategy'>` is the core strategy union. `FieldRuleViolationDetail` and `FieldWriteForbiddenDetail` accept an optional `projectedOnto: string`. `ERROR_CODES` has `COMMAND_FIELD_INPUT_MISSING` and `FIELD_PROJECTION_INVALID`.
- [x] T148 Implement T147 in `packages/contracts/src/admin-forms.ts` and `errors.ts`, export from the barrel, and add an additive `@endora-commerce/contracts` changeset.
- [x] T149 [T][P] `packages/platform/src/kernel/forms/field-slot-hook.test.ts`: `projects` is optional, and without it the returned entries are unchanged (the existing tests pass unedited). With it, each returned entry carries the same `slotProjection` declaration (module id stamped later). `expectTypeOf` refusals: a `key` outside the field set, a `from` outside the slice, a `project` returning a value outside `FieldValueOf`. `packages/platform/src/commands/hooks/registry.test.ts`: the sealed registry answers `slotProjections()` with one record per hook id and its module id, and `projectionSource(action)` is `undefined` until `useFieldProjections` is called, and attaching twice throws.
- [x] T150 [T][P] `packages/platform/src/kernel/forms/seal.test.ts`: one test per refusal, each naming the module, the hook id, the field set and the key: `projection-unknown-field` (an unknown key, an alias, a family member, an uncomposed field set), `projection-unknown-slot-key`, `projection-never-written`, `projection-scoped-writer`, `projection-writer-not-derivable`, `derived-input-rule-check-only`, `projection-code-undeclared`, and `projection-conflict` for two modules and for two entries of one module, with one of the modules switched off (the seal is presence-blind). A valid projection seals.
- [x] T151 [T][P] `packages/platform/src/commands/command-bus.projection.test.ts` (new, beside `command-bus.field-rules.test.ts`), with a fake writer Command implementing `fieldInput`:
  - **Order.** The projection step runs after `COMMAND_EXTENSION_UNCLAIMED` and the buyer-self-service guard, and before `capture`: a `capture` spy sees the derived input. `derive` is called once, with every module's values, keys sorted.
  - **Agreement and rules.** The agreement check runs before the field-rule check and the module hooks (spy order). The field-rule check sees the derived value in the hook data.
  - **Refusals.** An invalid slice is `422 FIELD_SLOT_INPUT_INVALID` with `capture` never called. A sent matching core value is accepted. A sent disagreeing one is `422 <mismatchCode>` with `details: [{ path: '<key>' }]` and no audit entry. A slot value with a defined projection on an action whose writer does not write the key is `422 FIELD_SLOT_INPUT_INVALID` at the slot's path. A `project` answering `undefined` derives and refuses nothing.
  - **Agreement check.** An update changing the key without `from` and disagreeing with `current` is `422 <mismatchCode>`. A `current` of `null` with an `undefined` projection is accepted. A create uses `project(null)` and never calls `current`. An update that does not change the key never calls `current`.
  - **Off and no projection.** A projecting module that is off derives and checks nothing, and its slice is `COMMAND_EXTENSION_UNCLAIMED`. An action with no projection calls neither `sent` nor `current`.
  - **Defects.** A Command without `fieldInput` is `500 COMMAND_FIELD_INPUT_MISSING`. A `derive` that throws is `500 FIELD_PROJECTION_INVALID`, whose message names the module, hook and key and does not contain the value.
  - **Children.** The step runs for a child Command run through `ctx.run` with its own `extensions`.
- [x] T152 [T][P] `packages/platform/src/kernel/forms/field-rule-check.test.ts`: with `projected` naming a derived key, a `422` and a `403` entry on it carry the slot path and `projectedOnto`. A key the caller sent keeps its own path. The buyer-self-service skip is unchanged. Without `projected`, every existing test passes unedited.
- [x] T153 Implement T149 to T152:
  - `packages/platform/src/commands/command.ts`: `Command.fieldInput`.
  - `commands/hooks/types.ts`: `slotProjection` on the `beforeCommit` entry, and `FieldRuleCheckContext.projected`.
  - `commands/hooks/registry.ts`: collect the projections at seal, `useFieldProjections`, `projectionSource`.
  - `commands/hooks/errors.ts`: the two `500` builders.
  - `commands/command-bus.ts`: the projection step in `execute`, and the agreement check at the head of `runBeforeCommitHooks`. The agreement check runs on an action with a projection but no other hook, too.
  - `kernel/forms/types.ts`: `derivedInput`.
  - `kernel/forms/field-slot-hook.ts`: `projects`, `FieldSlotProjections`, `FieldSlotProjection`.
  - `kernel/forms/seal.ts`: the refusals, and `errorCodes` and `projections` on `FormSealInput`. `formCompositionFrom` derives `errorCodes`.
  - `kernel/forms/registry.ts`: `FormRegistry` is the projection source.
  - `kernel/forms/field-rule-check.ts`: the re-pathing.
  - `composeModules`: calls `useFieldProjections` beside `useFieldRuleCheck`.
  - `_lifecycle`: `FIELD_PROJECTION_INVALID` and `COMMAND_FIELD_INPUT_MISSING` in its manifest `errorCodes` (following `COMMAND_HOOK_DATA_MISSING`'s precedent for where a `COMMAND_*` code is translated), the `fieldSlots.notProjectedHere` sentence, en + pl.
  - The `./kernel` barrel exports the new types; run `check:platform-surface`. Add a `@endora-commerce/platform` changeset.
  - Done. Also `ctx.commandHooks` (`kernel/module-context.ts`) forwards the `slotProjection` a `beforeCommit` entry carries; it rebuilt each entry from four fields and dropped it, which T158 found (test in `module-context.commandhooks.test.ts`). `COMMAND_FIELD_INPUT_MISSING` is declared and translated by `_i18n`, beside `COMMAND_HOOK_DATA_MISSING`; `FIELD_PROJECTION_INVALID` by `_lifecycle`.
- [x] T154 [T] packages/test-kit/src/forms/writers.test.ts: for a derivedInput writer, expectFieldSetWriters fails when the Command has no fieldInput, when fieldInput.sent() differs from the case's derived.sent (a key omitted or one outside the field set), or when fieldInput.derive(derived.refuses) does not throw; and fails when the case has no derived. It passes a correct writer. Writers without the flag are unchanged. Whether derive reaches the projection's after and changed needs run and an em: the owner's Command test proves it (T156, D-300.79), not the kit.
- [x] T155 Implement T154 in packages/test-kit/src/forms/index.ts: FieldSetWriterCase gains an optional derived: { sent: Record<string, unknown>; refuses: Record<string, unknown> }, required for a derivedInput writer; derive is called last (it mutates the Command); the helper stays synchronous. A test-kit minor changeset. Amend field-rules.md §2 (the test-helpers bullet: the helper "runs each writer's Command in a fixture") and hookable-writers.md §4 item 6 ("the writer test holds it") to match.

### WP-SP2 `organizations` (`hookable-writers.md` §4 item 6)
- [x] T156 [T] `packages/modules/organizations/src/backend/forms/organization-field-set.test.ts` (or the module's existing writer test): `organization.admin_patch` is registered `derivedInput: true`, no other writer is, and `expectFieldSetWriters` passes. `admin-patch-organization.command.test.ts`:
  - `sent()` answers the patch's field-set keys only;
  - derive({ fulfilmentStrategy }) is written by run: writer.project(command.hookData(result)) returns it in after and names it in changed, and the audit state's changedFields names it (the run-based half of field-rules.md §2, D-300.79);
  - `derive({ fulfilmentStrategy: 'teleport' })` throws;
  - a derived value equal to the stored one is not named.
- [x] T157 Implement T156: `fieldInput` on `makeAdminPatchOrganizationCommand`, parsing each value with `adminPatchOrganizationRequestSchema`'s schema for that key, and the flag on the writer. Add an `organizations` changeset.

### WP-SP3 example overlay and docs (US5, SC-004; FR-017, FR-073)
- [x] T158 [T] Amend `backend/test/integration/overlay/form-extension-fixture-replacement.test.ts`:
  - A slot-only `PATCH` sets `fulfilmentStrategy` to the projection, with one `organization.admin_patch` entry whose `changedFields` is `['fulfilmentStrategy']` and whose `extensions.form_extension_fixture.changedFields` is `['dispatchPolicy']`.
  - A slot-only `PATCH` to a policy with the same projection does not name `fulfilmentStrategy`.
  - The two existing mismatch tests keep their code and now also assert `details[0].path === 'fulfilmentStrategy'`.
  - The matching both-fields write is still `200`.
  - A `POST /api/v1/admin/organizations` with `extensions.form_extension_fixture.dispatchPolicy` is `422 FIELD_SLOT_INPUT_INVALID` at `extensions.form_extension_fixture.dispatchPolicy`, and nothing is written.
  - The off test also asserts that a slot-only `PATCH` while off is `422 COMMAND_EXTENSION_UNCLAIMED`, and that, back on, a core-only `PATCH` that disagrees with the kept policy is refused with the fixture's code.

  `form-extension-fixture-off-state.test.ts` (T073) passes unedited.
- [x] T159 Implement T158:
  - **The fixture.** In `backend.ts`, delete the `dispatch-projection` entry and declare `projects` on the `organization-profile` hook (`fieldSet: ORGANIZATION_FIELD_SET`, `mismatchCode: FORM_EXTENSION_FIXTURE_ERROR_CODES.PROJECTION_MISMATCH`, one entry `{ key: 'fulfilmentStrategy', from: 'dispatchPolicy', project, current }`, with `project` answering `undefined` for `null`). In `hooks/profile.ts`, delete `checkDispatchProjection` and add the `current` reader over `storedProfile`. Rewrite the doc comments in `manifest.ts`, `backend.ts` and `hooks/profile.ts`.
  - **The divergence.** In `backend/src/apps/example/divergence.ts`, remove the `#dispatch-projection` reason and extend the `organization-profile-organization-admin-patch` reason with the projection. Regenerate `divergence.generated.ts` and `.md`, and run `check:divergence`.
  - **The pattern contract and the docs.** Amend `contracts/field-replacement-pattern.md` if the implementation moved anything. In `docs/docs/architecture/admin-form-extensions.md`, rewrite *The replacement pattern* steps 3 and 4: the `verbatim-from` block becomes the `projects` excerpt of `backend.ts`. Replace *What holds today, for an optional core field* with what the platform does (derive, rules at the slot's path, the mismatch refusal, audit, the writers of `on` only, the `create` refusal, off) and the permission advice of D-300.78. In *What the server holds*, add a short *A replaced core field* subsection. In *What is on the contract surface*, add `projects`, `fieldInput` and `derivedInput`. Edit the Polish twin under `docs/i18n/pl/docusaurus-plugin-content-docs/current/architecture/` in the same MR, then run `docs:translations:pin` and `check:docs-translations` (`docs/docs/contributing/documentation-i18n.md`).
  - **The conventions.** Add the contract-surface rows for the three new published names in `specs/conventions/contract-surface.md`.
- [x] T160 [T] *(D-300.80, owner ruling on OQ-2080-1, option (b))* `packages/platform/src/kernel/forms/seal.test.ts`: a projection whose core key has a writer, hookable or rule-check-only, neither in `on` nor in `unprojected` is refused (`projection-unlisted-writer`); a listed one seals; an `unprojected` action that is no writer of a projected key, is in `on`, or is listed twice is refused (`projection-unprojected-unknown`); presence-blind. `field-slot-hook.test.ts`: `unprojected` is stamped on the declaration, and an empty `reason` is refused at registration. `packages/cli/test/divergence-field-slot-hook.test.ts`: the walk carries `unprojected`, sorted by action, on the hook's `command-hook` entries, the report shows each writer with its reason, and an unreadable list is a `computed-subject`. Then implement it (`FieldSlotProjections.unprojected`, `SlotProjectionDeclaration.unprojected`, the two `FormCompositionCode`s, the `command-hook` detail's `unprojected` in `@endora-commerce/contracts`), list `organization.merge.start` and `organization.merge.finalize` in the fixture with their reasons, regenerate the divergence report, and amend `field-slots.md` §4.1, `field-overrides.md` §3, `field-replacement-pattern.md` §2 and §3, and the docs (en + pl).

## Phase 10 ruling follow-ups (D-300.68, R-32)

D-300.68 adds no task. It amends T070 and T071 (WP-F) above to `contracts/form-extensions-screen.md`, which adds the screen's read to WP-F.

## Phase 12 ruling follow-ups (D-300.83 to D-300.92, R-35)

- WP-P7 is split in two (D-300.88). T065 to T066 above are WP-P7a. T113 and T113a, in Phase 5's
  follow-ups, are WP-P7b, which starts after WP-P7a merges.
- WP-L2 (T067 to T069) shows a member row's `orphaned` status and `position-fallback` notice as for
  any row. Its position control offers sibling members only, for a member row.
- WP-F's screen shows `fields[].members` under the family's row.
- WP-DOC describes member overrides, their sibling-only `position`, and the dormant and missing
  cases in `docs/docs/architecture/admin-form-extensions.md`, in `en` and `pl`.
- D-300.92 lands in WP-P7b (T113, T113a): the seal refuses `required` on a member, and the
  WP-P7b changesets, the 0.114.0 note and `catalog.md` advertise no member `required`.

## Field-set rules ruling follow-ups (D-300.90, R-36, issue #2115)

T161 to T165 are numbered after the open branches' T147 to T160, to avoid a collision.

- [x] T161 [T] `EffectiveFieldRuleSchema` (`EffectiveFieldSchema.pick` of `key`, `validation`, `requiredWhen`, `writePermission`, `overriddenBy`), `EffectiveFieldSetRulesSchema` (`{ id, fields }`) and an optional `fieldSets` on `EffectiveFormsResponseSchema`, absent when no field set has a server-enforced rule; schema tests and a `minor` contracts changeset (D-300.90). Done on `feat/2115-field-set-rules`.
- [x] T162 [T] `computeEffectiveForms` serves `fieldSets`: per field set whose owner is present, every core key in `rules ∪ ownerWritePermissions` with a server kind, through the same `effectiveValidation`, `overriddenBy` filtered to server kinds, sets by id and keys by code point, empty sets and an empty list omitted; the operator rows not read. Tests: every key a served form shows equals that form's server kinds; owner off serves no entry; a rendering module off still serves it; operator rows change nothing; no slot key is listed. A `minor` platform changeset (D-300.90). Done on `feat/2115-field-set-rules`.
- [x] T163 [T] The admin kit's `useEffectiveFieldRules(fieldSetId)` over the existing provider (`fieldRulesOf` on the context), exported from the barrels; `clientFieldViolations` and `isEffectivelyRequired` take an `EffectiveField` or a `ClientFieldRule` (`EffectiveFieldRule` with an optional `control`; none means no integer check). Tests for the hook's fetch, refresh, failure and no-provider states, and for the check over field-set rules; a `minor` admin-kit changeset (D-300.90). Done on `feat/2115-field-set-rules`.
- [x] T164 [T] The organization member dialogs consume `customer_account`'s rules for `email`, `firstName` and `lastName`: read-only when the effective `writePermission` is not held, in the edit dialog and on the add dialog's create way (the invitation writes no account); a create whose required field is read-only is blocked with `_lifecycle` `errors.FIELD_WRITE_FORBIDDEN` under it, after a test confirming that the create counts every written field as changed (field-rules.md §5 step 5); `clientFieldViolations` over the three keys in the `fieldRules.<code>` sentences; a `requiredWhen` with a leaf outside them is dropped. The add dialog clears the create way's stale name and password refusals on a way switch (#2116 review). Tests in `organization-detail-members-dialogs.test.tsx`; a `minor` mod-organizations changeset. Done on `feat/2115-field-set-rules`.
- [x] T165 (WP-DOC) `contracts/field-overrides.md` §2 and `field-rules.md` §6; `docs/docs/architecture/admin-form-extensions.md`, the organizations module page (the documented gap replaced) and the 0.114.0 upgrade notes, `en` and `pl`, re-pinned (D-300.90). Done on `feat/2115-field-set-rules`.

## Issue #2129 ruling follow-ups (D-300.94, R-38)

- [x] T166 [T] `requiredWhenConditions` on `EffectiveFieldSchema`, picked by `EffectiveFieldRuleSchema`; the combined `requiredWhen` deprecated since 0.114.0; `REQUIRED_WHEN_CONTRIBUTION_VECTORS` (the two-module case, one module's top-level `any`, two contributions that only fit the caps apart); a `minor` contracts changeset (D-300.94). Done on `feat/2129-required-when-conditions`.
- [x] T167 [T] `effectiveValidation` serves the list in `forms[].fields` and `fieldSets[].fields`, and the combined key only within the caps; the seal's `override-conflict` on contributions that only fit apart is lifted; the field-rule check runs the shared vectors (D-300.94). Done on `feat/2129-required-when-conditions`.
- [x] T168 [T] Admin kit: `clientFieldViolations` holds each served condition on its own changed fields, `isEffectivelyRequired` is true when any is, `requiredWhenConditionsOf` falls back to the combined key; the organization member dialog judges each condition by its own leaves (D-300.94). Done on `feat/2129-required-when-conditions`.
- [x] T169 (WP-DOC) `spec.md` (the ruling, the notes on D-300.11, FR-045 and D-300.90), R-38, `field-rules.md` §5 – §6, `field-overrides.md` §2, `data-model.md`; the guide and the 0.114.0 upgrade notes, `en` and `pl`, re-pinned. Done on `feat/2129-required-when-conditions`.

## Dependencies (summary)

```text
H1 ─┐        ┌─ B2 ─┐
H2 ─┤        │      ├─ E1 ─┬─ E2
H3 ─┤  A ─┬─ B ─────┤      ├─ E3 (H1)
    │     │  └─ C ──┘      ├─ E4 (H2)
    │     └─ D             ├─ P1 (H3) ─ P2…P6 ─ P7a ─ P7b
    │                      └─ G (E1, P1)
    └──────────────────────  L1 (B) ─ L2 (C) ;  F (B) ;  DOC last

T143 (E2's detail swap) after E4 (#2048), and before T080.
#2080: SP1 (B) ─ SP2 (E1) ─ SP3 (G) ─ T160 (D-300.80).
P7a and P7b each add a contracts changeset to `admin-forms.ts` (D-300.88): serial, not parallel.
```
