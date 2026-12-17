# Implementation Plan: URL redirects — migration maps, automatic address moves, a 404 log and a map tester

**Branch**: `feat/213-url-redirects` | **Date**: 2026-12-17 | **Spec**: [spec.md](./spec.md)
**Input**: `specs/213-url-redirects/spec.md`; issue #2666 (owner approval to build, 2026-12-17).
**Measured against**: `origin/master` `d7693f88`. Every file cited was read at that commit.
**Rulings** (spec.md § *Rulings*, 2026-12-17, ruled by the migration session under the
decisions-via-architect rule; owner informed, may override): OQ-1 – OQ-5 as recommended, with
additions (independent switches stated in both module pages; regex-looking sources refused per row;
"no rules ⇒ exactly as before"; least-recently-hit eviction resistant to floods; tester allow-list,
every hop re-checked, per-run and per-second limits). Follow-up rulings the same day: the two-tier
eviction is accepted; OQ-5 is amended so the channel's own storefront origin is allowed automatically,
with the crawler-file preview's guards; OQ-6 is confirmed with an explicit resolve rate limit. OQ-6 accepted with a redesign —
source-only **resolve entries** for targets only some buyers may see (research R-20).

## Summary

A new detachable module **`url_redirects`** owns redirect rules per sales channel (or all channels)
and optionally per language, with exact, prefix and segment-pattern matching, query and case
normalisation, statuses 301/302/307/308/410, and targets that are a path, an allowed `https://`
address, or an **entity** (product, category, CMS page, blog entry, any future registered type)
resolved to its current address so rules never chain.

- **Matching happens in the storefront middleware** against a per-channel map the backend
  **compiles** (entity targets resolved, unavailable targets and live-shadowed fallback rules
  dropped, loops removed) and serves with an ETag; the storefront refreshes it with a conditional
  GET every 15 s and matches with one pure function published by `@endora-commerce/contracts`
  (O(1) exact, bucketed patterns, no regular expressions). The same function filters both sitemaps,
  drives the import dry run and the simulated tester (research R-2, R-11, R-18).
- **Product and blog former keys stay** in `catalog` and `blog` with their reservation semantics
  and `seo` gate; `url_redirects` lists and exports them read-only (R-3).
- **Category and CMS page address changes** emit a generic `storefront_address.moved.v1` event from
  inside the owners' Commands; `url_redirects` turns each move into an automatic "only when not
  found" 308 rule to the entity (R-8). Landing pages (#2668) join by emitting the same event and
  registering an address source (R-19).
- **Import/export** through a new `url-redirects` adapter in `import_export` with a dry run that
  reports loops, chains (with a flatten option), off-site targets, live-page shadowing and product
  redirect overrides; an applied import is undoable as a whole (R-16).
- **404 log and hit counts** aggregated in the storefront, ingested into Redis, persisted every five
  minutes, bounded and path-only (R-10). **Tester**: simulate against the map, or run live against an
  allowed storefront host from a BullMQ worker with SSRF guards (R-9).

## Technical Context

**Language/Version**: TypeScript 5.x strict, Node ≥ 22.22.2 (repo baseline).
**Primary Dependencies**: existing only — Fastify, MikroORM (PostgreSQL), Zod, ioredis, BullMQ, the
platform Command Bus, React 19 admin with `@endora-commerce/admin-kit`, Next.js 15 storefront.
**No new runtime dependency** (R-4 rejects RE2; IDNA host comparison uses Node's `url.domainToASCII`
on the backend and `new URL()` host parsing in the storefront).
**Storage**: PostgreSQL — five module tables (data-model.md). Redis — compiled maps, telemetry
aggregates, one pub/sub channel. No column on another module's table.
**Testing**: Vitest — co-located module tests (`packages/modules/url_redirects/src/**/*.test.ts`),
matcher tests in `packages/contracts/src/url-redirect-matcher.test.ts` (including a shared vector
file the storefront test re-runs), backend contract/integration suites
(`backend/test/{contract,integration}/url_redirects/`, `…/seo/`, `…/import_export/`, `…/catalog/`,
`…/cms/`), storefront tests (`storefront/test/redirects/`, middleware and sitemap), one perf bench
(`backend/test/perf/url_redirects/` for compile and import; `storefront/test/perf/redirect-map.bench.ts`
for match latency and heap).
**Target Platform**: backend API + worker; storefront middleware (default runtime) and render
runtime; admin SPA.
**Project Type**: modular monorepo; one new module; touched owners: `packages/contracts`
(schemas, matcher, events, one icon), `catalog` (category move event, address sources),
`cms` (page move event, address source), `blog` (address source), `seo` (sitemap filter, stale
marking), `import_export` (adapter), `storefront` (middleware step, map reader, telemetry,
`/gone`, sitemap filter, not-found reporter).
**Performance Goals**: middleware matching p95 < 1 ms added and < 40 MB heap per channel at 50 000
exact + 1 000 pattern/prefix rules (SC-001); rule change in force ≤ 60 s (SC-002); compile of 50 000
rules ≤ 10 s; dry run of 50 000 rows ≤ 60 s (SC-003); map 304 check is one Redis-free in-process
lookup on the API.
**Constraints**: no backend call per visitor request; off ⇒ byte-identical storefront answers
(SC-007), also with the module on and no rules (Ruling OQ-3); no open redirect (R-6); no hidden-entity
address in any public payload (FR-022, R-20); no enumeration oracle in the resolve endpoint (FR-022b); no personal data in the
404 log (R-10).
**Scale/Scope**: ≤ 100 000 rules per channel; ≤ 1 000 pattern/prefix rules per channel; ≤ 20 000
not-found paths per channel; ≤ 10 000 rows per tester run. Estimated ~40 backend files, ~15 admin
files, ~10 storefront files, 2 contracts files + 1 matcher, 1 module migration.

