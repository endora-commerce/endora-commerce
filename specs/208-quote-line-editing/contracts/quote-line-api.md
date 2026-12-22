# Contract: quote line API (`quote_requests`)

Source of truth: Zod in `packages/contracts/src/quote-requests.ts` and
`packages/contracts/src/line-groups.ts`. Every change below is **additive**: a new optional
request key, a new reply key or a new route. No existing key changes type. The published port
`QuoteRequestLineRecord` is **not** changed (R-2).

## 1. Admin writes — `POST /api/v1/admin/quote-requests`, `PATCH /api/v1/admin/quote-requests/:id`

Guard `rfqs:handle` (unchanged). Commands `quote_request.create_on_behalf` / `quote_request.modify` (unchanged ids).

### 1.1 Line (`adminCreateQuoteRequestLineSchema`, `adminPatchQuoteRequestLineSchema`)

```ts
lineDescription: z.string().max(2000).nullable().optional(), // trimmed by the service; '' → null
```

- Key absent on a paired line keeps the stored value, as `lineNote` (R-1).
- `splitFromId` copies the source's `lineDescription` unless the body sends the key.
- More than 2000 characters → 400 `VALIDATION_FAILED`, `details[].path = ['items', i, 'lineDescription']`.
  The admin maps the path to that line (US1-5). Nothing is stored.

### 1.2 Separators (both wrappers, sibling of `items`)

```ts
export const QUOTE_SEPARATORS_MAX = 100; // line-groups.ts
export const separatorInputSchema = z.object({
  id: uuidSchema.optional(),              // a stored separator of this quote; absent = new
  title: z.string().trim().min(1).max(120),
  groupKey: z.string().min(1).nullable(), // a key of this body's `groups`; null = ungrouped
  lineIndex: z.number().int().nonnegative(),
}).strict();
separators: z.array(separatorInputSchema).max(QUOTE_SEPARATORS_MAX).optional(),
```

- **Present** → replaces the quote's separators: an `id` keeps identity, a stored id the body omits is
  deleted. `lineIndex` must be ≤ the number of body lines in that section, otherwise 400
  `VALIDATION_FAILED` at `['separators', i, 'lineIndex']`. A `groupKey` that names no group → 400 at
  `['separators', i, 'groupKey']`. An `id` that is not this quote's → 400 at `['separators', i, 'id']`.
- **Absent** → stored separators are kept and re-anchored (R-3).
- The `superRefine(refineLineGrouping)` gains the `groupKey` check. A body with `separators` but no
  `groups` resolves `groupKey` against the stored groups' ids, mirroring how lines behave.
- `items.min(1)` is unchanged. A body with separators and no line is refused exactly as today.

### 1.3 Reply additions (`quoteRequestSchema`; admin **and** customer replies)

```ts
// on each item
lineDescription: z.string().nullable().optional(),
// top level
separators: z.array(z.object({
  id: uuidSchema,
  title: z.string(),
  groupId: uuidSchema.nullable(),
  lineIndex: z.number().int().nonnegative(),
  ordinal: z.number().int().nonnegative(),
})).optional(),
```

- Customer reply: `lineDescription` is added to `CUSTOMER_ITEM_KEYS`
  (`QR/backend/services/customer-projection.ts` L9). The customer reply carries `separators` only for a
  shared quote (unshared quotes already answer 404). Separators whose group holds no product line are
  omitted from the customer reply (D2; FR-023 as amended).
- Admin reply: every separator, including those in empty groups.

### 1.4 Customer writes — unchanged schemas

`createQuoteRequestLineSchema` / `patchQuoteRequestSchema` gain nothing. A customer body carrying
`lineDescription` or `separators` is stripped by Zod (non-strict line schema) or refused (strict
wrapper, `patchQuoteRequestSchema.strict()` → 400). That is today's behaviour for unknown keys and is
pinned by tests. `patchDraft` re-anchors separators and keeps each paired line's `lineDescription`.

## 2. History — `GET /api/v1/admin/quote-requests/:id/history`

`quoteRequestHistoryChangeSchema` gains:

```ts
z.object({ kind: z.literal('line_description'), line: quoteRequestHistoryLineRefSchema,
           before: z.string().nullable(), after: z.string().nullable() }),
z.object({ kind: z.literal('separator_added'), separator: z.object({ id: uuidSchema, title: z.string() }) }),
z.object({ kind: z.literal('separator_removed'), separator: z.object({ id: uuidSchema, title: z.string() }) }),
z.object({ kind: z.literal('separator_renamed'), separatorId: uuidSchema, before: z.string(), after: z.string() }),
z.object({ kind: z.literal('separator_group'), separator: z.object({ id: uuidSchema, title: z.string() }),
           before: z.string().nullable(), after: z.string().nullable() }),
```

Pairing across snapshots is by separator `id`. A move inside its section with no other change folds
into the existing `line_order`. Bundle keys `rfq.detail.history.change.<kind>` go in the module bundle.

## 3. Line catalogue — admin-only identification data (R-7)

These schemas (`quoteLineCatalog*`, `QUOTE_LINE_CATALOG_LINES_MAX`) ship with the line-catalogue tasks
(T039–T042, PR 3), not with Block A / PR 1.

