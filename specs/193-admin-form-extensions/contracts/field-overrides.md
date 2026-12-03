# Contract: deployment field overrides (FR-020 – FR-025, FR-051, R-7, R-8, R-13)

## §1 Manifest declaration

```ts
export const FieldOverrideSchema = z.object({
  /** `<fieldSetId>.<fieldKey>`, e.g. 'organization.emails'. */
  target: z.string(),
  /** Presentation only: narrow to these forms. Server-enforced kinds ignore it (entity-level). */
  forms: z.array(z.string()).min(1).optional(),
  labelKey: translationKey.optional(),          // declaring module's bundle
  helpKey: translationKey.optional(),           // ≤ 280 chars (en), module-i18n budget
  placeholderKey: translationKey.optional(),
  position: z.object({
    section: z.string().optional(),
    before: z.string().optional(),
    after: z.string().optional(),
  }).optional(),                                // at most one of before/after
  default: z.unknown().optional(),              // parsed against the field type at composition
  readOnly: z.boolean().optional(),
  hidden: z.literal(true).optional(),
  control: z.string().optional(),               // input-controls.md
  visibleWhen: FieldConditionSchema.optional(),
  validation: FieldValidationTighteningSchema.optional(),   // field-rules.md §1
  requiredWhen: FieldConditionSchema.optional(),
  writePermission: z.string().optional(),
  /** Mask paired with a server pattern, declared so the report can say which masks bind. */
  maskEnforced: z.boolean().optional(),
  /** Required: the deployment's sentence for the divergence report. */
  reason: z.string().min(1).max(280),
});
// ModuleManifestSchema: formOverrides: z.array(FieldOverrideSchema).max(200).optional()
```

Each present property is one **override kind** (`FIELD_OVERRIDE_KINDS`); `labelKey`→`label`,
`helpKey`→`help`, `placeholderKey`→`placeholder`, `maskEnforced` is part of `behaviour`.

With `forms` absent, the presentation kinds apply to every form of the set that shows the target,
and a family member (`attributeValues.color`) counts as shown wherever the form shows its family
(D-300.84). A member's `position` names a sibling of the same family only: `before` or `after`, no
`section` (D-300.85).

The schema itself refuses an override that sets no kind, and `FieldConditionSchema` refuses an empty
`in` list and an empty `all` or `any` (D-300.16). A tightening whose `minLength` exceeds its
`maxLength`, or whose `min` exceeds its `max`, is **not** refused by the schema: satisfiability is
judged once, over the conjunction of every module's tightenings, by composition's
`override-contradiction` (§3).

## §2 Effective forms (server-served)

`_lifecycle` registers in `packages/platform/src/lifecycle/routes.admin.ts`, beside
`registerModulePresenceRoutes`:

```
GET /api/v1/admin/effective-forms      preHandler: requireAdmin()   (no code — FR-023, D-300.9)
200 EffectiveFormsResponseSchema, ETag, Cache-Control: private, no-cache   (D-300.21)
304 on a matching If-None-Match
```

