# Data model: Quick order adds the lines it can and reports the rest

Nothing is persisted. There is no entity, column, migration or setting. This document covers the
two transient shapes the feature changes: the build's report entry (in the HTTP response) and the
kept-line verdict (in the buyer's quick-order preview, which `quick_order` holds in Redis for
`QUICK_ORDER_PREVIEW_TTL_SECONDS`, one hour).

## 1. Build report entry (`QuickOrderBuildReportLine`)

There is one entry per request line that was not added. The entries form a discriminated union on
`reason`. The Zod text is in `contracts/quick-order-build-api.md` §3.

| Field | Type | On | Meaning |
| --- | --- | --- | --- |
| `index` | int ≥ 0 | all | Position of the line in the request's `items`. Unique within one response. Entries are sorted by it. |
| `productId` | uuid | all | Echoed from the request line. |
| `variantId` | uuid \| null | all | Echoed from the request line (`null` when absent). |
| `quantity` | int > 0 | all | Echoed from the request line. |
| `reason` | `'below_minimum' \| 'product_not_found' \| 'refused'` | all | Why the line was not added (`research.md` R-2). |
| `productName` | string | `below_minimum` | As today: the name at the basket's (channel, language). |
| `kind` | `'pieces' \| 'packaging_unit'` | `below_minimum` | As today. |
| `minimum` | int > 0 | `below_minimum` | As today. |
| `packagingUnitName` | string? | `below_minimum` | As today. |
| `code` | string | `refused` | The API error code the basket refused the line with. |

**Invariants.**

- **I-1.** A `product_not_found` entry carries exactly the five fields `index`, `productId`,
  `variantId`, `quantity` and `reason`. The schema is `.strict()`, so an implementation cannot add a
  field to it unnoticed (FR-003).
- **I-2.** `addedCount + rejected.length === items.length` for every basket build that answers
  `200`.
- **I-3.** An `index` that is in `rejected` was not added. An `index` that is not in `rejected` was
  added.
- **I-4.** `code` never names a 404 refusal (any 404 is `product_not_found`).

## 2. Kept-line verdict (`QuickOrderPreviewNotAdded`)

Today the verdict is `{ kind, minimum, productName, packagingUnitName? }`
(`packages/contracts/src/quick-order.ts:153-163`), and only the storefront writes it. It widens to
a union on `reason`, with one compatibility rule:

| Variant | Fields |
| --- | --- |
| `below_minimum` | `reason: 'below_minimum'`, `kind`, `minimum`, `productName` (≤ 255), `packagingUnitName?` (≤ 255) |
| `refused` | `reason: 'refused'`, `code` (≤ 64, `^[A-Z][A-Z0-9_]*$`) |

`product_not_found` has no verdict variant. Such a line leaves `recognized` and becomes a
`rejected` preview row (`research.md` R-9), whose existing schema
(`rejectedQuickOrderItemSchema`) already allows `reason: 'product_not_found'`.

**Compatibility (FR-019).** A preview written by the previous release holds verdicts without a
`reason`. `preview-store.ts` `parseStored` validates with `quickOrderPreviewSchema.safeParse`, and a
failed parse discards the buyer's preview. So the schema reads a verdict with no `reason` as
`below_minimum` (a `z.preprocess` that defaults `reason`), and it always *writes* `reason`. The
default can be removed one release later. By then every preview from before the upgrade has
expired, because the TTL is one hour.

**Bounds.** `code` is bounded and shaped like an error code. The preview is buyer-written
(`PUT /api/v1/quick-order/preview`), so a free-form string there would be unbounded storage, the
concern `QUICK_ORDER_PREVIEW_MAX_BYTES` exists for.

## 3. State of a request line through a build

```text
request line ──resolve──┬─ fails (404) ───────────────────────────► product_not_found
                        ├─ fails (other HttpError) ───────────────► refused(code)   [unreachable today: schema bounds quantity]
                        └─ resolves ──judge──┬─ below a minimum ───► below_minimum
                                             └─ accepted ──write──┬─ ok ────────────► added
                                                                  ├─ 404 ───────────► product_not_found
                                                                  └─ other HttpError ► refused(code)
any step: ModuleDisabledError ─────────────────────────────────────► whole request 503, nothing reported
write step: non-HttpError ─────────────────────────────────────────► whole request 500, earlier lines stay (unchanged)
```

On the storefront, after the build:

```text
added ─────────────► dropped from the preview
below_minimum ─────► recognized[], notAdded = { reason: 'below_minimum', … }
refused(code) ─────► recognized[], notAdded = { reason: 'refused', code }
product_not_found ─► rejected[],   { line, raw: '<sku>,<quantity>', reason: 'product_not_found' }
```