## Constitution Check

*Gate before Phase 0; re-checked after Phase 1 design — passes, with the deviations recorded under
Complexity Tracking.*

| Principle | Verdict | How |
| --- | --- | --- |
| I Modular (NN) | Pass | All new state in `url_redirects`. Cross-module only through ports (`urlRedirectMapPort` to `seo`; read/command ports to `import_export`), a contribution registry (`urlAddressSourceRegistry`, pushed by `catalog`, `cms`, `blog`), and one contracts event emitted by `catalog`/`cms` (`storefront_address.moved.v1`). `url_redirects` reads no other module's table; product/blog former keys are read through the owners' sources. |
| II API-first | Pass | `packages/contracts/src/url-redirects.ts` (admin API, CSV row, ports, events, map schema), `storefront-address.ts` (event), `url-redirect-matcher.ts` (pure matcher) written first; additive only, with changesets. |
| III TDD (NN) | Pass | Each phase opens with failing tests; FR → test map produced by `/speckit.tasks`. The matcher gets a shared vector file run by contracts, storefront and backend tests, so the three consumers cannot drift. |
| IV YAGNI / deps | Pass | No dependency. No regex engine (OQ-2), no referrer capture, no sampling knob, no push channel to the storefront. |
| V / VI / VIII | Pass | Module id `url_redirects`; tables plural snake_case; permission codes `url_redirects:*`; Command actions `url_redirect.*`; English artefacts; `check:naming`. |
| VII SEO / performance | Pass | One-hop permanent redirects for every variant (R-5); 410 with `noindex`; redirected addresses removed from both sitemaps (R-11); storefront latency budget SC-001 measured by a bench before merge. The middleware gains no backend round trip (the map read joins the existing parallel reads and is normally a cache hit). |
| IX UI reuse | Pass | Rule list on the admin-kit data table and saved views; forms with kit fields; entity target picker through the existing admin pickers / admin global search; no new primitive. Designer review of the rule form (warnings while typing) and the tester report. |
| X Queues | Pass | `url_redirects.compile` (de-duplicated per channel), `url_redirects.test_run`, `url_redirects.maintenance` (telemetry persistence every 5 min, daily purge) are BullMQ workers through `ctx.worker`; producers only enqueue. |
| XI Tenancy (NN) | Pass — the resolve endpoint (R-20) runs in the visitor's ordinary storefront context, so audience rules apply through the owners' own reachability checks; | All tables platform-global (`@GlobalEntity`), classified; rules are channel configuration matched before any session exists (R-14). Workers under `enterSystemScope(reason)`. No "no-organization" path is introduced — no tenant-scoped data is touched. |
| XII Channel scoping (NN) | Pass | Every rule carries its channel (or all); the map endpoint resolves the request channel and fails closed to an empty map; entity availability is decided by owners through the membership accessor. Cross-channel tests: a rule of channel A never in B's map; unresolved channel ⇒ empty. |
| XIII Command Bus (NN) | Pass, one stated exception | Every rule, import, undo, automatic record/purge, dismissal and test run is a Command (R-15). Exception: hit counters and not-found aggregates are telemetry written by the maintenance worker without a Command — recorded in the audit-coverage ledger with its reason. |
| XIV Entity-agnostic | Pass | Entity targets and automatic moves are entity-type agnostic (registry + generic event). |
| XV Untouched core | Pass | No deployment names; an overlay can register an address source or emit the move event. |
| XVI Palette | Pass | Four actions (rules, new rule, not-found log, tester). |
| XVII Toggleable (NN) | Pass | Deactivatable, default on (OQ-3). Off ⇒ map endpoint 503 ⇒ storefront drops its map and the middleware step is skipped; telemetry refused; workers and subscriber gated; `seo` filter degrades to none; import/export entity withdrawn; admin absent; nothing deleted. Product/blog redirects unaffected (R-7). Off-state tests per surface. |

