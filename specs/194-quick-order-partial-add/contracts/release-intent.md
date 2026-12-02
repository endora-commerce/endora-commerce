# Release intent: changesets and upgrade note

The rules are in `specs/conventions/release-intent.md`. This file only records what this feature
ships under them, written to OQ-2 (A).

## Changesets

Two packages change what they publish. `storefront`, `admin` and `backend` are applications in the
config's `ignore` list and need no changeset.

| Package | Level | Why |
| --- | --- | --- |
| `@endora-commerce/contracts` | `minor` (the breaking level in 0.x; `major` is refused, D-225) | `quickOrderBuildResponseSchema.rejected` widens from one variant to a union (breaking for a consumer that reads `productName` unconditionally). New: `quickOrderBuildReportLineSchema`, `QuickOrderBuildReportLine`, `addedCount`. `quickOrderPreviewNotAddedSchema` gains `reason`. |
| `@endora-commerce/mod-quick-order` | `minor` | A basket build answers `200` with a per-line report where it answered `404` or a write-step `422`. The admin on-behalf page renders the new reasons. |

Each file should be one meaning. The bodies are written for the consumer, and each names the old
call and the new one.

`.changeset/194-contracts-quick-order-build-report.md`:

```md
---
'@endora-commerce/contracts': minor
---

**Breaking.** `quickOrderBuildResponseSchema.rejected` is now `QuickOrderBuildReportLine[]`, a union
on `reason`: `'below_minimum'` (the old entry, plus `index`), `'product_not_found'` (only
`index`, `productId`, `variantId`, `quantity`), and `'refused'` (plus `code`, the API error code).
Switch on `reason` before you read `productName`, `kind` or `minimum`. Match an entry to its
request line by `index`, not by `productId`. The response also gains `addedCount`.
`quickOrderPreviewNotAddedSchema` gains `reason` (`'below_minimum' | 'refused'`); a verdict
without one still parses as `below_minimum`.
```

`.changeset/194-mod-quick-order-partial-add.md`:

```md
---
'@endora-commerce/mod-quick-order': minor
---

**Breaking.** `POST /api/v1/quick-order/build` and `POST /api/v1/admin/quick-order/build` with
`target: 'cart'` now add every line that can be added and report the others in `rejected[]`.
Before: one unknown or unavailable product answered `404 PRODUCT_NOT_FOUND` and added nothing,
and a quote-only, unpriced or over-cap line answered its `422` after the earlier lines had been
added. After: `200`, with each such line reported (`product_not_found`, or `refused` with the old
error code), and `addedCount`. A build that adds nothing also answers `200`, with `addedCount: 0`.
`target: 'quote_request'` and one-click buy are unchanged.
```

## Upgrade note (for the release pull request's `docs/docs/upgrading-an-instance/<version>.md`)

The release pull request writes the page (release-intent.md, *The release pull request also adds
the release's upgrade-notes page*). This section is the text it should carry, with a Polish
translation under `docs/i18n/pl/…`.

> ### Quick order: a basket build reports unavailable lines instead of refusing {#after-<v>-quick-order-partial-add}
>
> A custom storefront or integration that calls `POST /api/v1/quick-order/build` with
> `target: 'cart'` must stop treating `404 PRODUCT_NOT_FOUND` as "nothing was added". The
> endpoint now answers `200`, adds every line it can, and lists the others in `rejected[]`, each
> with `index` and `reason`. Read `addedCount` to tell a partial build from a full one. An entry
> with `reason: 'refused'` carries the error code the endpoint used to answer with. No server-side
> action is needed.
