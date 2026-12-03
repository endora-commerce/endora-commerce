---
"@endora-commerce/mod-import-export": patch
---

The products import reports a field rule's refusal of a row with its `code` and `details`
(`specs/193-admin-form-extensions/` D-300.93, D-300.95, issue #2156). The import report's row errors
carry both, on the *Check file* dry run as on the import. The admin screen lists each refused column
with the rule's sentence, and labels a row error by its `code` rather than by parsing its `reason`.
Beside the check's result it notes, in English and Polish, that the check applies field rules and
that other modules' checks run only on import.