*Performance & Scale Targets*: no target of the constitution is affected adversely; the storefront
latency target is protected by SC-001's bench, which gates the storefront phase.

## Decisions (summary of research.md)

| # | Question | Decision |
| --- | --- | --- |
| R-1 | New module or `seo` | New `url_redirects` module: separate domain (routing, not metadata), own switch, no binding to `catalog`/`cms`. |
| R-2 | Where matching happens | Storefront middleware, from a backend-compiled per-channel map with ETag + 15 s conditional refresh; O(1) exact; no backend call per request. |
| R-3 | Product/blog redirects | Not migrated (key reservation, per-request audience, `seo` gate); listed and exported read-only. |
| R-4 | Patterns | `exact`, `prefix`, segment `pattern` (`*`, trailing `**`); ≤ 8 wildcards, ≤ 1 000 per channel; no regex; exact > pattern > prefix. |
| R-4a | Regex-looking sources | Refused with `URL_REDIRECT_SOURCE_REGEX_NOT_SUPPORTED`, in the form and per import row (Ruling OQ-2). |
| R-5 | Normalisation | One function: decode/re-encode, collapse slashes, drop trailing slash, case-insensitive by default; query ignore (tracking kept) / pass / match (subset). |
| R-6 | Open redirect | Path targets cannot become `//` or `/\`; absolute targets `https` only, host = a channel storefront host or the allow-list; storefront re-validates every `Location`. |
| R-7 | Off-state | As never installed; existing product/blog redirects unchanged (they follow `seo`). |
| R-8 | Automatic redirects | Generic `storefront_address.moved.v1` from `catalog`/`cms` Commands → "only when not found" 308 entity rules; open to landing pages. |
| R-9 | Tester | Simulate (matcher, no network) and live (worker). Live may call the channel's own configured storefront origin automatically (the crawler-file preview's rule: setting/env rung only, origin only, no private-address refusal) and hosts on the `settings:write` allow-list through the platform `outboundFetch` guard; every hop re-checked; no cookies/credentials except the tester's basic auth to the starting origin; 10 s / 64 KiB per request; ≤ 10 hops; per run ≤ 10 000 addresses / 50 000 requests, one live run per admin and two per instance; ≤ 5 req/s per host. Shared pure helpers `storefrontOriginOf` / `pickStorefrontAddress` extracted from `seo`. |
| R-10 | 404 log | Storefront aggregation → Redis → Postgres every 5 min; path, hits, first/last seen only; reserved areas excluded; ≤ 20 000 per channel with least-recently-hit eviction (single-hit first) and ≤ 2 000 new paths per window; 90-day retention; promote to rule. |
| R-11 | Sitemaps | Both sitemaps filter with the same matcher over the compiled map; `seo` marks stale on rule and map changes. |
| R-12 – R-19 | Chains/loops, statuses, tenancy, Command Bus, CSV, admin surfaces, matcher location, address sources | See research.md. |
| R-20 | Hidden targets, closed channels (Ruling OQ-6) | A target anonymous visitors may not see is published as a source-only resolve entry; a hit asks `POST …/resolve` with the visitor's session (rule id from the public map only, one `none` answer for hidden/missing/unknown, rate-limited, `private, no-store`). A closed channel's map is served with resolve entries only; anonymous visitors go to sign-in and come back to the old address. Resolve sources are excluded from sitemaps. |

## Project Structure

### Documentation (this feature)

```text
specs/213-url-redirects/
├── spec.md
├── plan.md               # this file
├── research.md           # R-1 – R-19
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── admin-api.md
│   ├── storefront-map.md
│   ├── events-and-ports.md
│   └── csv-format.md
├── checklists/requirements.md
└── tasks.md              # /speckit.tasks — not created by this command
```

### Source Code

```text
packages/contracts/src/
├── url-redirects.ts                  # Zod: admin API, CSV row, ports, events, map schema, UrlAddressSource
├── url-redirect-matcher.ts           # pure matcher, normalisation, target validation (no zod import)
├── url-redirect-matcher.vectors.ts   # shared test vectors (contracts, storefront, backend)
├── storefront-address.ts             # storefront_address.moved.v1; storefrontOriginOf, pickStorefrontAddress (shared with seo)
└── admin-actions.ts                  # + 'Signpost' icon

