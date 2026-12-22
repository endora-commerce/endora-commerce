# Implementation Plan: URL redirects — migration maps, automatic address moves, a 404 log and a map tester

**Branch**: `feat/213-url-redirects` | **Date**: 2026-12-17 | **Spec**: [spec.md](./spec.md)
**Input**: `specs/213-url-redirects/spec.md`; issue #2666 (owner approval to build, 2026-12-17).
**Measured against**: `origin/master` `d7693f88`. Every file cited was read at that commit.
**Rulings** dated 2026-12-17, made on the owner's behalf; owner informed, no override (spec.md
§ *Rulings*): OQ-1 – OQ-5 as recommended, with additions
(independent switches stated in both module pages; regex-looking sources refused per row; "no rules
⇒ exactly as before"; least-recently-hit eviction resistant to floods; tester allow-list, every hop
re-checked, per-run and per-second limits). Follow-ups the same day: the two-tier eviction is
accepted; OQ-5 is amended so the channel's own storefront origin is allowed automatically, with the
crawler-file preview's guards. OQ-6 — the public per-channel map — is accepted, its rate limit made
explicit (60 per minute, burst 10), and amended after review item B1: the public map holds only
rules whose target anonymous visitors may see; every other rule is resolved by address in the
not-found branch with the visitor's session (research R-20).
R1 – R4 settled what the review revision raised: repeated-slash variants stay two hops, with proxy
collapsing as optional hardening (R1, research R-21); a live page that is also a hidden rule's
source is listed in both sitemaps (R2, research R-11); the negative cache is keyed per visitor, one
shared anonymous key, never shared with a signed-in visitor (R3); the rulings' label (R4).
**Review**: this revision answers the review of PR #2676 (blocking B1–B4, should-fix 1–17, nits) and
its re-review (S1–S6, nits), and folds in the edits spec 214 needs
(`specs/214-category-url-keys/contracts/ports-and-events.md` §7, at `1eb71b0101`).

## Summary

A new detachable module **`url_redirects`** owns redirect rules per sales channel (or all channels)
and optionally per language, with exact, prefix and segment-pattern matching, query and case
normalisation, statuses 301/302/307/308/410, and targets that are a path, an allowed `https://`
address, or an **entity** (product, category, CMS page, blog entry, any future registered type)
resolved to its current address so rules never chain.

- **Matching happens in the storefront middleware** against a per-channel **public map** the backend
  **compiles** (entity targets resolved, live-shadowed fallback rules dropped, loops removed) and
  serves with an ETag; the storefront refreshes it with a conditional GET every 15 s and matches with
  one pure function published by `@endora-commerce/contracts` (O(1) exact, bucketed patterns, no
  regular expressions). The same function filters both sitemaps, drives the import dry run and the
  simulated tester (research R-2, R-11, R-18).
- **Rules whose target anonymous visitors may not see** — and every rule of a closed channel — are
  absent from the public map in any form. They form a backend-only **lazy set**, consulted by
  address, with the visitor's session, only when a signed-in visitor's request would otherwise
  answer 404 (R-20). A closed channel's public map is empty.
- **Trailing slashes** are answered by the middleware rather than by Next, so a rule on `/x` reached
  as `/x/` — or a language rule reached as `/en/c/x/` — costs one hop; Next's own 308 is reproduced
  for every other path (R-21).
- **Product and blog former keys stay** in `catalog` and `blog` with their reservation semantics
  and `seo` gate; `url_redirects` lists and exports them read-only (R-3).
