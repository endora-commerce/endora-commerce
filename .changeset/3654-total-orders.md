---
"@endora-commerce/mod-orders": minor
---

`POST /api/v1/orders` and `orderCommandPort.place` compare the order's total with `expectedTotal` when the request names one. An order that costs more, or is in another currency, is refused with `409 ORDER_TOTAL_INCREASED`, and `details` carries the total it costs now. Nothing is reserved or written, and the same request with the new total goes through. A lower total goes through. A request without the field is placed as before. A checkout of your own should send the total it shows (#3654).
