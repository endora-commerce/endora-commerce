---
"@endora-commerce/mod-quick-order": minor
---

A quick-order build to a quote request takes up to 1,000 lines and makes them one quote request (issue #943); one more is refused with `422 VALIDATION_FAILED`, `details: { code: 'too_many_items', maximum: 1000 }`. A build to the cart still takes 200 lines.

On the *Quick order on behalf* screen, *Build quote request* now sends a preview of up to 1,000 lines as one request. Past 1,000 lines it is disabled, and the notice says that a quote request takes up to 1,000 lines. Past 200 lines the cart is still built in steps. The storefront's quick order page does the same: *Send as quote request* sends up to 1,000 lines, and a member who may only request quotes sees a notice only past 1,000 lines.
