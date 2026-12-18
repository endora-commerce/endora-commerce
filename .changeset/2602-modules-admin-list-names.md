---
"@endora-commerce/mod-blog": patch
"@endora-commerce/mod-catalog": patch
"@endora-commerce/mod-comparisons": patch
"@endora-commerce/mod-delivery-methods": patch
"@endora-commerce/mod-document-templates": patch
"@endora-commerce/mod-orders": patch
"@endora-commerce/mod-organizations": patch
"@endora-commerce/mod-payment-methods": patch
"@endora-commerce/mod-pwa": patch
"@endora-commerce/mod-quick-order": patch
"@endora-commerce/mod-sales-channels": patch
"@endora-commerce/mod-settings": patch
---

Admin lists, pickers and filters name sales channels, payment and delivery methods, blog posts, tags and categories, attribute sets, attributes, attachment types and comparison attributes in the admin language, any enabled one, through the kit's `useAdminName()`. A German admin used to see the English or Polish name although a German one was stored, and a record named only in another language showed its code.

The order is the language's own name, a name of the same primary language, the record's default where it has one, English, any stored name, then the code.

- `catalog`: the bulk-edit dialog's channels, attribute sets and attributes (an attribute's `labelDefault` comes before English), and the product's attachment types.
- `organizations`: the restrictions' payment and delivery methods, and the sales-channel checklist and panel.
- `payment_methods`, `delivery_methods`: the default list renderer. The stored `default` name comes before English, and a method with no name shows its code.
- `blog`: the post and tag lists, the tag and related-post pickers and the category tree.
- `sales_channels`: the channel list and an entity's channel membership.
- `orders`: the channel, payment-method and delivery-method filters and their chips.
- `settings`: the channel context. `document_templates`: the *New template* scope choice. `quick_order`: the ordering-defaults panel. `pwa`: the push audience picker. `comparisons`: the comparison detail's attribute rows.
