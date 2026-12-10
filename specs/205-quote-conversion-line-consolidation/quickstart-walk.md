# Manual walk record: quote conversion line consolidation (T027)

- Date: 2026-12-09
- Revision walked: `d315ebc8ff` (branch `feat/205-quote-conversion-line-consolidation`)
- Stack: `pnpm run dev` (backend 3001, admin 3002, storefront 3000) on Docker Postgres/Redis/Meilisearch/Mailpit
  (compose project `wt205-consolidation`), fresh `pnpm run setup` + `demo seed`, one platform administrator added.
- Browser: headless Chromium driven by Playwright; screenshots kept outside the repository (see "Evidence").
- Test quote (same shape for quotes A, B, C): Floor 1 = Bolts 0001 x 5 at 10.00 and Wrenches 0002 x 2 at 7.00;
  Floor 2 = Bolts 0001 x 3 at 10.00 and Bolts 0001 x 4 at 9.50. Channel `pl_retail`, buyer `buyer@demo-org.example`.
- Operator method: the quotes were created and shared through the admin API
  (`POST /api/v1/admin/quote-requests`, then `/share`), not through the create screen; every other action was
  done through the admin and storefront screens.

| # | Step | Result | Evidence |
| --- | --- | --- | --- |
| 1 | Settings row visible, off, en + pl label and description | PASS | Quote requests group shows "Consolidate matching lines when a quote converts to a basket", switch off; after the language switch "Łączenie takich samych pozycji przy przenoszeniu oferty do koszyka" with the Polish description |
| 2 | Switch on (all channels) | PASS | Saved, still on after reload |
| 3 | Offer made and shared | PASS | Quote A shared, status "Awaiting your acceptance" for the buyer |
| 4 | Quote stays split | PASS | Admin and customer views list all four lines under Floor 1 / Floor 2 |
| 5 | Quote PDF lists every line | PASS | Exported PDF text has lines 1-4 (Bolts 5, Wrenches 2, Bolts 3, Bolts 4 at 9,50) |
| 6 | Customer converts | PASS | Basket: Bolts x 8 at 10.00, Wrenches x 2, Bolts x 4 at 9.50 (3 lines); audit `itemCount 3`, `quoteLineCount 4`, `consolidateLines true` |
| 7 | Order placed | PASS | Order: Floor 1 = Bolts x 8 + Wrenches x 2; Floor 2 = Bolts x 4 at 9.50 (section kept, it still holds a line); quote Completed and still shows four lines |
| 8 | Admin "Prepare customer basket" message | PASS | en: "The customer's basket is ready; matching quote lines were merged. Basket lines: 3. ..."; pl: "Koszyk klienta jest gotowy, a takie same pozycje oferty zostały połączone. Liczba pozycji w koszyku: 3. ..." |
| 9 | Setting off, convert | PASS | Basket: four separate lines (5, 2, 3, 4); audit `itemCount 4`, `quoteLineCount 4`, `consolidateLines false` |

## Evidence

Screenshots (numbered 01-19) and the exported PDF were kept on the walking host; they are not
committed.

## Not covered

- Per-channel switch value (the walk used "All channels (default)"); covered by `conversion-consolidation-channel.test.ts`.
- The quote create screen (`RfqCreatePage`); quotes were created through the admin API.
- The Polish settings search for the term "Łączenie" matched unrelated groups (the settings search box, not this
  feature); searching "oferty", "koszyka" or the setting code finds the row.
