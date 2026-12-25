---
"@endora-commerce/mod-seo": patch
---

*Marketing → SEO* → the overrides of a category or CMS page:

- The language is chosen from the sales channels' languages. It was typed, and a code no channel has (`pl` for `pl-PL`) was saved with a success message and never shown in the store. A language no channel uses is still offered where the page holds an override in it, marked as unused, so the override can be removed. An administrator who may not list the channels, or whose channel list cannot be read, still types it.
- Leaving the screen, choosing another type or page, or opening an address that names another page asks about unsaved changes. The draft was dropped without a word.
- A page opened by a link is named in the page picker, which stayed empty.
- An Open Graph image address the server would refuse is named at its field, here on saving and in the product editor's *SEO* tab on leaving the field. The save answered an English message that named no field. An address stored earlier does not hold back another change.
- The text fields, here and in the product editor's *SEO* tab, take no more characters than an override can hold (160 for titles, 400 for descriptions). A longer text refused the whole save without naming the field.

`GET /api/v1/admin/seo/meta/:entityType/:entityId` answers `overrideLanguages` as well: the languages the page holds an override in. `SeoMetaScopeEditor` gains the optional `leaveRef`.
