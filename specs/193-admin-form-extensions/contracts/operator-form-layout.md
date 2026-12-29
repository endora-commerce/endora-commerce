# Contract: operator form layout (FR-090 – FR-100, D-300.6, R-21)

The operator layer is owned by `custom_fields`, which is non-deactivatable. It covers presentation
only and never changes what an API accepts.

## §1 Storage

The table is `custom_field_form_layout_overrides`. It is created by a `custom_fields` migration
scaffolded with `pnpm --filter backend run migration:new`, and has no number here. The entity is
`@GlobalEntity()`, from `@mikro-orm/decorators/legacy`.

| Column | Type | Notes |
| --- | --- | --- |
| `id` | uuid PK | |
| `form_id` | text not null | e.g. `organization.edit` |
| `field_key` | text not null | a core key, a family member (`attributeValues.color`) or a slot `<moduleId>.<key>` |
| `labels`, `helps`, `placeholders` | jsonb null | `{ "en": "…", "de": "…" }`: `en` and any other translation language (issue #2599), each at most 200 characters (`helps` at most 280) |
| `section`, `before`, `after` | text null | `position`; at most one of `before` and `after` |
| `hidden`, `read_only` | boolean not null default false | |
| `version` | bigint not null | optimistic concurrency. Drawn from the sequence `custom_field_form_layout_version_seq` on every write, so a value is **never reused**, not even by a row that was deleted and created again on the same (`form_id`, `field_key`) (D-300.43). No row reads as version `0` |
| `updated_at` | timestamptz not null | |

The unique key is (`form_id`, `field_key`). A row with nothing set is deleted rather than kept.

**Operations (D-300.43).** Each `set` and `reset` that changes a row writes one operation row in the
same Command, to `custom_field_form_layout_operations` (`@GlobalEntity()`, a `custom_fields`
migration scaffolded with `migration:new`). This follows `catalog_bulk_operations`.

| Column | Type | Notes |
| --- | --- | --- |
| `id` | uuid PK | the `operationId` the Command answers and its audit entry names |
| `form_id` | text not null | |
| `action` | text not null | `set` or `reset` |
| `revert_state` | jsonb not null | `RevertRecord[]`, one per changed row: `recordId` is the row's `id` (stable across `rekey`); `before` and `after` are `{ fieldKey, version, content }`, or `null` where the row did not exist |
| `requested_by_admin_user_id` | uuid null | the admin who ran the `set` or `reset`; `null` for a system actor |
| `undo_status` | text not null default `'none'` | `none`, `reverted` or `partially_reverted` |
| `undone_at` | timestamptz null | |
| `undo_operation_id` | uuid null | links the undo's own audited action, as `catalog_bulk_operations` does |
| `created_at` | timestamptz not null | |

Nothing reverts from `audit_log_entries` (`specs/conventions/audit-state.md` §4).

**Undo semantics (D-300.43).**
- A row is restored only when its current state, read **by row id**, still equals the
  operation's `after`: the same `fieldKey`, the same `version` and the same content. A row that
  was deleted, recreated (new id), moved by `rekey` (new key and version) or edited since is a
  conflict (`changed_since_operation` or `missing`), never overwritten.
- Restoring a row the operation deleted re-inserts it with its `id` only while no other row holds
  its (`form_id`, `field_key`). Otherwise it is a conflict.
- Restored content is re-validated with `set`'s validation against the form as it is now. A row
  that would fail, for example `hidden` on a field that has since become effectively required, is
  not restored and is reported with reason `no-longer-valid`. That reason is `custom_fields`' own,
  in its answer, beside the platform's `RevertConflictReason`s.
- A `partially_reverted` operation may be undone again: only the rows still in conflict are
  retried. A `reverted` operation answers `409 FORM_LAYOUT_OPERATION_ALREADY_REVERTED` and records
  nothing, as `BULK_OPERATION_ALREADY_REVERTED` does. An unknown `operationId` answers `404`.
- An undo is allowed while the operation's form is undeclared or its owner absent. Its rows are
  then ignored by the effective forms (`orphaned` or `owner-absent`), so restoring them changes
  nothing in force. Validation runs again when the form is back (`rowInForce`, §3).
- **Retention.** Operation rows are kept with no time limit and no sweep. They are a few
  kilobytes per save of a configuration screen. A later retention policy is additive.

## §2 HTTP API (`custom_fields`, `routes.admin.form-layout.ts`)

| Route | Gate | Body / response |
| --- | --- | --- |
| `GET /api/v1/admin/custom-fields/forms` | `custom_fields:read` | `{ forms: [{ id, fieldSet, ownerPresent, overrideCount }] }` |
| `GET /api/v1/admin/custom-fields/forms/:formId` | `custom_fields:read` | `FormLayoutDetailSchema`: per field, `core` (`{ section, required }`, or `null` for a key the form does not declare), `code` (an array, one `{ module, origin, kinds, values }` per module that overrides the field) and `operator` (row or `null`); `accepts ∩ OPERATOR_KINDS`; `locks: [{ kind, reason: 'not-accepted' \| 'required' \| 'code-hidden' \| 'code-read-only' \| 'not-fillable' }]`; `status: 'active' \| 'owner-absent' \| 'orphaned' \| 'no-longer-accepted'`. An undeclared form answers `404` (D-300.46) |
| `PUT /api/v1/admin/custom-fields/forms/:formId` | `custom_fields:forms` | `{ fields: [{ key, version, labels?, helps?, placeholders?, position?, hidden?, readOnly? }] }` (at most 200) → `custom_fields.form_layout.set`. Each entry is the row's **whole** operator state (D-300.44) |
| `POST /api/v1/admin/custom-fields/forms/:formId/reset` | `custom_fields:forms` | `{ keys?: string[] }` (absent means all) → `custom_fields.form_layout.reset` |
| `POST /api/v1/admin/custom-fields/forms/operations/:operationId/undo` | `custom_fields:forms` | no body → `custom_fields.form_layout.undo`; answers `{ operationId, undoStatus, reverted, conflicts: [{ recordId, fieldKey, reason }] }`; `404` for an unknown operation, `409 FORM_LAYOUT_OPERATION_ALREADY_REVERTED` for a reverted one (D-300.43) |

**`set` semantics (D-300.44).** An entry states the row's whole operator state. A kind the entry
omits is cleared. An entry that sets nothing deletes the row. `version` is the row's current
version, and `0` means "no row yet" (no stored row is ever version `0`). A stale version answers
`409`. Because versions are never reused, a client holding the version of a row that was deleted
and recreated is refused, not allowed to overwrite. A row whose content the entry
leaves unchanged keeps its version and is not in the audit entry or the operation's revert state. A
`set` that changes no row records no audit entry and no operation.

**Refusal precedence (D-300.45, restated).** One code per `fields.<i>.<kind>` path, in WP-L1's
order: `hidden-required-field` first, then `override-not-accepted`, then `required-not-fillable`
for a kind neither refused. So a `readOnly` the field does not accept, on an effectively required
field, answers `override-not-accepted`: the kind is refused whatever the field's required-ness,
and that is the remedy the operator needs first.

**Undeclared forms (D-300.46).** A form that no composed module declares answers `404` on the
detail and `422 unknown-form` on `set`. `reset` is allowed while the form still has rows, so that
an operator can clear what a removed module left, and answers `422 unknown-form` once it has
none.

A refusal is `422 FORM_LAYOUT_OVERRIDE_INVALID` with `details: [{ path: 'fields.<i>.<kind>', code }]`.
`required-not-fillable` refuses an operator `hidden` or `readOnly` on a field that is effectively
required on a create form, with no exemption: the operator layer cannot see a derivation (D-300.12).
The codes are `override-not-accepted`, `hidden-required-field`, `required-not-fillable`,
`unknown-field`, `unknown-section`, `unknown-form`, `language-missing` and `too-long`. A stale
`version` answers `409 FORM_LAYOUT_VERSION_CONFLICT`. Both codes are declared by `custom_fields` and
translated in `pl` and `en`.

`OPERATOR_KINDS = ['label', 'help', 'placeholder', 'position', 'hidden', 'readOnly']`. Slot fields
admit `SLOT_OPERATOR_KINDS`, which are `label`, `help`, `position` and `hidden`.

**Slot keys (D-300.17).** `set` admits a key that is neither a core key nor a family member when it
matches `<moduleIdRe>.<slotFieldKeyRe>` with a composed module id (present or not), its kinds are in
`SLOT_OPERATOR_KINDS` (`override-not-accepted` otherwise), and its `position` names a core key, a
member of a family the form shows (D-300.85), or a section of the form (`unknown-field`,
`unknown-section`). Any other key is `unknown-field`. `hidden`
on a slot needs no required-ness check: a slot value is never required (`field-slots.md` §4,
D-300.17). The
server cannot tell whether the module contributes that slot. The screen reads the admin
contributions and lists a row on an undeclared slot as `orphaned`. The effective forms serve slot
rows as `forms[].slots` (`field-overrides.md` §2). When a row sets both `section` and `before` or
`after`, the `before` or `after` wins and `section` is ignored.

**Slot rows in `FormLayoutDetailSchema` (D-300.17).** The detail response carries them in their own
array, `slots`, beside the per-field entries, because the server has no core, code or accepts data
for a slot. A slot-shaped key whose module prefix is not a composed module is a row the server can
classify itself, so it is listed among the fields as `orphaned`, not in `slots` (D-300.48):

```ts
slots: z.array(z.object({
  key: z.string(),                                        // '<moduleId>.<localKey>'
  operator: FormLayoutOverrideRowSchema,                  // the stored row
  accepts: z.array(z.enum(SLOT_OPERATOR_KINDS)),          // always all four
  status: z.enum(['active', 'owner-absent', 'no-longer-accepted']),
  notices: z.array(z.literal('position-fallback')),
}))
```

- **`status` is the server's.** `owner-absent` follows the off-state rule in §3, with the slot's
  module counted as an owner. `no-longer-accepted` means the row holds a kind outside
  `SLOT_OPERATOR_KINDS`. Every other row is `active`.
- **`orphaned` is the screen's.** The server cannot see slot contributions, so it never answers
  `orphaned` for a slot row. The screen (WP-L2) shows a row as `orphaned` when its status is
  `active` and no slot of a present module, filtered by `requiredPermission` as the form filters
  it, contributes that key to this form. The row stays deletable through `reset`. For core rows,
  `orphaned` stays the server's (§3).
- **`position-fallback` is the server's,** in `notices`. It is reported when the row's `before` or
  `after` names no core key the form shows after code moves, or its `section` is not declared. The
  effective forms then drop the position (`field-overrides.md` §2). That is the same check and the
  same place as for a core row.

**Member keys (FR-123, D-300.85, D-300.86).** `set` admits a member of a family the form shows
(`attributeValues.color`) with the family's `accepts`. It never checks that the member exists.
- **Position.** A member's `position` must be `before` or `after` another member of the same family.
  A `section` is `unknown-section`. An anchor on a declared key, on a member of another family or on
  the member itself is `unknown-field`. A declared key's anchor on a member is `unknown-field`, as
  before.
- **In the detail**, a member row is listed after the declared fields, with its family's `core`,
  `accepts` and locks, as today. Its `notices` carry `position-fallback` when its stored position is
  one that `set` would now refuse.
- **Existence.** When the field set's owner registered a member source for the family
  (`FieldSetRegistration.familyMembers`, `form-field-declaration.md` §1), the detail also judges it:
  - a member row whose member is not live is `orphaned`, still deletable through `reset`. This is
    judged only while the form is present: `owner-absent` wins, and no source of an absent owner is
    asked;
  - a member row whose anchor is not live carries `position-fallback`.
- **How the detail gets the live members.** `FormLayoutRegistry.liveFamilyMembers(formId, rows)` (optional; it reads only `rows` on `formId`) returns
  `ReadonlyMap<familyKey, ReadonlySet<memberKey>>`, or `undefined` when the form has no member row
  or no source. It calls each source once per request, with no cache. A source that throws is
  logged and treated as absent (fail-open: the notice is presentation). `custom_fields`'
  `form-layout.service.ts` passes the answer to `layoutForm(formId, rows, liveMembers)`, whose third
  argument is optional. `FormLayoutDetailSchema` is unchanged: `orphaned` already means "names a
  removed key".

## §3 Layering (normative)

For each form, field and kind, the effective value is:

| Kind | Rule |
| --- | --- |
| `label`, `help`, `placeholder`, `position` | the operator's value if set; else deployment code (or a granted package); else core |
| `hidden` | never on a field that is effectively required (core, a tightened `required`, or on a create form where the field is required, FR-091); else true if code **or** the operator sets it (the operator cannot clear code's) |
| `readOnly` | never from the operator on a field that is effectively required on a create form; else true if code **or** the operator sets it |

A row whose `hidden` or `readOnly` the field can no longer take, because it has since become
effectively required (a module that tightens `required` was switched on, say), is not applied
(`rowInForce`). The detail lists it as `no-longer-accepted`, and it is deletable through `reset`
(D-300.51).
| everything else | not settable by the operator |

- **Reset** deletes operator kinds only, so the field returns to the code value.
- **A position whose anchor is not in the form after code is applied.** The field falls back to the
  code or core position, and the detail response reports `position-fallback`.
- **Renamed keys** (FR-099). `custom_fields`' boot hook runs `custom_fields.form_layout.rekey`
  (system actor, one Command per affected form, idempotent) to rewrite rows that name a live alias.
  A row that names a removed key, or an alias whose live key has its own row, is `orphaned`. A row
  holding a kind that the field no longer accepts is `no-longer-accepted`. Both are ignored by the
  effective forms and can be deleted through `reset`. When the live key already has a row, the alias
  row is left alone: the live row wins, the alias row is not applied, and the detail lists it as
  `orphaned` from then on (D-300.47).
- **Off-state** (FR-098). Unless the owner of the form's field set and the module that renders the
  form are effectively present, the row is ignored and its status is `owner-absent`. For a slot
  row the slot's module must be effectively present too. The row itself is kept.

## §4 Port and invalidation

```ts
// packages/contracts/src/admin-forms.ts
/** Container name: formLayoutOverrideSource */
export interface FormLayoutOverrideSource {
  /** Every row, as stored; the platform applies §3. */
  listAll(): Promise<readonly FormLayoutOverrideRow[]>;
}
export const FORM_LAYOUT_CHANGED_CHANNEL = 'b2b:form-layout:changed';
```

- **Cache.** `custom_fields` keeps an in-process cache of `listAll()` with a 60-second TTL. The
  cache owns the TTL. `FormRegistry`'s effective-forms memo is keyed on the identity of the array
  `listAll()` returned, so it recomputes exactly when the cache reloads, and freshness is bounded by
  the one TTL (60 s), never by the TTL plus a memo age (D-300.52).
- **Invalidation.** After each committed `set`, `reset`, `undo` or `rekey`, the Command's caller
  awaits the invalidation. It drops the local cache, then publishes `{ formId }` on
  `FORM_LAYOUT_CHANGED_CHANNEL`. Each process, the publisher included, drops its cache, and
  `FormRegistry` bumps the generation for its effective-forms memo. This is the write-then-announce
  shape of `SalesChannelAccessCache` (D-93). A lost subscription leaves a presentation lag of at
  most the TTL.

## §5 Commands

| Action | Reversible | Audit before / after | Notes |
| --- | --- | --- | --- |
| `custom_fields.form_layout.set` | yes, per row, through its operation row | the changed rows before and after, values included, and `operationId` | runs §2's validation inside the Command |
| `custom_fields.form_layout.reset` | yes, likewise | the reset rows before and `null`, values included, and `operationId` | |
| `custom_fields.form_layout.undo` | no | the restored rows before and after, values included, the `operationId` and the conflicts | per §1's undo semantics: by row id, all-or-nothing per row, re-validated; a `partially_reverted` operation may be retried; a `reverted` one is `409 FORM_LAYOUT_OPERATION_ALREADY_REVERTED` with nothing recorded (D-300.43) |
| `custom_fields.form_layout.rekey` | no | `{ from, to }` keys only | system actor, run at boot |

**Audit values (D-300.42).** The layer carries no tenant data, which is what puts it under
`specs/conventions/audit-state.md` §5 and owner ruling O-2 (`@GlobalEntity` alone would not). The
entries therefore record values, per changed row: `fieldKey`, `labels`, `helps`, `placeholders`,
`section`, `before`, `after`, `hidden`, `readOnly` and `version`. The operator's text is
configuration content, not a tenant's value or personal data. The global audit screen therefore
shows what a label was before and after.

No Command is hookable, because these Commands change configuration and do not write a domain
record.

## §6 Admin

- **Screen.** `packages/modules/custom_fields/src/admin/pages/FormLayoutPage.tsx` (the list) and
  `FormLayoutEditorPage.tsx` (one form). The editor shows a live preview made from
  `DeclaredFormSection` in read-only mode, the kit's reorder control for `position`, and per-language
  inputs for the text kinds. It uses one Save (`SaveSessionProvider`) and shows
  `SaveSessionSummary`, with *Reset to deployment value* or *Reset to core* per field and kind.
- **Copy.** It states that hiding and read-only do not restrict the API, and links to
  `admin-form-extensions.md#permissions`.
- **Wiring.** The palette action is `actions.openFormLayout` and the sidebar entry sits under
  *Platform*, beside *Custom fields*. All strings are in `custom_fields`' `en` and `pl` bundles.
- **Off-state.** Not applicable, because `custom_fields` is non-deactivatable. Rows of absent owners
  are listed per §3.
