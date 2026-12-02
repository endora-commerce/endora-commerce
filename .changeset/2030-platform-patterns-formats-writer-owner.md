---
'@endora-commerce/platform': minor
---

**Field rules: several formats and patterns per field, and a writer's owner** (issue #2030, `specs/193-admin-form-extensions/` `contracts/field-rules.md` §1 – §2).

- **Two formats on one field are no longer refused.** `FormRegistry.seal` dropped the `override-contradiction` it raised for more than one format, so `platform.email` from one module and a granted package's `<moduleId>.corp_domain` both hold, by conjunction. The field-rule check already tested each format.
- **`GET /api/v1/admin/effective-forms` serves `validation.patterns` and `validation.formats`**, every present module's, each to be tested on its own. It no longer joins several patterns into one expression, which re-bound a backreference across patterns and did not compile when two patterns named one group. `validation.pattern` and `validation.format` are deprecated and still served for one release when exactly one is in force.
- **New composition refusal, `writer-owner-not-a-dependency`.** In `ctx.fieldSets(...)`, a writer's action must belong to the field set's owner or to a module the owner depends on. A hookable action belongs to the module that declares it in `hookableActions`. A rule-check-only action belongs to the module that lists it in `ruleCheckActions`, else to the namespace's module: the one that declares hookable actions in the segment before its first dot. A composition whose owner lists another module's action as a writer now fails at boot, naming the owner, the field set and the action. Every core writer passes.
