---
"@endora-commerce/mod-transactional-emails": minor
---

The transactional e-mail editor no longer shows another language's text under a language that has none (#3779). Until now, choosing a language with no saved text, such as German, showed the English subject and text under the German name, and pressing *Save* stored that English text as the German e-mail.

- A language with no saved text now opens with an empty subject and an empty canvas, and a note says that saving adds the language.
- *Copy from {language}* puts another language's subject and text on the canvas when you press it. The button copies from the language the e-mail falls back to when it is sent; the menu beside it offers the other languages that have text. Nothing is saved until you press *Save*.
- Switching the language or copying while you have unsaved changes asks first.
- Sending and the preview are unchanged: a customer whose language has no text still gets the English text, as before.
- The e-mail detail (`GET /api/v1/admin/transactional-emails/:code`) now carries `effective.language`, the language of the text it returns, and `contentLanguages`, the languages with text. Saving and resetting content also answer with `language`.

**Check your e-mails after upgrading.** An e-mail that was saved with the copied English text under another language looks like any other saved text, and it cannot be found automatically. Open each e-mail in every language other than your default one, and rewrite or reset any that still carry the default language's text.
