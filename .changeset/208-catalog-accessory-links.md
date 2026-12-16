---
"@endora-commerce/mod-catalog": minor
---

Products can be linked as **accessories**, an admin-only link kind beside related, up-sell and cross-sell. A migration widens the `product_links` kind check; its `down()` deletes accessory links before restoring the old check.

- The admin link routes (`GET`, `POST`, `DELETE` and `PUT …/links/:kind/order` under `/api/v1/admin/catalog/products/:id/links`) read and write `accessory` with the same permissions and audit entries as the other kinds. The same target may be both a cross-sell and an accessory of one product. Product duplication copies accessory links.
- Accessories never leave the admin: the public `GET /api/v1/catalog/products/:idOrSlug/links` (where `?kind=accessory` answers 400), the product detail `links`, the API-key external detail, the cart up-sell strip, `catalogProductReadPort.listLinksBySourceIds` and the `productLinkService` port all read through one positive allow-list of the three public kinds.
- `catalogProductReadPort.listAccessoryLinksBySourceIds` answers them for admin features such as quote accessory suggestions.
