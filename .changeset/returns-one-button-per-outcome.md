---
'@endora-commerce/mod-returns': patch
---

The case page of a return in the administration panel no longer offers a second way to reject or settle a case. *Move to Rejected* stood beside *Reject* and rejected without the reason *Reject* asks for. *Move to Resolved* stood beside the settlement form and closed a received case with no refund, no correction and no message to the customer, after which it could not be settled. Both buttons are gone; a status with no settlement form keeps its *Move to Resolved*. The API is unchanged.
