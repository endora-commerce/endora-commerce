---
"@endora-commerce/email-components": minor
---

`newsletterLayoutTexts` takes the texts the caller resolved from the bundle, and `NEWSLETTER_LAYOUT_TEXT_KEYS` names their keys. A wording of the default footer set on the Translations screen is words only: a directive other than `{{var …}}`, or markup, in it is printed and no longer removes what stands after it, the unsubscribe link included (#2520).
