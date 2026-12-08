# Quickstart walk, Phase 11 re-walk (T099)

Tip 04cf59e0ae (feat/193-product-visibility-rules, merged with `master`). 2026-12-01. Walk run by QA against a
**fresh `pnpm run setup` database** (4 min 42 s including `build:packages`), with the Phase 11 stack: own
Postgres 16, Redis 7.4.12 and Meilisearch 1.11 containers, the API as `BACKEND_ROLE=api` and a separate
`worker:dev` process (the strict case: the worker has to drain `search.index_sync` and revalidate the
storefront by itself), storefront dev server and admin dev server. The storefront resolved to channel X through
`SALES_CHANNEL_HOST_MAP=127.0.0.1=x` and `BACKEND_BASE_URL=http://127.0.0.1:…` (see doc gap 2).

Method: the quickstart's steps driven through the admin and public HTTP APIs by a script (the same calls the
screens make), with the storefront pages fetched from the running storefront. The browser was used only to load
the two configuration screens (`/product-visibility`, `/product-visibility/website-rules`) in headless Chromium:
both render the walk's data and raise no console error. The screen-level interactions (dialogs, wording, clipping)
were walked in `quickstart-walk-p10.md` and are not re-driven here; nothing in Phase 11 touches them.

Fixture: currency A = PLN (the base book), B = EUR (a regular everyone book bound to channel X, activated).
Channel X created (`x`, EUR and PLN). Boolean-like attribute "flag F" is a select `yes` / `no`. Roles rep-domestic,
rep-export, manager, rep-unrestricted (each `rfqs:handle`), catalog-clerk, ops-admin (`*`), platform administrator.
Products: P1 A>0, P2 B>0, P3 both>0, P4 A=0, P5 unpriced, P6 configurable (variant S A-priced, variant M
unpriced), P7 (A>0, flag F no), then P8, P10, P11, P12 created during the walk, P9 (flag no).

## Results

