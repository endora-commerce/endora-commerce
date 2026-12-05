---
'@endora-commerce/mod-customer-accounts': patch
---

An Organization merge can no longer demote the surviving Organization's last active Administrator (issue #2239). `customer_account.organization.change` in the mode `merge` skips the last-administrator refusal because its source is being archived, but it also accepted an account that was already in the survivor and wrote the role mapped from the merge batch's earlier, unlocked read. An account that an operator moved into the survivor and promoted while its batch was in flight was then written back to the stale mapped role, with no refusal, even when that left the survivor without an active Administrator.

In the mode `merge`, an account already in the survivor is now not written, whatever its role. The Command decides on the locked account row and answers its no-op: `changed: false`, no audit entry, no `customer_account.organization_changed.v1` event. The merge participant therefore counts such an account as not moved. An account still in the loser moves as before, and an account in neither Organization is still refused `409 RECORD_MERGE_IN_PROGRESS`.
