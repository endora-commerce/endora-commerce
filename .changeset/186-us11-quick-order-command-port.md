---
"@endora-commerce/mod-quick-order": patch
---

The one-click buy now places its order through `orderCommandPort.place` instead of the deprecated
`orderPlacementPort.placeOrder` (`specs/186-aggregate-ports/` US11). The arguments and the
reply are the same, and no route, status code or response changes. With this change no module in
the repository still calls `orderPlacementPort`, which can be removed from 0.115.0 on.
