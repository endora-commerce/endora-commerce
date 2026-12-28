---
"@endora-commerce/mod-quote-requests": minor
---

A quote request can hold up to 1,000 lines (issue #943). The customer's create and draft edit and the operator's create and edit accept up to 1,000 lines, and one more is refused with `400 VALIDATION_FAILED`. These four writes accept a request body up to the size of the largest valid request, about 12.7 MiB for the customer's and 24.4 MiB for the operator's, where the server's default of 1 MiB refused a large valid request with `413`. Every other route keeps the default.

The reference prices of a new quote's lines are now asked for in one call for up to 1,000 lines, where a quote of 1,000 lines made ten. The admin quote detail's editor no longer looks up each line's position once per row on every render, and the admin quote screens build their number formatters once instead of once for every unit price.
