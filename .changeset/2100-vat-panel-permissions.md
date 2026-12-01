---
'@endora-commerce/mod-organizations': patch
---

**The VAT validation panel respects `customers:manage`** (#2100). Both the validation history read and the "Validate now" trigger require `customers:manage`. Before this change, an administrator with only `customers:read` saw the panel fail with a 403 error. The panel now shows such an administrator only the last-result summary the Organization detail already carries: it reads no history and shows no buttons. The routes and their permissions are unchanged.
