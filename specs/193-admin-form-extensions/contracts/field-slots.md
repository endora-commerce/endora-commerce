# Contract: field slots (FR-010 – FR-016, R-3 – R-6)

## §1 Contribution (admin layer)

`AdminContributions` (`packages/contracts/src/admin-contributions.ts`) gains three optional arrays:
`fields` (this section), `controls` (`input-controls.md` §3), `fieldBehaviours`
(`field-rules.md` §4).

```ts
export const AdminFieldContributionSchema = z.object({
  fieldSet: z.string(),                         // e.g. 'organization'
  /** Default: every form of the set. */
  forms: z.array(z.string()).min(1).optional(),
  /** Module-local; the wire key is `<moduleId>.<key>`. */
  key: z.string().regex(/^[a-z][a-zA-Z0-9]{0,47}$/),
  type: z.enum(FIELD_VALUE_TYPES),
  anchor: z.union([
    z.object({ field: z.string(), position: z.enum(['before', 'after']) }),
    z.object({ section: z.string(), position: z.enum(['start', 'end']) }),
  ]),
  weight: z.number().int(),
  labelKey: translationKey,                     // contributor's own bundle
  helpKey: translationKey.optional(),
  requiredPermission: PermissionRequirementSchema.optional(),   // render gate
  writePermission: z.string().optional(),       // @deprecated, ignored (#2099, D-300.91): see below
  readPermission: z.string().optional(),        // @deprecated, ignored (#2099, D-300.91): see below
  /** Shown only when true; same vocabulary as overrides (field-rules.md §3). */
  visibleWhen: FieldConditionSchema.optional(),
});
export interface AdminFieldContribution extends z.infer<typeof AdminFieldContributionSchema> {
  /** Default export: ComponentType<FieldSlotProps<T>> (§2). */
  readonly component: AdminComponentFactory;
}
```

`anchor.field` may name a core key of the set (or a live alias, warned) or `<ownModuleId>.<key>`.

**A slot's permissions are the server's, never the contribution's (issue #2099, D-300.91).** The
contribution's `writePermission` and `readPermission` are deprecated since 0.114.0 and ignored; they
still parse, and `check:admin-forms` warns `deprecated-slot-permission` (§6). Removal follows
`specs/conventions/contract-surface.md`.

- **Write.** The one write permission of a slot field is the code its module's
  `fieldSlotHook({ writePermissions })` names for the key (§4). The effective forms serve it as
  `forms[].slotPermissions` (`field-overrides.md` §2), and the kit renders the slot read-only exactly
  when that list names a code for its wire key that the session lacks. A code that only the
  contribution named would grey out a field the API, imports and ports still accept: form-only access
  control, which constitution XV forbids.
- **Read.** The backend `adminReads` `readPermission` (§4) is the one read permission: in edit mode
  the kit renders a slot only when the host read served its module's key (§3).

## §2 Component props

```ts
export interface FieldSlotProps<T = unknown> {
  readonly formId: string;
  readonly mode: 'create' | 'edit';
  readonly recordId: string | null;             // null on create
  readonly value: T | undefined;                // from the host read's extensions.<moduleId>.<key>
  readonly onChange: (next: T | undefined) => void;
  readonly readOnly: boolean;                   // host read-only, or the served slotPermissions code missing; the component honours it
  readonly error: string | undefined;           // mapped from extensions.<moduleId>.<key> details
  readonly control: FormFieldControlProps;      // id / aria wiring from the kit's FormField
  /** Read-only view of the form's current core values, for the contributor's own logic. */
  readonly formValues: Readonly<Record<string, unknown>>;
}
```

The kit renders the label, help, error and required marker through `FormField`; the component
renders the input only (IX).

## §3 Host-side rendering (admin-kit)

