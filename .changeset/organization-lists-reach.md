---
"@endora-commerce/mod-organizations": patch
"@endora-commerce/mod-promotions": patch
"@endora-commerce/mod-pwa": patch
"@endora-commerce/contracts": patch
---

The organization tree (`GET /api/v1/admin/organizations/:id/subtree`) and the organization pickers of the promotion and push-message rule builders hold the organizations the administrator reaches, as the documentation says. In the tree, a branch in reach below one that is not is listed under its nearest listed ancestor: its `parentId` names that ancestor and its `depth` is one more.
