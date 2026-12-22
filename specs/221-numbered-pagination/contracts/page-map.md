# Contract: the page map (catalog, internal)

**Owner**: `catalog` — `packages/modules/catalog/src/backend/services/listing-page-map.ts` (new),
called from `CatalogQueryService.listProducts` when `page` is present. Internal: no port, no export.
Spec: FR-010 – FR-013, FR-040, FR-050 – FR-054. Research: R-3, R-4, R-9.

A page map exists for the **default order only** (`created_at desc, id desc`; spec FR-012): name and
price orderings are refused with `page` before this service is reached.

## 1. Key

```text
b2b:catalog:page-map:v1:<sha256 of the canonical JSON below>
```

```jsonc
{
  "channel": "<sales channel id>",
  "language": "<resolved scope language>",
  "audience": "anon" | "auth" | "org:<organization id>",   // from ctx.audience
  "categories": ["<id>", …] | null,   // #categoryTreeIds result, sorted — a tree change is a new key
  "filters": [["<attr key>", ["<value>", …sorted]], …sorted by key] | [],
  "pageSize": 24 | 48 | 96
}
```

No `order` member: there is one order. `pageSize` is one of three values (FR-040), so one listing
state has at most three maps per audience.

## 2. Value

A Redis string holding a `Buffer`:

```text
<header JSON, UTF-8> "\n" <ends: 24 bytes per boundary>
header = { "v": 1, "builtAt": "2026-12-22T10:00:00.000Z", "totalItems": 168260, "pageSize": 24,
           "boundaries": 7010 }
boundary = created_at as epoch milliseconds (int64, big-endian) ‖ product id (16 bytes)
```

- `ends` holds the sort key of the **last** product of pages 1 … P−1 (P = ceil(totalItems / pageSize)),
  capped at `PRODUCT_LIST_MAX_PAGE` − 1 = 24 999 boundaries; the last numbered page has no upper bound
  only when P ≤ 25 000 (§4).
- Milliseconds are exact: `created_at` is stored to the millisecond, a value written by SQL included
  (`packages/modules/catalog/docs/catalog.md` § *Paging and creation time*), so a boundary decoded to a
  `Date` compares equal to the stored value; equal timestamps are ordered by id.
- Size: 168 KB at 7 011 pages, 600 KB at the cap — about 2.5 × smaller than JSON text.
- Redis: `SET key value EX 1800` (30-minute hard expiry); soft age 10 minutes (FR-051).

## 3. Build

One statement over the same `where`, narrowing (`#listingNarrowing`) and filter conditions
(`#listingFilters`) as the listing's page statement:

```sql
select k1, k2, total from (
  select p.created_at as k1, p.id as k2,
         row_number() over (order by p.created_at desc, p.id desc) as rn,
         count(*) over () as total
  from products p where <the listing's conditions>
) t where (rn % :pageSize = 0 and rn < :pageSize * 25000) or rn = total
```

`totalItems` is read from any returned row; `ends` keeps the rows with `rn % pageSize = 0 and
rn < total`. The row with `rn = total` is returned only so that a listing shorter than one page still
yields its total. An empty listing returns no row: `totalItems = 0`, no boundary. The `raw()`
fragments are created in the expression that executes the statement (this module's rule,
`catalog-query.service.ts` § "The `raw()` keys are created here").

**Which EntityManager**: every build — inline or detached — runs on a **fresh fork from the cradle's
`emFactory`**, never on the request's `em`, which is cleared when the response is sent. The listing's
inputs (channel, language, audience, category ids, filters, page size) are captured as plain values
before the request returns; the build holds no reference to the request scope.

## 4. Read page N

Given `ends` (length B) and P:

- `N > P` (or P = 0 and N ≥ 2): no statement unless §5's corrective rebuild applies; answer `data: []`
  with `pageInfo` (FR-043).
- Lower bound (N ≥ 2): strictly after `ends[N−2]`; upper bound (N ≤ B): up to and including
  `ends[N−1]`. With `lo = ends[N−2]`, `hi = ends[N−1]`:

```sql
… and (p.created_at < :lo_at or (p.created_at = :lo_at and p.id < :lo_id)) and p.created_at <= :lo_at
  and (p.created_at > :hi_at or (p.created_at = :hi_at and p.id >= :hi_id)) and p.created_at >= :hi_at
order by p.created_at desc, p.id desc limit 2 * :pageSize + 1
```

  The plain `created_at` range predicates are **required**: without them the planner cannot use
  `products_created_at_index` for the bounds (research R-3: 650 – 780 ms against 1 – 4 ms).
- The page-side twins (`#availableAmong`, `filters.passes`) and the summaries (`#listingPricesFor`,
  `#listingCardReadsFor`, `toSummary`) run as on the cursor path.
- `pagination.cursor` = the keyset cursor of the page's last row (`keyset.of`, `encodeObjectCursor`);
  `hasMore = N < P`, or, at N = 25 000 with more products, `true` with the cursor — the products after
  the last numbered page are reached by that cursor (spec edge case).

