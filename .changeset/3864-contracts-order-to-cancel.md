---
'@endora-commerce/contracts': patch
---

The operator's return case detail may carry `orderToCancel: true`: the settled case left its order open with nothing on it to deliver (#3864). The member is optional and never on the buyer's view.
