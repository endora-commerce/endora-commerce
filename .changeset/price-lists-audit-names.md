---
"@endora-commerce/mod-price-lists": patch
---

Issue #470, fifth stage: price-book audit entries hold names, not values. `price_list.create`, `update`, `rows_replace`, `base_prices_set`, `duplicate`, `delete`, `channels_replace`, `activate`, `expire` and `draftify` no longer record the book's name, its priority, its audience member ids, a duplicate's `amountMultiplier`, or any row's price, percentage or quantity window (`rows`, `deleted`, `byCurrency` tiers), following `specs/conventions/audit-state.md`.

- A book's state is its id, `type`, `status`, `currencyCode`, `audienceKind`, `memberCount`, `startsAt`, `endsAt`, `isSystem`, `channelIds`, `version` and, for a copy, `sourceBookId` and `rowCount`.
- Every entry names what changed in `changedFields` (`name`, `priority`, `audience`, `startsAt`, `endsAt`, `status`, `channelIds`, `rows`, `amountMultiplier`, `everActivated`) and points at the book's price history with `valueChangeId` (`valueChangeIds` by currency for `base_prices_set`).
- A row write records `addedCount`, `changedCount`, `removedCount` and the variant ids it touched, as `book_rows_set` and `book_rows_remove` already did. A base-price write records those counts and `rowCount` per currency under `byCurrency`.

The values are served by the price-history reads (`GET /api/v1/admin/price-books/:id/price-history`). Deleting a book deletes its history, so after a delete nothing on the instance keeps its name, members or prices. Entries written before this release are not changed. No migration. See the 0.115.0 upgrade notes.
