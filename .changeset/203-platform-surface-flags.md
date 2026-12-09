---
"@endora-commerce/platform": minor
---

`GET /api/v1/admin/module-presence` carries `surfaceFlags`: the global value of every boolean
setting a present module declares `surfaceFlag: true` (`specs/203-quote-led-crm/` R-11). A flag
whose read fails is logged with the full error and left out; the route never fails on it.
