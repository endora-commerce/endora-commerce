---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-catalog': patch
'@endora-commerce/mod-blog': patch
'@endora-commerce/mod-url-redirects': minor
---

The former addresses products and blog keep are shown as they work. While SEO is off they do not redirect, and the redirect list and the export now show them as off, with the health `kept_by_owner_inactive`; before, they were shown as working. The redirect tester's simulation follows them as the storefront does, and says when one does not redirect.

A redirect whose target is such an address is still refused, and the message now says what the address is and to choose the product or blog post as the target. The check before saving names a chain once.

In the redirect tester, a live row passes only when its final page answers with a status below 400: a redirect to the expected address that is not found was counted as passed. Both modes name the same result the same way: the live results gained `gone` and `not_an_address`, which were reported as `redirected` or `not_redirected`, and as `error`.

For module authors: `UrlAddressSource` gained two optional methods, `redirectsFormerKeys` and `formerKeyTargets`. A source without them behaves as before. A simulated row's `formerKey` also says whether the owner redirects it (`redirects`), and a hop of its `chain` can carry the id of a read-only former-address row.
