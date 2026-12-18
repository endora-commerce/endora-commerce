---
"@endora-commerce/page-builder-admin": patch
"@endora-commerce/mod-transactional-emails": patch
"@endora-commerce/mod-cms": patch
---

The e-mail builder and the CMS page builder name what they draw in the content language being edited, not in Polish first. The order is the language's own entry, an entry of the same primary language, English, then any stored entry.

- `page-builder-admin`: an embedded block's canvas preview draws the edited language's tree. The category picker lists categories under their names in that language, and the e-mail category grid fills its cards with them. Outside a builder that names a language, the admin language is used.
- `transactional_emails`: the e-mail preview expands embedded blocks from the edited language's tree.
- `cms`: embedded blocks and templates preview the edited language's tree, and the canvas previews of categories and blog posts use their names in that language.
