---
"@endora-commerce/admin-kit": patch
"@endora-commerce/mod-i18n": patch
---

`CommentThread` (issue #2019): a custom field's refusal goes when the field changes. While a note's custom fields load, the thread says so and the note cannot be sent; when they cannot be loaded it offers to read them again, and the text already written stays. `CommentComposer` takes an optional `notReady` for this.
