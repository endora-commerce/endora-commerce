---
"@endora-commerce/mod-product-reviews": minor
---

The storefront's category pages and filter landing pages show each product's average rating and number of reviews, as the catalogue and the search results do, while `product_reviews` is on and **Average on product lists** is not switched off. A page reads the averages of all its products in one request, waits for them for at most half a second and is served without them when they cannot be read. With the module off nothing is asked.