```tsx
const declared = useDeclaredForm({
  form: ORGANIZATION_FORMS.edit, fieldSet: ORGANIZATION_FIELD_SET, recordId: id,
  values, initialValues: loaded, onChange: (key, value) => …,
  extensions: record.extensions, readOnly: !canManage,
  render: {
    name:     { label: t('fields.name'), input: (p) => <Input {...p.control} value={p.value ?? ''} readOnly={p.readOnly} onChange={…} /> },
    taxId:    { label: t('fields.taxId'), input: (p) => … },
    parentId: { field: (p) => <OrganizationPicker … /> },
  },
});
<DeclaredFormProvider form={ORGANIZATION_FORMS.edit} declared={declared}>
  <DeclaredFormNotices />
  <DeclaredFormSection section="identity" frame={(content) => <EditorSection …>{content}</EditorSection>} />
</DeclaredFormProvider>
```

- `render` is given once, to `useDeclaredForm`, keyed by `FieldKeyOf` of the form. A missing
  renderer for a key the form shows is a type error.
- **`form` on the provider is required (D-300.29).** It names the form `declared` was built for, and
  the provider throws when the ids differ, in development and in tests. In production it calls
  `console.error` naming both ids and renders with `declared`'s form (D-300.41).
  `check:admin-forms` and `endora generate` read this attribute, in source or in its compiled
  `jsx(DeclaredFormProvider, { form })` twin, to know which forms a host renders
  (`unrendered-form`, `undeclared-form`).
- The provider reads the effective overrides (`field-overrides.md` §2) and the slot contributions,
  filtered by presence and `requiredPermission`, and, in edit mode, by the served `extensions` key
  (below), and computes the layout (§5).
