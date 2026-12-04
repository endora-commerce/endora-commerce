---
'@endora-commerce/contracts': patch
---

JSDoc only, no signature or schema change (issue #2234). The refusal lists now say that a role deleted while the write waited is refused `404 NOT_FOUND` on `CustomerAccountCommandPort.changeRole`, `MembershipPort.changeOrganization` and `CustomerAccountMemberWritePort.attachToOrganization`. `CustomerAccountCommandPort.promoteToOrganizationAdmin` now lists `409 VERSION_CONFLICT`.
