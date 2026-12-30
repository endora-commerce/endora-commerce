---
"@endora-commerce/mod-carts": patch
---

When the system takes a coupon off an approved cart or brings its prices up to date, the cart's value is worked out before the change is written and compared with the organization's approval limit. A cart whose contents change in between is valued again. A cart whose value cannot be worked out no longer counts as above the limit: it keeps its approval, sending it for approval fails, and no approver is asked (#3611).
