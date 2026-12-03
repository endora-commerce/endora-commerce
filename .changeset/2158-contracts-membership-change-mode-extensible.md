---
"@endora-commerce/contracts": patch
---

`MembershipChangeMode` is marked extensible: `@extensible unknown values: treat it as a move.` A
release may add a mode. A consumer that switches over the mode — on the membership change result,
the command's state or the `customer_account.organization.changed` event — keeps a default branch
and treats a mode it does not know as a `move`. Once a release has shipped the marker, adding a
mode no longer counts as a breaking change of what returns it
(`specs/conventions/contract-surface.md` § *Closed sets a consumer reads*, ruling D-302).
