---
"@endora-commerce/email-components": patch
"@endora-commerce/mod-transactional-emails": patch
"@endora-commerce/mod-newsletter": patch
---

Stored rich-text html and footer text are cleaned on save. The new `cleanEmailBuilderContent` export (`@endora-commerce/email-components/tree/clean-stored-html`) returns e-mail builder content with every `EmailRichText` `html` and `EmailFooterLegal` `text` passed through `sanitizeEmailHtml`, keeping the footer's line breaks as typed. `mod-transactional-emails` applies it when an e-mail body, a template or a block is saved, and `mod-newsletter` when a campaign, an automation's steps or a block is created or updated, so the builder canvas and the sent e-mail read the same stored markup.
