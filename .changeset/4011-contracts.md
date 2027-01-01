---
"@endora-commerce/contracts": minor
---

`DocumentTypeRegistration` may give `missingBuiltInTextsIn(language, { salesChannelId })`, the number of texts of its built-in layout a language lacks. A document type's answer in the admin API has `incompleteLanguages`: each switched-on language that lacks some, with that number, or an empty list (#4011).
