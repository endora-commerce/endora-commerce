# Events, error codes, audit actions (spec 202)

## 1. Event `price_lists.catalogue_prices_changed` (new, owner `price_lists`)

Emitted once per pricing-generation bump by the **writing** process, after commit, from
`PricingGeneration`'s `afterBump` (best effort, like the bump itself), **except** a bump made with
`announceCataloguePrices: false`: the Organization merge participant's step (spec 192 R-13: a merge
step publishes no event; it changes only price-book audiences and display-mode overrides, which
cannot move a catalogue price) neither emits nor moves `changeWatermark()`. Names only
(`specs/conventions/audit-state.md` list 1 — no amounts).

```ts
const CataloguePricesChangedEventSchema = z.object({
  eventId: z.string(),
  occurredAt: isoDateTimeSchema,
  change: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('all') }),
    z.object({ kind: z.literal('channels'), channelIds: z.array(uuidSchema) }),
    z.object({ kind: z.literal('books'), books: z.array(z.object({
      bookId: uuidSchema, currencyCodes: z.array(currencyCodeSchema), isSystem: z.boolean(),
      productIds: z.array(uuidSchema).nullable(),   // null = every row / selection-wide rows
    })) }),
    z.object({ kind: z.literal('products'), productIds: z.array(uuidSchema), currencyCodes: z.array(currencyCodeSchema).optional() }),
    z.object({ kind: z.literal('categories'), categoryIds: z.array(uuidSchema) }),
    z.object({ kind: z.literal('attributes'), attributeKeys: z.array(z.string()) }),
  ]),
});
```

`{ kind: 'none' }` changes are not emitted and do not move `changeWatermark()`; nor is a changed
category (issue #3323): it can move only a display mode, which the catalogue price leaves out. The
`categories` kind is a category's display-mode override. Consumer: `product_visibility_rules` (marks /
rebuilds — research R-6). **The event is a hint only (TM-12)**: the in-process bus does not check
who emits, so the consumer validates the payload, never copies a value from it (flags come only
from `catalogueReferencePricePort.resolve`), degrades arrays over 1 000 ids to a whole-currency
rebuild, and coalesces rebuilds per currency. A lost event is caught by the drift poll on
`changeWatermark()` (TM-7 (5)).

## 1a. Event `search.index.products_synced` (new, owner `search`; research R-22)

Emitted by `search`'s `search.index_sync` drain (worker process, outside any event scope, so it
dispatches at once) **at most once per 30 s while the pending set drains, and once when it becomes
empty** — never per product, and only when a product membership change was among what it indexed.
Ids and a count only (`audit-state.md` list 1).

```ts
// packages/contracts/src/search.ts
export const SearchIndexProductsSyncedEventSchema = z.object({
  eventId: z.string(),
  occurredAt: isoDateTimeSchema,
  /**
   * The channels named by the product `sales_channels.membership_changed` events whose products
   * this stretch indexed — never every channel a document was written to (R-22 item 8). Non-empty:
   * a stretch with no membership change announces nothing.
   */
  channelIds: z.array(uuidSchema).min(1),
  /** Products synced since the last announcement (documents written or deleted, any channel). */
  productCount: z.number().int().nonnegative(),
});
export const SEARCH_INDEX_PRODUCTS_SYNCED_EVENT = 'search.index.products_synced';
```

Consumer: `catalog`'s `ProductPageRevalidation` (R-21 as amended) — drops
`CATALOG_PRODUCT_STOREFRONT_CACHE_TAGS.listings` when any `channelIds` entry is governed
(`productRuleGovernancePort.governedChannels`, behind `catalog`'s presence probe of
`product_visibility_rules`); otherwise nothing. **A hint only**, like §1: the consumer reads the
channel ids, never a document value, lower-cased; an unparsable payload is logged (bounded to 8 KB
with a truncation marker, secrets redacted) and treated as "every channel" (over-invalidating is
harmless). A process without the storefront revalidation settings logs one `warn` and drops
nothing. Not emitted in inline mode (no queue connection), where
the index is current before R-21's own drop runs.

`SearchReindexPort.reindexProducts` (`packages/contracts/src/search.ts`) keeps its signature; its
doc changes from "re-read these products" to "queue these products for the next index pass"
(already "best-effort per product"). Release note in the `search` changeset (T116).

## 2. Error codes

Registered in `packages/contracts/src/errors.ts` and the owning manifest's `errorCodes`; messages
translated pl + en.

