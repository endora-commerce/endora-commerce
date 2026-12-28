---
"@endora-commerce/mod-returns": patch
---

A complaint or return sent again after the storefront did not get the answer is no longer filed twice, and its files are no longer refused. The storefront's form keeps its submission key while it comes back with the customer's answers, so the API answers the case filed the first time, and the page says so. A storefront of your own that calls `POST /api/v1/returns` or `POST /api/v1/returns/guest/cases` should do the same: send the same `submissionKey` until the case is filed (#3547).