packages/modules/url_redirects/       # new package @endora-commerce/mod-url-redirects
├── src/manifest.ts                   # permissions, settings, actions, activation, errorCodes, edges
├── src/backend/index.ts              # registerModule: services, ports, registry, routes, workers, subscribers
├── src/backend/entities/             # rule, channel state, import, not-found path, test run/result
├── src/backend/commands/             # url_redirect.* Commands
├── src/backend/services/             # rule service, validator, graph check, compiler, map store (Redis + pub/sub), telemetry, tester, maintenance
├── src/backend/workers/              # compile, test-run, maintenance
├── src/backend/routes.admin.ts, routes.storefront.ts
├── src/migrations/                   # one migration, scaffolded
├── src/admin/                        # rules list/form, not-found log, tester, imports, channel status
├── i18n/{en,pl}.json
└── docs/url-redirects.md             # + docs/i18n/pl/…/modules/url-redirects.md

packages/modules/catalog/             # category move event; product + category address sources; manifest edge
packages/modules/cms/                 # page move event (page + descendants); cms_page address source; manifest edge; docs
packages/modules/blog/                # blog_post + blog_category address sources; manifest edge
packages/modules/seo/                 # sitemap filter via urlRedirectMapPort; stale marking; manifest edge; docs
packages/modules/import_export/       # url-redirects adapter; manifest edges; permission list in routes.ts; docs

storefront/
├── middleware.ts                     # redirect step (files and documents)
├── lib/redirects/redirect-map.ts     # per-channel map reader (createChannelCache terms, 15 s, conditional GET)
├── lib/redirects/telemetry.ts        # hit + not-found aggregators and flush
├── app/gone/page.tsx                 # 410 page (noindex)
├── app/not-found.tsx                 # calls the not-found reporter
├── app/sitemap.ts                    # filter through the matcher
└── app/reserved-segments.ts          # + 'gone'
```

**Structure Decision**: one new module package under `packages/modules/url_redirects` (layout per
`AGENTS.md` repo map: `i18n/` and `docs/` at the package root, tests beside their subjects), plus
small, owner-local changes in the five touched modules and the storefront. Generated artefacts
(`composer:generate`, `manifests:generate`, `pnpm install --lockfile-only`) are regenerated and
committed in the same merge request that adds the package.

## Phases (for `/speckit.tasks`)

`tasks.md` is authoritative for the task order and the split into pull requests (PR-1 – PR-9);
the list below is the design-time outline it was generated from. The resolve endpoint and resolve
entries (R-20) belong to the compiler phase; their middleware half to the storefront phase.

Each phase opens with failing tests and ends with typecheck, lint, the targeted tests and, from
Phase 2 on, `pnpm --filter '!backend' run test` for the touched packages.

1. **Contracts and matcher** — schemas, matcher, vectors, event, icon. Matcher property tests
   (normalisation idempotent; no input produces a `Location` starting `//` or `/\`; linear time on
   adversarial inputs).
2. **Module skeleton and rules** — manifest, migration, entities, rule Commands, validator, graph
   check, admin API, permissions, palette, settings, i18n, off-state test for API and admin.
3. **Compiler and map** — address-source registry, `catalog`/`cms`/`blog` contributions, compile
   worker, Redis store + pub/sub, map endpoint (ETag/304), channel status. Cross-channel tests.
   Perf bench: compile 50 000 rules.
4. **Storefront** — map reader, middleware step (files + documents, language rules, closed store,
   410 rewrite to `/gone`), caching headers, hit counter. **Gate**: SC-001 bench under `next start`
   of the standalone build; SC-007 byte-identity test with the module off.
5. **Sitemaps** — `seo` filter + stale marking, storefront sitemap filter, SC-005 fixture.
6. **Admin UI** — rules list (filters incl. read-only product/blog keys), rule form with live
   validation and warnings, channel status, imports list with undo. Designer review.
