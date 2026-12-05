---
'@endora-commerce/contracts': patch
---

JSDoc only, no signature or schema change (issue #2239). `MembershipChangeInput.merge` now says that, in the mode `merge`, an account already in the target Organization is not written whatever its role: `MembershipPort.changeOrganization` answers `changed: false`, with no audit entry and no event.
