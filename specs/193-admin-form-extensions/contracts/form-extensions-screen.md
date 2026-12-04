# Contract: the form-extensions platform screen and its read (FR-072, US7, D-300.68, R-32)

**Status**: ruled (D-300.68, architect ruling, 2026-12-01). WP-F (T070, T071).

The screen answers one question for a platform administrator: *what do the modules and the
deployment declare about each form, and which of those modules are switched off?* It is a
declaration report, not a render. What a form looks like after every layer is the effective forms'
(`field-overrides.md` §2), and what the business operator changed is the Form layout screen's
(`operator-form-layout.md` §6).

## §1 The route

`_lifecycle` registers it in `packages/platform/src/lifecycle/routes.admin.ts`, as
`registerFormExtensionsAdminRoutes`, beside `registerCommandHookAdminRoutes`:

```
GET /api/v1/admin/form-extensions      preHandler: requireAdmin('platform.modules.read')
200 FormExtensionsResponseSchema
```

- **Who registers it.** `_lifecycle`'s `registerModule` (`packages/platform/src/lifecycle/backend.ts`),
  in its own `ctx.ungatedRoutes` call, guarded as the effective forms are: `'formRegistry' in
  cradle`, so a root that composes no form registry serves neither. The reason string says what
  the command-hook plan's does: the route reports on module presence, so gating it on a module's
  presence is the circle D-36 breaks. `_lifecycle` is non-deactivatable in any case.
- **The gate** is `platform.modules.read`, the code FR-072 names and every other platform
  introspection screen uses (`/api/v1/admin/modules`, `/api-interceptors`, `/command-hooks`).
  Unlike the effective forms, this read is not needed to render anything, and it lists what
  switched-off modules declare, so it is not served to every admin.
