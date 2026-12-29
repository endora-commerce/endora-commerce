---
'@endora-commerce/mod-crm': patch
---

Issue #2583: the Opportunity status editor offers every language enabled on the Languages screen, not only English and Polish.

- Beside the required name, a status has one optional name field per enabled language, plus a field for any other language the status already holds. A German name typed there is what a reader of the admin in German sees on the board, the list and the opportunity.
- A save keeps every name the status holds, also one stored in a language that is no longer enabled. Clearing a field removes that language's name.
- While the enabled languages load, or when they cannot be read, the editor says so and offers English, the admin's own language and the languages the status holds.
- Bundle keys: `workflow.field.name.en` and `workflow.field.name.pl` are replaced by `workflow.field.nameIn` (with `{language}`) and `workflow.field.nameHint`.
