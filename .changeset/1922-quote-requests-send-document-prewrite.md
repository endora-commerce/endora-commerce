---
'@endora-commerce/mod-quote-requests': patch
'@endora-commerce/contracts': patch
---

`quoteRequestCommandPort.sendDocument` with an `input.templateId` that differs from the remembered
template now refuses an unclaimed `extensions` key with `422 COMMAND_EXTENSION_UNCLAIMED` before
the template is written (issue #1922). Before, it remembered and audited the new template first and
then refused the send. The `quote_request.set_document_template` Command it runs first now receives
the call's `source` and `extensions`, so both audit entries record `source`. The admin routes are
unchanged: they give neither, so their entries stay as they were. The `sendDocument` JSDoc in
`@endora-commerce/contracts` documents this, including that a template-changing call needs each
key claimed on both actions should either become hookable.
