---
'@endora-commerce/mod-i18n': patch
---

Issue #2519: on the Translations screen, the module filter names the storefront's namespace with the storefront surface's own label, "Storefront" in English and "Sklep" in Polish (`translations.surface.storefront`). It used to show the raw id `storefront`. The summary still names only modules. The storefront catalogue is one namespace, not a module, so the screen labels it itself.
