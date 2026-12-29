---
"@endora-commerce/page-builder-admin": minor
---

The preview and the canvas of a newsletter e-mail give the reason in the default footer that the sent e-mail gives, and the preview shows the line that sending adds to an e-mail without an unsubscribe link (#3736). A block drawn on the canvas has its default footer in the language of the e-mail. `EmailEditorPane` takes `fragment` for a document that other e-mails embed; its preview gets no added line.
