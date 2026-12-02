---
'@endora-commerce/cli': minor
---

**`endora generate` and the admin-forms analysis judge `fieldBehaviours`** (issue #2098, `specs/193-admin-form-extensions/` R-13, `contracts/field-rules.md` §4). Four new refusals:

- `foreign-behaviour`: a core module's behaviour on another module's field set;
- `behaviour-not-granted`: an installed package's behaviour on another module's field set, with no `formOverrideGrants` entry for that set in the deployment's `divergence.ts`;
- `behaviour-not-accepted`: a behaviour whose target does not accept `behaviour`, unless it is the module's own slot field;
- `unused-grant`: a grant that no override and no behaviour of its package uses. The boot refused this until now (owner ruling of 2026-12-01).

Each deployment is judged against its own grants. Only a behaviour that passes counts towards clearing `required-not-fillable`. In `lib/admin-forms.js`, `FormsField` gains `accepts`, `FormsModule` gains `origin`, `formsModuleFromManifest` takes an optional `origin` (default `core`), `AdminFormsInput` and `AdminFormsPopulation` gain `formOverrideGrants`, and `formsModuleOriginOf` is new. `lib/deployment-grants.js` reads a deployment's grants. A caller that builds `FormsField` or `FormsModule` values by hand must add `accepts` and `origin`.
