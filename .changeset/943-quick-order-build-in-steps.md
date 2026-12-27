---
"@endora-commerce/mod-quick-order": minor
---

The *Quick order on behalf* screen adds a preview of more than 200 lines to the customer's cart in steps (issue #943). Past 200 lines *Add the next 200 to cart* replaces *Build cart*: it sends the first 200 lines in preview order, keeps the rest on the preview, and says how many lines remain; a line a step did not add stays on the preview and is not sent again by the next step. The customer's cart holds at most 200 different products: a line it refuses for that reason (`CART_LINE_CAP_EXCEEDED`) is not listed and stays on the preview for the next step, and the screen says once that the cart is full, with a link to the customer's cart for an operator who holds `carts:read`. The module now names `react-router-dom` as an optional peer dependency. *Build quote request* is disabled past 200 lines, with a notice that says why. The storefront's quick order page offers the same step, and the module's documentation describes both.