| Step | Result | Evidence |
|---|---|---|
| US2-1 module on, config reachable, roles listed | PASS | module switched on by `POST …/modules/product_visibility_rules/activation`; overview lists the four mappable roles as "sees no products" before mapping, `ops_admin` and platform admin as not mappable; screen loads in 2.7 s |
| US2-2 categories domestic (PLN>0), export (EUR>0), management (both ≥0) | PASS | 3 × 201, 0.04–0.07 s each |
| US2-3 designation: B book on X; non-qualifying books | PASS | `PUT designations/EUR` 200; screen "B everyone X · Channel X · In force". Draft and customer-group refusal re-covered by `configuration.test.ts` in p10, not re-driven |
| US2-4 mappings (category ×3, unrestricted ×1) | PASS | 4 × 200; role list shows each mapping |
| US1-1 rep-domestic list, variants, B-only URL, global search | PASS | 6 products (P1, P3, P6, P7, P8, P10 at that moment), `visibility: {restricted, categoryName: domestic}`; variants of P6: `QA-P6-S` only (platform admin: both); `GET` of B-only P2 `404 PRODUCT_NOT_FOUND`; admin global search for `QA-P` returns no B-only product |
| US1-2 manager, rep-unrestricted, ops-admin, platform admin | PASS | manager 8 (A=0 P4 included, unpriced P5, P9 not); rep-export 2 (P2, P3); the three unrestricted callers 10 of 10, no `visibility` key; every list `private, no-store` |
| US1-3 B row change reaches the export user (budget 60 s) | PASS | P2 EUR row to 0 and back: list followed on the first read after the write (< 0.2 s) |
| US1-4 designated book's end date in the past | PASS | export list empty on the next request; overview `{"inForce":false,"reason":"outside_schedule"}`; X membership 5 before and after |
| US1-5 designate another B book (budget 150 s) | PASS | export user: new answer `P2,P3` at +0.5 s; membership of X constant (5) at every sample (the rule has no B condition, so no flicker case exists here; `website-rule-timing.test.ts` covers it) |
| US1-6 FR-094 price-book rows as rep-export | PASS | `GET rows` lists P2, P3 only (hidden P7 zero row absent); `rowCount` 2 for the export user, 3 for the platform admin; `dryRun` replace reports only visible changes; real replace by rep-export leaves `QA-P2,QA-P7` (hidden row kept, visible P3 deleted); `rowCount` 1 afterwards equals what the export listed; the same replace by rep-unrestricted leaves `QA-P2` only |
| US1-7 FR-085 CSV as rep-domestic | PASS | `export/products.csv`, `import/products`, `export/stock.csv`, `import/stock` all `403 FORBIDDEN`; rep-unrestricted `export/products.csv` 200, `import/products` 400 (body validation, not 403); module off: rep-domestic export 200. Stock endpoints for the unrestricted role answered 403 only because the QA role had no inventory permission (fixture), not the module |
| US4-1 rule "flag F AND price in A > 0", attach to X, preview, confirm | PASS | preview `join 1, leave 4` (P3 joins; P2, P4, P5, P7 leave; P1 stays) |
| US4-2 storefront on X shows exactly the members | PASS | `/en/catalog`, `/en/search?q=QA`, type-ahead and the public listing all showed `P1, P3` after the confirm and `P1, P3, P6` after P6 was priced; non-members never listed |
| US4-3 manual add / remove on governed X; new product meeting the rule | PASS | `PUT` / `DELETE …/sales-channels/x/product/:id` `409 CHANNEL_MEMBERSHIP_GOVERNED` naming the rule; P8 (priced after creation) admitted 7.3 s after its price row, P10 11.1 s, P11 12.8 s, P12 26.9 s; unpriced / flag-off products (P8 and P10 before pricing, P9 throughout) never on X and never in X's search or type-ahead |
| US4-4 connector-shaped `applyScopes` | BLOCKED in a running app (no connector). Integration tests run instead | `pending-admission-values.test.ts` + `admission.test.ts`: 2 files, 33 tests green on the walk's own Postgres + Redis |
| US4-5 archive a member / deactivate another (FR-079) | PASS | archive P8 and deactivate P10: both vanished from storefront list and type-ahead on the next request, left X's membership 28.7 s later, still absent 30 s after that (not re-admitted) |
| US4-6 zero-channel exception (default channel governed too) | PASS | rule attached to X and the default channel (preview X 0/0, default 0/6); new product P12 ended on **no** channel, admin `GET` 200; admitted to both after 26.9 s |
| US4-7 detach (FR-058) | PASS | membership unchanged; manual add `201` and remove `200` on the detached X |
| US4-8 (T103) rule editor flow | PASS (API level) | `PATCH` of an attached rule's definition `409 WEBSITE_RULE_PREVIEW_REQUIRED`; a `change` preview with `If-Match` shows `join 1, leave 0` and X's membership is unchanged while it is open; confirm applies it (P4 joins); a second preview with the stale `If-Match` `409 VERSION_CONFLICT`. See doc gap 5 for the rename case |
| Off state | PASS | off: rep-domestic list 11 of 11 (7 when on), `no-store` kept, overview `503 MODULE_DISABLED`, manual add to the governed default channel `201` (`409` when on), rep-domestic CSV 200; on: configuration back (3 categories), restriction back, worker logged "website rule reconciled after the module was switched off or on" |
| Gated section (spec 192) | NOT RUN | gated on spec 192 |

## FR-061 / SC-005 on the queued search index

Redis, Meilisearch and the worker were up for the whole walk.

- **A product that leaves a governed channel never appears in storefront search or type-ahead after the commit.**
  Round 1 (rule attached to X holding P1, P2, P4, P5, P7; P3 not on X): a poller on the public listing and
  type-ahead every 200 ms saw P2, P4, P5, P7 gone from type-ahead 0.08 s and from the listing 0.5 s after the
  confirm answered. Round 2 (detach, re-add the four by hand, wait until indexed, attach again) with queries issued in a
  tight loop starting at the instant the confirm answered: **0 of 48** queries returned a leaver, including the
  first one at +0.00 s. Archive / deactivate eviction: 0 of 76 samples showed an evicted product. The index still
  held the documents at those moments (the drain removes them behind the commit): the live membership check is what
  hides them, as designed.
- **Admitted products appear within 5 minutes.** P3 (rule confirm, joins) searchable and in type-ahead 1.5 s after
  the confirm. P8 / P10 / P11 / P12: member 7–27 s after their price row, in the API listing and type-ahead 0.2–0.3 s
  after membership. The storefront pages themselves (`/en/catalog`, `/en/search?q=QA`, warmed first) showed P11 12.8 s
  after its price row, together with the API: no stale cached page (this closes p10 observation 2).
- **Worker.** Started with the API already up: `queue job completed` ticks for `search.index_sync` every 10 s,
  22 `index sync pass finished` lines, `poisoned: 0`, `pending: 0`, largest `oldestPendingAgeMs` 1 274 ms; Redis
  `search:index_sync:pending` and `:poison` empty at the end. **No error line from the worker in 8 538 lines**; one
  `WARN queue job stalled` for `assets_library.retention.sweep` came from the first worker process that crashed at
  boot (bug 1) and was replaced.
