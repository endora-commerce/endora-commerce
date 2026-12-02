---
'@endora-commerce/test-kit': minor
---

**`expectFieldSetWriters` holds a `derivedInput` writer** (`specs/193-admin-form-extensions/` issue #2080, D-300.79). The helper stays synchronous and never calls `run`.

- `FieldSetWriterCase` gains an optional `derived: { sent, refuses }`. It is required for a writer registered `derivedInput: true`, and a case without it fails.
- For such a writer the helper fails when the Command has no `fieldInput`, when `fieldInput.sent()` differs from `derived.sent` (a key omitted, a key outside the field set, or another value), or when `fieldInput.derive(derived.refuses)` does not throw. `derive` is called last, because it changes the Command.
- Writers without the flag are checked as before. That a derived value reaches the projection's `after` and `changed` needs `run`, so the owner's Command test proves it.
