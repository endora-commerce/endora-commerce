---
'@endora-commerce/mod-organizations': minor
---

**`organization.admin_patch` admits a slot projection** (`specs/193-admin-form-extensions/` issue #2080, D-300.73). Additive only.

- The writer of `ORGANIZATION_FIELD_SET` on `organization.admin_patch` registers `derivedInput: true`. No other writer does.
- `makeAdminPatchOrganizationCommand` implements `fieldInput`. `sent()` answers the field-set keys the patch sets. `derive(values)` merges a projected value into the patch before `run`, parsing each with the schema `adminPatchOrganizationRequestSchema` holds that key to, and throws on a value it refuses. A derived value is written and audited exactly as a sent one: `changedFields` names it when it changed.
- A deployment module may therefore declare `projects` on a `fieldSlotHook` over `organization.admin_patch`, for example to replace `fulfilmentStrategy` with its own field.
