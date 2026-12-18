---
"@endora-commerce/mod-audit-logs": patch
"@endora-commerce/mod-catalog": patch
"@endora-commerce/mod-document-templates": patch
"@endora-commerce/mod-invoices": patch
"@endora-commerce/mod-orders": patch
"@endora-commerce/mod-settings": patch
---

Admin responses name sales channels, products and order statuses in the language the admin reads the response in, any enabled one. A German admin used to read the English or Polish name although a German one was stored, and a record named only in another language showed its code.

The order is the language's own name, a name of the same primary language, English, any stored name, then the code or SKU.

- `audit_logs`: the recent-activity card's product names, from the catalog's live name and from the entry's own per-language name.
- `catalog`: the product editor's channel names and, at the Global scope, the media library's alternate text; a product's name on the recent-activity card.
- `document_templates`: a template's channel name in the list, the detail and every write's answer.
- `invoices`: the channel named when an issued invoice number is already used by another channel.
- `settings`: the channel names a setting's write check reads, such as the invoice numbering pattern's refusal.
- `orders`: an order's status in the admin search results.
