---
"@endora-commerce/mod-crm": patch
---

The reason a built-in quote trigger records on its Opportunity, when the quote carries no text of its own, is read from this module's bundle (`quoteLed.trigger.<code>.reason`) in the platform default language whenever that language is enabled, so a German default records a German sentence and an override from the Translations screen applies. Before, it was Polish for a Polish default and English for every other language. A language that is not enabled reads English.
