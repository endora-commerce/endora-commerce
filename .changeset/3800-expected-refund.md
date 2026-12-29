---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-returns": minor
---

The lists of returns no longer show a refund of 0.00 for a case that is not settled (#3800). The buyer's list and the admin's list show the expected amount, named as such, or a dash where there is none, and the CSV export leaves `totalRefundAmount` empty until the settlement. `ReturnCaseSummary` has two new optional members for this, `resolutionType` and `expectedRefundAmount`. `GET /api/v1/returns/:id` names the reason of each line in the buyer's language in the new optional `reasonLabel`, and the buyer's case page shows it with the description and the serial number.