| Code | Status | Owner | When |
| --- | --- | --- | --- |
| `CHANNEL_MEMBERSHIP_GOVERNED` | 409 | platform (kernel) | manual / bulk membership write on a governed channel (FR-054) |
| `PRODUCT_REACTIVATION_GOVERNED` | per-product `failed` in a bulk result (reason `governed_reactivation`); 409 as the item's error | catalog | a bulk edit (inline, queued, prompt tools) switching on a product that is on a governed channel — global status inactive → active, or the channel status → active on that governed channel (FR-059, owner 2026-11-30); the other products of the batch proceed |
| `VISIBILITY_CATEGORY_IN_USE` | 409 | product_visibility_rules | delete of a mapped category (FR-013) |
| `ROLE_NOT_MAPPABLE` | 409 | product_visibility_rules | mapping `platform_admin` or a role holding a self-lifting permission (FR-022, FR-026) |
| `DESIGNATION_INVALID` | 422 | product_visibility_rules | book missing, not regular / everyone / of the currency, or not bound to the channel (FR-001, RQ-1 A); draft or out-of-window books are accepted |
| `PRODUCT_RULE_ATTACHED` | 409 | product_visibility_rules | delete of an attached rule |
| `WEBSITE_RULE_PREVIEW_REQUIRED` | 409 | product_visibility_rules | definition change of an attached rule without a preview (FR-053) |
| `WEBSITE_RULE_PREVIEW_LIMIT` | 409 | product_visibility_rules | per-admin concurrent preview cap or preview snapshot size cap reached (TM-11) |
| `WEBSITE_RULE_PREVIEW_STALE` | 409 | product_visibility_rules | expired preview, rule version moved, channel taken |
| `CHANNEL_ALREADY_GOVERNED` | 409 | product_visibility_rules | second rule on a channel (FR-051) |
| `PRODUCT_NOT_IN_VISIBILITY_CATEGORY` | 422 | product_visibility_rules (raised only by `adminProductVisibilityPort.assertLinesInCategory`, R-23) | an order or quote line (product or variant) outside a restricted caller's category: admin order create / preview / reorder / clone-to-quote, operator quote create and the new or variant-changed lines of a modify, and the admin quick-order build, both targets (FR-104, block 9c); `details = [{ path: 'items.<i>' }]` only (TM-15) |

**Block 9a-3 (no new code; R-25)** — two refusal tokens on the existing `FORBIDDEN`, declared in
`_i18n`'s manifest (`FORBIDDEN.tokens`) with en + pl sentences in `_i18n/i18n/{en,pl}.json`:

| Code | Status | `details` | When |
| --- | --- | --- | --- |
| `FORBIDDEN` | 403 | `{ reason: 'product_visibility_restricted', code: 'product_visibility_restricted_api_key_create' }` | a restricted administrator creates an API key (FR-098) |
| `FORBIDDEN` | 403 | `{ reason: 'product_visibility_restricted', code: 'product_visibility_restricted_impersonation_start' }` | a restricted administrator starts an impersonation, either route (FR-099) |
| `FORBIDDEN` | 403 | `{ reason: 'product_visibility_restricted', code: 'product_visibility_restricted_product_feed_create' }`, `…_product_feed_token_rotate`, `…_product_feed_download`, `…_product_feed_duplicate`, `…_product_feed_delivery_update`, `…_product_feed_generate`, `…_product_feed_selection_update` | *(2026-12-09, spec D27, extended 2026-12-11 by the owner and 2026-12-14 by D32; planned in tasks T139 – T144 and T171 – T178; routes in admin-api.md §4)* a restricted administrator creates a product feed, rotates its token, downloads its file, duplicates it, saves its delivery settings (FR-087), generates it or saves an edit that changes what it selects or prices (FR-110) |
| `FORBIDDEN` | 403 | none | a customer context (not an impersonating administrator) calls any method of `quoteRequestCommandPort` (FR-095); in-process, not an HTTP route of its own |

No audit action is added: a refusal writes nothing, as every other refusal of these routes.

## 3. Audit actions (Command Bus, FR-070)

`product_visibility.category.create|update|delete`, `product_visibility.role_mapping.set`,
`product_visibility.designation.set|clear`, `product_visibility.product_rule.create|update|delete`,
`product_visibility.website_rule.attach|change|detach`, and the system's
`product_visibility.website_rule.sweep_deleted_channels` (the attachments and admissions of sales
channels that no longer exist; no administrator, `stateBefore` names the channels, their rules and
the admission count, nothing recorded when nothing was removed). Each with before/after per
`specs/conventions/audit-state.md`; audit references registered with `auditReferenceRegistry` so
the audit log links to the configuration screen. Membership changes made by the rule keep the
kernel's per-membership audit row with `source: 'website_rule:<ruleId>'` (FR-072).
