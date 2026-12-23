---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-seo': minor
---

The SEO screen opens read-only with `catalog:read`, and the status list names the page a typed canonical path leads to.

- `GET /api/v1/admin/seo/meta/:entityType/:entityId` accepts `catalog:read` or `catalog:write`. For a `cms_page` it also takes `cms.read` or `catalog:write`, because the answer carries the page's own texts, a draft's included. `PUT` and `DELETE` keep `catalog:write`.
- The screen's route, sidebar entry and palette action follow `catalog:read`. Without `catalog:write` every field is disabled, neither Save nor *Use inherited* is offered, one sentence says why, and the sitemap card, whose requests take `catalog:write`, is not shown.
- In both directive editors the status list says *Resolves to <type> “<name>”* for a typed path held by a page. Each page is asked for once however many channels and languages lead to it. While the name loads, or where it cannot be read, the sentence with the type stays.
- `SeoDirectiveStatus.channelCode` (optional): the sales channel's code. The status list shows it to an administrator without `sales_channels:read`, who saw the channel's id before.
