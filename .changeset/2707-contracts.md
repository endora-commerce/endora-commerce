---
"@endora-commerce/contracts": minor
---

`parseStorefrontPathLanguage` reads the language a storefront path names: a channel prefix, a split alias, a `lang` parameter, or none. With it come the storefront's language-neutral segments and its rule for what is a document and what is a file. The subpath `@endora-commerce/contracts/storefront-locale-path` carries them without the Zod schemas (#2707).
