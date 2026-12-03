---
'@endora-commerce/platform': minor
---

**`GET /api/v1/admin/effective-forms` serves `requiredWhenConditions`** (issue #2129, D-300.94): on each field in `forms[].fields` and `fieldSets[].fields`, every present module's `requiredWhen`, one per contribution, in module order, as declared. The deprecated combined `requiredWhen` is served as before — one contribution as declared, several as `{ any: [...] }` — and is now left out when that combination would break the condition caps. Composition no longer refuses, with `override-conflict`, two modules' `requiredWhen` on one field that are each within the caps but not together; a deployment that failed to start for that reason now starts. The field-rule check is unchanged: it already held each contribution on its own changed fields.
