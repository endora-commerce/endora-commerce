---
'@endora-commerce/mod-catalog': patch
'@endora-commerce/mod-blog': patch
---

The reference storefront finds a product, a blog entry and a blog tag whose key holds characters outside ASCII, such as one an integration wrote. Before, it encoded the key twice and answered "not found".
