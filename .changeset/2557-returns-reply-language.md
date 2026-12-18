---
"@endora-commerce/mod-returns": patch
---

Returns replies follow every language enabled on the Languages screen, not only English and Polish. The buyer's and the guest's form, case list, case detail and tracking page, and the clause copy a filed case stores, are answered in the request's language. A clause's label and text are read together in that language, then in a language stored for the same primary language, then in English, then in the first language that has both, and the case records the language they were read in (before, it recorded the request's language even when the clause was shown in English). A status label is read in that language, then in its same-primary-language name, then by its default name, then by its English name, then as its code. The admin CSV export is worded in the administrator's language, and the shop's new-case e-mail names a guest ("{name} (guest)") in the sales channel's language.
