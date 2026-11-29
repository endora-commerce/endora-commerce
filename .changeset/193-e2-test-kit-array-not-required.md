---
'@endora-commerce/test-kit': patch
---

`@endora-commerce/test-kit/forms`: `expectFieldSetMatchesSchemas` reads an array key with no minimum length as not required on create (`specs/193-admin-form-extensions/` D-300.40). The create may have to name the key, but `[]` satisfies it, so a declaration saying `required: false` agrees with the schema. An array with a minimum of one stays required.
