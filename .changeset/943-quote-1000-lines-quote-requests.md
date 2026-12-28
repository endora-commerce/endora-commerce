---
"@endora-commerce/mod-quote-requests": minor
---

A quote request can hold up to 1,000 lines (issue #943). The customer's create and draft edit and the operator's create and edit accept up to 1,000 lines, and one more is refused with `400 VALIDATION_FAILED`. These four writes accept a request body of up to 4 MiB (the customer's) and 8 MiB (the operator's), where the server's default of 1 MiB refused a large quote request; an ordinary 1,000-line request with 200-character notes is about 0.31 MiB. A larger body is refused with `413 QUOTE_REQUEST_TOO_LARGE`, whose message, in English and Polish, tells the user to shorten the notes or split the quote. Every other route keeps the default.

The reference prices of a new quote's lines are now asked for in one call for up to 1,000 lines, where a quote of 1,000 lines made ten. The admin quote detail's editor no longer looks up each line's position once per row on every render, and the admin quote screens build their number formatters once instead of once for every unit price.

The admin quote detail asks for the customer's current prices of the lines with no stored reference in calls of up to 200 lines, where it asked once per line, and updates the screen once per call. The Modify tab prefills its agreed prices the same way, and no longer mounts twice on opening — the sidebar beside the tabs no longer remounts them when it appears, and a quote not shared yet no longer resets the form as it loads — so each request goes out once. A call that fails leaves only its own lines without a price. The Modify tab's product fields show the product names the quote already holds instead of asking the catalogue for each line.