- **Category and CMS page address changes** are **observed** by `url_redirects`: it records the last
  address of each tracked entity, reconciles on the owners' existing change events and every 15
  minutes, and turns each difference into an automatic "only when not found" 308 rule to the entity.
  Durable without an outbox, and no owner emits anything new (R-8). Landing pages (#2668) join by
  registering a tracking address source (R-19).
- **Import/export** through a new `url-redirects` adapter in `import_export` with a dry run that
  reports loops, chains (with a flatten option), off-site targets, live-page shadowing and product
  redirect overrides; an applied import is undoable as a whole; keys and the export respect the
  administrator's visibility (R-16).
- **404 log and hit counts** aggregated in the storefront, ingested into Redis, persisted every five
  minutes, bounded, path-only and filtered for tokens (R-10). **Tester**: simulate against both
  tiers as a read, or run live against an allowed storefront host from a BullMQ worker with SSRF
  guards (R-9).

## Technical Context

**Language/Version**: TypeScript 5.x strict, Node ≥ 22.22.2 (repo baseline).
**Primary Dependencies**: existing only — Fastify, MikroORM (PostgreSQL), Zod, ioredis, BullMQ, the
platform Command Bus, React 19 admin with `@endora-commerce/admin-kit`, Next.js 15 storefront.
**No new runtime dependency** (R-4 rejects RE2; IDNA host comparison uses Node's `url.domainToASCII`
on the backend and `new URL()` host parsing in the storefront).
**Storage**: PostgreSQL — seven module tables (data-model.md). Redis — public maps, lazy sets,
limiter and quota counters, telemetry aggregates, one pub/sub channel. No column on another
module's table.
**Testing**: Vitest — co-located module tests (`packages/modules/url_redirects/src/**/*.test.ts`),
matcher tests in `packages/contracts/src/url-redirect-matcher.test.ts` (including a shared vector
file the storefront test re-runs), backend contract/integration suites
(`backend/test/{contract,integration}/url_redirects/`, `…/seo/`, `…/import_export/`, `…/catalog/`,
`…/cms/`), storefront tests (`storefront/test/redirects/`, middleware, lazy helper and sitemap), one
end-to-end test under `next start`, perf benches (`backend/test/perf/url_redirects/` for compile,
reconcile and import; `storefront/test/perf/redirect-map.bench.ts` for match latency and heap).
**Target Platform**: backend API + workers; storefront middleware (default runtime) and render
runtime (lazy helper in four routes, not-found reporter, sitemap); admin SPA.
**Project Type**: modular monorepo; one new module; touched owners: `packages/contracts` (schemas,
matcher, one icon, shared storefront-address helpers), `catalog` (product and category address
sources, category tracking), `cms` (tracking page source), `blog` (address source), `seo` (sitemap
filter, stale marking, helper extraction), `import_export` (adapter), `storefront`
(`next.config.js`, middleware step, map reader, lazy helper, telemetry, `/gone`, sitemap filter,
not-found reporter).
**Performance Goals**: middleware matching p95 < 1 ms added and < 40 MB heap per channel at 50 000
exact + 1 000 pattern/prefix rules (SC-001); rule change in force ≤ 60 s (SC-002); compile of 50 000
rules ≤ 10 s; reconcile pass of 90 000 tracked addresses ≤ 60 s; dry run of 50 000 rows ≤ 60 s
(SC-003); map 304 check is one Redis-free in-process lookup on the API.
**Constraints**: no backend call per visitor request except a signed-in visitor's would-be 404;
off ⇒ byte-identical storefront answers (SC-007), also with the module on and no rules (Ruling
OQ-3); no open redirect (R-6); nothing about a hidden rule — source, id, target, count or revision
movement — in any public payload (FR-022, R-20); no oracle in the lazy endpoint (FR-022b); no
personal data in the 404 log (R-10).
**Scale/Scope**: ≤ 100 000 rules per channel; ≤ 1 000 pattern/prefix rules per channel; ≤ 20 000
not-found paths per channel; ≤ 10 000 rows per tester run. Estimated ~45 backend files, ~15 admin
files, ~14 storefront files, 2 contracts files + 1 matcher, 1 module migration.

## Constitution Check

*Gate before Phase 0; re-checked after this revision — passes, with the deviations recorded under
Complexity Tracking.* Re-checked for the owner ruling OD-1 amendment (research R-22): passes with no
new deviation — one more platform-global table in the same module (I, XI), the undo is one Command
reading its own operation row, never the audit log (XIII, `specs/conventions/audit-state.md` §4),
no new permission code, palette action or dependency (IV, XVI), routes through `ctx.routes` (XVII).

| Principle | Verdict | How |
| --- | --- | --- |
| I Modular (NN) | Pass | All new state in `url_redirects`. Cross-module only through ports (`urlRedirectMapPort` to `seo`; read/command ports to `import_export`) and a contribution registry (`urlAddressSourceRegistry`, pushed by `catalog`, `cms`, `blog`), which also carries move observation (R-8): no owner emits anything new, and `url_redirects` gains no dependency on any owner. `url_redirects` reads no other module's table; product/blog former keys are read through the owners' sources. |
| II API-first | Pass | `packages/contracts/src/url-redirects.ts` (admin API, CSV row, ports, events, map and resolve schemas), `storefront-address.ts` (pure origin helpers, import-purity tested), `url-redirect-matcher.ts` (pure matcher) written first; additive only, with changesets. |
| III TDD (NN) | Pass | Each phase opens with failing tests; every FR maps to a test in tasks.md. The matcher gets a shared vector file run by contracts, storefront and backend tests, so the three consumers cannot drift; precedence is encoded there once. |
| IV YAGNI / deps | Pass | No dependency. No regex engine (OQ-2), no referrer capture, no sampling knob, no push channel to the storefront, no new event bus or outbox (R-8 uses one table and one BullMQ job), no platform surface added for a 20-line helper (R-9), no custom Node server (R-21 recommends against one). |
| V / VI / VIII | Pass | Module id `url_redirects`; tables plural snake_case; permission codes `url_redirects:*`; Command actions `url_redirect.*`; English artefacts; `check:naming`. |
| VII SEO / performance | Pass | One-hop permanent redirects for case, trailing-slash (raw and language-prefixed), encoding and query variants (R-5, R-21); repeated-slash variants take Next's own hop first (ruling R1), with proxy collapsing documented as optional hardening; 410 with `noindex`; redirected addresses removed from both sitemaps (R-11); storefront latency budget SC-001 measured by a bench before merge. The middleware gains no backend round trip; the lazy call happens only on a signed-in visitor's would-be 404. |
| IX UI reuse | Pass | Rule list on the admin-kit data table and saved views; forms with kit fields; entity target picker through the existing admin pickers / admin global search; no new primitive. Designer review of the rule form (warnings while typing) and the tester report. |
| X Queues | Pass | `url_redirects.compile` (de-duplicated per channel), `url_redirects.reconcile` (one de-duplicated job per entity type draining a Redis set of pending ids, plus the 15-minute pass; one Command per page of moves), `url_redirects.test_run`, `url_redirects.maintenance` (telemetry persistence every 5 min, daily purge) are BullMQ workers through `ctx.worker`; producers only enqueue. |
| XI Tenancy (NN) | Pass | All tables platform-global (`@GlobalEntity`), classified; rules are channel configuration matched before any session exists (R-14). Workers under `enterSystemScope(reason)`. The lazy endpoint (R-20) runs in the visitor's ordinary storefront context, so audience rules apply through the owners' own reachability checks. No "no-organization" path is introduced — no tenant-scoped data is touched. |
| XII Channel scoping (NN) | Pass | Every rule carries its channel (or all); the map and lazy endpoints resolve the request channel and fail closed (empty map, `none`); entity availability is decided by owners through the membership accessor. Cross-channel tests (T033, T037, T037a): a rule of channel A is never in B's map nor answered by B's lazy endpoint; unresolved channel ⇒ empty. |
| XIII Command Bus (NN) | Pass, one stated exception | Every rule, import, undo, automatic record/purge, dismissal, live test run and its cancel is a Command (R-15); a simulate run is a read. Exception: hit counters, not-found aggregates and known-address observations are telemetry or derived state written without a Command — recorded in the audit-coverage ledger with the reason. The hit counters use a raw `update` that leaves `version` alone. |
| XIV Entity-agnostic | Pass | Entity targets and automatic moves are entity-type agnostic (one registry; an open `entityType` string). |
| XV Untouched core | Pass | No deployment names; an overlay can register an address source, tracking or not. |
| XVI Palette | Pass | Four actions (rules, new rule, not-found log, tester). |
| XVII Toggleable (NN) | Pass | Deactivatable, default on (OQ-3). Off ⇒ map endpoint `503 MODULE_DISABLED` ⇒ storefront drops its map (on that answer only) and the rule step is skipped; lazy endpoint 503 ⇒ plain 404; `/gone` ⇒ 404; telemetry refused; workers and subscribers gated; back on ⇒ reconcile re-baselines without creating rules; `seo` filter degrades to none; import/export entity withdrawn; admin absent; nothing deleted. An owner module off ⇒ its entities are unknown, never purged. Product/blog redirects unaffected (R-7). Off-state tests per surface. |

*Performance & Scale Targets*: no target of the constitution is affected adversely; the storefront
latency target is protected by SC-001's bench, which gates the storefront phase.

## Decisions (summary of research.md)

| # | Question | Decision |
| --- | --- | --- |
| R-1 | New module or `seo` | New `url_redirects` module: separate domain (routing, not metadata), own switch, no binding to `catalog`/`cms`. |
| R-2 | Where matching happens | Storefront middleware, from a backend-compiled per-channel public map with ETag + 15 s conditional refresh; O(1) exact; no backend call per request. |
| R-3 | Product/blog redirects | Not migrated (key reservation, per-request audience, `seo` gate); listed and exported read-only. |
| R-4 | Patterns | `exact`, `prefix`, segment `pattern` (`*`, trailing `**`); ≤ 8 wildcards, ≤ 1 000 per channel; no regex. Precedence is one total order stated once, in `contracts/storefront-map.md` §3.1. |
| R-4a | Regex-looking sources | Refused with `URL_REDIRECT_SOURCE_REGEX_NOT_SUPPORTED`, in the form and per import row (Ruling OQ-2). |
| R-5 | Normalisation | One function: decode/re-encode, collapse slashes, drop trailing slash, case-insensitive by default with captures keeping the visitor's spelling; query ignore (tracking kept) / pass / match (subset). |
| R-6 | Open redirect | Path targets cannot become `//` or `/\`; absolute targets `https` only, host = a channel storefront host or the allow-list; storefront re-validates every `Location`. |
| R-7 | Off-state | As never installed; the storefront drops its map only on `503 MODULE_DISABLED` and keeps it through outages; existing product/blog redirects unchanged (they follow `seo`). |
| R-8 | Automatic redirects | Observed through the address-source registry against a known-address table; reconciled on the owners' change events (ids accumulated in a Redis set, never dropped) and every 15 min; one Command per reconcile page; at the rule cap, an `automatic_overflow` warning and a retry; "only when not found" 308 entity rules; A→B→A safe; moved path targets flagged; nothing purged while an owner is off; no owner emission, no owner dependency; open to landing pages. Command hooks rejected (they need `dependencies` on every owner; outbox data is ids only). |
| R-9 | Tester | Simulate (both tiers; a read — no Command, nothing persisted, `:read`) and live (worker, Command, `:write`). Live may call the channel's own configured storefront origin automatically (the crawler-file preview's rule: setting/env rung only, origin only, no private-address refusal; the address is `settings:write`-only) and hosts on the `settings:write` allow-list through the platform `outboundFetch` guard; every hop re-checked; no cookies/credentials except the tester's basic auth to the starting origin; 10 s / 64 KiB per request (the capped read is the tester's own copy); ≤ 10 hops; per run ≤ 10 000 addresses / 50 000 requests, one live run per admin and two per instance; ≤ 5 req/s per host. Shared pure helpers `storefrontOriginOf` / `pickStorefrontAddress({ setting, env })` extracted from `seo` (values in, import-purity tested). |
| R-10 | 404 log | Storefront aggregation → Redis → Postgres every 5 min; path, hits, first/last seen only; exclusions on the logical path (reserved segments, `@`, secret-looking segments); ≤ 20 000 per channel with least-recently-hit eviction (single-hit first); ≤ 2 000 new paths per window, direct callers ≤ 200 per IP and ≤ 500 together; log switch as a middleware-stamped header; flush via `waitUntil` / `after()`; 90-day retention; promote to rule. |
| R-11 | Sitemaps | Both sitemaps omit the sources of **public** rules only — the backend through booleans from `urlRedirectMapPort.redirectSources`, the storefront through the public map; a live page that is also a lazy rule's source is listed in both (ruling R2), so no sitemap shows where a hidden rule sits; `seo` marks stale on rule and map changes. |
| R-12 – R-19 | Chains/loops (same-platform targets checked on their host's channel; moved path targets served in one hop), statuses (`/gone` behind an internal header), tenancy, Command Bus, CSV (`readCsvCell` round trip; caller visibility), admin surfaces, matcher location, address sources | See research.md. |
| R-20 | Hidden targets, closed channels (OQ-6 as amended after B1) | Public map holds only rules with anonymously visible outcomes; the rest form a backend-only lazy set; on a signed-in visitor's would-be 404 the route asks `POST …/resolve` **by path** with the session; one `none` for every negative; limiter 60/min burst 10 on IP **and** session (both buckets must have room); 60 s negative cache keyed per visitor (one anonymous key; never shared with a signed-in visitor, ruling R3); answer floor sized from the measured `visibleAddress` p99. Closed channel ⇒ empty public map, with four stated limits. |
| R-21 | Trailing slash vs Next | `skipTrailingSlashRedirect: true`; a trailing-slash path is parsed and matched without its slash, language included, and Next's 308 is reproduced only after the rule step. Repeated slashes and backslashes: two hops (ruling R1); nginx collapsing documented as optional hardening. Two accepted two-hop cases with spec 214 (recompile window; trailing slash on a route-redirected key). |
| R-22 | Undo of a bulk delete (owner ruling OD-1) | The bulk delete writes a `url_redirect_operations` row with its `RevertRecord[]` in the same Command; `POST …/operations/:id/undo` restores per rule for 180 days, in `created_at`, `id` order under advisory locks on the folded natural keys — a re-created key (exact, or folded on a case-insensitive channel, owner ruling OD-2), a loop, a chain or a rule a save would refuse today is a conflict, the rest are restored; a retry considers only records never restored; `url_redirects:write`; no undo for bulk enable/disable or single-rule writes. |

## Project Structure

### Documentation (this feature)

```text
specs/213-url-redirects/
├── spec.md
├── plan.md               # this file
├── research.md           # R-1 – R-21
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── admin-api.md
│   ├── storefront-map.md
│   ├── events-and-ports.md
│   └── csv-format.md
├── checklists/requirements.md
└── tasks.md
```

### Source Code

```text
packages/contracts/src/
├── url-redirects.ts                  # Zod: admin API, CSV row, ports, events, map + resolve schemas, UrlAddressSource
├── url-redirect-matcher.ts           # pure matcher, normalisation, target validation, trailingSlashRedirect, notFoundPathAdmissible (no zod import)
├── url-redirect-matcher.vectors.ts   # shared test vectors (contracts, storefront, backend)
├── storefront-address.ts             # storefrontOriginOf, pickStorefrontAddress({ setting, env }) — pure, shared with seo
└── admin-actions.ts                  # + 'Signpost' icon

packages/modules/url_redirects/       # new package @endora-commerce/mod-url-redirects
├── src/manifest.ts                   # permissions, settings, actions, activation, errorCodes, edges
├── src/backend/index.ts              # registerModule: services, ports, registry, routes, workers, subscribers
├── src/backend/entities/             # rule, channel state, import, not-found path, test run/result, known address
├── src/backend/commands/             # url_redirect.* Commands
├── src/backend/services/             # rule service, validator, graph check, compiler, map store, lazy resolve, reconcile, telemetry, tester, maintenance
├── src/backend/workers/              # compile, reconcile, test-run, maintenance
├── src/backend/routes.admin.ts, routes.storefront.ts
├── src/migrations/                   # one migration, scaffolded
├── src/admin/                        # rules list/form, not-found log, tester, imports, channel status
├── i18n/{en,pl}.json
└── docs/url-redirects.md             # + docs/i18n/pl/…/modules/url-redirects.md

packages/modules/catalog/             # product + category (tracking) address sources over spec 214's category-storefront-paths.ts; manifest edge
packages/modules/cms/                 # cms_page tracking address source (descendants via includeDependents); manifest edge; docs
packages/modules/blog/                # blog_post + blog_category address sources; manifest edge
packages/modules/seo/                 # sitemap filter via urlRedirectMapPort.redirectSources; stale marking; helper extraction; manifest edge; docs
packages/modules/import_export/       # url-redirects adapter; manifest edges; permission list in routes.ts; docs

storefront/
├── next.config.js                    # skipTrailingSlashRedirect: true; /cms slash entry (R-21)
├── middleware.ts                     # trailing-slash step, redirect step, internal headers (stamp + strip)
├── lib/redirects/redirect-map.ts     # map reader (createChannelCache terms, 15 s, conditional GET, drop on MODULE_DISABLED only)
├── lib/redirects/lazy-resolve.ts     # notFoundOrRedirect: signed-in only, negative cache, forwarded client IP
├── lib/redirects/telemetry.ts        # hit + not-found aggregators, flush via waitUntil / after()
├── app/gone/page.tsx                 # 410 page (noindex), only behind x-endora-gone
├── app/not-found.tsx                 # not-found reporter, only when x-endora-not-found-log is set
├── app/(catalog)/c/[slug], app/(catalog)/p/[slug], app/blog/[[...slug]], app/(content)/[...slug]
│                                     # notFound() → notFoundOrRedirect()
├── app/sitemap.ts                    # filter through the public map, fetched per generation
└── app/reserved-segments.ts          # + 'gone'
```

**Structure Decision**: one new module package under `packages/modules/url_redirects` (layout per
`AGENTS.md` repo map: `i18n/` and `docs/` at the package root, tests beside their subjects), plus
small, owner-local changes in the five touched modules and the storefront. Generated artefacts
(`composer:generate`, `manifests:generate`, `pnpm install --lockfile-only`) are regenerated and
committed in the same merge request that adds the package.

## Phases (for `/speckit.tasks`)

`tasks.md` is authoritative for the task order and the split into pull requests (PR-1 – PR-10) and
for the release gate. The list below is the design-time outline it was generated from.

Each phase opens with failing tests and ends with typecheck, lint, the targeted tests and, from
Phase 2 on, `pnpm --filter '!backend' run test` for the touched packages.

1. **Contracts and matcher** — schemas, matcher (total order, captures in the visitor's spelling,
   `trailingSlashRedirect`, `notFoundPathAdmissible`), vectors, icon, pure storefront-address helpers.
2. **Module skeleton and rules** — manifest, migration, entities, rule Commands, validator, graph
   check, admin API, permissions, palette, settings, i18n, off-state test for API and admin.
3. **Compiler, map and lazy endpoint** — address-source registry, `catalog`/`cms`/`blog`
   contributions, compile worker with the two tiers, Redis store + pub/sub, map endpoint (ETag/304),
   lazy resolve endpoint with its limiter, channel status. Cross-channel tests. Compile bench.
4. **Storefront** — `skipTrailingSlashRedirect` and its reproduction, map reader, middleware step,
   internal headers, `/gone`, lazy helper in the four routes, hit counter. **Gate**: SC-001 bench
   under `next start` of the standalone build; SC-007 byte-identity test (trailing-slash variants
   included) with the module off and on with no rules.
5. **Sitemaps** — `seo` filter through `redirectSources` + stale marking, storefront sitemap filter,
   SC-005 fixture.
6. **Admin UI** — rules list (filters incl. read-only product/blog keys and the tier), rule form with
   live validation and warnings, channel status. Designer review.
7. **Import/export** — port implementations, `import_export` adapter, dry run report, flatten, undo,
   `readCsvCell` round trip, administrator visibility; perf at 50 000 rows (SC-003).
8. **Automatic redirects** — tracking sources (`catalog` categories, `cms` pages with descendants),
   known-address table, reconcile worker (event-driven and periodic, baseline mode), automatic
   Commands, purge that skips absent owners; Story 4 tests including a dropped event.
9. **Telemetry and 404 log** — storefront aggregators and reporter, telemetry route with quotas,
   maintenance persistence and trimming, not-found admin screen with promote/dismiss.
10. **Tester** — simulate route (a read), live worker with SSRF guard, results CSV, tester screen.
11. **Documentation** — module page en + pl; updates to `catalog`, `cms` (remove "no automatic
    redirect"), `seo`, `import_export`, `sales_channels` pages; upgrade note (module on by default,
    OQ-3; `TRUSTED_PROXY_*` prerequisite; `/gone` and a CMS slug `gone`; trailing-slash behaviour).

12. **Undo of a bulk delete** (owner ruling OD-1, research R-22) — operation table and migration,
    the bulk delete writing it, the undo Command and routes, the inline Undo and the *Bulk deletions*
    sub-page, purge in the maintenance job. Its own PR (PR-10), before the series merges.

Phases 1–5 are the MVP (Stories 1, 3, 8); 6–7 complete Story 2; 8–10 are Stories 4, 6, 7; 12 is
Story 9.

## Risks

- **Middleware runtime memory** (R-2 runtime note): measured in Phase 4 before merge; fallback is
  `runtime: 'nodejs'` for the middleware, decided only on the measurement.
- **Reproducing Next's trailing-slash redirect** (R-21): a difference in status, `Location`,
  `Refresh` header or body would break SC-007 for every trailing-slash address of the shop. Held by
  the identity test and the end-to-end test against `next start`; a Next upgrade re-runs both (the
  test names the Next version its vectors were taken from).
- **Lazy timing side channel** (R-20): the floor is sized from the measured p99 of the owners'
  `visibleAddress` (bench T040b, at least 50 ms), so only the slowest 1 % of reads can differ, and
  only to a signed-in caller inside the rate limit. Residual accepted; the bench re-runs when a
  source changes.
- **Telemetry and resolve without `TRUSTED_PROXY_*`**: the storefront's flush is treated as a direct
  caller (200 new paths per window) and the resolve limiter applies per session only. Documented as
  a deployment prerequisite beside the `X-Forwarded-For` one.
- **Synchronous import of 100 000 rows** (R-16): measured in Phase 7; fallback is a worker behind
  the same port.
- **Reconcile cost** (R-8): measured by the reconcile bench; at 90 000 tracked addresses a pass must
  stay under 60 s, else the interval lengthens (the guarantee is restated, not dropped).
- **`not-found.tsx` rendering statically** for some unmatched routes: the reporter reads request
  headers, which makes the boundary dynamic; a test asserts the report for the CMS catch-all and for
  a route-level `notFound()`. If a path class is found that never renders dynamically, it is listed
  in the module page as not logged.
- **Spec 167 interplay**: language rules are keyed by logical path, so a prefix switch does not
  orphan them; raw-path rules are the operator's literal addresses and are not rewritten by a prefix
  switch (documented).

## Follow-ups (not in this feature)

- Filter `llms.txt` page lists through the same matcher (R-11).
- Referrer hosts in the 404 log (R-10).
- #2667 sitemap index: keep the redirect filter as a step of the rewrite.
- #2668 landing pages: register a tracking address source.
- If a third caller needs a capped body read, move it into `@endora-commerce/platform/http` (R-9).

## Complexity Tracking

| Deviation | Why needed | Simpler alternative rejected because |
| --- | --- | --- |
| Telemetry writes (rule hit counts, not-found aggregates) and known-address observations outside the Command Bus | Operational counters flushed every five minutes, and derived observations of other modules' addresses; auditing them would add rows recording no operator decision | Running them as Commands floods the audit log; not counting at all loses the cleanup and 404 features the issue asks for; the automatic rules the observations produce **are** Commands |
| A public, unauthenticated map endpoint and telemetry endpoint (Ruling OQ-6) | The storefront has no server credential towards the backend; the middleware must read the map for anonymous visitors | A storefront-to-backend secret is new deployment infrastructure for every instance; the public map holds only what any visitor can observe by requesting URLs (R-20) |
| Residual telemetry risk (review item 5) | A distributed flood from many IPs can fill the direct callers' quarter (500 new paths) of every five-minute window | Authenticating the storefront's flush needs the same secret rejected above; the trusted-proxy distinction, the per-IP and direct quotas and the two-tier eviction bound the damage to junk entries that evict themselves first |
| A backend call on a signed-in visitor's would-be 404 (R-20) | A redirect to a target only some buyers may see depends on the visitor and, after the B1 ruling, nothing about it may be in a public map | Dropping such rules breaks B2B migrations; per-audience maps multiply compile cost and memory; the call happens only where the page would be a 404, only for signed-in visitors, behind a negative cache — as the product page already resolves its own former keys |
| Reproducing a Next behaviour in the middleware (R-21) | Next's trailing-slash 308 runs before middleware, which made a rule two hops away | Leaving it costs every trailing-slash variant a second hop; a custom server is a deployment change for every instance |
| A matcher function shipped in `@endora-commerce/contracts` (code, not only schemas) | One function must give the same answer in the middleware, both sitemaps, the dry run and the tester | Separate implementations would drift; contracts already publishes pure helpers the storefront imports by subpath (`accept-language`, `seo`) |

No new runtime dependency.

## Handoff to `endora-commerce-dev`

Build in phase order on the integration branch (tasks.md § Shipping); Phases 1–5 first (MVP), each
phase with its tests. Before Phase 4 merges, the SC-001 bench result goes into the merge request
description. Read `specs/conventions/module-composition.md`, `module-activation.md`,
`module-migrations.md`, `module-admin-surfaces.md`, `audit-state.md`, `module-i18n.md` and
`module-documentation.md` before the phases that touch them. tasks.md keeps `(ruling OQ-n)` beside
each task that implements one, so an override finds its tasks. No open question remains. The
category source follows spec 214's catalog-internal functions; whichever of 214's PR-1 and this
feature's PR-2 lands first creates `category-storefront-paths.ts` with 214's signatures, and the
other imports it.
