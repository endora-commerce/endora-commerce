---
"@endora-commerce/mod-product-reviews": minor
---

`product_reviews` (still **off** by default):

- A customer who empties the public name of a review gets a review without one; before, the empty name was refused with a validation error.
- The storefront gets **My reviews** in the customer account (`/account/reviews`), present only while the module is: the customer's reviews with their status, the reason of a rejected one and the shop's reply, with edit and delete. A session opened on the customer's behalf only reads them.