- **Read-only.** Every row is shipped code (manifests and the deployment's `divergence.ts` grants),
  so there is no write route and no Command.
- **Where it is computed.** A pure function, `computeFormExtensions(sealed, isPresent)`, in
  `packages/platform/src/kernel/forms/form-extensions.ts`, beside `effective-forms.ts`, exposed as
  `FormRegistry.formExtensions()`. It reads the sealed model (`SealedForms`) and asks
  `isPresent` — the registry's own predicate, the live effective state — once per module per
  request. Before the seal it answers `{ forms: [] }`.
- **No memo, no `ETag`, no cache headers.** The sealed model is frozen and presence is read live, so
  there is nothing to invalidate. Only a platform administrator reads it, on opening the screen. It
  is cheap: one pass over forms × keys × overrides. Same terms as `/command-hooks`.
- **No operator rows.** The handler does not call the operator layer (`formLayoutOverrideSource`),
  so it reads no table, and its answer does not depend on `custom_fields`.
- **Tenancy.** The response is deployment-wide and holds no tenant data (R-19). The handler reads
  no tenant-scoped row.

## §2 The response

The schemas live in `packages/contracts/src/admin-forms.ts`, after `EffectiveFormsResponseSchema`.
The change is additive (a `minor` contracts changeset).

```ts
/** A module's id and its live effective presence (`isPresent`), as `/command-hooks` reports it. */
export const FormExtensionsModuleSchema = z.object({
  module: z.string(),
  moduleEnabled: z.boolean(),
});

/** One module's code overrides of one field on one form. */
export const FormExtensionsOverrideSchema = z.object({
  module: z.string(),
  /** The same tuple `EffectiveFieldSchema.overriddenBy` uses, held equal to `MODULE_ORIGINS`. */
  origin: z.enum(EFFECTIVE_ORIGINS),
  /** Presentation kinds on this form, server-enforced kinds on every form; `FIELD_OVERRIDE_KINDS` order. */
  kinds: z.array(z.enum(FIELD_OVERRIDE_KINDS)).min(1),
  moduleEnabled: z.boolean(),
});

export const FormExtensionsFieldSchema = z.object({
  /** The live key, as the form declares it. */
  key: z.string(),
  /** The section the form declares it in (before any `position` override). */
  section: z.string(),
  type: z.enum(FIELD_VALUE_TYPES),
  /** Required on create by core. */
  required: z.boolean(),
  /** The kinds the owner invites (R-8). */
  accepts: z.array(z.enum(FIELD_OVERRIDE_KINDS)),
  overrides: z.array(FormExtensionsOverrideSchema),
  /**
   * D-300.83: on a family key only, the members some module overrides on this form, by key in
   * code-point order. Absent when none (and always on a key that is not a family).
   */
  members: z.array(z.object({ key: z.string(), overrides: z.array(FormExtensionsOverrideSchema).min(1) })).optional(),
});

export const FormExtensionsFormSchema = z.object({
  id: z.string(),
  fieldSet: z.string(),
  mode: z.enum(['create', 'edit']),
  /** The field set's owner. */
  owner: FormExtensionsModuleSchema,
  /** The module whose manifest lists the form in `adminForms`, which renders it. */
  declaredBy: FormExtensionsModuleSchema,
  fields: z.array(FormExtensionsFieldSchema),
});

export const FormExtensionsResponseSchema = z.object({
  forms: z.array(FormExtensionsFormSchema),
});
```

Field by field:

| Path | Source in the sealed model | Notes |
| --- | --- | --- |
| `forms[]` | `SealedForms.forms` | **Every** sealed form, whatever its modules' presence (§3). In `SealedForms.forms` order (field set, then declaration), the order the effective forms use, so the two reads list forms alike |
| `.id`, `.fieldSet`, `.mode` | `SealedForm` | |
| `.owner` | `SealedFieldSet.ownerModuleId`, `isPresent` | |
| `.declaredBy` | `SealedForm.moduleId`, `isPresent` | Often the owner. Differs where a module renders another's field set (`customer_account.edit`, declared by `customers`, owned by `customer_accounts`) |
| `.fields[]` | `SealedForm.sections[].keys` | Every key the form declares, in declared order |
| `.fields[].section` | the declaring section's key | Not the effective position; a `position` override appears as the kind `position` |
| `.fields[].type`, `.required`, `.accepts` | `SealedFieldSet.field(key)` | The core declaration |
| `.fields[].overrides[]` | `SealedFieldSet.overrides` with `fieldKey === key` | **Not** filtered by presence. Grouped per module, kinds unioned, sorted by module id in code-point order (`byCodePoint`). A module's override is listed on this form when it sets a server-enforced kind (`validation`, `requiredWhen`, `writePermission`), or when it sets a presentation kind and this form is in its `forms` (`SealedOverride.forms`). This is the rule `overriddenBy` uses, without the presence filter. A module whose overrides of this field set only presentation kinds for other forms is not listed here |
| `.overrides[].origin` | `SealedOverride.origin` | The composer's derivation (189 `module-origin.md` §2) |
| `.overrides[].moduleEnabled` | `isPresent(module)` | Read per request |
| `.fields[].members[]` | `SealedFieldSet.overrides` whose `fieldKey` is a member of this family key (D-300.83) | The same grouping and placement rule as `.overrides[]`, per member key. A member with no override listed on this form is not an entry. The screen shows them under the family's row. Existence is not judged here: the report is about declarations |

**No `granted` flag.** 188's plan carries `granted`, because a policy participant may be a package
without a grant. Here the seal refuses a `package` override with no `formOverrideGrants` entry
(`PackageFormOverrideNotGrantedError`). Every `package` row the screen receives is therefore
granted, and the screen says so from `origin` alone.

## §3 Forms whose owner or declaring module is off

The effective forms skip such a form (`computeEffectiveForms`, FR-052, FR-098). This read does not.

- The form **is listed**, with `owner.moduleEnabled` or `declaredBy.moduleEnabled` `false`. The
  form's fields and every override on them are listed as for any other form.
- Each override keeps **its own** module's `moduleEnabled`. An override from a module that is on,
  on a form whose owner is off, reads as on. It is declared and in force once the owner returns, and
  it is not rendered now because the form is not. The screen shows both facts (§4), and does not
  fold the form's state into the override's.
- A module switched off by a dependency that failed closed reads `moduleEnabled: false`, as on
  `/command-hooks`. `isPresent` is the effective state, which already includes it.
- A module that the platform does not compose at all (the availability axis, XVII) is not in the
  sealed model, so neither are its forms and overrides. This matches every other platform
  introspection screen. Such a module is not part of this deployment, so nothing of it is
  "switched off" here.

## §4 The screen

**Files.**
- `packages/admin-shell/src/modules/platform/FormExtensionsPage.tsx`.
- `form-extensions-api.ts` beside it, with `getFormExtensions()` through `apiClient`, as
  `command-hooks-api.ts` does.
- The route `/platform/form-extensions`, in `packages/admin-shell/src/App.tsx` beside the
  command-hook routes.
- An AppShell entry in `packages/admin-shell/src/components/AppShell.tsx`, beside *Command hooks*
  (`module: null`, `requiredPermission: 'platform.modules.read'`).

**Primitives (IX).** The screen is modelled on `CommandHooksPage.tsx` and uses what it uses:
`PageHeader`, `Card`, `Badge`, `EmptyState`, `Alert` and `Skeleton` from
`@endora-commerce/admin-kit/ui`, `HelpTip` from the same entry, and `ResponsiveTable` from
`@endora-commerce/admin-kit/components`. FR-072 says "the policy-points screen's primitives", but
188's `PolicyPointsPage.tsx` is not on `master`. 188 specifies it as a `CommandHooksPage` sibling
(`specs/188-policy-points/contracts/admin-and-introspection.md` §2; its "`DataTable`" and
"`StatusBadge`" are not kit exports), so the primitives are the same. No new primitive.

**Data.** Three sources, each the existing one for what it carries:

| What | Source |
| --- | --- |
| Forms, fields, code overrides, their modules' state | `GET /api/v1/admin/form-extensions` (§2) |
| Slot fields | `useAdminFormContributions().fields` (`packages/admin-kit/src/zones/AdminContributionsProvider.tsx`): every bundled admin layer's slot contributions, unfiltered, off modules included |
| A slot field's module state | `useModulePresence().presenceOf(module)` |

The page refetches the read whenever the presence provider refreshes, so the server's
`moduleEnabled` and the client's presence describe the same snapshot within one refresh.

**Content.**
- **One section per form** (`forms[]` order), headed by the form id and its mode, with the owner and
  the declaring module named. When either is off, the header shows a "Not rendered" badge naming the
  module or modules that are switched off (§3).
- **A fields table per form**, with columns key, section, type, required, accepts and overrides.
  The overrides cell lists one entry per module. Each entry shows:
  - the module id;
  - the origin as a `Badge` through a `defineEnumLabels` map over `MODULE_ORIGINS`;
  - the kinds through a `defineEnumLabels` map over `FIELD_OVERRIDE_KINDS`;
  - "switched off" when `moduleEnabled` is `false` (US7 scenario 2), never hidden;
  - for `origin: 'package'`, "Granted by the deployment", with `HelpTip` text naming `divergence.ts`.
- **A slot-fields table per form**: the slot contributions whose `fieldSet` is the form's and whose
  `forms` is absent or includes the form id. Columns are the wire key `<module>.<key>`, the label
  (the contributor's `labelKey`, falling back to the wire key when that bundle does not resolve),
  type, anchor (field or section, and position), and the module with "switched off" when it is not
  present. The table is omitted when the form has none.
- A slot contribution whose module the presence projection does not list is not shown, on §3's
  last rule. A slot contribution naming a field set or form the read does not return is not shown
  either. The admin bundle cannot add a form the server does not compose.
- **Presence unreadable** (issue #2113). When the presence projection was never read (the request
  failed and no earlier projection exists), the rule above cannot be applied: the slot-fields tables
  are kept unfiltered, so a contribution from a module this deployment does not compose may be
  listed, and a warning says presence could not be read and the *switched off* marks may be missing
  or out of date. When a later refresh fails, the last projection read keeps filtering and marking,
  under the same warning.
- **No operator layer.** The screen does not show operator rows or their count. A sentence under the
  page header says that business-operator changes are on *Custom fields → Form layout*. It links to
  `/custom-fields/forms` only when the viewer holds `custom_fields:read`. `custom_fields` is
  non-deactivatable, so no presence check is needed.
- **Empty state.** No declared form gives one `EmptyState`. A form with no override and no slot field
  is still listed, because US7 scenario 1 lists every declared form.
- **Read-only.** There is no control that writes.

**Not on this screen** (each is reported elsewhere, and repeating it here would make this a second
renderer of the effective form):
- whether a `control` override falls back because the control's own module is off;
- whether a `validation` tightening is dropped because the module of a format it relies on is off;
- the effective position, label or merged rule.

The first two are effective-form facts. The Form layout screen shows the layered detail. An override
on a field set field that **no form shows** (a server-enforced kind on, for example, a key in no
section) is on no form, so it is not on this screen. The divergence report (`form-override`,
FR-070) is the complete inventory of overrides, and the screen's copy says so in one sentence.

**Palette (XVI).** `_lifecycle`'s manifest (`packages/platform/src/lifecycle/manifest.ts`) gains
`open-form-extensions`:
- `targetRoute: '/platform/form-extensions'`;
- `requiredPermission: 'platform.modules.read'`;
- `keywordsKey: 'actions.openFormExtensions.keywords'`, with the keywords `forms`, `fields`,
  `overrides`, `extensions` and `deployment`.

**Translations.** Every string is in `_lifecycle`'s bundles (`packages/platform/src/lifecycle/i18n/en.json`,
`pl.json`), under `platform.formExtensions.*`: the title, the copy, the column heads, the badges, the
origin labels and the 13 kind labels. The action's label and keywords are in the same bundles. The
nav label is `appShell.nav.platformFormExtensions`, beside `platformCommandHooks`.

**Off-state (XVII).** The screen belongs to `_lifecycle`, which is non-deactivatable, so it has no
off-state of its own. Its subject is other modules' off-state, which §3 covers.

## §5 Tests

Red first (Principle III). These are T070's tests.

1. **Contracts**, in `packages/contracts/src/admin-forms.test.ts`: `FormExtensionsResponseSchema`
   accepts a form whose owner is off and whose fields carry overrides from an off and an on
   module. It refuses an override with no kinds and an unknown kind or origin.
2. **Pure computation**, in `packages/platform/src/kernel/forms/form-extensions.test.ts`, over a
   sealed composition built as `effective-forms`' tests build theirs:
   - every sealed form is listed, in sealed order, its keys in declared order with their declared
     section;
   - a form whose owner is off and a form whose declaring module is off are both listed, with the
     right `moduleEnabled` on `owner` and `declaredBy`;
   - an off module's override is listed with `moduleEnabled: false`, beside an on module's with
     `true`;
   - presentation kinds appear only on the forms in the override's `forms`, and server-enforced
     kinds appear on every form that shows the field;
   - one entry per module, kinds in `FIELD_OVERRIDE_KINDS` order, modules in code-point order;
   - an override that targets a deprecated alias is listed under the live key;
   - a `package` override's `origin` is `package`;
   - before the seal, `{ forms: [] }`;
   - flipping `isPresent` between two calls changes `moduleEnabled` with no rebuild.
3. **Route**, in `packages/platform/src/lifecycle/routes.admin.forms.test.ts`: it answers the schema
   behind `requireAdmin('platform.modules.read')` (`403` without the code, `401` with no session);
   it sends no `ETag`; and it never calls the operator layer (a `formLayoutOverrideSource` spy has
   no call after a request).
4. **Contract**, on Postgres, in `backend/test/contract/_lifecycle/form-extensions.contract.test.ts`,
   on the `example` deployment, whose `form_extension_fixture` declares overrides on `organization`:
   - the fixture's overrides are listed on `organization.edit` with `origin: 'deployment'` and
     `moduleEnabled: true`;
   - with the fixture switched off (`registryCache.__setEnabledForTesting`, as
     `command-hooks-plan.contract.test.ts` does), the same overrides are still listed, with
     `moduleEnabled: false`, while `GET /api/v1/admin/effective-forms` in the same state omits
     them (US7 scenario 2);
   - with `crm` switched off, `opportunity.create` and `opportunity.edit` are still listed, with
     `owner.moduleEnabled` and `declaredBy.moduleEnabled` `false`, while the effective forms omit
     them (`organizations`, being non-deactivatable, cannot serve this case);
   - `401` with no session.
5. **Screen**, in `admin/test/modules/platform/FormExtensionsPage.test.tsx`, beside
   `CommandHooksPage.test.tsx`:
   - every form in the response is rendered, including one with nothing on it;
   - an off module's override shows "switched off";
   - a form whose owner is off shows "Not rendered" naming it;
   - the origin and kind labels come from their `defineEnumLabels` maps, so an unknown value renders
     as itself;
   - a `package` row shows the grant note;
   - slot fields are listed from the provider's contributions under the right form, an off slot
     module shows "switched off", and a contribution for a form not in the response is not shown;
   - the Form layout link is present only with `custom_fields:read`;
   - empty, loading and error states;
   - no control writes;
   - an axe check.
6. **Palette coverage**, in `admin/test/components/AppShell.palette-form-extensions.test.tsx`,
   modelled on `AppShell.palette-command-hooks.test.tsx`: `open-form-extensions`, built from the
   shipped manifest and bundles, reaches `/platform/form-extensions` from ⌘K in `en` and `pl`, and
   is absent without `platform.modules.read`.