```text
GET  /api/v1/admin/quote-requests/:id/line-catalog            guard rfqs:handle (+ quote reach, as GET :id)
POST /api/v1/admin/quote-requests/line-catalog                guard rfqs:handle AND catalog:read
     body { salesChannelId?: uuid, lines: [{ productId: uuid, variantId: uuid | null }] }  (1–200, strict)
```

`productId` and `variantId` use `canonicalUuidSchema`, so the entry keys are always lower case.

Reply (both):

```ts
export const quoteLineCatalogSchema = z.object({
  /** The configured extra columns that resolve, in setting order. */
  columns: z.array(z.object({ key: z.string(), label: z.string() })),
  /** null = no summary (none chosen, missing, or no longer single-select — FR-026: the Settings screen shows it unavailable). */
  kind: z.object({
    key: z.string(), label: z.string(),
    options: z.array(z.object({ value: z.string(), label: z.string() })),
  }).nullable(),
  /** Keyed `${productId}:${variantId ?? '-'}`. */
  entries: z.record(z.string(), z.object({
    exists: z.boolean(),                       // false: the neutral entry below (no link, placeholder, empty cells)
    sku: z.string().nullable(),                // variant's, else product's
    thumbnailUrl: z.string().nullable(),       // the product's primary image chain (no variant images exist, FR-010); null = placeholder
    values: z.record(z.string(), z.string().nullable()), // per column key, formatted label text
    kindValue: z.string().nullable(),          // option value of the kind attribute, null = Unclassified
  })),
});
```

- Labels are in the request's admin language, falling back to the default locale.
- Values merge product and variant: the variant's own value wins (data-builder rule).
- Multiselect values are joined with `, `; booleans use the admin bundle's yes/no.
- `thumbnailUrl` is an absolute URL (`toAbsoluteAssetUrl` client-side). The channel is the quote's
  `salesChannelId`, else the body's, else the platform default channel.
- **Neutral entry**, the same from GET and POST:
  `{ exists: false, sku: null, thumbnailUrl: null, values: {}, kindValue: null }`. It answers an unknown,
  deleted or archived product, and every line the requesting admin may not see (Q-13). It is byte-identical
  in all these cases, so visibility cannot be probed (S2).
- **What "may not see" means:** exactly the lines the write side refuses with
  `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY`, judged live on the line's own variant (R-7 *Visibility*). A hidden
  variant of a visible product therefore gets the neutral entry, with no product-level data. A role without
  a visibility category (`no_category`) gets only neutral entries. `columns` and `kind` are never narrowed.
- The operator is the requesting administrator, never the system scope. If the visibility rules cannot be read
  while `product_visibility_rules` is on, the reply is 5xx. With that module off, nothing is narrowed.
- Guards are a `preHandler` array (`rfqs:handle`, then `catalog:read` for the POST), so a bad body
  without permission is 403, not 400. The GET loads the quote through `findVisibleForAdmin` before any
  catalogue read (S10).
- Module off → 404/503 as every module route (`defineModuleRoutes`).
- **Bound (stage 4).** The POST takes at most `QUOTE_LINE_CATALOG_LINES_MAX` (200) lines. The GET has no cap of
  its own: it answers every line the quote holds, which is at most `REQUEST_LINE_ITEMS_MAX` (200) through any
  write route, but may be more for rows written otherwise. Its cost does not grow in calls with the line count:
  one `visibleLines` (one `checkLines` for a restricted admin), one `listAll`, one `findByIds`, one
  `listVariantsByProductIds` and one `primaryImageUrls` per request, each with every id in one batch, so no
  chunking is done. Measured at 251 lines (`CTT/quote_requests/line-catalog-many-lines.test.ts`): every line is
  answered, and the port calls equal those of a one-line quote for a platform and a restricted administrator.
  The service makes one `catalogAttributeReadPort.listAll()` call (not `getByIdOrKey`, which calls `listAll()`
  itself, R-7).

## 4. Accessory suggestions (R-10)

These schemas (`quoteAccessorySuggestions*`) ship with the suggestion tasks (T043–T044, PR 4), not
with Block A / PR 1.

```text
POST /api/v1/admin/quote-requests/accessory-suggestions        guard rfqs:handle AND catalog:read
     body { productIds: uuid[] (1–200, strict) }
→ 200 { suggestions: [{ product: { id, sku, name, slug }, suggestedBy: uuid[] }] }
```

- Each accessory appears once. Order: by the first suggesting product's index in `productIds`, then
  link `position`. Accessories that are inactive, archived, deleted or invisible to the admin are
  left out. Hidden **source** ids are dropped before links are read, so they yield nothing (Q-13, S2).
  An empty list is the "no suggestion" case.
- Nothing is written, nothing is audited, and the route is not rate-limited beyond the admin default.
- Guards are a `preHandler` array (`rfqs:handle`, then `catalog:read`), so an invalid body without permission is
  403, not 400. The operator is the requesting administrator (`RfqAdminService.operatorOf`); a visibility read
  that fails while `product_visibility_rules` is on answers 5xx; with that module off nothing is narrowed.
- Visibility is `visibleLines` with `variantId: null`, once for the requested ids and once for the remaining
  targets: at most four port calls per request (two visibility reads, `listAccessoryLinksBySourceIds`,
  `findByIds`), whatever the batch. `name` is the product's Global name.
