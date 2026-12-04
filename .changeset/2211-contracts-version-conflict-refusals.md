---
'@endora-commerce/contracts': patch
---

The refusal lists on these ports now include `409 VERSION_CONFLICT` (issue #2211):

- `MembershipPort`;
- the `block`, `softDelete`, `changeRole` and `removeMember` methods of `CustomerAccountCommandPort`;
- `CustomerAccountRoleCommandPort.changeRole`;
- `CustomerRolePort.removeMember`.

The refusal means another write changed the account's Organization or role while the Command waited for its lock. It is not the `expectedVersion` check. Only JSDoc changes; no signature or schema changes.