## 5. Freshness, correction, concurrency, loss

**Getting a map for a key** (one function, every path below goes through it):

1. **In-process coalescing — always.** A process-wide `Map<key, Promise<map>>`: a request that finds a
   build in flight for its key awaits that promise. This holds with or without Redis.
2. **Fresh map** in Redis (age ≤ 10 min) → use it.
3. **Stale map** (age > 10 min) → use it, and start one **detached** rebuild if the cross-process lock
   `b2b:catalog:page-map:lock:<hash>` (`SET NX PX 30000`, value = a random token) is won.
4. **No map, lock won** → build inline, store, release the lock (delete only if the token is still
   ours).
5. **No map, lock held by another process** → poll the key every 100 ms for at most **3 s** (the
   measured build is 1.8 – 2.8 s); found → use it; not found → build inline **without storing**.
6. **Redis unavailable or erroring** → the process's **fallback cache**: a byte-bounded LRU of maps
   this process built (16 MB per process, entries valid for the 10-minute soft age), filled on every
   build, read only while Redis errors. A miss builds inline. `warn` at most once per minute (FR-053).

**Per-process build limit**: at most **2** builds run at once per process (inline and detached
together); a request that needs one waits for a slot at most **5 s**. Then **page 1** is answered by the
listing's ordinary first-page read, without `pageInfo` (exactly the answer without `page`: products,
cursor, `hasMore`), so a shopper never loses a listing that opens today; **page N ≥ 2** has no such
read to fall back on and fails `429 RATE_LIMITED`
with `Retry-After: 10`, raised the way the platform's limiter raises it (the header set before the
error, `packages/platform/src/http/error-envelope.ts`). A detached rebuild that finds no slot is
skipped, not queued — the stale map keeps serving. No new error code.

**Corrective rebuild** (FR-052), at most **once per key per 60 s** (`SET NX EX 60` on
`b2b:catalog:page-map:fix:<hash>`; in-process while Redis errors):

| Trigger | Action | When the minute's rebuild is spent |
| --- | --- | --- |
| the read returns > 2 × pageSize rows | rebuild inline, store, read again | answer the first 2 × pageSize rows, `warn` |
| N ≥ 2, N ≤ P, the read returns no row (bulk unpublish) | rebuild inline, store, read again with the new map | answer `data: []` with the map's `pageInfo` |
| N > P of a map older than 60 s | rebuild inline, store, answer from the new map | answer `data: []` with the map's `pageInfo` |

So requests for far pages (`page=24000`) force at most one rebuild per key per minute, and a map younger than
a minute is never rebuilt for being overshot. The storefront answers "not found" for an empty page
N ≥ 2 as for N > P (spec FR-003), so a spent bound never yields a `200` empty page.

**Memory budget** (FR-054): page maps may hold at most **64 MB** of the Redis they share with BullMQ.
Every store does `INCRBY b2b:catalog:page-map:bytes:<10-minute bucket> <size>` (bucket `EX 2400`) and
first reads the current and previous three buckets (`MGET`); when their sum plus the value exceeds the
budget, the map is **not stored** (kept in the fallback cache only) and `warn` is logged once per
minute. The sum over-counts (a rewritten key counts twice) and keys live at most 30 minutes, so it is
an upper bound on what the maps hold. Why a budget at all: BullMQ needs Redis' `noeviction` policy, so
Redis will never evict a map to make room for a job; the budget is what keeps the queues' headroom.
A constant, not a setting (spec *Out of scope*); the operations page states it (FR-061).

**Shutdown**: on the server's `onClose`, the service stops starting detached rebuilds, awaits those in
flight for at most 5 s, then abandons them — their lock expires by itself (30 s) and the old map, if
any, keeps serving other processes. Inline builds belong to in-flight requests and end with them.

| Other situation | Behaviour |
| --- | --- |
| The build statement fails | the listing request fails as any failed listing read does today; a detached rebuild's failure is logged and the stale map kept |
| A value with another `v`, a header that does not parse, or a size mismatch | treated as absent |
| `totalItems` differs from what pages now hold | expected within FR-051's bound; `pageInfo` reports the map's figures |

No event invalidates a map (research R-9).

## 6. Invariants (tested)

1. With a fresh map, every visible product is on exactly one page N ∈ [1, P], and pages 1 … P−1 hold
   exactly `pageSize` products.
2. After k insertions and d deletions, every visible product is on exactly one page; no page holds more
   than `pageSize + k` products before the overflow rule applies.
3. A map built for `org:A` is never read for `org:B`, `auth` or `anon` (key test + integration test with
   an allow-listed product).
4. Page reads issue no statement without both bounds except page 1 (upper only) and the last page
   (lower only).
5. N concurrent requests for one cold key in one process run one build; with the lock held elsewhere
   they wait at most 3 s; no process runs more than 2 builds at once.
