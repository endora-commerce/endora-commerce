---
---

Storefront only: a refused one-click buy stays on the product page with the
error next to the button (`useActionState`), instead of redirecting to
`/cart?error=`. Success still goes to the payment gateway or the order page;
guests still go to `/login`. `storefront` is ignored by changesets, so there is
nothing to version.
