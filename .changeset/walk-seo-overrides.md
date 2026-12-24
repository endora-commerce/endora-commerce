---
"@endora-commerce/mod-seo": patch
---

*Marketing → SEO* → the overrides of a category or CMS page:

- The language is chosen from the sales channels' languages. It was typed, and a code no channel has (`pl` for `pl-PL`) was saved with a success message and never shown in the store. An administrator who may not list the channels, or whose channel list cannot be read, still types it.
- Leaving the screen, or choosing another type or page, asks about unsaved changes. The draft was dropped without a word.
- An Open Graph image address the server would refuse is named at its field, here and in the product editor's *SEO* tab. The save answered an English message that named no field.

`SeoMetaScopeEditor` gains the optional `leaveRef`.
