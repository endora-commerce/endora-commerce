---
"@endora-commerce/mod-inventory": patch
---

The low-stock alert has one language: the system-default sales channel's default language. It is
passed to the template e-mail as its `language`, and the plain-text fallback sent when the template
is not available is written from this module's bundle (`lowStockAlert.email.subject`,
`lowStockAlert.email.text`) in that language through `messageLanguageOf`. It is English when the
language is not enabled. English and Polish wording ships in the bundle. The module now declares
`_i18n` in `dependencies`, and `InventoryModuleOptions` gains an optional `translate`.
