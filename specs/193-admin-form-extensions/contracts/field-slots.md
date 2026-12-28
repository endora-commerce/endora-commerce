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
  submitted, derived or not. **A hidden core field that a slot replaces is filled by the server**
  (D-300.71, D-300.73): when the slot's `fieldSlotHook` declares a projection onto it (§4.1), the
  platform derives the core value from the slot value in the host's own Command. The kit sends
  nothing more and changes nothing for it: it submits the slot value, as for any slot. A
  `FIELD_RULE_VIOLATION` or `FIELD_WRITE_FORBIDDEN` entry on a derived value arrives at the slot's
  path `extensions.<moduleId>.<key>` (D-300.74), so the kit shows it on the slot field, which is
  the field the operator can see.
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
  - `403 FIELD_WRITE_FORBIDDEN` shows the kit's `core` sentence
    `declaredForm.error.permissionChanged`: the permission changed while the editor was open,
    so the operator should reload to see what can be changed. The editor stays open with its draft.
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
    through `admin_roles`' checker (the composed container's, a required input of the form
    registry and of the extension reads; a composition without it is refused, issue #2202), the
    system actor exempt, and a bound API key or no ambient context refused.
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
export function fieldSlotHook<S extends z.ZodType, F extends FieldSetDeclaration = FieldSetDeclaration>(spec: {
  readonly id: string;
  readonly on: readonly HookableActionRef<unknown>[];   // the field set's writers it extends
  readonly schema: S;                                   // the slice: { <localKey>: value } (partial)
  readonly writePermissions?: Readonly<Record<string, string>>; // localKey → code
  readonly write: (ctx: CommandHookContext<unknown>, slice: z.infer<S>) => Promise<readonly string[]>;
  /** The replacement pattern's projection onto core fields (§4.1, D-300.72). Absent: none. */
  readonly projects?: FieldSlotProjections<z.infer<S>, F>;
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

### §4.1 Projection onto a core field (FR-017; D-300.71 to D-300.80, issue #2080)

The replacement pattern (`field-replacement-pattern.md`) hides a core field and puts a slot in its
place. The slot's value **projects** onto the hidden field, and core features read that field. The
platform sets the hidden field from the projection in the host's own Command, so a replaced core
field is never stale while the slot module is present (owner ruling D-300.71).

**Declaration (D-300.72).** The slot module declares the projection on its `fieldSlotHook`:

```ts
// @endora-commerce/platform/kernel
export interface FieldSlotProjections<Slice, F extends FieldSetDeclaration> {
  /** The published field-set declaration, e.g. ORGANIZATION_FIELD_SET. Its `id` names the set. */
  readonly fieldSet: F;
  /** A code this module declares in its manifest `errorCodes` and translates (D-300.74). */
  readonly mismatchCode: string;
  readonly entries: readonly FieldSlotProjection<Slice, F>[];      // at least one
  /**
   * Every other writer of a projected key, outside `on`, hookable or rule-check-only, with a
   * non-empty reason (D-300.80). The projection does not hold these writers.
   */
  readonly unprojected?: readonly { readonly action: string; readonly reason: string }[];
}
export interface FieldSlotProjection<Slice, F extends FieldSetDeclaration, K extends FieldKeyOf<F> = FieldKeyOf<F>> {
  /** The core key replaced: a live key of `fieldSet`, never an alias or a family member. */
  readonly key: K;
  /** The slot's own local key whose value projects. */
  readonly from: keyof Slice & string;
  /**
   * Pure. The slot value (`null` when cleared or never set) → the core value. `undefined` means
   * "no projection": the core field is left as the write leaves it, and nothing is refused.
   */
  readonly project: (value: Exclude<Slice[keyof Slice & string], undefined> | null) => FieldValueOf<F, K> | null | undefined;
  /**
   * The stored slot value, read on the Command's `em` after `run` (agreement check, below).
   * `null` when none. Called only on an update that changes `key` without sending `from`.
   */
  readonly current: (ctx: CommandHookContext<unknown>) => Promise<Exclude<Slice[keyof Slice & string], undefined> | null>;
}
```

- The sketch above types `project`'s and `current`'s value loosely. The implementation narrows it to
  the slice's type **at `from`** (a generic per entry, or a `slotProjection(fieldSet, entry)`
  helper), and T149's `expectTypeOf` cases hold that.
- `key` is type-checked against the field set: `FieldKeyOf<F>` refuses a key the set does not
  declare. `project`'s return is typed by `FieldValueOf<F, K>`, a new type in
  `@endora-commerce/contracts` (`admin-forms.ts`) that maps a declared `FieldValueType` to its
  TypeScript value: `enum` to the union of its literal `options`, `string`, `reference` and the
  date types to `string`, `integer` and `decimal` to `number`, `boolean`, the array types to arrays,
  and `composite` to `unknown`. `from` is typed against the slot schema's inferred slice.
- The seal holds what the types cannot (field-overrides.md §3, the `projection-*` rows).

**When it applies (D-300.73).** Not in a hook phase. The Command Bus runs a **projection step** in
`execute`, after the extension claim (`COMMAND_EXTENSION_UNCLAIMED`) and the buyer self-service
guard, and before `capture` and `run`. It runs for every present slot module that declares a
projection on the Command's action:

1. Parse the module's slice with the slot `schema`. Invalid → `422 FIELD_SLOT_INPUT_INVALID` at
   `extensions.<moduleId>.<key>`, before anything is written (the same refusal the hook would give
   later, given earlier).
2. For each entry whose `from` the slice carries: `derived = project(slice[from])`. If `derived` is
   `undefined`, nothing happens for this entry.
3. If the action's writer of `fieldSet` does not list `key` in `writes`, the slice value cannot be
   projected here, and it is refused: `422 FIELD_SLOT_INPUT_INVALID` at
   `extensions.<moduleId>.<from>`, with the platform sentence *"This value cannot be set here: it
   also sets a field this action does not write."* (D-300.75). A slot value is never stored while
   its projection is lost.
4. If the caller set `key` too (`Command.fieldInput.sent()` has it), compare canonically (the
   JSON comparison `changedKeys` uses). A disagreeing value is refused (D-300.74); a matching one
   is accepted.
5. Otherwise hand the derived values, keyed by core key, to `Command.fieldInput.derive(values)`
   once, after every entry of every module was evaluated. The owner merges them into the
   Command's input as though the caller had sent them (`hookable-writers.md` §4 item 6).

Then `capture`, `run`, `hookData`, and, first in the `beforeCommit` phase:

6. **The agreement check** (update writers only; on create `project(null)` is the expectation).
   When the writer's projection says `key` changed and the slice did not carry `from`, the
   platform reads `current(ctx)` and refuses with the mismatch refusal when the written value
   disagrees with `project(current)`. A write of the core field alone therefore agrees with the
   stored slot value, or is refused. A `current` of `null` whose projection is `undefined` admits
   any value.
7. **The field-rule check** (field-rules.md §5), over the hook data, which now holds the derived
   value. The derived value meets the field's effective rules as any written value: `validation`,
   `requiredWhen` and `writePermission`, the last asked of the Command's actor. The buyer
   self-service exemption (D-300.3) applies to it as to a sent value.
8. The module hooks, in their order, the slot's own `write` among them.

**Audit (D-300.77).** Because the derived value enters the Command's input before `run`, the
owner's own audit state names it: `changedFields` lists the core key when its value changed, and
does not list it when the derived value equals the stored one. The slot key is named under
`stateAfter.extensions.<moduleId>.changedFields` as before. There is one entry, and no new audit
field.

**Refusals and their precedence (D-300.74).** First the slice's own `FIELD_SLOT_INPUT_INVALID`
(steps 1 and 3), then the mismatch (steps 4 and 6), then the field-rule check's `403` before its
`422`, then the module hooks' own refusals. The mismatch refusal is the fixture's, generalised:

```
422 <mismatchCode>                       // the slot module's own declared, translated code
details: [{ path: '<key>', issue: 'The value must match the projection of <moduleId>.<from>.' }]
```

`path` is the core key, the value that disagrees. The admin form never sends a hidden core field,
so the form meets this refusal only for a visible, read-only, client-derived core field
(the pattern's required-field variant), whose `derive` computed a different value from the
server's `project`. That is a defect of the slot module, and the kit shows it on that field.

**Two projections onto one core key (D-300.76)** are refused at composition
(`projection-conflict`), whether they come from one module or two, whatever their `on` and
whatever the modules' presence. One field cannot be the projection of two values.

**Which writers (D-300.75).** The projection runs on the actions in the hook's `on`, and only
there: a `ruleCheckOnly` writer carries no `extensions`, so no slot value reaches it. On an action
of `on` whose writer writes `key` the value is derived; on one whose writer does not, a defined
projection is refused (step 3).

**Writers outside `on` (D-300.80, owner ruling).** Writers of `key` outside `on` are not held at
run time: they write the core field as in bare core, and after one runs the core field may disagree
with the slot value until the next write of either. They are declared instead. Every registered
writer of a projected key outside `on`, hookable or rule-check-only, is listed in `unprojected` with
a non-empty reason. The seal refuses a projection that leaves one out (`projection-unlisted-writer`)
and an entry that is no writer of a projected key, is in `on`, or is listed twice
(`projection-unprojected-unknown`); `fieldSlotHook` refuses an empty reason when the module
registers. The divergence report carries the list, sorted by action, on the hook's `command-hook`
entries (`DivergenceDetail` gains an optional `unprojected`), and its rendering shows each writer
with its reason.

**Off (D-300.78, XVII).** Presence is asked per Command, as for the hooks. A slot module that is off
derives nothing and checks nothing: its extension key is refused as unclaimed, as today, and a
write of the core field is accepted exactly as in bare core. Switching the module back on does not
rewrite anything (off is non-destructive), so a core value written while it was off may disagree
with the stored slot value until the next write of either; the agreement check then holds the next
write of the core field alone.

**Permissions (D-300.78).**
- **`writePermission`.** A slot write whose projection changes the core value needs the slot key's
  `writePermissions` code (asked by the slot hook) **and** the core field's effective
  `writePermission` (asked by the field-rule check, on the derived value). The second refusal is at
  the slot's path, with `projectedOnto` naming the core key. A deployment that guards the slot should
  name the core field's code, or a code held by the same roles, so the slot's read-only state
  (FR-061) and the server agree.
- **`readPermission`** (issue #2078, on an open branch). The agreement check reads the stored slot
  value with `current`, on the Command's transaction, whatever the actor's read permission on the
  module. It is a consistency check, not a read the actor receives: the refusal carries no slot
  value. Its only signal is that the core value disagrees with the projection, and while the module
  is present that projection is the core value the actor can already read.

**Owner side (D-300.73).** A writer of the field set that a projection targets registers
`derivedInput: true` (field-rules.md §2), and its Command implements `fieldInput`
(`hookable-writers.md` §4 item 6). The bus answers `500 COMMAND_FIELD_INPUT_MISSING` when a present
projection reaches a Command without `fieldInput`, and `500 FIELD_PROJECTION_INVALID` (naming the
module, hook and core key, never the value) when `derive` refuses a derived value. Both are defects,
held earlier by the seal (`projection-writer-not-derivable`) and by the owner's writer test.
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
| `required-not-fillable` (a field effectively required on a create form, made `readOnly` there by an override, with no admitted `fieldBehaviours` entry of the same module targeting it on that form; D-300.12) | refusal |
| `foreign-behaviour`, `behaviour-not-granted`, `behaviour-not-accepted` (a `fieldBehaviours` entry the R-13 trust table or the target's `accepts` refuses, `field-rules.md` §4), `unused-grant` (a `formOverrideGrants` entry no override and no behaviour of its package uses, `field-overrides.md` §4); each deployment against its own grants (issue #2098) | refusal |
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
