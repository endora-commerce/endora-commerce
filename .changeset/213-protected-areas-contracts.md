---
'@endora-commerce/contracts': minor
---

`url-redirect-matcher` names the storefront areas no URL redirect may take over, `PROTECTED_STOREFRONT_SEGMENTS`: the cart, the checkout, the sign-in, the account and the others a buyer cannot do without. `normalizeSource` refuses a source in one of them with `URL_REDIRECT_SOURCE_PROTECTED`, and `matchRedirect` and `answeringRuleIds` answer nothing there, under a language prefix too, whatever rule covers the address. `isProtectedStorefrontArea` tells whether a path is in one.
