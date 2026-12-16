---
"storefront": patch
---

A refused one-click buy stays on the product page and shows the error next to
the button (`useActionState`), instead of redirecting to `/cart?error=`. Success
still goes to the payment gateway or the order page; guests still go to `/login`.
