---
"@endora-commerce/mod-product-reviews": minor
---

`product_reviews` (still **off** by default): while the module is on, the storefront's product page shows the product's reviews — the average, the distribution, how the shop checks reviews, a page of reviews with their verification markers — with a form for a new review and a report form. The page's `Product` structured data carries the rating it shows, and the catalogue and search lists show each product's average. The page never waits for its reviews: they are streamed after it, and a slow or failed read costs only their own section. Category pages do not show averages yet.
