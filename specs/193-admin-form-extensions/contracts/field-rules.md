# Contract: field rules, behaviour and server enforcement (FR-022, FR-040 – FR-045, FR-060 – FR-062, R-9, R-11, R-12)

## §1 Tightening vocabulary

```ts
export const FieldValidationTighteningSchema = z.object({
  required: z.literal(true).optional(),
  minLength: z.number().int().nonnegative().optional(),
  maxLength: z.number().int().positive().optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  pattern: z.string().max(256).optional(),      // ECMAScript source, compiled with 'u'
  options: z.array(z.string()).min(1).optional(),
  format: z.string().optional(),                // usually implied by a control
  /** Per-rule message key in the declaring module's bundle; default: the platform sentence. */
  messageKey: translationKey.optional(),
}).strict();
```

Admitted only as a narrowing of the core declaration (`override-loosens-rule` otherwise):
`minLength ≥ core.minLength`, `maxLength ≤ core.maxLength`, likewise `min`/`max`; `options ⊆
core.options` (enum) or any non-empty list (string — then the value must be one of them);
`required` only on a core-optional field; `pattern` on `string` / `string[]` only. Several modules'
tightenings on one field merge by conjunction (max of mins, min of maxes, intersection of options,
all patterns, all formats).

Each pattern and each format is held **on its own** (issue #2030, owner ruling of 2026-11-30). Two
formats on one field are not a contradiction: `platform.email` and a granted package's
`<moduleId>.corp_domain` both hold. Several patterns are never joined into one expression, on
either end, because a backreference would re-bind to another pattern's group (`^(\d)\1$` with
`^([a-z])\1`) and two patterns naming one group would not compile. The effective forms therefore
serve `validation.patterns` and `validation.formats` as lists (field-overrides.md §2). One
declared override still states at most one `pattern` and one `format`.

## §2 Writers and the projection (owner side)

```ts
// @endora-commerce/platform/kernel — ModuleContext gains:
fieldSets(entries: readonly {
  readonly set: FieldSetDeclaration;
  readonly writers: readonly {
    readonly on: HookableActionRef<any>;               // must offer 'beforeCommit', unless ruleCheckOnly
    /**
     * FR-113: a Command that is not a declared hookable action, reversible or not (D-300.27).
     * Admits only the field-rule check; needs hookData.
     */
    readonly ruleCheckOnly?: boolean;
    /** FR-124: scoped writer — `project` returns one entry per saved scope. */
    readonly scoped?: boolean;
    readonly mode: 'create' | 'update';
    /** Pure: hook data → field values. `before` null on create. Keys outside the set are ignored. */
    readonly project: (data: unknown) => {
      readonly before: Readonly<Record<string, unknown>> | null;
      readonly after: Readonly<Record<string, unknown>>;
    };
    /** Keys this writer can change; a field missing from every writer's list is not writable here. */
    readonly writes: readonly string[];
    /**
     * Issue #2080, D-300.73: the Command implements `fieldInput`, so a slot projection may derive
     * a `writes` key into its input before `run`. Hookable writers only.
     */
    readonly derivedInput?: true;
  }[];
  /**
   * D-300.54 (constitution 4.7.0 XV): the owner's erasures of the entity, never writers.
   * Refused when also a writer of the set (`erasure-is-writer`), when its action is not the
   * owner's (`erasure-owner-mismatch`), and when its objectType is not every writer's
   * (`erasure-object-type-mismatch`).
   */
  readonly erasures?: readonly { readonly action: string; readonly objectType: string }[];
  /**
   * D-300.86: per family key the set declares (`'attributeValues.*'`), the live members, as full
   * keys (`'attributeValues.color'`). Read by the operator detail only, once per request, on the
   * owner's own forked `EntityManager`; never by the effective forms or the field-rule check.
   * A key that is not a family of the set is refused (`unknown-field`).
   */
  readonly familyMembers?: Readonly<Record<string, () => Promise<readonly string[]>>>;
}[]): void;
```

