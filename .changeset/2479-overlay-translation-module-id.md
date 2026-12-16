---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-i18n": patch
---

`TranslationInheritedFromSchema` and `TranslationChainStepSchema` gain an optional
`moduleId`: the overlay module that wrote the text, set when `layer` is `overlay`.
`TranslationRowSchema` gains optional `overlayModuleIds`, the overlay modules that
write the key when `source` is `overlay` — one id, or several when languages differ.
`source` stays `module` | `overlay`. The translations screen names that module on the
source badge and the inheritance badge (`translations.source.overlay`,
`translations.inherited.overlay`). A response without the id still shows the previous
wording.