- Integration stand-in: `test/integration/search/index-sync-queue.test.ts` 26 / 26 green against the walk's
  Redis and Meilisearch.

## SC-006

Scripted, stopwatch from the first configuration read (overview) to the confirmed website-rule preview: three
categories, designation, four role mappings, rule, attach preview, preview ready, confirm: **1.0 s**
(preview computed in 0.36 s on 6 products), about 14 requests. This is the same shape as the p10 scripted run (4.5 s,
browser); the screen interactions were not re-driven, so the human estimate stays at p10's **about 1.5 to 2.5 min,
target < 5 min: met**. Phase 11 adds nothing to the configuration path (the confirm still returns 202 at once;
the index follows behind it).

## Bugs and observations

1. **Concurrent first boot of the API and the worker can crash the worker** (outside 202, pre-existing). Starting
   `BACKEND_ROLE=api` and `worker:dev` within the same second on a fresh database crashed the worker with
   `UniqueConstraintViolationException … cms_block_sales_channels_pkey`
   (`google_analytics` `ensureCookieConsentBlock` -> `CmsBlockSeedService.ensureSeededBlock`). Restarting the worker
   after the API was listening was clean. Repro: fresh `pnpm run setup`, start both at once. Operators who start
   the tiers together will meet it once; the docs do not say to start the API first.
2. LOW, log noise: while the module is off every call to its screens' API (`503 MODULE_DISABLED`) logs
   `ERROR: server fault` with a stack. Expected status, error-level line.
3. NOTE: an API-only process (`BACKEND_ROLE=api`) logs the `searchIndexSyncNoWorker` warn at every boot even when a
   worker process runs elsewhere (it cannot know). Documented as "no workers", but an operator with a proper split
   will read it as a fault.
4. NOTE: `quickstart.md` step 1 expects to see "Two currencies active"; a fresh setup has about 50 active currencies
   (the screen offers "Show other currencies (50)"). Cosmetic.

## Doc gaps

1. **`quickstart.md` prerequisites predate Phase 11.** They name `pnpm run setup` and `pnpm run dev` only. Nothing
   says that Redis (>= 6.2, one database per deployment), Meilisearch and a process in the worker role are now
   needed for the storefront half (US4 steps 2 – 6 are unobservable without them). `pnpm run dev` co-locates the
   workers (`queue-consumers.md`), so the default path works; a split needs `worker:dev`.
2. **No quickstart step makes the storefront resolve to channel X.** `NEXT_PUBLIC_SALES_CHANNEL_CODE` does not select
   the channel; the storefront takes it from the host the backend sees (`SALES_CHANNEL_HOST_MAP`, a host that is not
   the default channel's). I had to set `SALES_CHANNEL_HOST_MAP=127.0.0.1=x` in the backend env and point the
   storefront's `BACKEND_BASE_URL` at that host. Add this to the prerequisites.
3. `docs/docs/operations/queue-consumers.md` says an instance has no watch-mode worker and describes
   `worker:dev` as "tsx watch"; the repository's `backend` has `worker:dev` (`node scripts/dev.mjs src/worker.ts`,
   the esbuild loop), and the repository root has no `worker` script (only `pnpm --filter backend run worker`).
   The page's checkout commands are right; the sentence about watch mode is not.
4. The operator steps in `0.114.0.md` and `modules/search.md` were otherwise **sufficient**: a worker process,
   `STOREFRONT_BASE_URL` and `REVALIDATE_SECRET` in the worker's environment (both are in `backend/.env.example`,
   so the worker had them), Redis 7.4 standalone, one Redis for the walk. Not exercised: the worker without the
   two settings (documented `warn`), Redis < 6.2, two deployments on one Redis.
5. Quickstart US4-8 "save the rule from a second tab in between" only conflicts if the second tab changes the
   **definition**: a rename-only `PATCH` leaves the rule's `version` at 1, so the first tab's preview and confirm
   still go through. State that the version counts definition changes.

## Not covered

Spec 192 gated steps; a real connector for US4-4 (integration tests instead); screen-level interactions of the
admin (dialogs, wording, mobile widths, the rule editor as a browser flow, a second browser tab); the worker
started without `STOREFRONT_BASE_URL`; the co-located default (`pnpm run dev` with no separate worker); the
production build of the storefront (dev server used); SC-008 at 50 000 products (measured in Phase 11, T117).