```ts
export const EffectiveFieldSchema = z.object({
  key: z.string(),
  // A code layer names a bundle key; the operator layer (operator-form-layout.md) carries
  // per-language operator content. The admin resolves the reader's language.
  label: EffectiveTextSchema.optional(),
  help: EffectiveTextSchema.optional(),
  placeholder: EffectiveTextSchema.optional(),
  section: z.string(), order: z.number().int(),           // post-position, per form
  default: z.unknown().optional(),
  readOnly: z.boolean(), hidden: z.boolean(),
  control: z.string().nullable(),                         // null = the host's own renderer
  visibleWhen: FieldConditionSchema.optional(),
  validation: EffectiveValidationSchema.optional(),       // merged conjunction (below)
  /** Issue #2129, D-300.94: one per present contribution, module order, as declared; absent: none. */
  requiredWhenConditions: z.array(FieldConditionSchema).min(1).optional(),
  /** @deprecated since 0.114.0; use {@link EffectiveField.requiredWhenConditions} instead. */
  requiredWhen: FieldConditionSchema.optional(),         // one as declared, several as { any }; absent over the caps
  writePermission: z.string().optional(),                 // effective (owner's or deployment's)
  overriddenBy: z.array(z.object({ module: z.string(), origin: z.enum(MODULE_ORIGINS), kinds: z.array(z.string()) })),
  /** Kinds the operator layer set on this field (operator-form-layout.md §3). */
  operatorKinds: z.array(z.string()),
});
/** Issue #2030: every pattern and every format in force, each held on its own (field-rules.md §1). */
export const EffectiveValidationSchema = FieldValidationTighteningSchema.extend({
  patterns: z.array(patternSource).min(1).optional(),     // module order; absent: none
  formats: z.array(z.string()).min(1).optional(),         // module order, no repeats; absent: none
  /** @deprecated since 0.114.0 — the one pattern when exactly one is in force; absent otherwise. */
  pattern: patternSource.optional(),
  /** @deprecated since 0.114.0 — the one format when exactly one is in force; absent otherwise. */
  format: z.string().optional(),
});
export const EffectiveTextSchema = z.discriminatedUnion('source', [
  z.object({ source: z.literal('code'), module: z.string(), key: z.string() }),
  z.object({ source: z.literal('operator'), text: z.record(z.string(), z.string()) }),
]);
/** An operator row on a slot field (D-300.17). Slots have no code layer: every value is the operator's. */
export const SLOT_OPERATOR_KINDS = ['label', 'help', 'position', 'hidden'] as const;
export const EffectiveSlotOverrideSchema = z.object({
  key: z.string(),                                        // wire key '<moduleId>.<localKey>'
  label: EffectiveTextSchema.optional(),                  // source 'operator'
  help: EffectiveTextSchema.optional(),                   // source 'operator'
  position: z.object({ section: z.string().optional(), before: z.string().optional(), after: z.string().optional() }).optional(),
  hidden: z.boolean(),
  operatorKinds: z.array(z.string()),
});
/**
 * A family member a code override or an operator row in force sets a kind on (D-300.83).
 * No `section`, no `order`: the member is rendered where its family's item is, and ordered
 * among its live siblings by the consumer (D-300.85).
 */
export const EffectiveMemberSchema = z.object({
  key: z.string(),                                        // 'attributeValues.color'
  family: z.string(),                                     // 'attributeValues.*', a key of the form
  label: EffectiveTextSchema.optional(),
  help: EffectiveTextSchema.optional(),
  /** The position in force, among siblings only; `module` is what `applyFieldMoves` sorts by. */
  position: z.union([
    z.object({ module: z.string(), before: z.string() }).strict(),
    z.object({ module: z.string(), after: z.string() }).strict(),
  ]).optional(),
  validation: EffectiveValidationSchema.optional(),       // WP-P7b (D-300.88); absent before it
  overriddenBy: z.array(z.object({ module: z.string(), origin: z.enum(MODULE_ORIGINS), kinds: z.array(z.string()) })),
  operatorKinds: z.array(z.string()),
});

/** Issue #2115, D-300.90: the server-enforced kinds on one core key, valued as `forms[].fields` values them. */
export const EffectiveFieldRuleSchema = EffectiveFieldSchema.pick({
  key: true, validation: true, requiredWhenConditions: true, requiredWhen: true, writePermission: true, overriddenBy: true,
});
export const EffectiveFieldSetRulesSchema = z.object({ id: z.string(), fields: z.array(EffectiveFieldRuleSchema) });
export const EffectiveFormsResponseSchema = z.object({
  forms: z.array(z.object({
    id: z.string(), fieldSet: z.string(), fields: z.array(EffectiveFieldSchema),
    /** Absent: no operator row on a slot of this form. */
    slots: z.array(EffectiveSlotOverrideSchema).optional(),
    /** Absent: no member of a family this form shows has a kind set (D-300.83). Key order. */
    members: z.array(EffectiveMemberSchema).optional(),
    /** Non-owner modules admitted to contribute behaviours to this form's field set (R-13); absent means none (#2098). */
    behaviourModules: z.array(z.string()).optional(),
    /** Issue #2099, D-300.91. Absent: no slot of this form has a write permission. */
    slotPermissions: z.array(z.object({ key: z.string() /* '<moduleId>.<localKey>' */, writePermission: z.string() })).optional(),
  })),
  /** Absent: no field set has a server-enforced rule (D-300.90). */
  fieldSets: z.array(EffectiveFieldSetRulesSchema).optional(),
});
```