7. **Import/export** — port implementations, `import_export` adapter, dry run report, flatten,
   undo; perf at 50 000 rows (SC-003).
8. **Automatic redirects** — `catalog` and `cms` emit `storefront_address.moved.v1` from their
   Commands (CMS descendants); subscriber Command; purge job; Story 4 tests.
9. **Telemetry and 404 log** — storefront aggregators and reporter, telemetry route, maintenance
   persistence and trimming, not-found admin screen with promote/dismiss.
10. **Tester** — simulate route, live worker with SSRF guard, results CSV, tester screen.
11. **Documentation** — module page en + pl; updates to `catalog`, `cms` (remove "no automatic
    redirect"), `seo`, `import_export`, `sales_channels` (prefix change and redirects) pages;
    upgrade note (module on by default, OQ-3).

Phases 1–5 are the MVP (Stories 1, 3, 8); 6–7 complete Story 2; 8–10 are Stories 4, 6, 7.

## Risks

- **Middleware runtime memory** (R-2 runtime note): measured in Phase 4 before merge; fallback is
  `runtime: 'nodejs'` for the middleware, decided only on the measurement.
- **Synchronous import of 100 000 rows** (R-16): measured in Phase 7; fallback is a worker behind
  the same port.
- **`not-found.tsx` rendering statically** for some unmatched routes: the reporter reads request
  headers, which makes the boundary dynamic; a test asserts the report for the CMS catch-all and for
  a route-level `notFound()`. If a path class is found that never renders dynamically, it is listed
  in the module page as not logged.
- **CMS descendant fan-out**: renaming a parent with thousands of nested pages emits many moves;
  chunked at 500 per event, and the subscriber's Command is per event.
- **Spec 167 interplay**: language rules are keyed by logical path, so a prefix switch does not
  orphan them; raw-path rules are the operator's literal addresses and are not rewritten by a prefix
  switch (documented).

## Follow-ups (not in this feature)

- Filter `llms.txt` page lists through the same matcher (R-11).
- Referrer hosts in the 404 log (R-10).
- #2667 sitemap index: keep the redirect filter as a step of the rewrite.
- #2668 landing pages: register an address source and emit `storefront_address.moved.v1`.

## Complexity Tracking

| Deviation | Why needed | Simpler alternative rejected because |
| --- | --- | --- |
| Telemetry writes (rule hit counts, not-found aggregates) outside the Command Bus | Operational counters flushed every five minutes; auditing them would add an audit row per flush per channel recording no operator decision | Running them as Commands floods the audit log; not counting at all loses the cleanup and 404 features the issue asks for |
| A public, unauthenticated map endpoint and telemetry endpoint (Ruling OQ-6) | The storefront has no server credential towards the backend; the middleware must read the map for anonymous visitors | A storefront-to-backend secret is new deployment infrastructure for every instance; the public map holds only what any visitor can observe by requesting URLs, and restricted targets are source-only resolve entries (R-20) |
| A per-request backend call for resolve entries (R-20) | A redirect to a target only some buyers may see depends on the visitor and cannot be in a public map | Dropping such rules breaks B2B migrations; per-audience maps multiply compile cost and memory; the call happens only on a hit of such an entry, with a session, as the product page already does for its own former keys |
| A matcher function shipped in `@endora-commerce/contracts` (code, not only schemas) | One function must give the same answer in the middleware, both sitemaps, the dry run and the tester | Separate implementations would drift; contracts already publishes pure helpers the storefront imports by subpath (`accept-language`, `seo`) |

No new runtime dependency.

## Handoff to `endora-commerce-dev`

Build in phase order; Phases 1–5 first as one merge request series (MVP), each phase with its tests.
Before Phase 4 merges, the SC-001 bench result goes into the merge request description. Read
`specs/conventions/module-composition.md`, `module-activation.md`, `module-migrations.md`,
`module-admin-surfaces.md`, `audit-state.md`, `module-i18n.md` and `module-documentation.md` before
the phases that touch them. The rulings OQ-1 – OQ-6 are settled (owner may still override); tasks.md
keeps `(ruling OQ-n)` beside each task that implements one, so an override finds its tasks. The
resolve design (R-20) touches PR-1 (contracts, matcher), PR-2 (compiler, sources, resolve endpoint),
PR-3 (middleware) and PR-4 (sitemaps).
