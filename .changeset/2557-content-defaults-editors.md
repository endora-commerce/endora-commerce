---
"@endora-commerce/page-builder-admin": patch
"@endora-commerce/mod-cms": patch
"@endora-commerce/mod-i18n": patch
---

The CMS page builder and the e-mail builder seed content in the language being edited, any language enabled on the Languages screen, not only English or Polish. A section preset's placeholder copy, the read-more summary and the latest posts' read-more label are read from the `core` bundle of that language, so a German page gets the German text an operator wrote on the Translations screen. Until that bundle has been read, and when it cannot be, the built-in English or Polish text is used, as before.

- `_i18n`: the `core` bundle gains the `pageBuilder.contentDefaults.*` keys in English and Polish.
- `cms`: the page builder and its section presets read them.
- `page-builder-admin`: the e-mail builder reads them.