- **Slot write permissions (issue #2099, D-300.91).** `slotPermissions` lists, per slot wire key,
  the code its module's `fieldSlotHook({ writePermissions })` names (`field-slots.md` §4): the one
  write permission of a slot field, which the server enforces. The admin renders a slot read-only
  exactly when this list names a code for its key that the session lacks, and never from the slot
  contribution's deprecated `writePermission`. It is served under the same presence rule as the
  rest of the form, so a module that is off contributes no entry.

- **Patterns and formats (issue #2030).** `validation.patterns` and `validation.formats` list every
  present module's pattern and format on the field, and the admin tests each on its own, as the
  field-rule check does (field-rules.md §5 – §6). The sources are never joined into one expression:
  a backreference would re-bind across them and a shared group name would not compile. The single
  `pattern` and `format` keys are deprecated and served for one release, filled from the list's
  only element when it has exactly one and absent otherwise.
- **`requiredWhen` per contribution (issue #2129, D-300.94).** `requiredWhenConditions` lists every
  present module's `requiredWhen` on the field, one per contribution, in module order, each exactly
  as declared and without de-duplication, so the admin can hold each on its own changed fields as
  the field-rule check does (field-rules.md §5 step 4, §6). The combined `requiredWhen` is
  deprecated and served for one release: a single contribution as declared, several as
  `{ any: [...] }`. It is left out when that combination would break the condition caps (wrapping
  adds a level and sums the leaves); composition does not refuse such contributions, since each is
  within the caps on its own.
- Only forms for which the owner of the form's field set and the module that renders the form are
  effectively present; only overrides of **present** declaring modules (FR-052); a `control` of an
  absent module resolves to `null`. A `fieldSets` entry requires only its set's owner to be
  effectively present: no form over the set need be served.
- `behaviourModules` (issue #2098): every `deployment` module and every package granted the field
  set (§4), the owner excluded, in code-point order, with presence applied — an off module is
  absent (R-14). The admin kit applies a `fieldBehaviours` entry of no other module but on that
  module's own slot field.
- Computed per process from the sealed `FormRegistry`, `effectiveState` and the operator layer
  (`FormLayoutOverrideSource` port, operator-form-layout.md §4), memoised per (presence snapshot,
  operator-layer generation); the generation is bumped by `b2b:form-layout:changed` (R-18).
- Layering per field and kind: core → deployment code / granted package → operator
  (operator-form-layout.md §3). `section` and `order` come from the contracts' `applyFieldMoves`
  (field-slots.md §5 step 1, D-300.14), over the effective `position` of each key: the operator's
  when it set one, else the code override's. An operator move sorts as module `custom_fields`.
  Same body for every admin; the admin decides read-only for `writePermission` from its own session
  permissions.
- **Slot rows (D-300.17).** A stored operator row is a slot row when its key is neither a core key
  nor a declared family member of the set. It is served when the key's module prefix is effectively
  present and the owner of the form's field set and the module that renders the form are
  effectively present. A row that holds a kind outside `SLOT_OPERATOR_KINDS` is not served
  (`no-longer-accepted`). When a row sets both `section` and `before` or `after`, the
  `before` or `after` wins and `section` is ignored, because the anchor key's section is implied. A
  `before` or `after` that names no core key the form shows after code moves, or a `section` the
  form does not declare, is dropped from `position` (`position-fallback`). The server does not know
  which slots exist. The kit ignores an entry for a slot it does not render, and applies the rest:
  operator text replaces the slot's label and help in the reader's language only (FR-092);
  `hidden` puts the wire key into `formLayout`'s `hidden`; `before`/`after` k becomes the anchor
  `{ field: k, position }`, and `section` alone becomes `{ section, position: 'end' }`, with the
  slot's `weight` kept.
- **A replaced core field (D-300.71 to D-300.73, issue #2080).** The effective forms do not change
  for a field that a slot projects onto: it is served with its overrides, `hidden: true` in the
  replacement pattern, and with no new attribute. The projection is a server write, declared on the
  slot's `fieldSlotHook` (field-slots.md §4.1), not an override kind, and it does not depend on
  `hidden`: FR-062 stands, and no endpoint reads `hidden` to decide anything. The admin never
  submits the hidden field; the platform derives it from the slot value in the host Command, before
  the field-rule check, so the derived value meets the `validation`, `requiredWhen` and
  `writePermission` served here for that key. A violation on it is reported at the slot's path,
  the field the operator sees (D-300.74).
- **Field-set rules (issue #2115, D-300.90).** `fieldSets` holds one entry `{ id, fields }` per
  field set whose owner is effectively present, listing each core key on which at least one
  server-enforced kind is in force. Its values are exactly the ones `forms[].fields` carries for the
  same key: the merged conjunction of present modules' tightenings, each module's `requiredWhen` on
  its own as `requiredWhenConditions` with the deprecated combined `requiredWhen` beside it
  (D-300.94), and the owner's or else the deployment's `writePermission`. `overriddenBy` lists
  only the server kinds. The operator layer adds nothing (D-300.6), and presentation kinds are never
  served here. A set with no such key has no entry, and the key is absent when no set has one. Slot
  keys are never listed: a slot's write permission is the per-form `slotPermissions` (D-300.91). It
  is computed in the same build as `forms`, under the same memo, `ETag` and provider; sets come in
  id order and keys in code-point order. The admin kit serves it as
  `useEffectiveFieldRules(fieldSetId)` to a surface that edits a field set's core keys without
  being a declared form, such as the organization member dialog for `customer_account`. That
  surface works out read-only from its own session permissions, as a form does, and checks the
  client rules over the keys it holds (field-rules.md §6).
- **Caching (D-300.21).** `Cache-Control: private, no-cache`: the browser stores the response and
  revalidates it against the `ETag` on every request, and no shared cache stores it. The admin-kit
  provider (`packages/admin-kit/src/lib/forms/`) does a plain GET beside `getModulePresence()` and
  refreshes with it. It never sets `If-None-Match` or a fetch `cache` mode itself, because a `304`
  reaching `apiClient` is an error there.
- **Member rows (FR-123, D-300.83 to D-300.86).** `fields` carries declared keys only. A family
  member (`attributeValues.color`) is served in `members` when the form shows its family and a
  present code override acting on this form, or an operator row in force (`rowInForce`, against
  the family's `accepts`), sets a kind on it. Entries are sorted by key, by code point.
  - `label` and `help`: the operator's when its row sets them, else the code override's.
  - `position`: the operator's when its row's `before` or `after` names another member of the same
    family (`module: 'custom_fields'`), else the code override's (`module`: its declaring module),
    else absent. An operator row whose member position names a `section`, a declared key, a member
    of another family or itself is `position-fallback`: that position is dropped and the code
    override's applies.
  - `overriddenBy` and `operatorKinds` as for a field. Server kinds count on every form.
  - `validation` (WP-P7b): the merged conjunction of the member's present contributions, as
    `EffectiveFieldSchema.validation`.
  - The server does not know which members exist. The consumer orders the live members by calling
    `applyFieldMoves([{ key: family, keys: liveMembers }], moves)` with one move per served
    `position` (D-300.14, D-300.85), and ignores an entry for a member it does not render. The kit
    exports this as `declaredFamilyMembers` (`packages/admin-kit/src/lib/forms/layout.ts`).
  - The family's own key stays in `fields` as before. Its `label` and `help` are the host's to place
    (on `product.edit`, the attribute grid's heading and description, D-300.89), and they are not
    copied to members.
  - An operator row on a slot may anchor on a member of a family the form shows (D-300.85). The kit
    turns it into the slot's anchor as for a declared key, and `formLayout` places the slot around
    the family's item.

## §3 Composition — `FormRegistry.seal` (platform `forms/`, called from `composeModules`)

Input: `fieldSets`, `adminForms`, `formOverrides`, `inputControls` from every composed manifest;
`ctx.fieldSets` writer registrations, `ctx.fieldFormats` validators and the `fieldSlotHook`
`writePermissions` `ctx.commandHooks` forwards from backends; each module's own permission codes; the origin map
(189 §2); `formOverrideGrants` from the deployment's `divergence.ts`; the dependency closure; the
permission vocabulary; each module's `errorCodes`, and the slot projections that the sealed
command-hook registry collected from `fieldSlotHook` entries (field-slots.md §4.1, issue #2080).
Refusals are thrown before the first boot hook, each naming module, field set, field and remedy:

| Code | When |
| --- | --- |
| `unknown-field`, `unknown-section`, `unknown-form` | target / position / forms names nothing declared. For a family member target (D-300.85): a `position` with `section` is `unknown-section`; an anchor that is not another member of the same family is `unknown-field`. A declared key's anchor on a member is `unknown-field`. Member existence is never checked (FR-123) |
| `override-not-accepted` | kind not in the field's `accepts`. From WP-P7b, also `validation` on a family's own key (`attributeValues.*`), remedy "target `attributeValues.<code>`" (D-300.89) |
| `hidden-required-field` | `hidden` on a core-required field |
| `default-on-hidden` | `default` with `hidden` |
| `rule-excludes-system-value` | a tightening rejects a value the field declares in `systemValues` (field-rules.md §2, D-300.31) |
| `required-not-fillable` | field effectively required (core or tightened `required`) on a create form while `hidden` there; no exemption. The `readOnly` case is refused by `check:admin-forms` (field-slots.md §6), which can see `fieldBehaviours` (D-300.12) |
| `override-loosens-rule` | a tightening outside core bounds / enum (field-rules.md §1) |
| `override-contradiction` | the conjunction is unsatisfiable |
| `override-conflict` | two modules set one presentation kind on one field (per form) |
| `control-type-mismatch`, `unknown-control`, `format-without-validator` | input-controls.md §2 |
| `condition-foreign-field` | condition names a field outside field-rules.md §3's scope |
| `unknown-permission` | `writePermission` outside the vocabulary |
| `slot-write-permission-conflict`, `undeclared-slot-write-permission`, `partial-slot-write-permission` | a `fieldSlotHook`'s `writePermissions`, forwarded by `ctx.commandHooks`: one key given two codes, a code neither the module nor its dependency closure declares, or a key guarded on some of the actions the module's slot hooks cover for the field set and not on others (field-slots.md §4, issue #2099, D-300.91) |
| `foreign-override` | origin `core` overriding another module's field set |
| `override-owner-not-a-dependency` | declaring module does not depend on the field set's owner |
| `PackageFormOverrideNotGrantedError` | origin `package`, no grant for that field set (D-300.2) |
| `InvalidFormOverrideGrantError` | grant `unknown-field-set` / `unknown-module` / `not-a-package` / `package-name-mismatch` / `unused` |
| `deprecated-target` | warning (log + divergence `deprecated`) for an alias target; refusal one release later |
| `projection-unknown-field` | a `fieldSlotHook` projection's `key` is not a live key of its `fieldSet` (an alias or a family member included), or its `fieldSet` is not composed (field-slots.md §4.1, D-300.72) |
| `projection-unknown-slot-key` | `from` is not a key of the slot schema's shape, when the schema is a `ZodObject` (D-300.72) |
| `projection-never-written` | no action of the hook's `on` is a writer of `fieldSet` that lists `key` in `writes` (D-300.75) |
| `projection-scoped-writer` | an action of `on` is a `scoped` writer of `fieldSet` that writes `key`: a projection is global only (FR-127) |
| `projection-writer-not-derivable` | an action of `on` writes `key` and its writer does not register `derivedInput: true` (field-rules.md §2, D-300.73) |
| `projection-conflict` | two projections, of one module or of two, name one `<fieldSet>.<key>`, whatever their `on` and presence (D-300.76) |
| `derived-input-rule-check-only` | a `ruleCheckOnly` writer registers `derivedInput: true` (field-rules.md §2) |
| `projection-code-undeclared` | `mismatchCode` is not in the projecting module's manifest `errorCodes` (D-300.74) |
| `projection-unlisted-writer` | a writer of `fieldSet` outside `on`, hookable or rule-check-only, writes `key` and is not listed in `unprojected` (D-300.80) |
| `projection-unprojected-unknown` | an `unprojected` action is no writer of `fieldSet` that writes a projected key, is in `on`, or is listed twice (D-300.80) |

## §4 Grants (`divergence.ts`)

`DeploymentDivergenceDeclarationSchema` gains, optional for `commandHookOrder`'s reason:

```ts
formOverrideGrants: z.record(
  z.string(),                                         // field-set id
  z.array(z.object({ moduleId: z.string(), packageName: z.string(), reason: z.string().min(1) })).min(1),
).optional()
```

Semantics are 189 `contracts/module-origin.md` §5 items 1–6, verbatim: a permission, not an origin;
no carry-over; matched on module id **and** installed package name; `package` only; visible in the
report; owned by the deployment.

The same grant admits the package's `fieldBehaviours` on that field set (R-13). **An unused grant
is refused by the static check, not by the boot** (owner ruling of 2026-12-01, issue #2098): a
grant is unused when no `formOverrides` entry **and** no `fieldBehaviours` entry of the granted
package targets the field set, and only the admin half reads behaviours, so the boot cannot tell.
`check:admin-forms` and `endora generate` refuse it as `unused-grant`, judging each deployment
against its own `divergence.ts`. `FormRegistry.seal` keeps refusing a grant that names an unknown
field set or module, a module that is not a package, or a different package name
(`InvalidFormOverrideGrantError`), and no longer has the `unused` reason.

## §5 Divergence

`DivergenceKind` gains `form-override` (key `form-override:<module>:<fieldSet>.<field>`, detail
`{ kinds, presentationOnly }`, rung 2 — the owner's `accepts` is the invitation, as a hookable
action is) and `form-override-grant` (rung 2, as 188's grant is rung-of-its-point). The derivation is
from the manifest declaration, in `packages/cli/src/lib/divergence.ts`, as `command-middleware`'s is.
Slot fields are `notRecorded` (own surface); their hooks are already `command-hook` entries.