- **Rendered in edit mode when the host read serves the module's key (issue #2099, D-300.91;
  replaces #2078's contribution `readPermission`).** On an edit form a slot renders only when the
  host read's `extensions` holds its module's key, as an object or `null`. An absent key means the
  module is not served there (§4): not opted into `adminReads`, off, or guarded by an `adminReads`
  `readPermission` the operator lacks. The slot could then only render an empty value, and a save
  would overwrite the stored one, so it is left out and never submitted. It stays in
  `extensionModules`, so the host keeps asking for it with `?extensions=`, and the server's answer
  decides. Until the read answers (`extensions` is `null`: the first read, or a failed re-read),
  the slot still renders, so the loading and error layouts do not jump, but the kit holds it
  read-only and never submits it, whatever the host passes: its value is not known, and a save
  would overwrite the stored one (PR #2125 review). The inline mode shows it loading (§3.1). Once
  the read arrives with the module's key the slot is editable. On a create form there is no
  read, and the write permission alone decides. The kit does not render a withheld slot as
  unavailable instead, because that would need a new state in the one-Save mode. It would also tell
  the operator that a field they may not read exists.
- `useDeclaredFormSubmission()` returns `{ core, extensions }` for the host's existing request: the
  host merges `extensions` into its body. A field hidden by `hidden` or by `visibleWhen`, and a
  read-only one, is not in `core` (keeps the stored value — the host endpoint merges). The one
  exception: a read-only, visible field that a present `fieldBehaviours` derivation targets on this
  form is in `core` with its derived value, on create always and on edit when the value differs
  from the loaded one (D-300.12; the replacement pattern relies on it). A hidden field is never
  submitted, derived or not.
- **`readOnly` (D-300.18).** A `{ label, input }` renderer, a `{ field }` renderer, a replacing
  control and a slot component each honour `readOnly` on their own input: `readOnly` where the
  element has it, `disabled` where HTML has no read-only state (switch, select, picker). The kit adds
  no `<fieldset disabled>`. It drops an operator change to a key it renders read-only, so the value
  shown is the value submitted, and warns once per key in development. A change made by the form
  itself (a derivation, a `default`) is not dropped.
- The host's existing one-Save session is unchanged; slots fold into the host part (FR-016), unless
  the host opts into the inline mode below.

### §3.1 Inline mode, for a host that saves each fact on its own (D-300.59)

`useDeclaredForm` takes an optional
`slotSave: { mode: 'inline'; save(moduleId: string, key: string, value: unknown): Promise<void> }`.
With it, each slot field renders the kit's `InlineEdit` instead of a `FormField`, and its value
saves on its own. `useDeclaredFormSubmission()` then never carries slot values.

- **Display.** Display mode shows text, as a fact does, never a disabled control. A slot
  contribution MAY export a `display` component (`ComponentType<{ value: T | undefined }>`).
  Without one, the kit formats by the contribution's `type`:
  - `string`: the text;
  - `integer` and `decimal`: the locale number;
  - `boolean`: the `core` bundle's yes or no;
  - `date` and `datetime`: the locale date;
  - `enum`: the value;
  - arrays: comma-joined;
  - empty: the kit's em dash for an empty fact.
- **Label.** `InlineEdit`'s label is the slot's label, and its `labelId` names the field. The
  display `<p>` it draws carries `id={labelId}`.
- **Editor.** The slot component renders as `InlineEdit`'s `editor`. `InlineEditorProps` map onto
  `FieldSlotProps.control` (`FormFieldControlProps`) as follows:
  - `id` → `control.id`;
  - `labelId` → `control['aria-labelledby']` for a group editor;
  - the help id, then `errorId`, → `control['aria-describedby']`;
  - `errorId` present → `control['aria-invalid'] = true`.

  `value` is the draft, `onChange` sets the draft, and `readOnly` is false while editing.
- **Help.** A slot's help (`helpKey`, or an operator override per D-300.17) sits behind a `HelpTip`
  beside the label, because help may be up to 280 characters and an inline line has an 80-character
  budget (`specs/conventions/module-i18n.md`). `InlineEdit` gains a `help` prop that renders the
  `HelpTip`, whose tip id is referenced (`aria-describedby`) by the *Edit* button in display mode
  and by the control while editing. The same prop serves the host's own facts that carry an
  override's help.
- **Module notices.** `DeclaredFormNotices`, the discarded-change notice for a slot module that is
  unclaimed or switched off, renders outside every per-slot component, because a per-slot component
  renders nothing once its module is gone. A save refused with `422 COMMAND_EXTENSION_UNCLAIMED`
  shows that notice's sentence on the field it came from, and the notice lists the field.
- **Rules.** Slot fields carry no client rules: the effective rules apply to core keys only, and a
  slot module's schema is server-side. `InlineEdit.validate` is not set, and the server's refusal
  is the sentence.
- **Save and its answers.** `save` calls the host's callback, which sends
  `{ extensions: { <moduleId>: { <key>: draft } } }`.
  - A rejection carrying `details[]` on `extensions.<moduleId>.<key>` shows its sentences in the
    inline error, joined in order when there are several.
  - An entry on another key of the same module, from a cross-key refusal in `write`, is shown on
    the field that was saved.
  - `403 FIELD_WRITE_FORBIDDEN` shows the platform sentence "You do not have permission to change
    this field" and closes nothing.
  - A `409` keeps the draft (the host's draft handling) and reloads the value.
- **Edit permission.** `canEdit` is false when the host is read-only or the operator lacks the
  code the effective forms serve for the slot in `slotPermissions` (FR-061, D-300.91).
- **No unsaved guard.** As with every fact in `specs/158-crm-opportunity-inline-editing/`, an open
  draft does not block navigation.

## §4 Server side

- **Host routes.** Each adopting host's admin create and update body schema gains
  `extensions: EntityExtensionsInputSchema.optional()` (`z.record(moduleIdRe, z.unknown())`, at most 8
  keys), forwarded unchanged to `Command.extensions`. Additive (Principle II). `customFieldWrites`
  declarations are unaffected.
- **Reading** (D-300.1): the host's admin detail route accepts `?extensions=<moduleId>[,…]`
  (`ExtensionsQuerySchema`) and answers each named module's D2 columns or its `adminReads: true`
  loader's value under `extensions.<moduleId>`. The admin form requests exactly the modules whose
  slots it renders.
  - The per-module value is `record<string, json> | null` (`ExtensionAttributesSchema`). An
    `adminReads` loader answers an object keyed by field, or `null`. Any other value fails the read
    with `EntityExtensionLoaderOutputError` (D-300.24).
  - A served module with no value for a record answers `null`. An absent key means the module is
    not served there: not requested, not opted in, absent or off (187 R-17 rule 2, D-300.25), or
    guarded by a `readPermission` the actor lacks (below).
  - **`readPermission` (issue #2078).** Opting into `adminReads` serves the module's data to
    everyone who may read the host. A module that keeps the data behind a permission of its own
    MUST name it as `readPermission`, on the column declaration (`defineColumnExtension`) or on the
    loader's registration, beside `adminReads: true`. Without the opt-in it is refused
    (`read-permission-without-admin-reads`). The read asks the request's actor, after presence and
    once per module per response, as `fieldSlotHook` asks a `writePermission`: an administrator
    through `admin_roles`' checker (the composed container's, which a request's platform scope
    cannot resolve), the system actor exempt, and a bound API key or no ambient context refused.
    An actor who lacks it gets no key for the module, and the request is not refused. At seal the
    code must be declared by the module or by a module in its dependency closure, or the
    composition is refused with `undeclared-read-permission`.
  - A module may not serve both on one host, meaning both its loader and its D2 columns opting into
    `adminReads`. Columns without `adminReads` beside an `adminReads` loader are allowed. The loader
    registry refuses the pair at registration (`loader-and-columns-on-one-host`, rule L4). The
    column reader that the composition roots pass to it refuses to answer before the ORM
    configuration has recorded its declarations (D-300.22, D-300.23).
- **Writing.** `@endora-commerce/platform/kernel` publishes:

```ts
export function fieldSlotHook<S extends z.ZodType>(spec: {
  readonly id: string;
  readonly on: readonly HookableActionRef<unknown>[];   // the field set's writers it extends
  readonly schema: S;                                   // the slice: { <localKey>: value } (partial)
  readonly writePermissions?: Readonly<Record<string, string>>; // localKey → code
  readonly write: (ctx: CommandHookContext<unknown>, slice: z.infer<S>) => Promise<readonly string[]>;
}): CommandHookEntry[];
```

  **A slice may hold one key (D-300.59).**
  - A slot schema MUST accept every one-key slice of its keys. `fieldSlotHook` checks only
    `safeParse({})` (D-300.17), so a cross-key `refine` that accepts `{}` and refuses `{ from }` is
    possible, and it is forbidden by this rule. The kit already sends only changed keys
    (`admin-kit/src/lib/forms/submission.ts`), so a one-key slice can reach any host, not only an
    inline one.
  - A cross-key invariant MUST live in `write`, checked against the stored row merged with the
    incoming keys. A violation refuses with `422 FIELD_SLOT_INPUT_INVALID`, `details[].path`
    `extensions.<moduleId>.<key>`, built with the helper that `field-slot-hook.ts` exports,
    `fieldSlotInputInvalid(moduleId, [{ key, message }])`, so the shape is the platform's. Values
    that must always change together are one composite slot field instead.
  - **Concurrency.** A host that offers the inline mode (§3.1) MUST lock its row before its hooks
    run (`PESSIMISTIC_WRITE`, as `crm.opportunity.update` does) and MUST advance its concurrency
    token on every write, an `extensions`-only write included. Two slot keys saved at once
    therefore serialise, and the second answers `409`. `organizations`' `admin_patch` checks
    `updatedAt`, which an `extensions`-only patch does not move, so it is not an inline host as it
    stands. `projects.project.update` is one once an `extensions`-only `PATCH` runs it
    (D-300.65): it locks the Project and advances `version`, the body's concurrency token.
  - **Fresh values.** The host's update route honours `?extensions=` as its detail read does, the
    inline save and its `409` re-read both pass the rendered modules, and the screen takes
    `extensions` from the answer.

  **A slot value is never required (D-300.17).** `fieldSlotHook` refuses, when it is called during
  registration, a `schema` that does not accept `{}` (`schema.safeParse({})` fails). The refusal
  names the module, the hook `id` and the remedy (make every key optional). A hidden slot, which the
  form never submits, therefore cannot make a host write fail. A value that must be present on
  every write is a core field, through the replacement pattern (`field-replacement-pattern.md`).
  Absent slice → no-op. Invalid → `422 FIELD_SLOT_INPUT_INVALID`, `details[].path`
  `extensions.<moduleId>.<key>`. A changed key whose `writePermissions` code the actor lacks →
  `403 FIELD_WRITE_FORBIDDEN` (same resolution as `field-rules.md` §5). `write` returns the changed
  field names, which the helper passes to `noteAuditChanges`.

  **`writePermissions` is the slot's one write permission (D-300.91).** The platform serves it to
  the admin as the effective forms' `slotPermissions` (`field-overrides.md` §2), which is what the
  kit renders read-only from; the contribution's `writePermission` is deprecated and ignored (§1).
  - **How it reaches the form registry.** Each entry `fieldSlotHook` returns carries its
    `writePermissions` under a symbol private to the platform — `{}` when the hook names none; no
    published type changes. `ctx.commandHooks` rebuilds every entry it registers, so it forwards
    that map, with the entry's action, to `FormRegistry.registerSlotWritePermissions(moduleId,
    actions, map)`. A hook entry built by hand carries none.
  - **At the seal.** Each hooked action is mapped through the field set writers registered with
    `ctx.fieldSets` (`writersByAction`) to the field sets it writes, giving one entry per field set,
    module and key. A hook on an action that writes no field set guards no form field and is not
    served. Three refusals, each naming the module, the field set and the wire key:
    - `slot-write-permission-conflict`: two `fieldSlotHook`s of one module give one key of one field
      set different codes. A key has one write permission.
    - `partial-slot-write-permission`: a key is guarded on some of the set's hooked actions — the
      actions the module's `fieldSlotHook`s cover for that field set, a hook without
      `writePermissions` included — and not on others. Every form of the set is served the one
      code, so the kit would lock the field while the unguarded writer (and every import or port
      through it) accepts the write: form-only access control. Give every hook of the key the same
      code, or none. An action is guarded when any of the module's hooks on it names the key.
    - `undeclared-slot-write-permission`: the code is declared in `permissions` neither by the module
      nor by a module in its dependency closure, as `undeclared-read-permission` judges an
      `adminReads` `readPermission` (§4 *Reading*). A root that hands the seal no per-module
      permissions (`permissionsByModule`, which `formDeclarationsFrom` derives) refuses every code.
  - **Served.** Every form of the field set carries the entries as
    `slotPermissions: [{ key: '<moduleId>.<localKey>', writePermission }]`, in wire-key order. An
    entry of a module that is not effectively present is left out, and the property is omitted when
    no entry is left.
- A slot cannot attach to a `ruleCheckOnly` writer (field-rules §2): such a Command carries no
  `extensions`. Product slot fields are written on `product.create` / `product.update`, global scope
  only (FR-127).
- A slot module MUST declare the field set's owner in `dependencies` (`slot-owner-not-a-dependency`
  in the check; `HookOwnerNotDependedOnError` at composition already holds it server-side).

## §5 Layout algorithm (normative, deterministic)

For one form, after overrides (`field-overrides.md`):

1. Sections in declared order. Within each, core keys in declared order; apply `position` overrides
   (move to another section and/or `before`/`after` a key; ties among moved keys by
   `(moduleId, key)`).
2. For each core key `k` in that order: emit slots anchored `before k` sorted by
   `(weight, moduleId, localKey)`, then `k` (unless hidden — then nothing, but its anchor stays),
   then slots anchored `after k`, same sort. A slot anchored on an own-module slot is emitted after
   / before that slot, recursively, same sort. `hidden` applies to a slot's wire key in the same way:
   the slot emits nothing, and the own-module slots anchored on it still emit (D-300.17).
3. Section `start` slots before the first item, `end` slots after the last.
4. Drop items whose `visibleWhen` is false for the current values; drop a section with no item.

Registration order, bundle order and process never affect the result (SC-005).

**One implementation (D-300.14).** The algorithm is `formLayout(input)` in
`@endora-commerce/contracts` (`admin-forms.ts`, beside `evaluateFieldCondition`), with step 1
exported on its own as `applyFieldMoves(sections, moves)`. The platform's effective-forms response
calls `applyFieldMoves` to compute `section` and `order`. The admin kit calls `formLayout` with the
server's order and no moves. `check:admin-forms` calls `formLayout` for its own findings and its
determinism test. `FORM_LAYOUT_VECTORS` is run by the contracts' own test. Every sort is by code
point (`a < b`), never `localeCompare`, whose answer depends on the process's ICU locale.

**Family members (D-300.85).** Members sit in no section. A family's item is one key of step 1,
and its members are ordered inside the host's renderer of that item, by the same function:
`applyFieldMoves([{ key: family, keys: liveMembers }], moves)`, where the base order is the host's,
and the moves are the served member positions (`field-overrides.md` §2, `forms[].members`). The kit
exports it as `declaredFamilyMembers`. A member never moves out of its family, and a declared key
never moves in among members. `FORM_LAYOUT_VECTORS` gains one vector for a member chain: a
one-section input, two `after` moves on one anchor, and one move on an anchor not in the section.
The contracts' test runs it as every vector, and the kit's test runs it through
`declaredFamilyMembers`.

## §6 Check: `admin-forms` analysis

One analysis, `packages/cli/src/lib/admin-forms.ts`, two readers: `check:admin-forms` in this
repository (bare core and every deployment on disk, as `palette-coverage` is judged), and
`endora generate` in an instance (exit 1 after writing). Population: the generated admin registry
plus each deployment's registry, reconciled against the manifests' `fieldSets` / `adminForms`
(independent source; `[admin-forms] read: files=… sites=… sources=manifest-index:…`). Exit 2 on an
empty or short read. Findings:

| Code | Severity |
| --- | --- |
| `unknown-field-set`, `unknown-form`, `unknown-anchor`, `foreign-slot-anchor`, `position-anchor-mismatch`, `duplicate-slot-key`, `slot-owner-not-a-dependency`, `undeclared-form`, `unrendered-form`, `control-without-declaration`, `declaration-without-control` | refusal |
| `required-not-fillable` (a field effectively required on a create form, made `readOnly` there by an override, with no `fieldBehaviours` entry of the same module targeting it on that form; D-300.12) | refusal |
| `ambiguous-slot-order`, `deprecated-anchor`, `deprecated-slot-permission` (a contribution that still sets `writePermission` or `readPermission`; D-300.91) | warning |

How the codes read (D-300.15):

- `position-anchor-mismatch` is a field anchor with `start` or `end`, or a section anchor with
  `before` or `after`. The schema makes this unrepresentable for a typed contribution, so the check
  sees it only in a literal the type system did not hold.
- `unknown-anchor` also fires when the anchor is declared on the field set but not shown on one of
  the forms the slot targets (remedy: narrow the slot's `forms`). A family member anchor
  (`attributeValues.color`) counts as shown where the form shows the family. It also fires for a
  cycle of own-slot anchors, which places none of them. The finding then names every slot in the
  cycle.
- `duplicate-slot-key` fires when one module contributes one key twice to overlapping forms. On
  disjoint forms two contributions are legitimate, for example a different anchor on a create form
  and an edit form. They must still agree on `type`, because they are one wire key and one hook
  schema, and otherwise the finding fires. Their write permission is not compared: it is the hook's
  one `writePermissions` map, which the contribution no longer states (D-300.91). Until issue #2099
  the two had to agree on the deprecated contribution `writePermission` too.
- `deprecated-slot-permission` fires once per slot contribution that sets the deprecated
  `writePermission` or `readPermission`, whatever its value reads as, and names each property. The
  remedy moves a write code to the module's `fieldSlotHook({ writePermissions })` and a read code to
  its backend `adminReads` `readPermission`, and removes the property.

It needs entries in `check-inventory.test.ts`, the `endora check` estate manifest (`package`, phase
admin), `check-read-sizes.ts`, and a companion test (`specs/conventions/check-estate.md`).
