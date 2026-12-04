---
'@endora-commerce/mod-customer-accounts': minor
---

The membership Commands take their locks in one order, so they no longer deadlock one another (issue #2211). This covers the move and the detach (`customer_account.organization.change`), the block, the soft delete, `change_role` and `remove_member`. A move used to lock its account first and the source Organization's administrators last, while a block or a role change locked only the administrators. With two administrators of one company, moving one out while the other was blocked or demoted could abort one of the two with PostgreSQL's `40P01` deadlock error instead of a domain refusal.

The order is now:

1. Read the account, and a move's target, without a lock.
2. Lock the Organization rows in ascending id order. A move locks its source `for share`, plus its target when the membership rule locks a legacy personal one. A detach locks its source. A block or soft delete of an administrator locks the account's Organization `for share`.
3. Lock the account together with, when the last-administrator guard applies, the Organization's active administrators, in one `order by id for update` statement.
4. Reload the account.
5. Write.

The order is stated once, on `lockSubjectAndAdministrators` in `customer-account-role-rules.ts`. A move between two legacy personal Organizations no longer deadlocks against the move the other way.

Behaviour: these Commands answer `409 VERSION_CONFLICT` when another write committed a change to the account's Organization or role while they waited for the lock. The caller acted on a state that has since changed and should re-read it. A block that finds the account already blocked by then records nothing. A soft delete that finds it already deleted answers `409 CUSTOMER_ALREADY_DELETED`. The mode `merge` is unchanged.

None of the following is on a published subpath. They change for code that builds them by hand from the package's `dist` files:

- `CustomerAccountRoleStore.lockActiveHolders` is replaced by `lockAccounts(subjectId, administrators)` and `reload(row)`.
- `refuseLosingLastAdministrator` and `refuseDepletingCompanyOrganization` are replaced by `lockMember` and `lockForDepletionGuard`, which answer `{ lastAdministrator }` and leave the refusal to the Command.
- `lockOrganizations` and `lockSubjectAndAdministrators` are new.
