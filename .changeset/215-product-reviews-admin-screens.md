---
"@endora-commerce/mod-product-reviews": minor
---

`product_reviews` gets its admin screens (the module stays **off** by default, and still has no storefront page):

- **Reviews** (`/product-reviews`) and **Reported reviews** (`/product-reviews/reported`) in the *Catalog* section of the sidebar, each with a command-palette action (`open-product-reviews`, `open-reported-product-reviews`), all on `product_reviews:read`. The queue opens on *Pending*, oldest first, with the age of the oldest waiting review, and offers no rating filter or rating sort there; the other tabs offer both, and both bulk decisions are withheld while either is active. The Reported page lists every status with an open report, most reported first.
- A side panel per review with its facts, the purchase verification (a link to the verifying order only when the API answers it; a review without a confirmed purchase shows *Not confirmed*, or *No longer confirmed* when it lost the mark, and the date of the last check, nothing else), the reports counted by reason, the internal note, and — with `product_reviews:moderate` — approve, reject, answer, redact (confirmed, rating never editable), dismiss reports and delete.
- Bulk approve and reject of the selected rows of a page, each sent with the version the list loaded; a review that failed shows why on its row, and a version conflict reloads the list. A single action that meets a version conflict says the review changed and reads it again.
- A **Reviews** tab on the product editor (ratings per channel, the rejected ones beside the approved, then the product's reviews) and on the customer detail (the reviews that account wrote), contributed through the record-tab zones and gated on `product_reviews:read`. Every action in them is immediate.
- The bell's notification about a review waiting now links to `/product-reviews`.
- `customerName` in the admin API is answered only to an administrator who also holds `customers:read`; otherwise it is `null`. The panel links to the customer, the product and the order only for an administrator who holds that screen's permission. The module now depends on `admin_roles`, which answers it.
- After a decision a review that left the list closes the panel and focus goes to the next row; an answer not saved yet keeps the panel open and closing it asks first.

Every screen, tab and palette action is absent while the module is off on either axis.
