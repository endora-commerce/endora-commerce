# Quickstart: Quote conversion line consolidation

## Prerequisites

```bash
bash scripts/setup-worktree.sh          # once per worktree
pnpm run build:packages                 # after every package edit (AGENTS.md § Stack)
pnpm run dev:infra:test                 # Postgres/Redis/Meilisearch for the integration files
```

Do not run `pnpm --filter backend run test` or `pnpm -r run …`. Run only the files below.

## Targeted runs

```bash
MOD=@endora-commerce/mod-quote-requests
ORD=@endora-commerce/mod-orders

# Unit (no services)
pnpm --filter $MOD exec vitest run src/backend/services/conversion-consolidation.test.ts \
  src/backend/consolidation-setting.test.ts src/backend/services/quote-request-audit-sentinels.test.ts
pnpm --filter $ORD exec vitest run src/backend/domain/quote-line-groups.test.ts \
  src/backend/domain/quote-request-source.test.ts src/backend/domain/quote-commitment.test.ts

# Integration (services)
pnpm --filter backend exec vitest run \
  test/integration/quote_requests/conversion-consolidation.test.ts \
  test/integration/quote_requests/conversion-consolidation-channel.test.ts \
  test/integration/orders/place-order-consolidated-quote.test.ts \
  test/integration/orders/place-order-consolidated-groups.test.ts \
  test/integration/orders/seed-never-merges-with-consolidation.test.ts \
  test/integration/carts/quote-seeded-exemption-consolidated.test.ts

# Off-state regression: must pass UNMODIFIED
pnpm --filter backend exec vitest run \
  test/integration/orders/place-order-quote-groups.test.ts \
  test/integration/quote_requests/same-product-lines.test.ts
```

## Manual walk (local stack, `pnpm run dev`)

1. In Admin → Settings → *Quote requests*, the new row is visible and off, with an English and
   a Polish label (switch the admin language).
2. As an operator, price a quote with product X on two lines (5 in section "floor 1", 3 in
   "floor 2") at 10.00. The customer accepts it.
3. With the setting **off**, the customer converts: the basket has X × 5 and X × 3.
4. Switch the setting **on** (all channels) and convert again: the basket has one line X × 8 at
   10.00.
5. Place the order. It has one line X × 8 under "floor 1", no "floor 2" section, and the quote
   is *Completed*.
6. The quote's admin and customer views and its PDF still show two lines.
7. In the audit log, the `quote_request.convert_to_order` entry carries `itemCount: 1`,
   `quoteLineCount: 2`, `consolidateLines: true`.
