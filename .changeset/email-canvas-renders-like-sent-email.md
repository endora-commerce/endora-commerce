---
"@endora-commerce/email-components": patch
---

The e-mail builder canvas renders a rich-text block and a footer block the same way as the sent e-mail: `EmailRichText` draws its `html` through `sanitizeEmailHtml`, and `EmailFooterLegal` draws its `text` through the new `cleanFooterLegalHtml` export, which is the footer html the renderer writes once the unsubscribe URL is set. `prepareFooterLegalHtml` — that html with the unsubscribe link wrapped in `{{if unsubscribeUrl}}` — is now exported as well.
