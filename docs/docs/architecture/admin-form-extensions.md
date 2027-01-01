---
title: Admin form extensions
description: How a module adds its own field to a core admin form, how a deployment adjusts a core field within what the field accepts, which rules the server then holds on every write, who may do which, and how an operator changes a form's presentation at run time.
sidebar_label: Admin form extensions
---

# Admin form extensions

A core admin form — *New organization*, the Organization page, the Opportunity page — used to be
hand-written: nothing outside the module that owned it could add an input among its fields, take
part in its validation, or change one of its fields. A **declared form** changes that. The module
that owns the form lists its fields once, as data, together with the ways each field may be
changed. Four kinds of extension build on that list:

| Kind | What it does | Who writes it |
| --- | --- | --- |
| **Slot field** | adds a field of your module's own at a declared place in the form; your module stores the value | any module that depends on the form's owner |
| **Field override** | relabels, moves, hides, makes read-only, or tightens the validation of a core field, within what the field accepts | your deployment's overlay module, or an installed package the deployment grants it to |
| **Input control** | swaps the input a field renders with one whose output fits the field's value type | any module may offer one; an override selects it |
| **Behaviour** | an input mask, or a value derived from another field — in the form only | a module's admin layer |

On top of those, a business operator can adjust a form's presentation at run time, with no
deploy, on the **Form layout** screen ([The operator layer](#operator-layer)).

The point of the design is one sentence of the constitution's Principle XV: *a rule that narrows
validation is enforced on every write the Command Bus runs for that entity, never only in the
form.* A tightened rule refuses the same value through the form, the admin API, an import and a
port call, with the same error. Hiding a field or making it read-only, on the other hand, is
presentation and never access control ([Permissions](#permissions)).

This page is written for two readers: an instance author building an overlay module, and the
author of a core module whose form adopts the mechanism. The binding contracts are in the
repository under `specs/193-admin-form-extensions/contracts/`; where this page and a contract
seem to disagree, the contract is right.

## What is adopted, and what is still in progress {#status}

Five field sets are declared. Each one names the module that owns the record (the field set's
owner) and the forms over it. A server-enforced kind is accepted only on the fields listed in the
last column; every other field accepts presentation kinds only.

| Field set (owner) | Forms | Fields that accept a server-enforced kind |
| --- | --- | --- |
| `organization` (`organizations`) | `organization.create` (*New organization*), `organization.edit` (the Organization page) | `name` (validation); `vatStatus`, `fulfilmentStrategy` (validation, write permission); `orderConfirmationEmails` (validation, conditional required-ness, write permission) |
| `project` (`projects`) | `project.create` (*New project*), `project.edit` (the Project page's *Overview*) | none — presentation only |
| `customer_account` (`customer_accounts`) | `customer_account.edit` (the Customer page, declared by `customers`) | none yet; its one section, *details*, exists for slot fields |
| `opportunity` (`crm`) | `opportunity.create` (*New opportunity*), `opportunity.edit` (the Opportunity page) | `title`, `valueMode` (validation, write permission); `customerAccountId`, `salesChannelId`, `manualValue`, `expectedCloseDate`, `description` (write permission) |
| `product` (`catalog`) | `product.edit` (the product editor) | `name`, `urlKey`, `description`, `status` (validation, write permission); each attribute, `attributeValues.<code>` (validation) |

The declarations are in `packages/contracts/src/`, one file per host: `organization-form.ts`,
`project-form.ts`, `customer-account-form.ts`, `opportunity-form.ts` and `product-form.ts`. Read
`accepts` there for the full list of what each field takes.

Still in progress, and not on this page as working behaviour:

- **Several formats and patterns on one field.** When two modules tighten one field, the server
  holds every pattern and format, but the admin form's pre-check reads one combined pattern and
  the first format only. Serving them as lists, and the manifest's `ruleCheckActions`, are in a
  pull request still open (#2086).
- **Erasures.** Declaring the customer anonymisation an erasure, so that the profile fields can
  accept validation, is open (#2088); see [Writes the check does not hold](#writes-not-held).

## How the parts fit together {#how-it-fits-together}

1. The owner declares a **field set** — the typed fields of one record — and one or more
   **admin forms** over it, in its contracts file, and lists both in its manifest (`fieldSets`,
   `adminForms`).
2. At composition, before the first module registers, the platform's form registry checks every
   override, control and grant against those declarations and refuses the boot on the first
   problem, naming the module, the field and the remedy.
3. `GET /api/v1/admin/effective-forms` serves the result — every declared form with its
   overrides, filtered by which modules are switched on, with the operator layer on top. Beside
   the forms it serves `fieldSets`: for each field set whose owner is switched on, the
   validation, `requiredWhen` and `writePermission` in force on each core key, with the values a
   form carries for that key. The admin fetches it once, beside module presence, and never
   bundles a copy.
4. The host screen renders through the admin kit (`useDeclaredForm`, `DeclaredFormProvider`,
   `DeclaredFormSection`), which applies the overrides, places the slot fields, evaluates
   conditions and checks the tightened rules before it submits.
5. One request carries the core fields and, for each slot module, `extensions.<moduleId>`.
6. The host's Command runs. Where a slot module projects onto a core field, the platform first
   derives that field from the slot value into the Command's input. In its `beforeCommit` phase the
   **field-rule check** runs first, over the values the Command writes, then each slot module's
   hook writes its own value. One audit entry records the write, naming the slot fields that
   changed.

A screen can edit some core keys of a field set without being a declared form. The organization
member dialog is one: it edits `email`, `firstName` and `lastName` of `customer_account`. Such a
screen reads the set's rules with the admin kit's `useEffectiveFieldRules(fieldSetId)`, which
returns `{ rules, status }` from the same provider as `useEffectiveForm`. It makes a field
read-only when the field's `writePermission` is one the signed-in operator lacks, and it runs
`clientFieldViolations` over the keys it holds before it submits. It evaluates each module's
`requiredWhen` on its own, and only when every field that condition reads is one of those keys;
any other condition is left to the server. Only the server-enforced kinds reach such a screen. Labels, help, positions, hiding
and read-only overrides belong to forms. While `rules` is `undefined` (the owner is off, or no
rule is set), the screen behaves as it did before, and the server still enforces every rule
(`specs/193-admin-form-extensions/` D-300.90).

## The worked example {#the-worked-example}

`backend/src/apps/example/modules/form_extension_fixture/` is an overlay module of the `example`
deployment that uses each seam on the organization forms, with no edit to the `organizations`
module, and holds one rule on the product field set, with no edit to `catalog`:

| File | What it holds |
| --- | --- |
| `manifest.ts` | six overrides (the tax ID relabelled *NIP* with a mask, `name` capped at 80 characters, the order-confirmation e-mails required for a VAT-exempt organization, `fulfilmentStrategy` hidden on the Organization page, `vatStatus` writable only with `organizations:change-tax-id`, a product's `name` capped at 120 characters at every scope), the side table it owns, the activation control |
| `backend.ts` | the slot fields' write hook with the replacement pattern's projection, the loader that serves the slot values to the form |
| `hooks/profile.ts` | the slot schema, the write, and the stored-policy reader the projection's agreement check uses |
| `admin/index.tsx` | two slot fields and one behaviour |
| `admin/behaviours/tax-id-mask.ts` | the tax ID's input mask |
| `i18n/en.json`, `i18n/pl.json` | the labels and help its overrides and slots name |

**It ships switched off** (setting `form_extension_fixture.enabled`): a rule binds every write of
its field, so a fixture switched on would refuse a long organization or product name in any
`example` instance. Its tests, which you can copy, are under `backend/test/integration/overlay/`:
`form-extension-fixture-parity.test.ts` (every organization rule refused alike through the form,
the admin API, an import and a port call), `-product-parity.test.ts` (the product name refused
alike by `product.update` at Global and the scoped save at Channel × language, through the product
editor's save, the admin API, a products-import row and the catalog command port), `-off-state.test.ts` (switched off, responses and audit rows are
byte-identical to core), `-replacement.test.ts` and `-merge.test.ts`.

It does not show a replaced input control: no organization field that accepts `control` has a
value type a platform control produces.

## Adding a field to a core form: slot fields {#slot-fields}

A slot field is your module's own field, placed in the owner's form, stored by your module, and
saved by the form's one request.

**The admin half** is a contribution in your module's admin layer. It names the field set and,
optionally, the forms; a key local to your module; a value type; an **anchor** — a field key
(`before` or `after`), a section key (`start` or `end`), or a record tab your module contributes
(`start` or `end`, [below](#slots-on-a-contributed-tab)); and an integer weight:

<!-- verbatim-from: backend/src/apps/example/modules/form_extension_fixture/admin/index.tsx -->

```tsx
    {
      fieldSet: 'organization',
      forms: ['organization.create'],
      key: 'customerNumber',
      type: 'string',
      anchor: { field: 'taxId', position: 'after' },
      weight: 0,
      labelKey: 'forms.customerNumber.label',
      helpKey: 'forms.customerNumber.help',
      component: () => import('./fields/CustomerNumberField.js'),
    },
```

On the wire the field is `<moduleId>.<key>` — here `form_extension_fixture.customerNumber`. The
order is deterministic: the core fields in their declared order after overrides, then the slots on
each anchor by weight, module id and key. Two modules on one anchor, position and weight are
ordered by that tie-break and reported as the warning `ambiguous-slot-order`. A slot may anchor on
a core key, a section, or a slot of its own module, never on another module's slot.
`requiredPermission` hides the slot from an admin who lacks it; `visibleWhen` shows it only while a
condition holds. On an edit form a slot renders only when the host's read served your module's
`extensions` key, so a module the read does not serve — not opted into admin reads, or guarded by a
read permission the admin lacks — shows no slot. The contribution carries no permission code of its
own: [Permissions](#permissions) says where each one goes.

**The server half** is a `beforeCommit` hook on the host's writers, which the platform builds for
you with `fieldSlotHook` (`@endora-commerce/platform/kernel`):

<!-- verbatim-from: backend/src/apps/example/modules/form_extension_fixture/backend.ts -->

```ts
    fieldSlotHook({
      id: 'organization-profile',
      on: [ORGANIZATION_HOOKABLE_ACTIONS.create, ORGANIZATION_HOOKABLE_ACTIONS.adminPatch],
      schema: ProfileSliceSchema,
      writePermissions: { customerNumber: FORM_EXTENSION_FIXTURE_IDENTITY_PERMISSION },
      write: writeProfile,
```

The call continues with `projects`, the replacement pattern's projection, shown [below](#replacement-pattern).

It parses the slice your module received against `schema` and refuses a bad one with
`422 FIELD_SLOT_INPUT_INVALID`, each path as `extensions.<moduleId>.<key>`. It then calls `write`
on the host Command's own transaction, checks `writePermissions` for the keys that changed, and
notes the changed names on the host's audit entry. The schema must accept `{}` and every one-key
slice — a slot value is never required, because an operator may hide the slot and a hidden field
is never submitted:

<!-- verbatim-from: backend/src/apps/example/modules/form_extension_fixture/hooks/profile.ts -->

```ts
export const ProfileSliceSchema = z.strictObject({
  customerNumber: z
    .string()
    .regex(CUSTOMER_NUMBER_PATTERN, 'A customer number is 1–20 capital letters, digits and hyphens, starting with a letter.')
    .nullable()
    .optional(),
  dispatchPolicy: z.enum(DISPATCH_POLICIES).nullable().optional(),
});
```

A schema that refuses `{}` throws while your module registers. A check that spans two keys belongs
in `write`, which refuses with `fieldSlotInputInvalid(moduleId, [{ key, message }])` from
`@endora-commerce/platform/kernel`.

**Storage and reading back.** Store the value in a side table your module owns or in declared
extension columns ([Side-table extensions](./side-table-extensions.md),
[Declared extension columns](./schema-extensions.md)). The form reads it back from the host's
admin detail read with `?extensions=<moduleId>`, which a side-table loader serves when it opts in
with `adminReads: true`:

<!-- verbatim-from: backend/src/apps/example/modules/form_extension_fixture/backend.ts -->

```ts
  ctx.entityExtensionLoaders([
    {
      host: FORM_EXTENSION_FIXTURE_HOST,
      schema: ProfileReadSchema,
      adminReads: true,
      load: async (ids, { em }) => {
        const rows = await em.find(FormExtensionFixtureProfile, { organizationId: { $in: [...ids] } });
        // A null column can hydrate as an absent property; the wire says `null`.
        return new Map(
          rows.map((row) => [row.organizationId, { customerNumber: row.customerNumber ?? null, dispatchPolicy: row.dispatchPolicy ?? null }]),
        );
      },
    },
  ]);
```

A served module with no value for a record answers `null` under its key; an absent key means the
module is not served there. A module may not serve one host from both a loader and declared
columns that opt into admin reads (`loader-and-columns-on-one-host`).

**One request, one Save.** A slot field is not a save-session participant: its value rides in the
host's own request, `extensions: { "<moduleId>": { "<key>": value } }`, and the host Command
writes the record and the slot value in one transaction or not at all. A key no switched-on module
claims is refused with `422 COMMAND_EXTENSION_UNCLAIMED`. On a page whose facts each save on their
own — the Opportunity page and the Project page's *Overview* — each slot field is edited inline
with its own *Save*, which sends that one key under the host's concurrency token (`If-Match` on an
Opportunity, the body's `version` on a Project), so a concurrent save of another key answers
`409`. On the product editor a slot value belongs to the product and is written at Global only,
through `product.update` by the editor's one Save; at a Channel or Channel × language scope the
slot field shows the product's value read-only. On the Customer page, slot fields are read-only,
with a notice saying why, while a stored *Customer* custom field is keyed `extensions`, because the
route then refuses every slot value with `422 CUSTOM_FIELD_EXTENSIONS_KEY_TAKEN`.

**Switched off**, your module's slot fields are absent from the form, no request carries its key,
and the host's responses and audit rows are as they would be without it. Its stored values stay,
and come back when it is switched on.

### On a tab your module contributes {#slots-on-a-contributed-tab}

A slot may be anchored to one of your module's own record tabs instead of a key or a section:
`anchor: { tab, position }`, where `tab` is the tab's id and `position` is `start` or `end`. The
field then renders on that tab, not in the form, yet its value still rides in the host's one request
and is saved by the host's one *Save*. Only a host that lists the form in its `RECORD_TAB_HOSTS`
entry's `slotForms` offers this: today the organization detail (`organization.edit`), the customer
detail (`customer_account.edit`) and the product editor (`product.edit`). Narrow the slot's `forms`
to those forms. Your tab's panel places the fields with `<ContributedTabFields />` from
`@endora-commerce/admin-kit/components`, which renders exactly your module's slots anchored to that
tab, in the order the anchor gives: `start` before `end`, then weight, then key, each followed by
the slots of your module anchored on it. The fields are read-only, absent and inline under the same
rules as anywhere else on the form. When the server refuses one of them, the host opens its tab and
focuses the field, whichever tab the operator saved from. On *Form layout* such a slot is listed
under its tab's name and offers label, help and hiding, but no position: its place is the tab.
`check:admin-forms` refuses an anchor on a tab your module does not contribute, or on a form the
tab's host does not list, as `unknown-anchor-tab`.

The tab itself — declaring it with `recordTabComponent`, which screens take one, where it sits, its
address, and when its own content saves on its own or joins the host's Save — is
[Admin record tabs](./admin-record-tabs.md). Its section
[Host-entity fields on a contributed tab](./admin-record-tabs.md#host-entity-fields) says which
hosts list a form in `slotForms`, and why the opportunity and the project do not.

## Adjusting a core field: overrides {#field-overrides}

A field override is data in your module's manifest. It targets `<fieldSet>.<fieldKey>`,
optionally narrowed to some forms, and carries a required `reason` for your divergence report:

<!-- verbatim-from: backend/src/apps/example/modules/form_extension_fixture/manifest.ts -->

```ts
  formOverrides: [
    {
      target: 'organization.taxId',
      labelKey: 'forms.taxId.label',
      helpKey: 'forms.taxId.help',
      // The admin layer masks the input; the tax ID invites no `validation`, so
      // the mask binds the form only (FR-044).
      maskEnforced: false,
      reason: 'Polish operators know the tax ID as NIP; the form says so and masks the input.',
    },
    {
      target: 'organization.name',
      validation: { maxLength: FORM_EXTENSION_FIXTURE_NAME_MAX },
      reason: 'The ERP holds 80 characters of a name; a longer one would be cut on export.',
    },
    {
      target: 'organization.orderConfirmationEmails',
      requiredWhen: { field: 'vatStatus', op: 'equals', value: 'vat_exempt' },
      reason: 'A VAT-exempt customer’s order confirmations go to its own accounts office, so one address is required.',
    },
    {
      // Issue #2103 — a `writePermission`: the field-set half of the guard an
      // administrator must hold, asked of `admin_roles` on every write that
      // changes the field.
      target: 'organization.vatStatus',
      writePermission: FORM_EXTENSION_FIXTURE_IDENTITY_PERMISSION,
      reason: 'The VAT status is part of the tax identity, so only an administrator who may change the tax ID changes it.',
    },
    {
      // The replacement pattern (US5): the dispatch policy slot takes this
      // field's place on the Organization page.
      target: 'organization.fulfilmentStrategy',
      forms: ['organization.edit'],
      hidden: true,
      reason: 'Replaced on the Organization page by the dispatch policy, which projects onto it.',
    },
    {
      // A rule on a product field (T072): `product.update`, the scoped save and
      // every other writer of a product name, at every scope.
      target: 'product.name',
      validation: { maxLength: FORM_EXTENSION_FIXTURE_PRODUCT_NAME_MAX },
      reason: 'The ERP holds 120 characters of a product name, in every channel and language; a longer one would be cut on export.',
    },
  ],
```

Each property is one **override kind**, and each must be in the field's `accepts`:

| Kind | Effect | Enforced where |
| --- | --- | --- |
| `labelKey`, `helpKey`, `placeholderKey` | text from your module's own bundle, in `en` and `pl` | the form |
| `position` | `section`, or `before` / `after` another field | the form |
| `default`, `readOnly`, `hidden`, `visibleWhen` | presentation | the form |
| `control` | another [input control](#input-controls) | the form, and the server for the format it implies |
| `maskEnforced` | says whether a mask pairs with a server `pattern` (the `behaviour` kind) | the divergence report |
| `validation` | `required`, `minLength`, `maxLength`, `min`, `max`, `pattern`, `options`, `format` — only narrowing the core rule | **every write** |
| `requiredWhen` | required while a condition holds | **every write** |
| `writePermission` | a permission code an admin needs to change the field | **every write** |

Composition refuses, before the first module registers, an override of a kind the field does not
accept (`override-not-accepted`), `hidden` on a field core requires (`hidden-required-field`), a
rule that loosens core (`override-loosens-rule`), two modules setting one presentation kind on one
field (`override-conflict`), tightenings no value can satisfy together (`override-contradiction`),
`hidden` on a field required on a create form (`required-not-fillable`), and a tightening that
rejects a value the owner's own system writes (`rule-excludes-system-value`, see
[System values](#system-values)). Each refusal names the module, the field set, the field and the
remedy. Two modules' tightenings on one field combine as a conjunction. `check:admin-forms` adds
the one refusal composition cannot see: a `readOnly` field that is required on a create form with
no behaviour of the same module deriving it.

A tightened rule is **not retroactive**. A create holds every field it writes; an update holds a
field only when it changes or clears it — and a `requiredWhen` field also when the update changes
a field the condition reads. A record stored before the rule stays editable in its other fields.
When several modules set `requiredWhen` on one field, each module's condition is held on its own:
an update that changes a field only your condition reads holds your condition, not the others'.
The field is required when any held condition is true. The effective forms serve the conditions
one per module as `requiredWhenConditions`, and the admin kit checks them the same way before it
submits.

**Switched off**, your module's overrides are absent: the form renders the core field and the
server holds the core rule only.

### Family members {#family-members}

A family is one key that stands for values the owner does not know in advance: the product's
attributes are `product.attributeValues.*`, and one attribute is a **member**,
`product.attributeValues.color`. A member is data — an attribute exists because someone defined
it — so an override of one is judged against its family's `accepts` and never against a list of
members. Composition does not check that the member exists.

- **Where it applies.** With no `forms`, an override of a member applies to every form that shows
  its family, as an override of a declared key applies to every form that shows the key.
- **Label and help** replace the member's own (the attribute's name, on the product editor). The
  family's own label and help are the heading and the description of the whole group. They are
  not copied to its members.
- **Position** moves a member before or after another member of the same family, and nowhere
  else. Composition refuses a member's position that names a section (`unknown-section`), a
  declared key, a member of another family or the member itself (`unknown-field`), and it still
  refuses a declared key placed next to a member.
- **What the form receives.** `GET /api/v1/admin/effective-forms` serves a member in the form's
  `members` list, beside `fields`, with the layer in force for its label, help and position. A
  form with no member override has no `members` list, so its answer and its `ETag` do not change.
  The admin orders the members it shows with the same layout function as every form
  (`declaredFamilyMembers` in `@endora-commerce/admin-kit/lib`), and ignores a position whose
  anchor it does not show.
- **Validation** binds one member: `product.attributeValues.tagline` with `maxLength` or a
  `pattern`, or `options`. Composition refuses `validation` on the family's own key,
  `product.attributeValues.*` (`override-not-accepted`, naming a member as the remedy): an
  attribute's type is data — text, number, yes/no, a list — so one rule on every attribute could
  not be held. The member's `validation` is served on its `members` entry. The rule binds every
  write of the attribute: the create, the update and the bulk edit, the editor's save and the
  scoped import at Global, Channel and Channel × language, the duplicate and the copy to other
  channels. An attribute with a value per language is held language by language, and an
  attribute blank in every language has no value. An update is held only on the attributes it
  changes (`changedAttributeKeys`, which compares values canonically, so a language map re-sent in
  another key order is no change), and a changed member is held across all its languages: the
  member is one key. A length or `pattern` bound binds text values only, so a number, boolean or
  date member is never held to one; attribute types are data, so composition does not warn of it.
- **No `required` on a member** (any family). Composition refuses a member override whose
  `validation` sets `required` (`override-not-accepted`). Whether a member applies to a record is
  data: a product whose attribute set lacks the attribute has no value for it, and a create holds
  every rule in force, so a member `required` would refuse every create, API-key upsert and
  duplicate of such a product. The remedy is the owner's own presence rule — for an attribute, its
  **Required** setting on the attribute set. `minLength`, `maxLength`, `pattern` and `format` on a
  member are accepted. The product editor shows a refusal on the
  attribute's field. A `catalog` connector's re-keying of stored values
  (`catalogAttributeValueKeyPort.renameValueKey`) runs outside the Command Bus and is not held
  ([Writes the check does not hold](#writes-not-held)).
- **A member that no longer exists.** The product editor shows nothing for a member that the
  product does not carry. When the attribute no longer exists at all, the *Attributes* tab's notice
  names it, and names a member that stays in its place because the attribute it was placed next to
  no longer exists.

## Replacing an input control {#input-controls}

The platform's controls are `platform.text`, `textarea`, `email`, `tel`, `url`, `number`,
`integer`, `decimal`, `switch`, `select`, `multiselect`, `date`, `country` and `color`
(`PLATFORM_INPUT_CONTROLS` in `@endora-commerce/contracts`). An override's `control` selects one
for a field that accepts `control`, when the control's output type fits the field's value type —
`platform.tel` on a string field fits, `platform.number` on a string field is refused with
`control-type-mismatch`. A control with a format (`email`, `tel`, `url`, `country`, `color`)
makes the server hold that format on every write.

A module may offer its own control: it declares it in its manifest's `inputControls`, exports the
component from its admin layer's `controls`, and registers the server validator of its format
with `ctx.fieldFormats([{ id: '<moduleId>.<name>', validate }])`. A declared format nobody
validates refuses the composition (`format-without-validator`). While that module is switched off,
the field falls back to its own control and the format is no longer enforced.

## Masks and derived values {#behaviours}

A behaviour is admin-layer code under `fieldBehaviours`: a `mask` that rewrites the input as the
operator types, or a `derive` that fills one field from others. It constrains the form only —
the server never runs it:

<!-- verbatim-from: backend/src/apps/example/modules/form_extension_fixture/admin/behaviours/tax-id-mask.ts -->

```ts
export default {
  mask: (raw: string): string => raw.replace(/[\s.-]+/gu, '').toUpperCase(),
};
```

A mask that must hold for an import too needs a `pattern` in a `validation` override beside it,
and the override says which it is with `maskEnforced`. A derivation fills its target only while
the operator has not edited the target. On an edit form it writes only while one of its source
fields differs from its loaded value, so opening a record never rewrites a stored value. A
read-only field that a behaviour of the same module derives is submitted with its derived value.

A behaviour must also keep to the trust row ([Who may do what](#trust)), and its target must accept
`behaviour`. A module's own slot field always accepts one. `check:admin-forms` and `endora generate`
refuse a behaviour that breaks either rule: `foreign-behaviour`, `behaviour-not-granted` or
`behaviour-not-accepted`. The admin kit ignores such a behaviour at run time and never loads it.
In development it also logs a warning.

## What the server holds {#server-enforcement}

### Every write through the Command Bus is held {#every-bus-write-is-held}

The **field-rule check** runs first in the `beforeCommit` phase of every **writer** of a field
set, before any module hook and outside the hook ordering. A writer is a Command the owner
registers with `ctx.fieldSets(…)`, with a pure projection from the Command's hook data to the field
values it writes. A declared hookable action is a writer with its hooks; a Command that may not be
hookable — each product write of a bulk edit, a merge's finalize, a personal organisation's
provisioning — is registered as a **rule-check-only** writer, which the check binds and no module
hook can attach to. So a rule binds the admin form, the admin API, an import, a published port and
a worker alike.

Each owner keeps a **derived writer test** that collects every action its sources hand the Command
Bus and every published port method that writes on a caller's transaction, and fails unless each
is a registered writer, ledgered with a reason, or listed as no write of the field set:
`organization-writer-completeness.test.ts`, `project-writer-completeness.test.ts`,
`opportunity-writer-completeness.test.ts`, `customer-account-field-set.writers.test.ts` and
`product-writers.test.ts`, each under its module's `src/backend/forms/`.

What the check does with a write:

| The write's actor | Validation and conditional required-ness | Write permission |
| --- | --- | --- |
| an admin | held | checked against the admin's permissions, for the fields the write changes |
| a bound API key | held | refused (`reason: api-key-scopes-unresolved`): a key's scopes do not reach a Command yet |
| the system (a worker, an import, an integration callback) | held | not checked |
| a buyer acting for themselves, or a storefront Command that claims `buyerSelfService` with its grant | **skipped** | **skipped** |

Since 0.114.0 the claim is not a flag. It is the grant the kernel mints for an action the module's
manifest lists in `buyerSelfServiceActions`, which the module asks for with
`ctx.buyerSelfServiceGrant(action)`. The Command Bus refuses any other claim, a bare `true` included,
with `500 COMMAND_BUYER_SELF_SERVICE_UNBOUND`
([Command Bus](./command-bus.md#command-middleware)).

A violation refuses the Command with `422 FIELD_RULE_VIOLATION` — or `403 FIELD_WRITE_FORBIDDEN`,
which wins when both apply — and `details: [{ path, code, params, message }]`, one entry per field,
worded in the request's language. `code` is one of `FIELD_RULE_CODES`: `required`, `too_short`,
`too_long`, `below_min`, `above_max`, `not_an_option`, `pattern` or `format`. A refused Command
writes nothing, records no audit entry and enqueues nothing.

A products-import row is refused the same way and names the field too: `catalogBulkImportPort`
reports it as a row error with `code: 'FIELD_RULE_VIOLATION'` and the same `details` (`path`,
`code`, `params`), each with the CSV `column` where one cell of the row maps to the path. It is
not a refused cell under `fieldErrors`: the rule discards the whole row, so nothing of it is
written.

On the product editor's scoped values the rules hold at every scope a value is saved at, and a
tightened `required` binds the global value only, because an absent channel or language value means
the value is inherited.

### An Organization merge is refused at start {#merge}

Merging two Organizations fixes the survivor's values when it starts, so the start is the writer of
that outcome. `organization.merge.start` projects the survivor's values after the operator's
choices and the union of both order-confirmation e-mail lists, and is held to the survivor's rules:

- a chosen value that breaks a tightened rule is refused with `422 FIELD_RULE_VIOLATION`, and a
  changed field whose write permission the admin lacks with `403 FIELD_WRITE_FORBIDDEN`. Nothing is
  recorded, locked, frozen or enqueued. The merge screen shows the refusal on that field's choice
  and offers the survivor's value;
- the e-mail union is not a choice, and is held all the same: its refusal is shown on the read-only
  *Order confirmation e-mails (combined)* row, which names the remedy — correct the recipient list,
  or have an admin who holds the permission start the merge;
- `organization.merge.finalize` is a rule-check-only writer, held to validation, as the backstop. A
  rule that came into force between the start and the finalize leaves the merge *needs attention*,
  and *resume* completes it once the rule admits the value or its module is switched off;
- `organizationCommandPort.startMerge` runs with the caller's actor: an admin is held as on the
  screen, a system caller to validation only.

The merge screen does not yet lock up front a choice the admin may not make; the refusal at start
is the control.

### Personal organisations are named after the person {#personal-organisations}

A buyer without a company gets a personal Organization, and every path that provisions one runs one
Command, `organization.personal.provision`, a rule-check-only writer of the organization field
set. It writes `name`, `status`, `vatStatus`, `registeredAddress` and `taxId` only, so no rule on
another field can refuse it. Its `name` is derived from the person: the first and last name, or,
without either, the part of the e-mail address before `@`.

**A deployment that tightens `name` must admit names derived that way.** The storefront registration
and the federated sign-in are buyer self-service and skip the check. A system caller of
`customerAccountCommandPort.createStandalone` that does not pass a `buyerSelfService` grant, the
published repair port `ensureForCustomerAccount`, and an operator's detach of a member to a
personal organization are held: a derived name that breaks the rule refuses them with
`422 FIELD_RULE_VIOLATION` on `name`. The fixed values the provisioning writes are never checked
against a write permission — only the derived name counts as the actor's choice — so a detach is
never refused because the operator may not set `vatStatus`.

### Values the system writes: `systemValues` {#system-values}

A field declaration may list `systemValues`, the fixed values its owner's own paths write:
`vat_payer` on the organization's `vatStatus` (a personal organisation) and `computed` on the
opportunity's `valueMode` (an automatic Opportunity). Composition refuses a tightening that would
reject one with `rule-excludes-system-value`, naming the module, the field and the value — a
deployment cannot narrow `vatStatus` to options without `vat_payer`, for example. Remove the value
from the tightening rather than expecting the system path to fail.

### Opportunities created automatically {#automatic-opportunities}

When the CRM creates an Opportunity by itself for a placed Order or Quote Request, it runs
`crm.opportunity.create` like any other write, and a deployment's tightened rule binds it. Its title
is derived: *`<document number>` — `<organization name>`*, cut to 200 characters, or the document
number alone when the Organization has no name. **A deployment's `title` rule must admit both
shapes.** The derived title is held to validation and never to a write permission.

When a rule refuses it, the document is left without an Opportunity, and nothing retries:

- the API writes the outcome `refused-by-field-rule` to its log at `warn`, with the document's kind
  and id and the refusal's `details`;
- the Organization's default Sales Rep gets the bell notice `opportunity_auto_create_refused`,
  naming the document's number and linking to the Order or Quote Request — but **only** while a
  default Sales Rep exists, can reach the Organization, and the `admin_notifications` module is
  switched on. Otherwise the warn log is the only record.

An operator creates the Opportunity by hand once the rule or the data allows.

### A replaced core field {#replaced-core-field}

When a slot module projects onto a core field ([the replacement pattern](#replacement-pattern)), the
platform derives the core value from the slot value in the host's own Command, before `run`. The
field-rule check above sees the derived value like a sent one, and holds it against the actor. A
refusal on it is reported at the slot's path with `projectedOnto` naming the core key. A core value
that disagrees with the slot value is refused with the slot module's own code.

### Writes the check does not hold {#writes-not-held}

A few writes are not held, and none of them can be refused by a deployment's rule — deliberately:

- **The anonymisation of a personal organisation** writes outside the Command Bus, a standing
  deviation tracked on #2039. Moving it onto the bus, as an erasure, waits on that issue.
- **The catalog's re-key of an attribute's stored values** is a port write outside the bus that
  moves values to a new key without changing them.
- **The customer anonymisation** (`customer_account.anonymized`) runs on the bus and is not a
  registered writer. That is safe only because the customer profile fields accept presentation
  kinds only, so there is no rule for it to break. Declaring it an **erasure**, so that those fields
  can accept validation, is in progress (#2088).

Since constitution 4.7.0, Principle XV states both limits: an **erasure** that the module owning the
entity declares — removing or overwriting personal data to meet a legal or retention obligation —
is never refused by a narrowed rule, a conditional required-ness or a write permission, and still
runs through the Command Bus and is audited; and a Command that restores a state the rule admitted
(an undo) or moves stored values to a new key unchanged (a re-key) is a **reversal**, not a write of
new values.

Since 0.114.0 a declared erasure is not refused by a catch-all or prefix `admit` command middleware
either; only an `admit` that names its action exactly can hold it
([Command middleware](./command-bus.md#command-middleware)). That holds only for the erasure Command
the declaring module runs: declaring `erasures` also earns the module one **erasure grant** per
action, which it asks for with `ctx.erasureGrant(action)` and sets as `Command.erasure`. The Command
Bus refuses a declared erasure without its grant, and a grant on any other Command,
`COMMAND_ERASURE_UNBOUND`. The Commands the erasure runs as children need no grant of their own.

## The replacement pattern {#replacement-pattern}

A deployment sometimes needs a core field to hold a different **type** of value — a choice from its
own list where core has free text, a structured value where core has one string. The core type is a
contract that migrations, ports, search, exports and other modules rely on, so no module may change
it. The pattern keeps the core field and adds the deployment's own beside it, using only the
mechanisms above.

1. **A new field, in your own storage.** A slot field of the type you need, stored in your side
   table or extension columns. (If an operator should maintain the options, a runtime custom field
   is the better answer.)
2. **Its write path:** `fieldSlotHook` on the field set's writers.
3. **The core field's place:**
   - an *optional* core field: override it `hidden: true` and anchor the slot `after` it — the slot
     renders where the core field was;
   - a *required* core field: `hidden` is refused. Override it `readOnly: true`, add a `derive`
     behaviour that fills it from the new field, and anchor the slot `before` it.
4. **The projection** onto the core field, so core features that read it keep working. Declare it
   on the step 2 hook as `projects: { fieldSet, mismatchCode, entries: [{ key, from, project, current }] }`:
   `key` is the core key, `from` your slot key, `project` maps your value to the core value (or
   `undefined` for no projection), and `current` reads your stored value. The platform then writes
   the core field in the host's own Command. `mismatchCode` is a code of your module's own, declared
   in its `errorCodes` and translated.
5. **Reads** of the new value go through the host's read port with `include: ['extensions.<moduleId>']`
   or the admin `?extensions=` wire.

In the worked example the deployment's *dispatch policy* replaces `fulfilmentStrategy` on the
Organization page. Its slot is anchored after the hidden core field:

<!-- verbatim-from: backend/src/apps/example/modules/form_extension_fixture/admin/index.tsx -->

```tsx
    {
      fieldSet: 'organization',
      forms: ['organization.edit'],
      key: 'dispatchPolicy',
      type: 'enum',
      anchor: { field: 'fulfilmentStrategy', position: 'after' },
      weight: 0,
      labelKey: 'forms.dispatchPolicy.label',
      helpKey: 'forms.dispatchPolicy.help',
      component: () => import('./fields/DispatchPolicyField.js'),
    },
```

and its hook declares the projection of the policy onto the hidden core field:

<!-- verbatim-from: backend/src/apps/example/modules/form_extension_fixture/backend.ts -->

```ts
      projects: {
        fieldSet: ORGANIZATION_FIELD_SET,
        mismatchCode: FORM_EXTENSION_FIXTURE_ERROR_CODES.PROJECTION_MISMATCH,
        entries: [
          {
            key: 'fulfilmentStrategy',
            from: 'dispatchPolicy',
            project: (policy) => (policy === null ? undefined : DISPATCH_POLICY_PROJECTION[policy]),
            current: storedDispatchPolicy,
          },
        ],
        // The writers of `fulfilmentStrategy` outside `on` (owner ruling
        // D-300.80): the projection does not hold them, and the seal refuses it
        // unless each is listed with its reason. The divergence report shows them.
        unprojected: [
          {
            action: 'organization.merge.start',
            reason:
              'A merge fixes the survivor’s fulfilment strategy from the operator’s field choices, while this ' +
              'fixture’s merge participant keeps the survivor’s profile, or takes the loser’s when the survivor ' +
              'has none, so after a merge the two may disagree until the next edit of either.',
          },
          {
            action: 'organization.merge.finalize',
            reason:
              'The merge’s finalisation writes the strategy fixed at its start, in the runner’s system scope, ' +
              'with no slice: the same gap as the merge start, held by the next edit of either.',
          },
        ],
      },
```

**What the platform does with it.** The admin form never submits a hidden field, so it sends the
slot value alone. The Command Bus therefore runs a projection step in the host's Command, after the
`extensions` check and before `capture` and `run`:

- **It derives.** A write that carries the slot value gets the core field set to `project(value)`,
  as if the caller had sent it. The owner's own write writes it, so core features never read a
  stale value while your module is on.
- **It holds the derived value to the core field's rules**, against the actor, like any written
  value: `validation`, conditional required-ness and `writePermission`. A refusal is reported at the
  slot's path, `extensions.<moduleId>.<key>`, with `projectedOnto` naming the core key, because the
  operator sees the slot and not the hidden field.
- **It refuses a disagreeing core value** with your `mismatchCode`, at the core key's path. That is a
  write that sends the core field with a value other than the projection of the slot value it also
  sends, or that sends the core field alone and disagrees with your stored value, read through
  `current`. A matching value is accepted. A stored value that projects to `undefined` admits any
  core value.
- **One audit entry.** The host's entry names the core key in `changedFields` when its value changed,
  and your slot key under `extensions.<moduleId>.changedFields`, as before.
- **Only the writers in your hook's `on`.** On a writer of `on` that does not write the core key, a
  slot value with a projection is refused with `422 FIELD_SLOT_INPUT_INVALID` at the slot's path, so
  it is never stored without its projection. In the example, a dispatch policy sent on
  `organization.create` is refused, because the create does not write `fulfilmentStrategy`.
- **Off.** While your module is switched off, nothing is derived or checked: its `extensions` are
  refused as unclaimed, and the core field is written as in bare core. Switching it back on rewrites
  nothing. The next write of the core field alone is held to your stored value again.

The writer you project onto must register `derivedInput: true` and implement `fieldInput` on its
Command. `organization.admin_patch` does; ask the owner of any other writer. Composition refuses a
projection onto a key the field set does not declare, from a key your schema does not declare,
onto a writer that has not opted in or is scoped, with an undeclared `mismatchCode`, and two
projections onto one core key, whichever modules are switched on. A hand-written `beforeCommit`
projection check is no longer needed.

**The writers outside your `on`.** Any other writer of the core key, hookable or rule-check-only,
must be listed in `unprojected`, each with a reason that says why it may leave the core field apart
from your slot value. Composition refuses a projection that leaves one out
(`projection-unlisted-writer`), and an entry that is not such a writer, is in your `on`, or is
listed twice (`projection-unprojected-unknown`). A reason may not be empty. Nothing is refused at
run time: those writers write the core field as in bare core. The divergence report shows each one
with its reason under your hook's entries, so the gap is declared rather than silent. In the
example, both halves of an Organization merge write `fulfilmentStrategy` and are listed.

**Permissions.** A slot write whose projection changes the core value needs your slot key's code
from `writePermissions` **and** the core field's effective `writePermission`. Guard the slot with the
core field's code, or with a code held by the same roles, so the slot's read-only state and the
server agree.

**What you give up.** Core features see only the projection. An import or integration that writes
the core field through a writer in your `on` is held to your stored value, and one that sends your
slot value gets the core field derived. A writer of the core field **outside** your `on`, such as an
Organization merge, is not held by the projection: you list it in `unprojected` with your reason, and
after it runs the core field may disagree with your slot value until the next write of either. The
new field is yours to migrate, export and search.

**Switched off**, the core field is back, the slot and the projection are gone, and your stored
values stay. **When more than one deployment needs the wider type**, or the projection loses
information core needs, the answer is a change to core under the contract-surface rules, not this
pattern.

## Who may do what {#trust}

What a module may contribute to another module's form depends on its **origin** — where the
platform found it — never on anything it declares about itself:

| Capability | a core module | your deployment's overlay module | an installed package |
| --- | --- | --- | --- |
| slot fields on another module's field set | yes, by the field set's invitation | yes | yes |
| overrides on another module's field set | **no** (`foreign-override`) | yes, within `accepts` | only under a grant (`PackageFormOverrideNotGrantedError` otherwise) |
| input controls and field formats | yes | yes | yes |
| behaviours on another module's field | no | yes, within `accepts` | under the same grant as overrides |

Every contributor must depend on the field set's owner (`slot-owner-not-a-dependency`,
`override-owner-not-a-dependency`). A core module changes another core module's form by editing the
owner, because core is one product.

A deployment grants an installed package the right to override one field set in its committed
`divergence.ts`:

```ts
formOverrideGrants: {
  organization: [{ moduleId: 'acme_erp', packageName: '@acme/endora-erp', reason: 'Our ERP connector labels the tax ID as its import does.' }],
},
```

A grant is a permission at that field set only, matched on the module id **and** the installed
package name. The same grant admits the package's behaviours on that field set. It never changes
the package's origin. The boot refuses a grant that names a field set or module that is not there,
a module that is not a package, or a different package name (`InvalidFormOverrideGrantError`).
`check:admin-forms` and `endora generate` refuse a grant that no override and no behaviour of the
package uses (`unused-grant`). The boot cannot see behaviours, so it no longer refuses an unused grant.

## Permissions {#permissions}

**Hiding a field, making it read-only and showing it on a condition are presentation, never access
control.** No API endpoint reads `hidden`, `readOnly` or `visibleWhen` to accept, refuse, filter or
answer anything: a hidden or read-only field is still written by every API, import and port
exactly as core accepts it, by a deployment's override and by an operator's alike. To stop someone
from changing a value, use a **write permission**.

- **On a core field**, the owner may declare `writePermission`, and a deployment override may add
  one where the field accepts `writePermission`. Neither may remove one. The server checks it for
  each field a write changes — an unchanged value in the same request is not a refusal — and
  refuses with `403 FIELD_WRITE_FORBIDDEN`, naming the field. The form renders the field read-only
  for an admin who lacks the code.
- **On a slot field**, `fieldSlotHook`'s `writePermissions` map is the one write permission. The
  server enforces it on `extensions.<moduleId>.<key>`, and serves it to the admin as the effective
  forms' `slotPermissions`, from which the form renders the field read-only for an admin who lacks
  the code. Declare it there only. The slot contribution's `writePermission` is deprecated since
  0.114.0 and ignored: a code that only the form knew would grey out a field every API still
  accepts. `check:admin-forms` and `endora generate` warn `deprecated-slot-permission` on a
  contribution that still sets it.
- **`requiredPermission`** on a slot field decides only whether it is rendered.
- **API keys and the system.** A bound API key that changes a field with a write permission is
  refused, because its scopes do not reach the Command yet. The system — a worker, an import, an
  integration callback — is not subject to write permissions; tightened validation still binds it.
- **Reading a slot module's values.** A core field has no read permission of its own; what an admin
  may read of the record is decided by the host's own routes. A slot module's values can be
  guarded: a module whose `adminReads` loader or columns name a `readPermission` is served under
  `extensions.<moduleId>` only to an admin who holds it, and the key is absent for anyone else
  ([Guarding the reads with a permission](./schema-extensions.md#guarding-admin-reads-with-a-permission)).
  On an edit form the slot renders only when the read served the module's key, so the form leaves
  it out for that admin instead of rendering an empty value a save could overwrite. Nothing goes on
  the slot contribution: its `readPermission` is deprecated since 0.114.0 and ignored.
- **Pair the read permission with a write permission.** `readPermission` gates reading only: an
  admin who lacks it can still write the slot through the API. When nobody without the read code
  should change the value, name the same code (or a stronger one) in `fieldSlotHook`'s
  `writePermissions`.

The permission codes this mechanism uses:

| Code | Grants |
| --- | --- |
| any signed-in admin, no code | `GET /api/v1/admin/effective-forms` |
| `custom_fields:read` | reading the **Form layout** screen and its routes |
| `custom_fields:forms` (*Manage form layout*) | changing, resetting and undoing a form's layout |
| `platform.modules.read` | reading the **Form extensions** screen and `GET /api/v1/admin/form-extensions` |
| a field's `writePermission`, or a slot's code in `fieldSlotHook`'s `writePermissions` | changing that field, on every write path |

Grant them to a role on **Roles** (`/admin-roles`).

## The operator layer: Form layout {#operator-layer}

**Form layout** (`/custom-fields/forms`, under *Platform* in the sidebar, or *Form layout* in the
command palette) lets an administrator holding `custom_fields:forms` adjust a declared form at run
time, with no deploy: relabel a field and change its help or placeholder, move it, hide it, or make
it read-only. It covers presentation kinds only, within each field's `accepts`; anything that
changes what the API accepts stays deployment code. How an operator uses it is on the
[Custom fields](../modules/custom_fields.md#form-layout) page.

- **Text is per language.** A label, help or placeholder carries text for any
  translation language, each at most 200 characters (help: 280). `en` is required — a save without it
  is refused with `language-missing` — and the others are optional; all empty keeps the deployment's
  text. The API accepts any two- or three-letter language code, enabled or not, so a text in a
  language switched off since is kept. A reader sees their own language, else English.
- **Layers, per field and kind:** core, then deployment code (and granted packages), then the
  operator. The operator's label, help, placeholder and position win; `hidden` and `readOnly` only
  add — an operator cannot unhide or make writable what code hid or made read-only. *Reset* removes
  the operator layer only.
- **Locks.** No *Hidden* control on a field core requires; neither *Hidden* nor *Read-only* on a field
  that must be filled in on a create form. A row that becomes unfillable later — a module that
  makes the field required is switched on — is not applied, and is listed as *No longer accepted*.
- **Slot fields** take label, help, position and hidden from the operator, a text by the
  same rule.
- **Family members** (`attributeValues.color`) take what their family accepts, and a position only
  before or after another member of the same family ([Family members](#family-members)). A slot
  field may be placed next to a member. When the owner of the field set reads which members exist,
  the screen lists a row on a member that no longer exists as *Orphaned*, and a row placed next to
  one with a notice that its position is not applied.
- **Every Save, reset and undo is one audited Command** — `custom_fields.form_layout.set`, `.reset`
  and `.undo` — recording each changed row's values before and after. `set` and `reset` record
  their revert state in an operation row of `custom_fields`' own,
  `custom_field_form_layout_operations`, the way a bulk product edit keeps its in
  `catalog_bulk_operations`. Undo compares each row by id, version and content, leaves a row changed
  since alone and reports it as a conflict, and may be retried for what was left.
- **Freshness.** After each committed change the platform announces `b2b:form-layout:changed` and
  every process drops its effective-forms memo; if a process misses the message, the operator
  layer's 60-second cache bounds how stale it is.
- **Rows that no longer apply** are kept and listed with their reason: the owner of the form's field
  set is switched off (kept until it is back), the field was removed (*Orphaned*), or the field no
  longer accepts the kind (*No longer accepted*). A key the owner renamed is rewritten to the new key
  once at boot by the system Command `custom_fields.form_layout.rekey`, during the release that keeps
  the old key as an alias.

The rows live in `custom_field_form_layout_overrides`, one per form and field, platform-wide: a
form's layout is the same for every organization. The routes:

| Verb + path | Permission | Purpose |
| --- | --- | --- |
| `GET /api/v1/admin/custom-fields/forms` | `custom_fields:read` | the declared forms |
| `GET /api/v1/admin/custom-fields/forms/:formId` | `custom_fields:read` | one form's layers, locks and operator rows |
| `PUT /api/v1/admin/custom-fields/forms/:formId` | `custom_fields:forms` | set the layout of some fields (`422 FORM_LAYOUT_OVERRIDE_INVALID`, `409 FORM_LAYOUT_VERSION_CONFLICT`) |
| `POST /api/v1/admin/custom-fields/forms/:formId/reset` | `custom_fields:forms` | remove the operator layout of some fields, or of the form |
| `POST /api/v1/admin/custom-fields/forms/operations/:operationId/undo` | `custom_fields:forms` | undo a set or a reset (`409 FORM_LAYOUT_OPERATION_ALREADY_REVERTED`) |

## What is declared: the Form extensions screen {#form-extensions-screen}

**Form extensions** (`/platform/form-extensions`, *Platform → Form extensions* in the sidebar, or
*Form extensions* in the command palette) is a read-only report for an administrator holding
`platform.modules.read`. It lists every declared form with its fields, the overrides each module
and the deployment declare, the overrides of each family member under its family, and the slot
fields. Switched-off modules stay listed and are marked as
switched off, so you can see what a module would change before you switch it on. It changes
nothing: the operator's layout stays on [Form layout](#operator-layer), and an override of a field
that no form shows is not listed — [your divergence report](#divergence) lists every override the
deployment declares. A slot field whose module guards its values with a `readPermission` is listed
here as metadata only — its key, label, type and anchor, never a value — to every holder of
`platform.modules.read`, while the form itself leaves it out for an admin without that permission
([Permissions](#permissions)).

The screen reads `GET /api/v1/admin/form-extensions` (`platform.modules.read`, answer shape
`FormExtensionsResponseSchema` in `packages/contracts/src/admin-forms.ts`), which the
[`_lifecycle`](../module-reference/lifecycle.md) module registers. It is a report that no form renders from — the
effective forms stay the one rendering source — and it never reads the operator layer
(`specs/193-admin-form-extensions/` D-300.68).

## Your divergence report {#divergence}

Each override your deployment declares is a `form-override` entry of your divergence report, at
rung 2 of [the customisation ladder](./customisation-ladder.md#declared-form-extensions), and each
grant a `form-override-grant` entry; both need their sentence in `divergence.ts`. Slot fields are
your module's own surface and are not recorded; the hooks behind them are `command-hook` entries,
and a projection's `unprojected` writers are shown on them, each with its reason.
`check:admin-forms` (in this repository) and `pnpm run generate` (in an instance) check the admin
half: an anchor on a key or section that does not exist, a slot on a form its field set does not
have, a module that does not depend on the field set's owner, a control without its component, and
a form a host renders without declaring it, or declares without rendering it.

## For the owner of a core form {#adopting-a-form}

Adopting a declared form — declaring the field set, registering every writer, accepting
`extensions` on every admin route that runs one, and swapping the render path — has a checklist of
its own: *Form extensions* in `specs/conventions/module-admin-surfaces.md` in the repository. The
test kit's `@endora-commerce/test-kit/forms` holds the helpers it names: `expectFieldSetMatchesSchemas`
(the field set agrees with the host's create and update schemas), `expectFieldSetWriters` (each
writer's projection covers what it writes) and `sealedFormRegistry`.

## What is on the contract surface {#contract-surface}

Field-set ids and admin form ids are **frozen**. Field keys and section keys, each field's value
type and core bounds, its `accepts`, and the platform input controls are **stable**: a key the owner
renames stays accepted as a deprecated alias for one release, and anchors and overrides that name
it are warned during that release. `accepts` may widen at any time. The field formats and the
field-rule codes are **additive-only**. `fieldSlotHook`'s `projects`, the Command's `fieldInput`
and the writer's `derivedInput` are **stable**: a slot module, an owner and the platform agree on
them. [The contract surface](./contract-surface.md) says what each tier means for your module.
