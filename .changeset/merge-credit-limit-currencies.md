---
"@endora-commerce/mod-credit-limits": patch
"@endora-commerce/mod-organizations": patch
"@endora-commerce/platform": patch
---

Two organizations whose credit limits are in different currencies are no longer merged while an order is still owed on the duplicate's limit. Before, the amounts owed moved onto the other limit and were added up as if they were in its currency. The merge preview now says why the merge cannot start, and nothing is written; merge once those orders are paid or cancelled. Reservations already settled stay on the duplicate's limit, so a debt restored after the merge, when the payout of a return fails, is not added to the other limit either.

When a module reports a conflict that stops a merge, the preview shows that module's own sentence, and `details` of `RECORD_MERGE_PARTICIPANT_CONFLICT` carries the details of the conflict.