- Only the field set's owner may register it (`foreign-field-set-registration`).
- **A writer's action is the owner's, or a dependency's** (issue #2030, owner ruling of
  2026-11-30). Its action must belong to the field set's owner or to a module the owner depends
  on (the transitive manifest dependencies). Otherwise the seal refuses with
  `writer-owner-not-a-dependency`. Without this rule, an owner could attach its field-rule check
  to the write of a module it does not know, including one that admits no hook. Another module
  writes the field set through the owner's port, or adds fields of its own with `fieldSlotHook`.
  Who owns an action (owner ruling on #2086, 2026-11-30):
  - A hookable action belongs to the module whose manifest declares it in `hookableActions`.
  - **A rule-check-only action belongs to the module whose manifest lists it in
    `ruleCheckActions`** (`readonly string[]`, optional). The explicit listing wins over the
    namespace. A module lists every rule-check-only action it runs: `organizations` lists
    `organization.merge.finalize`, `organization.personal.provision` and `organization.update`;
    `customer_accounts` lists no rule-check-only action since D-300.96 (its two self-registrations
    write the account through a child `customer_account.create`, a hookable writer); `catalog` lists `product.bulk_update.item`,
    `product.bulk_update.scoped_status`, `product.duplicate`,
    `product.scoped_values.copy_to_channels` and `product.url_keys.update`
    (`product.scopes.update` was listed until D-300.36 was amended on 2026-12-02: it is now hookable).
    `defineModuleManifest` refuses an action listed twice in one manifest, or listed there and in
    the same manifest's `hookableActions`.
  - **Fallback.** An action no manifest lists belongs to the module that declares hookable actions
    in its namespace, the segment before its first dot (`organization.update` is in `organization`,
    where `organizations` declares `organization.create`). A namespace where no composed module
    declares a hookable action belongs to nobody, and a writer on an unlisted action in it is
    refused.
  - **A namespace is one module's.** The seal refuses two modules that declare hookable actions in
    one namespace (`shared-action-namespace`), so the fallback always names one module. An overlay
    module, or any other module, does not name its actions in another module's namespace.
  - Two modules listing one action in `ruleCheckActions` are refused
    (`duplicate-rule-check-action`), and so is a listed action that any composed module declares
    hookable (`rule-check-action-hookable`, FR-113).
- A field is **projected** when every writer listing it in `writes` returns it in `after` (and
  `before` on update). `accepts-unenforceable` (form-field-declaration §3) is decided from `writes`.
- Where hook data carries no `before` (e.g. `OrganizationUpdateHookData` has the after-state and
  `changedFields`), the projection derives `before` only for what it needs: the platform needs
  `changed` (for `writePermission`, D-300.4) — so `project` may instead return
  `{ after, changed: readonly string[] }`. One of `before` or `changed` is required on update.
- **Every bus write of a field that accepts a server-enforced kind is a writer of it, or a
  declared erasure** (constitution 4.7.0 XV, D-300.3, D-300.54). That is what XV needs. Two
  instruments hold it.
  `accepts-unenforceable` (`seal.ts`) refuses a server-enforced kind only when **no** registered
  writer lists the key, so it cannot see an unregistered Command. The owner's derived writer test
  (D-300.49) holds completeness: every action its sources hand the bus, and every published port
  write on a caller's `EntityManager`, is a registered writer, ledgered, listed as no write of
  the set, or a declared erasure. A Command that
  writes such a field and is not a declared hookable action is registered as a rule-check-only
  writer (D-300.27). In `organizations` this covers `organization.update`,
  `organization.merge.finalize` and `organization.personal.provision`. Bus writes of fields that
  accept no server-enforced kind may stay unregistered: moderation (`status`), the hierarchy moves
  (`parentId`) and `organization.tax_id.change` (`taxId`). A write that fixes another write's
  outcome is also a writer of that outcome: `organization.merge.start` projects the survivor's
  values after the choices, so a merge is refused before it moves anything (D-300.28, D-300.31).
- **`changed` on a create.** A create holds every key it writes to validation, whatever `changed`
  says. It may return `{ after, changed }` to name what the actor chose, and only those keys meet
  `writePermission`. A writer whose other values are fixed by the system names only the derived
  ones (`organization.personal.provision` returns `changed: ['name']`, D-300.31).
- **A bus write held to nothing is a declared erasure** (constitution 4.7.0 XV, D-300.54). An
  erasure is a Command that the module owning the entity declares as removing or overwriting
  personal data to meet a legal or retention obligation. Narrowed validation, `requiredWhen` and
  `writePermission` never refuse it, and it stays a Command Bus write, audited under XIII. The
  owner declares it in its own registration, `erasures: [ref]`, so only the owner can exempt a
  write of its record (`foreign-field-set-registration`). An erasure is never a writer: the seal
  refuses an action listed in both (`erasure-is-writer`), because the rule would then refuse it.
  The declaration is held to what it claims (issue #2105). Its action must be the owner's, by
  the resolver the writers' ownership uses — the hookable declaration, then `ruleCheckActions`,
  then the namespace; an erasure is never listed in `ruleCheckActions`, so for an unhookable
  erasure the namespace decides — else `erasure-owner-mismatch`, naming the module that owns it
  or saying no module owns its namespace. Its `objectType` must be the one objectType every writer
  of the set writes — read strictly, so a set whose writers disagree, or that has no writer,
  admits no erasure — else `erasure-object-type-mismatch`. A typo in the verb of an action in the
  owner's namespace resolves to the owner, so the seal cannot see it; the owner's derived writer
  test does, because it holds every erasure to a Command its sources run.
  It is admitted beside a server-enforced kind, and it does not count as a writer for
  `accepts-unenforceable`. The owner's derived writer test (D-300.49) lists it in a fourth class,
  "erasure", with the keys it writes and why it is one.
  `customer_accounts` declares `customer_account.anonymized`, the retention sweep's scrub, an
  erasure (T128). Its profile fields therefore invite `validation` and `writePermission`.
  `organizations` declares `organization.anonymized`, the retention sweep's scrub of a personal
  organisation with no live member, an erasure (T134, #2039). It writes `name`,
  `registeredAddress` and `orderConfirmationEmails`, so a deployment's rule on any of them never
  refuses it.
- **The only other writes held to nothing are outside the bus**, and they write only fixed
  values. The personal organisation's anonymisation was one, through a standing XIII deviation
  (#2039). Since T134 it is a Command on the bus and the declared erasure above, with the same
  audit action, actor and state. D-300.32's "outside the bus" reading is retired: constitution
  4.7.0 XV's erasure carve-out supersedes it (D-300.54).
- **System values.** A field declaration MAY list `systemValues`, the fixed values its owner's
  system paths write (`vatStatus: ['vat_exempt']` on the organization set). `FormRegistry.seal`
  checks each against the merged tightenings, with the same `violationsOf` as §5. A tightening that
  rejects one is refused with `rule-excludes-system-value`, naming the module, the field and the
  value (D-300.31).
- **`derivedInput` (issue #2080, D-300.73).** A writer that registers `derivedInput: true` admits a
  slot projection (field-slots.md §4.1) onto the keys it `writes`. Its Command implements
  `fieldInput` (`hookable-writers.md` §4 item 6). The flag is the owner's consent, per writer: the
  seal refuses a projection on an action whose writer writes the key without it
  (`projection-writer-not-derivable`), and refuses the flag on a `ruleCheckOnly` writer
  (`derived-input-rule-check-only`), which carries no `extensions`. It is not an override kind: a
  derived value is held to everything a sent value is, so it writes nothing an API caller could not.
- Test helpers (`@endora-commerce/test-kit`): `expectFieldSetMatchesSchemas(set, { create, update })`
  and `expectFieldSetWriters(set, commandsByAction)` — the latter projects each writer's Command's
  hook data, for a result the case gives, and asserts the projection covers `writes`. It is
  synchronous and never calls `run`. For a `derivedInput` writer the case also gives
  `derived: { sent, refuses }`, and the helper asserts that the Command has `fieldInput`, that
  `sent()` answers `derived.sent` (no key omitted, none outside the field set), and, last, that
  `derive(derived.refuses)` throws (issue #2080). That a derived value reaches the projection's
  `after` and `changed` needs `run`: the owner's Command test proves it (D-300.79).

## §3 Conditions

```ts
export type FieldCondition =
  | { field: string; op: 'equals' | 'notEquals'; value: string | number | boolean | null }
  | { field: string; op: 'in'; value: readonly (string | number)[] }
  | { field: string; op: 'isEmpty' | 'isNotEmpty' }
  | { all: readonly FieldCondition[] } | { any: readonly FieldCondition[] } | { not: FieldCondition };
export const FieldConditionSchema: z.ZodType<FieldCondition>;  // depth ≤ 4, leaves ≤ 16
export function evaluateFieldCondition(c: FieldCondition, values: Readonly<Record<string, unknown>>): boolean;
```

`isEmpty`: `undefined`, `null`, `''` after trim, `[]`. `field` names a core key of the same set, or —
on a slot's own `visibleWhen` / in the declaring module's own override — `<ownModuleId>.<key>`.
Anything else: `condition-foreign-field`.

## §4 Behaviour (admin layer, UI-only)

```ts
// AdminContributions.fieldBehaviours
export interface AdminFieldBehaviour {
  readonly target: string;                // '<fieldSet>.<key>' or '<fieldSet>.<ownModuleId>.<key>'
  readonly forms?: readonly string[];
  /** Default export: { mask?: (raw: string) => string; derive?: { from: readonly string[]; compute: (values) => unknown } } */
  readonly behaviour: AdminComponentFactory;
}
```

Requires `behaviour` in the target's `accepts` (own slot fields always accept it), and a
contributor the R-13 trust table admits. `check:admin-forms` and `endora generate` refuse any other
behaviour (`behaviour-not-accepted`, `foreign-behaviour`, `behaviour-not-granted`), and the admin
kit ignores it without loading its chunk (issue #2098). `derive` writes
the target only while the operator has not edited it in this form session; the server never runs it.
On an edit form it writes the target only while at least one of its `from` fields differs from its
loaded value. When none does, and the operator has not edited the target, the target returns to its
loaded value. Opening a record therefore never rewrites a stored value, and a round trip of a `from`
field leaves the target as stored (D-300.20).
A `derive` that targets a field is what clears `check:admin-forms`' `required-not-fillable` for a
read-only field (D-300.12). The check cannot tell a `derive` from a `mask`, because both are behind
the lazy factory, so it accepts any `fieldBehaviours` entry of the module that sets `readOnly`,
targeting the field on that form. Only an entry that passes both rules above counts. A mask on a
read-only field does nothing, so in practice the entry is a derivation. A derived read-only field is submitted (field-slots.md §3).

## §5 The field-rule check (platform, per writer)

Registered by `FormRegistry.seal` for every writer, as the first `beforeCommit` entry of that
action, exempt from 176's ordering; for a `ruleCheckOnly` writer the bus runs it at the same
position (after `run`, before commit) although the action admits no module hook. Where a slot
projection is present on the action (field-slots.md §4.1, issue #2080), its agreement check runs
immediately before this check, and the projection step ran before `capture`. The check therefore
sees a derived core value in the hook data like any written one, and needs no step of its own for
it. For a scoped
writer, steps 3–4 run per projected scope, and `required` is evaluated for the global scope only
(FR-124). For a Command:

1. Skip entirely when no **present** module contributes a tightening, `requiredWhen`, format or
   `writePermission` to the set, and the owner declares no `writePermission` — the common case costs
   one map lookup.
2. Skip when the write is buyer self-service (D-300.3, D-300.10): the actor is `kind: 'customer'`
   with `actorAdminUserId === null`, **or** the check context's `buyerSelfService` is true and the
   actor has `actorAdminUserId === null` and kind `system` or `customer`. The bus sets
   `buyerSelfService` when this Command or any ancestor in its lineage declares
   `Command.buyerSelfService: true`. On an `admin` or `api_key` actor the flag is ignored. A
   `system` actor without it is bound (fail closed): a worker, an import and an integration callback
   look the same from here.
3. `{ before|changed, after } = project(hookData)`.
4. For each field with an effective rule, decide whether this write **holds** it (D-300.4,
   D-300.11). A create holds every field the writer writes (its `writes`; the check guards no
   other key). An update holds a field when the field is in `changed`
   (set or cleared). For `requiredWhen` only, each present contribution is held on its own leaves
   (D-300.94): an update also holds the field for one module's `requiredWhen` when `changed` contains
   any field **that** condition reads (its leaves' `field`s), and the other contributions are not
   held by it. A held field is checked: `required` (or any held `requiredWhen` that is true, via
   `evaluateFieldCondition(cond, after)`) on `after`; and bounds,
   `options`, `pattern` and `format` on `after` when the value is present. A field that is not held
   is not checked at all, so a record stored before a rule existed stays editable in its other
   fields.
5. `writePermission` for each field in `changed`: admin actor → `AdminPermissionChecker.hasPermission`;
   bound API-key actor → refused, `reason: 'api-key-scopes-unresolved'` (T-B6, research R-12: no scope
   resolution exists in a Command); system actor, an unbound key included → exempt.
6. Collect all violations; throw `HttpError(422, 'FIELD_RULE_VIOLATION', …, { details })` or
   `HttpError(403, 'FIELD_WRITE_FORBIDDEN', …, { details })` (403 wins when both). The transaction
   rolls back; no audit entry, no outbox row.

```ts
details: [{ path: 'emails', code: 'required' | 'too_short' | 'too_long' | 'below_min' | 'above_max'
          | 'not_an_option' | 'pattern' | 'format', params?: { limit?: number; format?: string },
          message: string /* request language; messageKey if declared */ }]
```

**A derived key's path (issue #2080, D-300.74).** The bus hands the check
`projected: ReadonlyMap<string, string>`, from each core key derived on this Command to its slot's
path `extensions.<moduleId>.<from>`. A `422` or `403` entry on such a key carries that path as
`path`, and the core key as `projectedOnto` (optional on `FieldRuleViolationDetail` and
`FieldWriteForbiddenDetail`, additive). The operator sees the slot, not the hidden field. A key the
caller sent and the projection did not derive keeps its own path.

`FIELD_RULE_CODES` is that `code` union (additive-only). Error codes `FIELD_RULE_VIOLATION`,
`FIELD_WRITE_FORBIDDEN`, `FIELD_SLOT_INPUT_INVALID` are declared by `_lifecycle`, translated under
`errors.<CODE>` (pl + en); the per-code sentences under `fieldRules.<code>` in `_lifecycle`'s
bundle.

## §6 Client parity

The admin evaluates the same effective rules (from `GET /api/v1/admin/effective-forms`) with the
same `evaluateFieldCondition` and the platform format twins before submit, over the same held set as
§5 step 4. "The same effective rules" means what §5 checks: the merged tightenings, `requiredWhen`,
platform formats and the integer format that `platform.integer` implies. Each served pattern and
each served platform format is tested on its own (§1). A module format is left to the server. The core declaration's `required` and bounds stay the host's own validation, as they
were before it adopted; the kit shows the core `required` marker but does not check it (D-300.19).
The held set: on an edit form, a field the operator has not changed, and whose `requiredWhen` inputs
are unchanged, is not checked (D-300.11). The kit gates each served condition on its own
(D-300.94): it reads `requiredWhenConditions` (or, from a server that serves no list, the deprecated
combined `requiredWhen` as one condition), holds each condition whose own leaves changed, or all of
them when the field itself changed, and requires the field when any held one is true. A server
`details[]` entry is
mapped onto the field by `path` (core key, or `extensions.<moduleId>.<key>` for a slot). A shared
vector table (`packages/contracts/src/admin-forms.vectors.ts`) is run by the contracts, platform and
admin-kit tests so the two ends cannot drift (SC-002). A surface that is not a declared form reads
the same rules from the effective forms' `fieldSets` (field-overrides.md §2, D-300.90) and runs this
check over the keys it holds, evaluating each served `requiredWhen` condition only when every leaf of
that condition is one of them (D-300.94).
