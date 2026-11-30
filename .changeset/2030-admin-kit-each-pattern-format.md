---
'@endora-commerce/admin-kit': minor
---

**Declared forms test each pattern and each format on its own** (issue #2030, `specs/193-admin-form-extensions/` `contracts/field-rules.md` §6). `clientFieldViolations` reads the effective forms' new `validation.patterns` and `validation.formats` and holds a value to every one, as the server does, so a field with two modules' patterns or formats is judged the same on both ends. It falls back to the deprecated single `pattern` and `format` from a server that serves no list. A module format is still left to the server.
