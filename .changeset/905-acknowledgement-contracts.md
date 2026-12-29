---
'@endora-commerce/contracts': minor
---

What an operator sees of a withdrawal's acknowledgement, and the two admin routes around it (#905). All additive:

- `withdrawalStatementSchema` gains the optional `acknowledgementDelivery` (`withdrawalAcknowledgementDeliverySchema`): how many tries failed, when it was last tried, the last failure (`withdrawalAcknowledgementFailureSchema`), whether there is an address and whether it was erased. Only the operator's view carries it.
- `withdrawalAcknowledgementSendResultSchema` answers `POST /api/v1/admin/returns/:id/withdrawal-acknowledgement/send`: whether it went out, and why not.
- `withdrawalAcknowledgementTextSchema` answers `GET /api/v1/admin/returns/:id/withdrawal-acknowledgement/text`: the language, the subject and the text of the acknowledgement, for the shop to send itself.
