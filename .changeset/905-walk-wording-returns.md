---
'@endora-commerce/mod-returns': minor
---

Times and names on the return case pages read in the shop's time zone and the operator's language.

- The admin returns list sends `timeZone` on every row. The *Submitted* column shows its time in that zone and names the zone, as the refund deadline already did.
- On the return case page, "Sent to the customer on …", the last attempt to send the acknowledgement and the date until which a deleted customer's account number is kept are shown in the shop's time zone and name it, like the line that says when the withdrawal was received.
- The refund methods of the settlement form, the order's own method among them, are named in the operator's language. The method names are stored by locale (`pl-PL`), and the admin language (`pl`) did not match them, so every name was shown in English.
- The acknowledgement of a consumer's withdrawal has a new template variable, `goodsExpected`. The default wording says that the refund may wait for the goods only when goods are expected back, and leaves that sentence out for an order that was never shipped. A template the operator has edited does not change.

Issue #905.
