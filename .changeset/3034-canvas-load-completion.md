---
'@endora-commerce/page-builder-admin': minor
'@endora-commerce/mod-transactional-emails': patch
'@endora-commerce/mod-newsletter': patch
'@endora-commerce/mod-document-templates': patch
---

Opening an e-mail template, an e-mail block, a newsletter campaign or automation, or a document template and changing nothing no longer shows unsaved changes. The canvas fills in some blocks while it loads, such as the logo's address, a table's rows or an image's library address, and that is no longer taken for an edit. An edited field and a removed block are still noticed. `EmailEditorPane` from `@endora-commerce/page-builder-admin/email` takes an optional `onLoadNormalized`, which receives the document the canvas completes while it loads; without it that document reaches `onChange` as before. `useLoadCompletionFilter` and `ignoreLoadCompletion` from `@endora-commerce/page-builder-admin` do the same for a screen that mounts the canvas itself: it hands Puck the config through the filter's `wrapConfig`, which tells a block completed on load from one changed by an edit.
