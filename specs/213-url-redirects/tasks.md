---
description: "Task list for feature 213 — URL redirects"
---

# Tasks: URL redirects — migration maps, automatic address moves, a 404 log and a map tester

**Input**: `specs/213-url-redirects/` — `plan.md`, `spec.md`, `research.md` (R-1 – R-19),
`data-model.md`, `contracts/` (`admin-api.md`, `storefront-map.md`, `events-and-ports.md`,
`csv-format.md`), `quickstart.md`.
**Measured against**: `origin/master` `d7693f88`.

**Tests**: required — Constitution III (TDD, NN). In every phase a test task comes **before** the
implementation task it proves, and must be seen **failing** before the implementation starts. Each
PR ends with its own verification task (typecheck, lint, targeted tests, the package suites).

**Rulings**: the six owner questions were ruled on 2026-12-17 (spec.md § *Rulings*; ruled by the
migration session under the decisions-via-architect rule, owner informed and may override). No task
is blocked. A task that implements a ruling says so with `(ruling OQ-n)` in its text, and the index at
the end lists them, so an override finds every task it touches.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: parallelisable (different files, no dependency on an unfinished task)
- **[USn]**: user story of spec.md (US1 old addresses, US2 import, US3 sitemaps, US4 automatic,
  US5 patterns/normalisation, US6 404 log, US7 tester, US8 off-state)
- Paths: `CON/` = `packages/contracts/src/`, `UR/` = `packages/modules/url_redirects/`,
  `SF/` = `storefront/`, `BT/` = `backend/test/`

## Shipping: phases → pull requests

| PR | Phases | Ships | Depends on |
| --- | --- | --- | --- |
| **PR-1** backend module core | 1, 2, 3 | contracts + matcher, the module, rules API, Commands, permissions, palette, settings, off-state (API) | — |
| **PR-2** compiler and map | 4 | address-source registry, `catalog`/`cms`/`blog` sources, compile worker, map endpoint | PR-1 |
| **PR-3** storefront matcher and middleware | 5 | map reader, middleware step, `/gone`, hit counter (counting only), SC-001 bench, SC-007 | PR-2 |
| **PR-4** sitemap filter | 6 | `seo` and storefront sitemap filters | PR-2; **must merge before or with PR-3** (see note) |
| **PR-5** admin UI | 7 | rules list, form, channel status | PR-1 (PR-2 for health) |
| **PR-6** import/export | 8 | adapter, dry run, flatten, undo | PR-2 |
| **PR-7** automatic redirects | 9 | `catalog`/`cms` move events, subscriber, purge | PR-2 |
| **PR-8** 404 log and tester | 10, 11 | telemetry, not-found log, tester (simulate + live) | PR-3, PR-5 |
| **PR-9** docs and release | 12 | module page EN+PL, owner-page updates, 0.116.0 upgrade note | all |

**Note on PR-4.** The coordinator's suggested order put the sitemap filter after the admin UI. It is
moved up here because FR-038 is an invariant: once PR-3 makes rules effective on the storefront, an
"always" rule over a live page would be listed in a sitemap until PR-4 lands. PR-4 needs only PR-2
(the map port), so it can merge before PR-3, and nothing ships to a release with PR-3 but without
PR-4. Each PR carries its own docs fragment and changeset; PR-9 completes and translates them.

---

## Phase 1: Setup (PR-1)

- [ ] T001 Create the package skeleton `UR/package.json` (`@endora-commerce/mod-url-redirects`, version in the lockstep group, `files` incl. `i18n`, `docs`), `UR/tsconfig.json`, `UR/tsconfig.build.json`, `UR/eslint` wiring, copying the layout of `packages/modules/seo/` (no `test/` directory: tests sit beside their subjects).
- [ ] T002 [P] Create `UR/src/manifest.ts` with id, name, description (sentence the `/platform/modules` screen shows, saying what switching off withdraws), version, `i18n: { bundlesDir: 'i18n' }`, `docs: { dir: 'docs' }`, empty `permissions`/`actions`/`settings` to be filled in Phase 3, and `UR/i18n/{en,pl}.json` with the module name.
- [ ] T003 Declare `dependencies: ['auth', 'settings']` — **not** `seo` (ruling OQ-1: independent switches) — and `activation: { settingCode: 'url_redirects.enabled', default: true }` (ruling OQ-3) in `UR/src/manifest.ts` (`contracts/events-and-ports.md` §4).
- [ ] T004 Run `pnpm --filter backend run composer:generate`, `pnpm --filter backend run manifests:generate` and `pnpm install --lockfile-only`; commit the generated registries and the lockfile change.
- [ ] T005 [P] Add the changeset `.changeset/2666-url-redirects-module.md` (`@endora-commerce/mod-url-redirects` and `@endora-commerce/contracts`: minor) describing the new module and the contracts additions.

## Phase 2: Foundational — contracts and matcher (PR-1)

**Blocking**: every later phase uses these shapes and the matcher.

- [ ] T006 [P] Write `CON/url-redirect-matcher.vectors.ts` (include resolve entries and a closed-channel map whose entries are all resolve entries, research R-20): shared vectors `{ map, request, expected }` covering every row of research R-4 (exact, prefix with/without keep-remainder, `*`, `*.html`, trailing `**`), R-5 (case, trailing slash, double slash, percent-encoding, `/żółw` ≡ encoded, query ignore with tracking kept, pass with target precedence, match subset), R-6 (targets that would become `//` or `/\` after substitution → no decision; off-list host → no decision), precedence of R-4 (channel before all-channels, exact-with-query > exact > pattern > prefix, raw before language rule), language rules (logical path + prefix), 410, protected paths never matched.
- [ ] T007 Write failing `CON/url-redirect-matcher.test.ts` running the vectors, plus property tests: normalisation is idempotent; no generated input yields a `location` starting `//` or `/\`; match time is linear on adversarial inputs (10 000-segment path, 1 000 patterns) within a fixed budget; `matchRedirect` constructs no `RegExp` from map data (spy on `RegExp`) (ruling OQ-2). Resolve entries (research R-20): a resolve entry wins or loses in the same precedence as any rule; when it wins the answer is `{ kind: 'resolve' }` and no lower rule is tried; `isRedirectSource` (used by sitemaps) is true for it.
- [ ] T008 Implement `CON/url-redirect-matcher.ts` per `contracts/storefront-map.md` §2–§3 (types, `normalizeRequestPath`, `normalizeSource`, `matchRedirect`, `validateTarget`, `TRACKING_PARAMETERS`, `PROTECTED_PATHS`) with no import of `zod` or of any other contracts file that imports it; plus `isRedirectSource(map, request)` and `looksLikeRegex(source)` (research R-4, ruling OQ-2); T007 green.
- [ ] T009 [P] Write failing `CON/url-redirects.test.ts`: schema tests for `urlRedirectRuleInputSchema` (every refusal of `contracts/admin-api.md` §5 that is shape-only), `urlRedirectCsvRowSchema`, `compiledRedirectMapSchema` (parses every vector map of T006; `resolve` column; `anonymousAccess`), `urlRedirectResolveRequestSchema` (no path field, ≤ 2 KB) and `urlRedirectResolveAnswerSchema` (`redirect` | `gone` | `none`), the two events, `UrlAddressSource` shape. **`entityType` is an open, validated string** (`^[a-z][a-z0-9_]{1,31}$`), never an enum — product, category, cms_page, blog_post, blog_category today; `landing_page` (#2668) and whatever spec 214 (#2670) needs later without a contracts change.
- [ ] T010 Implement `CON/url-redirects.ts` (admin API, CSV row, map schema, ports `UrlRedirectMapPort` / `UrlRedirectRuleReadPort` / `UrlRedirectRuleCommandPort` with `Container name:` markers, events `url_redirects.rules.changed.v1` / `url_redirects.map.compiled.v1`, `UrlAddressSource` and `AddressClass`, error codes) and export from `CON/index.ts`; T009 green.
- [ ] T011 [P] Write failing `CON/storefront-address.test.ts` for `storefrontAddressMovedEventSchema` (1..500 moves, logical paths, open `entityType`); implement `CON/storefront-address.ts`; export it.
- [ ] T012 [P] Add `'Signpost'` to `KnownIconNameSchema` in `CON/admin-actions.ts` and its admin icon map entry (find it with `grep -rn "KnownIconName" packages/admin-kit/src`); extend the icon test that enumerates the schema.
- [ ] T013 Add the three event names to the internal (not offered) list in `CON/webhook-offered-events.test.ts`.
- [ ] T014 `pnpm run build:packages`; `pnpm --filter @endora-commerce/contracts run test`.

## Phase 3: US1/US8 — module core: rules, Commands, admin API (PR-1)

**Goal**: rules can be created, validated, listed and deleted through an audited API; the module is
absent when off. **Independent test**: `BT/contract/url_redirects/rules-api.test.ts` green.

### Tests first

- [ ] T015 [P] [US1] Failing entity/migration test `UR/src/backend/entities/entities.test.ts`: the five tables of data-model.md exist with their constraints (natural-key unique incl. null channel/language; the `check`s of §1), every entity `@GlobalEntity()`; failing entry in the entity-classification ledger test (find it with `grep -rln "GlobalEntity" backend/test/unit | head`).
- [ ] T016 [P] [US1] Failing `UR/src/backend/services/rule-validator.test.ts`: regex-looking sources (`^/a`, `/a$`, `/a/.*`, `/a\d+`, `/(a|b)`, `/[a-z]`, `/a{2}`, `(?i)`) refused with `URL_REDIRECT_SOURCE_REGEX_NOT_SUPPORTED` naming the offending token, while literal addresses such as `/a%28b%29`, `/a+b`, `/a$b` and `/price%24` are accepted (a `$` is refused only at the end; a trailing literal `$` is written `%24`) (ruling OQ-2); every refusal of `contracts/admin-api.md` §5 (source invalid/protected/taken, pattern invalid, target invalid/off-site/entity not found, language not served, limit 100 000 rules and 1 000 prefix+pattern per channel counting all-channels rules) and warnings (`OVERRIDES_ENTITY_REDIRECT`, `SHADOWED_BY_LIVE_PAGE`), using a fake address-source registry. The protected list = `PROTECTED_PATHS` + `cms.reserved_slug_segments` minus the entity-addressed segments `p`, `c` and the blog prefixes.
- [ ] T017 [P] [US1] Failing `UR/src/backend/services/graph-check.test.ts` (research R-12): loop of 2 and of 3, self-loop after normalisation, chain refused, chain flattened (status rule: all permanent ⇒ keep, else 302), chain through a product former key (fake source answers `former`), pattern target sentinel ⇒ warning only, entity and 410 targets have no edge.
- [ ] T018 [US1] Failing Command tests `UR/src/backend/commands/rule.commands.test.ts`: `url_redirect.create|update|delete|bulk_update` write exactly one audit entry each with full before/after values (platform-global, `specs/conventions/audit-state.md`), are reversible (create/update/delete undo restores; conflict when `version` moved), emit `url_redirects.rules.changed.v1` with the affected channel ids (`null` for an all-channels rule) once after commit and nothing on rollback; `expectedVersion` stale ⇒ `URL_REDIRECT_VERSION_CONFLICT`.
- [ ] T019 [US1] Failing contract test `BT/contract/url_redirects/rules-api.test.ts`: every route of `contracts/admin-api.md` §1 with `requireAdmin` literals (`url_redirects:read` / `:write`), 401/403 before validation, list filters and cursor, `validate` writes nothing, `check-url`, `confirmShadowing` and `flattenChains` round trips, error envelope codes.
- [ ] T020 [US8] Failing off-state test `BT/contract/url_redirects/off-state.test.ts`: with `url_redirects.enabled = false` (and, separately, platform-disabled), every admin and storefront route answers `503 MODULE_DISABLED`, no palette action/nav entry/settings group in the effective enabled-set, rows untouched; re-enable restores. Includes: product former-key resolve (`GET /api/v1/catalog/products/resolve/:key`) answers as before in both states (it follows `seo`, not this module — ruling OQ-1); and with `seo` off and `url_redirects` on, the map is still served and rules still apply (the other half of the independence).
- [ ] T021 [P] [US1] Failing cross-channel test `BT/contract/url_redirects/channel-scope.test.ts` (Principle XII): a rule of channel A never appears in channel B's list filter result nor `check-url` on B; an all-channels rule appears on both.

### Implementation

- [ ] T022 [US1] Scaffold the migration with `pnpm --filter backend run migration:new -- --module url_redirects --name init` and write the five tables, constraints and indexes of data-model.md §1–§5 in raw SQL; entities in `UR/src/backend/entities/*.entity.ts`; export the `entities` array from `UR/src/backend/index.ts`; register in the entity-classification ledger. T015 green.
- [ ] T023 [US1] Implement `UR/src/backend/services/address-source-registry.ts` (`urlAddressSourceRegistry`: register, enumerate only effectively present contributors, lookup by `entityType`) — the generic seam for every entity type (spec 214 categories, #2668 landing pages register here, no change to this module).
- [ ] T024 [US1] Implement `UR/src/backend/services/rule-validator.ts` (uses the contracts normaliser; reads `cms.reserved_slug_segments` and `sales_channels.storefront_url` through `lazyPort(ctx, 'settingsReadPort')`; entity checks through the registry; regex refusal via `looksLikeRegex`, ruling OQ-2). T016 green.
- [ ] T025 [US1] Implement `UR/src/backend/services/graph-check.ts` over the contracts matcher on a draft map. T017 green.
- [ ] T026 [US1] Implement the Commands in `UR/src/backend/commands/rule.commands.ts` and the service `UR/src/backend/services/rule.service.ts` (Command Bus, reversible capture, event after commit). T018 green.
- [ ] T027 [US1] Implement `UR/src/backend/routes.admin.ts` (§1, §6 of admin-api.md; `targetLabel` only when the caller may see the entity) and wire everything in `UR/src/backend/index.ts` via `ctx.di.register`, `ctx.di.providePort`, `ctx.routes`. T019, T021 green.
- [ ] T028 [US1] Fill the manifest: `permissions` (two codes with labels), `errorCodes` (admin-api.md §5), `actions` (`open-url-redirects`, `new-url-redirect`, `open-not-found-log`, `open-redirect-tester`, icon `Signpost`, `requiredPermission` per research R-17, `keywordsKey`), settings group and the eight settings of research R-17 (`tester_basic_auth` with value type `secret`); `adminRoles.permission.*`, `actions.*`, `errors.*`, settings labels in `UR/i18n/en.json` and `UR/i18n/pl.json`.
- [ ] T029 [P] [US1] Contribute the host-list setting validators (`allowed_external_hosts`, `tester_allowed_hosts`: exact host names, IDNA ASCII, no wildcard, no IP literal) to `settingWriteValidatorRegistry` from a contribution-only `ctx.onBoot` in `UR/src/backend/index.ts`, with `UR/src/backend/services/host-list-validator.test.ts` written first.
- [ ] T030 [US8] Make T020 green (gating comes from `ctx.routes`/`providePort`; fix any seam that does not).
- [ ] T031 Regenerate (`composer:generate`, `manifests:generate`, `pnpm install --lockfile-only`); run `pnpm --filter backend exec vitest run test/contract/admin_users/permission-inventory.test.ts`, `test/unit/_i18n/registered-bundles-shape.test.ts`, `pnpm --filter admin exec vitest run test/unit/palette-coverage.test.ts` (the palette targets exist from Phase 7; until then register the routes as placeholder pages in `UR/src/admin/index.ts` that render the module title — replaced in T071).
- [ ] T032 PR-1 verification: `pnpm -r run typecheck`, `pnpm -r run lint`, `pnpm --filter backend run test:unit:fast`, targeted contract tests above, `pnpm --filter '!backend' run test` for contracts and the new package, `check:port-dependencies`, `check:port-catches`, `check:module-boundary`, `check:subscribe-seam`, `check:entry-presence`, `pnpm run check:naming && pnpm run check:language`.

## Phase 4: US1 — compiler, address sources, map endpoint (PR-2)

**Goal**: each channel has a compiled, versioned map; entity targets resolve to current addresses.
**Independent test**: `BT/integration/url_redirects/compile.test.ts` green.

### Tests first

- [ ] T033 [P] [US1] Failing `UR/src/backend/services/compiler.test.ts` with a fake registry: columnar output per `contracts/storefront-map.md` §2 (channel rules ordered before all-channels; best-first buckets); **resolve entries** (ruling OQ-6, research R-20) for targets the source reports `restricted`, and for **every** rule on a channel closed to anonymous visitors (with `allowedHosts: []`), with a serialisation assertion that no restricted entity's address and, on a closed channel, no target at all appears anywhere in the JSON; dropped with the right warning code: disabled, `if_not_found` over a live address, entity target missing/not on the channel, language not served, inactive channel, loop members, unsafe target; language-less entity target resolved to the channel default language's full browser path, language rule to the logical path; revision bumps only when the output changes.
- [ ] T034 [P] [US1] Failing `UR/src/backend/services/map-store.test.ts`: Redis write `url_redirects:map:<channelId>`, pub/sub `b2b:url_redirects:map-changed` drops other processes' in-process copy, generation guard against a stale fill (the `custom_fields` cache pattern), TTL fallback when pub/sub is down.
- [ ] T035 [P] [US1] Failing source tests in the owners, each co-located: `packages/modules/catalog/src/backend/services/url-address-sources.test.ts` (product: `compileAddresses` answers `public` paths per channel language via `loadEffectiveKeys` for anonymous-available products and `restricted` for audience-restricted ones, absent for products not on the channel; `visibleAddress` answers through the product page's reachability check for a signed-in buyer of the audience and `null` otherwise — FR-022; `classifyPaths` answers `live` for current keys and `former` for `product_url_redirects` keys; `resolveKeys` by SKU; `missing`; `formerAddresses` paged), (category: `/c/<slug>` per channel and language, membership through the accessor, `resolveKeys` by slug path); `packages/modules/cms/src/backend/services/url-address-source.test.ts` (public paths per channel and language via `page-paths.ts`, published only, nested); `packages/modules/blog/src/backend/services/url-address-sources.test.ts` (post/category paths under the channel's blog prefix; former keys from `blog_url_redirects`).
- [ ] T036 [US1] Failing `BT/integration/url_redirects/compile.test.ts`: rule Commands and owner change events (`product.updated.v1` with `urlKeys`, `category.updated.v1`, CMS page update, channel language/prefix change) each enqueue one de-duplicated compile per affected channel; a product key change yields a map whose rule points at the new key (US1 scenario 2); a product moved out of the channel disappears from the map (US1 scenario 7).
- [ ] T037 [US1] Failing contract test `BT/contract/url_redirects/storefront-map.test.ts`: `GET /api/v1/storefront/url-redirects/map` (`salesChannelAccess: 'open'`) answers the request channel's map with `ETag`, `304` on `If-None-Match`, `Vary: x-sales-channel`; unresolved/inactive channel ⇒ empty map; closed store anonymous ⇒ still served with resolve entries only and `allowedHosts: []` (ruling OQ-6); a channel with no rules ⇒ an empty map; module off ⇒ 503.
- [ ] T037a [US1] Failing contract test `BT/contract/url_redirects/resolve.test.ts` for `POST /api/v1/storefront/url-redirects/resolve` (`contracts/storefront-map.md` §7, ruling OQ-6): a buyer of the product's audience gets `{ kind: 'redirect', location }` with `Cache-Control: private, no-store`; an anonymous caller and a buyer outside the audience get `{ kind: 'none' }`; the **same** `200 { kind: 'none' }` (byte-identical body and headers) for a hidden target, a deleted target, a disabled rule, an unknown `ruleId`, a `ruleId` that is a public (non-resolve) entry, a stale `revision` and a rate-limited caller; the limiter is route-wide, 60 per minute with burst 10, per client IP **and** per session (a caller rotating sessions from one IP is limited by IP; one session across IPs by session), and holds across two API instances sharing Redis; rule ids in the map are UUIDv4; the body schema has no path field (a `path` key is refused 400); anonymous caller on a closed channel refused by channel access; signed-in caller on a closed channel gets path, URL and 410 rules' targets; module off ⇒ 503; an unknown rule id performs no entity read (spy on the source).

### Implementation

- [ ] T038 [US1] Implement `UR/src/backend/services/compiler.ts` and `UR/src/backend/workers/compile.worker.ts` (`ctx.worker`, queue `url_redirects.compile`, job id per channel, 2 s delay, `enterSystemScope`), the subscriptions to `url_redirects.rules.changed.v1` and to every source's `changeEvents` (`ctx.subscribe`), and `url_redirect_channel_states` upkeep; emit `url_redirects.map.compiled.v1` when the revision changes. T033, T036 green.
- [ ] T039 [US1] Implement `UR/src/backend/services/map-store.ts` and provide `urlRedirectMapPort`. T034 green.
- [ ] T040 [US1] Implement the storefront route in `UR/src/backend/routes.storefront.ts` and `GET /api/v1/admin/url-redirects/channels` (admin-api.md §4). T037 green.
- [ ] T040a [US1] Implement the resolve route in `UR/src/backend/routes.storefront.ts` and `UR/src/backend/services/resolve.service.ts` (map revision check against the current and previous revision, source `visibleAddress` in the request context, query composition, `validateTarget`, one Redis-backed limiter for the route — 60/min, burst 10, per IP and per session — answering `none`). T037a green.
- [ ] T041 [P] [US1] Implement the `catalog` sources in `packages/modules/catalog/src/backend/services/url-address-sources.ts` over existing services (no new table); register from a **contribution-only** boot hook in `packages/modules/catalog/src/backend/index.ts`; add the `contributes-to` entry for `urlAddressSourceRegistry` to `packages/modules/catalog/src/manifest.ts`. Keep the category address computation in **one** catalog function (`categoryStorefrontPaths(categoryIds, channel)`) so spec 214 (#2670, category URL keys per channel and language) changes it in one place and the source, the move event (T090) and the sitemap follow.
- [ ] T042 [P] [US1] Implement the `cms` source in `packages/modules/cms/src/backend/services/url-address-source.ts`, its contribution hook and manifest entry.
- [ ] T043 [P] [US1] Implement the `blog` sources in `packages/modules/blog/src/backend/services/url-address-sources.ts`, contribution hook and manifest entry. T035 green.
- [ ] T044 [P] [US1] Perf bench `BT/perf/url_redirects/compile.bench.ts`: 50 000 exact + 1 000 pattern rules, 20 000 entity targets ⇒ compile ≤ 10 s; record the result in the PR description.
- [ ] T045 Regenerate generated artefacts; changesets for `mod-catalog`, `mod-cms`, `mod-blog` (patch: address source contribution); PR-2 verification as T032.

## Phase 5: US1/US5/US8 — storefront matcher and middleware (PR-3)

**Goal**: redirects are answered by the storefront in one hop. **Independent test**:
`SF/test/redirects/middleware-redirects.test.ts` green and quickstart §1.

### Tests first

- [ ] T046 [P] [US1] Failing `SF/test/redirects/redirect-map.test.ts`: per-channel reader on `createChannelCache` terms with a 15 s freshness window, conditional GET (`If-None-Match` → 304 keeps the map), cold-start wait ≤ 2 s once, transport failure keeps the last map, a `503`/`404` **drops** the map (off-state, research R-7), unknown `formatVersion` ⇒ no map; guard equal to `compiledRedirectMapSchema` (shape test as `crawler-policy.test.ts` does).
- [ ] T047 [P] [US5] Storefront run of the shared vectors `SF/test/redirects/matcher-vectors.test.ts` importing `@endora-commerce/contracts/url-redirect-matcher` (proves the subpath resolves in the storefront build and carries no zod).
- [ ] T048 [US1] Failing `SF/test/redirects/middleware-redirects.test.ts`: files branch (legacy `.jpg` source redirected; non-matching file unchanged); documents: raw rule, language rule under `/en`, language rule after a default-prefix 307 is reparsed (one hop), status and `Cache-Control` per research R-13, `410` rewrite to `/gone` with `X-Robots-Tag: noindex`, closed store + anonymous ⇒ sign-in computed on the rule's target, redirect answered before the outage gate, unsafe target in the map ⇒ no redirect (FR-021), protected paths never redirected, hit counter incremented only for redirects actually given.
- [ ] T048a [US1] Failing `SF/test/redirects/middleware-resolve.test.ts` (ruling OQ-6, research R-20): a resolve entry hit with no session on an open channel ⇒ no backend call, request proceeds unchanged and no lower rule is applied; with no session on a closed channel ⇒ sign-in redirect with the requested URL as `next`, and after sign-in the same URL resolves; with a session ⇒ one resolve call forwarding the session cookie, `redirect`/`gone` applied with `Cache-Control: private, no-store` and `Vary: Cookie`; `none`, a 5xx or a > 1.5 s timeout ⇒ request proceeds unchanged; implement in `SF/lib/redirects/resolve.ts` and the middleware step (T052).
- [ ] T049 [US8] Failing `SF/test/redirects/off-state-identity.test.ts` (SC-007): a fixed list of 200 addresses answers identical status, `Location` and headers (a) with no map (module off) and (b) with the module **on and an empty map** (ruling OQ-3), each against a storefront without the redirect step; no telemetry is sent in either case.
- [ ] T050 [P] [US1] Failing `SF/test/redirects/gone-page.test.tsx`: `/gone` renders translated copy (en, pl) with `robots: { index: false }`; `gone` is in `RESERVED_TOP_LEVEL_SEGMENTS` and language-neutral; `check:storefront-indexability` passes.

### Implementation

- [ ] T051 [US1] Implement `SF/lib/redirects/redirect-map.ts`. T046 green.
- [ ] T052 [US1] Add the redirect step to `SF/middleware.ts` per `contracts/storefront-map.md` §4 (map read joins the existing `Promise.all`; step skipped with no map or an empty map; resolve decisions through `SF/lib/redirects/resolve.ts`). T047, T048, T048a, T049 green.
- [ ] T053 [P] [US1] Add `SF/app/gone/page.tsx`, its messages (en, pl), the reserved and language-neutral segment entries in `SF/app/reserved-segments.ts`, and the `cms.reserved_slug_segments` documentation note. T050 green.
- [ ] T054 [US1] Implement the in-process hit aggregator in `SF/lib/redirects/telemetry.ts` (counting only; the flush is enabled in Phase 10) with `SF/test/redirects/telemetry.test.ts` first.
- [ ] T055 [US1] **Gate** — bench `SF/test/perf/redirect-map.bench.ts` under `next start` of the standalone build: 50 000 exact + 1 000 pattern/prefix rules ⇒ added p95 < 1 ms, heap < 40 MB per channel (SC-001). If the default middleware runtime misses the budget, switch the middleware to `runtime: 'nodejs'` and re-measure (plan § Risks); record numbers in the PR.
- [ ] T056 [US1] End-to-end `BT/integration/url_redirects/storefront-e2e.test.ts` (or the storefront conformance harness, whichever already starts both): a rule saved through the admin API is in force on a running storefront within 60 s (SC-002); a deleted rule stops within 60 s; module off ⇒ map dropped within 60 s.
- [ ] T057 Changeset (storefront is not a published package: `pnpm changeset --empty` if nothing published changes); PR-3 verification incl. `pnpm --filter storefront run test`, `pnpm --filter storefront run build`.

## Phase 6: US3 — sitemaps never list a redirected address (PR-4)

**Independent test**: SC-005 fixture green in both sitemaps.

- [ ] T058 [P] [US3] Failing `packages/modules/seo/src/backend/services/sitemap-redirect-filter.test.ts`: URLs matched by the map (always-rule over a live product, category, CMS page, blog URL; pattern and prefix covering live URLs; a **resolve entry** over a live URL — ruling OQ-6) are omitted per language through `isRedirectSource`; module absent ⇒ nothing omitted; the port is resolved only after `effectiveState.isPresent('url_redirects')` and never inside a `catch` (`check:port-catches`).
- [ ] T059 [P] [US3] Failing `BT/integration/seo/sitemap-redirects.test.ts`: `url_redirects.rules.changed.v1` and `url_redirects.map.compiled.v1` mark every cached sitemap stale; deleting the rule lists the URL again (US3 scenarios 1–3).
- [ ] T060 [P] [US3] Failing `SF/test/seo/sitemap-redirects.test.ts`: `SF/app/sitemap.ts` drops matched product/category/CMS/blog URLs, resolve-entry sources included; no map ⇒ unchanged output.
- [ ] T061 [US3] Implement the filter in `packages/modules/seo/src/backend/services/sitemap-generator.service.ts` through `lazyPort<UrlRedirectMapPort>(ctx, 'urlRedirectMapPort')`; the two subscriptions in `packages/modules/seo/src/backend/index.ts`; the `degrades-without` entry (with `whenAbsent` from `contracts/events-and-ports.md` §5) in `packages/modules/seo/src/manifest.ts`. T058, T059 green.
- [ ] T062 [US3] Implement the storefront filter in `SF/app/sitemap.ts` using the route runtime's map reader. T060 green.
- [ ] T063 Changeset (`mod-seo`: minor); regenerate; PR-4 verification incl. `check:port-dependencies` (the deactivation-consequence ledger entry).

## Phase 7: US1/US5 — admin UI (PR-5)

**Independent test**: `admin/test/modules/url_redirects/*.test.tsx` green; designer review signed.

- [ ] T064 [P] [US1] Failing `admin/test/modules/url_redirects/RulesList.test.tsx`: admin-kit data table, filters of admin-api.md §1 incl. the read-only "Kept by products and blog" origin filter (rows not editable), sort by hits/last hit, bulk enable/disable/delete, health badges and the `publication` marker ("public" / "for signed-in buyers only", research R-20) with labels from `UR/src/admin/lib/labels.ts` (`defineEnumLabels`).
- [ ] T065 [P] [US1] Failing `admin/test/modules/url_redirects/RuleForm.test.tsx`: target kinds (path, URL, entity, none for 410), entity picker per registered type, live validation (debounced `POST /rules/validate`) showing refusals and warnings, `confirmShadowing` and `flattenChains` confirmations, `expectedVersion` conflict message, query handling and "applies" fields with explanations, prefill from `?notFoundEntryId=` (used in Phase 10).
- [ ] T066 [P] [US1] Failing `admin/test/modules/url_redirects/ChannelStatus.test.tsx`: revision, compiled at, counts vs limits, warnings list linking to rules.
- [ ] T067 [US1] Designer brief and review (endora-commerce-designer) of the rule form, list and status screen against `.claude/skills/ux-laws/SKILL.md`; record the outcome in the PR.
- [ ] T068 [US1] Implement `UR/src/admin/pages/RulesList.tsx`, `RuleForm.tsx`, `ChannelStatus.tsx`, `UR/src/admin/lib/{api,labels}.ts`. T064–T066 green.
- [ ] T069 [US1] Entity target picker `UR/src/admin/components/EntityTargetPicker.tsx`: per entity type, the existing admin pickers where they exist (product picker in admin-kit) and the admin global search filtered by type otherwise; an unknown/new type (landing pages, spec 214) falls back to an id field showing the resolved address from `validate` — no per-type code needed to support a new type.
- [ ] T070 [P] [US1] i18n of every admin string in `UR/i18n/{en,pl}.json`; `pnpm --filter backend run i18n:hardcoded` clean for the new files.
- [ ] T071 [US1] Register routes, the nav entry (`requiredPermission: 'url_redirects:read'`, same group as SEO) and breadcrumbs in `UR/src/admin/index.ts`, replacing the T031 placeholders; palette coverage test green.
- [ ] T072 [US8] Admin off-state test `admin/test/modules/url_redirects/off-state.test.tsx`: with the module absent from the enabled-set, no nav entry, routes, palette actions or settings group.
- [ ] T073 PR-5 verification incl. `pnpm --filter admin run test`, `pnpm --filter admin run build`.

## Phase 8: US2 — import, export, dry run, undo (PR-6)

**Independent test**: quickstart §2; SC-003 bench.

- [ ] T074 [P] [US2] Write the fixture `specs/213-url-redirects/fixtures/migration-sample.csv` (1 000 rows; planted: loop, chain, off-site target, live-page shadow, product former-key override, unknown SKU, duplicate in file, read-only product row, three regex-looking sources such as `^/shop/(.*)\.html$`) and its expected report `migration-sample.expected.json`.
- [ ] T075 [P] [US2] Failing `UR/src/backend/services/rule-import.test.ts`: `importRules` dry run writes nothing and reports exactly the fixture's findings; apply writes one `url_redirect.import` audit entry with the import id and counts; `url_redirect_imports.pre_state` holds updated/deleted rows; `flattenChains`; natural-key upsert and `action=delete`; each regex-looking row refused with `URL_REDIRECT_SOURCE_REGEX_NOT_SUPPORTED` and the per-row sentence naming `*`/`**` (ruling OQ-2), the other rows unaffected; entity business keys resolved through the registry (`resolveKeys`), unknown `target_type` refused; read-only rows skipped.
- [ ] T076 [P] [US2] Failing `UR/src/backend/commands/import-revert.test.ts`: revert deletes created rules, restores pre-states, lists rules whose `version` moved as conflicts; second revert ⇒ `URL_REDIRECT_IMPORT_NOT_REVERTIBLE`.
- [ ] T077 [P] [US2] Failing `packages/modules/import_export/src/backend/services/adapters/url-redirects.adapter.test.ts`: column grammar of `contracts/csv-format.md` through `parseCsv`; export round trip (export → import ⇒ all `unchanged`, US2 scenario 9); entity targets exported by id; `owners: ['url_redirects']`; entity withdrawn when the module is off (404 as an unknown slug).
- [ ] T078 [US2] Failing contract test `BT/contract/import_export/url-redirects.test.ts`: per-entity gate `url_redirects:read` (export) / `url_redirects:write` (import); the any-of centre gate admits a holder of either code.
- [ ] T079 [US2] Implement `UR/src/backend/services/rule-import.ts`, the Commands `url_redirect.import` and `url_redirect.import.revert`, `urlRedirectRuleReadPort.exportRows` and `urlRedirectRuleCommandPort.importRules` (doc blocks per composition item 2a), and the `GET /imports`, `POST /imports/:id/revert` routes. T075, T076 green.
- [ ] T080 [US2] Implement `packages/modules/import_export/src/backend/services/adapters/url-redirects.adapter.ts`, add it to the adapter table and `ImportExportPorts`, add `url_redirects:read`/`:write` to `anyImportExportCode` in `packages/modules/import_export/src/backend/routes.ts` (and its `routes.test.ts` union assertion), and the two `degrades-without` entries in `packages/modules/import_export/src/manifest.ts`. T077, T078 green.
- [ ] T081 [P] [US2] Imports list with undo `UR/src/admin/pages/Imports.tsx` with its test first (`admin/test/modules/url_redirects/Imports.test.tsx`); dry-run report rendering in the import centre uses its existing report view (codes labelled from `UR/i18n`).
- [ ] T082 [US2] Bench `BT/perf/url_redirects/import.bench.ts`: dry run and apply of 50 000 rows ≤ 60 s each (SC-003). If apply misses it, move apply behind the same port onto a BullMQ job (research R-16) before merging.
- [ ] T083 Changesets (`mod-import-export`: minor; `mod-url-redirects`: minor); regenerate; PR-6 verification.

## Phase 9: US4 — automatic redirects on category and CMS page moves (PR-7)

**Independent test**: quickstart §4; SC-006.

- [ ] T084 [P] [US4] Failing `packages/modules/catalog/src/backend/commands/category-address-moved.test.ts`: the category update Command (and `catalogCategoryCommandPort.update`, same factory) emits `storefront_address.moved.v1` with one move per carrying channel × channel language when `slug` changes, computed by `categoryStorefrontPaths` (T041); no event when the slug is unchanged; nothing on rollback.
- [ ] T085 [P] [US4] Failing `packages/modules/cms/src/backend/services/cms-page-address-moved.test.ts`: `cms_page.update` and the parent change emit moves for the page and every descendant whose public path changed (slug, a language's slug, parent with parent path included, toggling `parentPathInUrl`), per channel and language, chunked at 500.
- [ ] T086 [P] [US4] Failing `UR/src/backend/services/automatic-rules.test.ts`: subscriber Command `url_redirect.automatic.record` (system actor, `source: 'storefront_address.moved'`) creates exact, language-scoped, `if_not_found`, 308, entity rules; skips a source held by a manual rule (FR-024); idempotent under redelivery; respects `url_redirects.automatic_enabled`; `a → b → c` lands both on the entity.
- [ ] T087 [P] [US4] Failing `UR/src/backend/workers/maintenance.purge.test.ts`: `url_redirect.automatic.purge` removes automatic rules whose entity the registry reports `missing`; manual rules kept and flagged `target_missing`.
- [ ] T088 [US4] Failing `BT/integration/url_redirects/automatic.test.ts`: Story 4 scenarios 1–6 end to end through the compiler (incl. a new category taking the old slug ⇒ live page wins; module off during the change ⇒ no rule after re-enable).
- [ ] T089 [US4] Implement the subscriber and Command in `UR/src/backend/services/automatic-rules.ts` (`ctx.subscribe('storefront_address.moved.v1', …)`) and the purge in `UR/src/backend/workers/maintenance.worker.ts` (daily, `ctx.worker`). T086, T087 green.
- [ ] T090 [US4] Implement the category emission in `packages/modules/catalog/src/backend/commands/category.commands.ts` through `categoryStorefrontPaths`. T084 green. **Spec 214 hand-off**: if #2670 gives categories reserved per-channel+language keys with their own former keys (the product shape, research R-3's line), this emission is removed and the category source reports those keys through `classifyPaths`/`formerAddresses` instead — the registry, rule model and admin need no change; note this in the function's JSDoc.
- [ ] T091 [US4] Implement the CMS emission in `packages/modules/cms/src/backend/services/cms-page-service.ts` and the parent-change path, over `page-paths.ts`. T085, T088 green.
- [ ] T092 Changesets (`mod-catalog`, `mod-cms`: minor — new event); PR-7 verification.

## Phase 10: US6 — telemetry, not-found log and hit counts (PR-8)

**Independent test**: quickstart §5.

- [ ] T093 [P] [US6] Failing `SF/test/redirects/not-found-reporter.test.ts`: `SF/app/not-found.tsx` reports the path (no query) for the CMS catch-all and a route-level `notFound()`; reserved areas except `p`, `c`, blog prefixes and technical paths never reported (US6 scenario 3); skipped when the map says the log is off or there is no map; aggregator bounded at 1 000 paths per window, flush at most every 60 s, fire-and-forget.
- [ ] T094 [P] [US6] Failing contract test `BT/contract/url_redirects/telemetry.test.ts`: `POST /api/v1/storefront/url-redirects/telemetry` (`salesChannelAccess: 'open'`, body ≤ 64 KB, rate-limited, `202`), channel from scope only, foreign `ruleId`s ignored, paths re-normalised and re-filtered server-side, module off ⇒ 503.
- [ ] T095 [P] [US6] Failing `UR/src/backend/workers/maintenance.telemetry.test.ts` (ruling OQ-4): Redis aggregates persisted every 5 min into `url_redirect_not_found_paths` (path, hits, first seen, last seen) and rule `hit_count`/`last_hit_at`; trim to 20 000 per channel through `selectEvictions`; at most 2 000 new paths per channel per window (the rest counted as dropped); delete unseen beyond `not_found_retention_days` (default 90); no IP/UA/referrer column or value anywhere (schema assertion).
- [ ] T095a [P] [US6] Failing unit test `UR/src/backend/services/not-found-eviction.test.ts` for the pure `selectEvictions(rows, cap)` (ruling OQ-4): evicts least recently hit first; single-hit rows before multi-hit rows; a flood scenario — 20 000 real paths each hit ≥ 2 times over the last week, then 50 000 one-off junk paths in an hour — keeps every real path; ties broken by path for determinism; implement in `UR/src/backend/services/not-found-eviction.ts`.
- [ ] T096 [P] [US6] Failing `UR/src/backend/commands/not-found.commands.test.ts`: `url_redirect.not_found.dismiss`; `POST /rules` with `notFoundEntryId` resolves the entry in the same transaction (origin `not_found_log`).
- [ ] T097 [US6] Implement the telemetry route and Redis writers (`UR/src/backend/services/telemetry.service.ts`), the persistence and trimming in the maintenance worker, the not-found routes of admin-api.md §3, and the dismiss Command; trimming uses `selectEvictions` (T095a). T094–T096 green. Add the audit-coverage ledger entry for the telemetry writes with the plan's Complexity Tracking reason.
- [ ] T098 [US6] Implement `SF/lib/redirects/telemetry.ts` flush and the reporter call in `SF/app/not-found.tsx`. T093 green.
- [ ] T099 [P] [US6] Failing then implement `UR/src/admin/pages/NotFoundLog.tsx` (`admin/test/modules/url_redirects/NotFoundLog.test.tsx`): per-channel list sorted by hits, first/last seen, **Create redirect** (opens the form prefilled), **Dismiss**, include-dismissed filter.
- [ ] T100 [US6] Integration `BT/integration/url_redirects/not-found-log.test.ts`: Story 6 scenarios 1–6.

## Phase 11: US7 — map tester (PR-8)

**Independent test**: quickstart §6.

- [ ] T101 [P] [US7] Failing `UR/src/backend/services/tester-simulate.test.ts`: simulate ≤ 10 000 rows against the channel map (and a draft map), following rule hops ≤ 10, loop outcome, expected-target comparison after normalisation, product/blog former keys explained, resolve entries reported as "depends on the visitor" (research R-20).
- [ ] T102 [P] [US7] Failing `UR/src/backend/services/tester-live-guard.test.ts` (ruling OQ-5 as amended 2026-12-17), each case through a stub resolver and stub HTTP servers, no real socket:
  - **own origin auto-allowed**: a run against the origin of the channel's `sales_channels.storefront_url` (and, with no setting, of `STOREFRONT_BASE_URL`) starts with an **empty** `tester_allowed_hosts`; the configured path/query is dropped (origin only); the `fallback` rung is never auto-allowed; a configured address with `user:password@` is not an origin; the own origin resolving to `127.0.0.1` or a container address is **allowed** (the crawler-file preview's rule);
  - **allow-listed hosts**: any other host is refused (`URL_REDIRECT_TEST_HOST_NOT_ALLOWED`) until it is on `tester_allowed_hosts`; the setting is writable only with `settings:write` (a `url_redirects:write`-only holder is refused on the settings route); an allow-listed host resolving to a private, loopback, link-local or CGNAT address is refused through `outboundFetch` unless `OUTBOUND_ALLOWED_CIDRS` lists it, and a DNS answer flipping to `127.0.0.1` between check and connect is refused (lookup-time check);
  - **hop re-check**: own origin → 301 to an allow-listed host is followed through the outbound guard; own origin → 301 to an unlisted host ends `left_allowed_hosts` and the stub for that host records **zero** requests; allow-listed → 302 to the own origin is followed; a hop to `http://169.254.169.254/` is never requested; a protocol-relative `Location` is resolved against the current URL and then checked;
  - **what is sent**: no `Cookie`, no caller headers, no `Authorization` — except the configured basic credentials, sent only to the run's starting origin and **not** to a hop on another origin; the credentials are never returned by any route or written to results;
  - **bounds**: a 10 s timeout per request and a 64 KiB body cap counted while reading (a stub streaming 10 MB is cut at the cap; `Content-Length` is ignored).
- [ ] T102a [P] [US7] Extract the shared pure helpers `storefrontOriginOf(address)` and `pickStorefrontAddress({ setting, env })` into `CON/storefront-address.ts` with their tests first (`CON/storefront-address.test.ts`: origin only, credentials ⇒ null, non-http(s) ⇒ null, rung order setting → env → fallback with the rung named); refactor `packages/modules/seo/src/backend/services/crawler-file-preview.service.ts` (`crawlerFileTarget`) and `storefront-address.service.ts` to call them with **no behaviour change** — their existing tests stay green unmodified; changeset `mod-seo` patch.
- [ ] T103 [P] [US7] Failing `UR/src/backend/workers/test-run.worker.test.ts` with a stub HTTP server (ruling OQ-5 limits): `redirect: 'manual'`, ≤ 10 hops, concurrency 4, per run ≤ 10 000 addresses and ≤ 50 000 requests (row outcome `error`/`limit` beyond), one live run per administrator and two per instance (`URL_REDIRECT_TEST_LIMIT_REACHED`), ≤ 5 requests per second per host across concurrent runs (Redis token bucket, asserted with two runs on one host), 10 s timeout, cancel, results rows and CSV; runs expire after 14 days (maintenance).
- [ ] T104 [US7] Failing contract test `BT/contract/url_redirects/tester-api.test.ts`: `/test-runs/simulate` (`url_redirects:read`), `/test-runs/live` (`url_redirects:write`), list/get/results.csv/cancel; `url_redirect.test_run.create` and `.cancel` audited.
- [ ] T105 [US7] Implement `UR/src/backend/services/tester.service.ts`, `UR/src/backend/services/tester-http.ts` (own-origin requests with the preview's bounds; allow-listed requests through `outboundFetch` from `@endora-commerce/platform/http` with `redirect: 'manual'`; per-hop destination decision; basic credentials only to the starting origin), `UR/src/backend/workers/test-run.worker.ts` (`ctx.worker`, `enterSystemScope`), routes of admin-api.md §4 (`base_kind` recorded per run). T101–T104 and T102 green.
- [ ] T106 [P] [US7] Failing then implement `UR/src/admin/pages/Tester.tsx` (`admin/test/modules/url_redirects/Tester.test.tsx`): paste or upload, simulate/live switch, progress, per-row report, download.
- [ ] T107 [US8] Off-state additions to `BT/contract/url_redirects/off-state.test.ts`: telemetry refused, compile/test-run/maintenance workers paused (job left waiting, not failed), `storefront_address.moved.v1` creates no rule while off.
- [ ] T108 Changesets; regenerate; PR-8 verification incl. storefront tests and build.

## Phase 12: Documentation, release note, polish (PR-9, plus a fragment in each earlier PR)

- [ ] T109 [P] Write `UR/docs/url-redirects.md` (operator and integrator page: rules, match types, normalisation, query handling, statuses, targets and allowed hosts, precedence, automatic redirects incl. "nothing is created while the module is off", product/blog former keys and their `seo` gate — with an explicit paragraph that switching `seo` off does not stop these rules and switching this module off does not stop product/blog former-key redirects (ruling OQ-1) — import/export columns, not-found log and privacy, tester and its host rules, sitemaps, settings, permissions, errors, off-state, the public map and what it never contains, resolve entries and how signed-in buyers and closed channels are served (ruling OQ-6), the regex refusal and how to write a pattern instead (ruling OQ-2), the not-found log bounds and eviction (ruling OQ-4), the tester's own-origin rule, allow-list, hop re-check, what it sends and its limits (ruling OQ-5 as amended)). Each earlier PR adds the section for what it ships; this task completes it.
- [ ] T110 [P] Polish translation `docs/i18n/pl/docusaurus-plugin-content-docs/current/modules/url-redirects.md` with its translation-cache entry, per `docs/docs/contributing/documentation-i18n.md`; `pnpm --filter backend run check:docs-translations` and `check:module-docs` clean.
- [ ] T111 [P] Update owner pages EN + PL: `packages/modules/cms/docs/cms/index.md` (replace "there is no automatic redirect from it" with the automatic redirect behaviour), `packages/modules/catalog/docs/catalog.md` (category slug changes), `packages/modules/catalog/docs/catalog/url-keys-and-redirects.md` (manual rules override former keys), `packages/modules/seo/docs/seo.md` (sitemap omission, and the same independence paragraph as T109 — ruling OQ-1), the `import_export` page (new entity), `packages/modules/sales_channels/docs/sales_channels/admin-usage.md` (prefix switch vs raw and language rules), and their Polish counterparts.
- [ ] T112 Add the 0.116.0 upgrade note section "URL redirects module" to `docs/docs/upgrading-an-instance/0.116.0.md` and `docs/i18n/pl/docusaurus-plugin-content-docs/current/upgrading-an-instance/0.116.0.md`: the module is on by default (ruling OQ-3); **an instance with no rules answers every storefront request exactly as before**; what changes over time is that category and CMS address changes now leave redirects and not-found paths are logged (path only); how to switch either off; storefront upgrade (`/gone` route, middleware step, `cms.reserved_slug_segments` gains `gone`); a custom storefront applies rules by reading the map and the published matcher; new events for module authors. If the release is cut before PR-9, move the section to the next release's page.
- [ ] T113 [P] Run `quickstart.md` end to end on a local stack; fix every divergence in docs or code.
- [ ] T114 Final repository checks: `pnpm run build:packages`, `pnpm -r run typecheck`, `pnpm -r run lint`, `pnpm --filter backend run test:unit:fast`, `pnpm --filter '!backend' run test`, targeted contract/integration suites of `url_redirects`, `seo`, `import_export`, `catalog`, `cms`; `pnpm run check:naming && pnpm run check:language`; grep `backend/test/**` for every path renamed or removed; `composer:generate`/`manifests:generate` produce no diff; `pnpm changeset:status` lists the expected packages.

---

## Dependencies

- Phase 1 → Phase 2 → Phase 3 (PR-1). Phase 4 (PR-2) needs PR-1.
- PR-3 (Phase 5), PR-4 (Phase 6), PR-6 (Phase 8), PR-7 (Phase 9) each need PR-2 and are independent
  of each other; **PR-4 merges no later than PR-3**.
- PR-5 (Phase 7) needs PR-1; its health and status views need PR-2.
- PR-8 (Phases 10, 11) needs PR-3 (storefront telemetry) and PR-5 (admin form prefill).
- PR-9 last; every earlier PR carries its own doc section and changeset.

Story completion: US1 + US5 + US8 after PR-3; US3 after PR-4; US2 after PR-6; US4 after PR-7;
US6 + US7 after PR-8.

## Parallel opportunities

- Phase 2: T006/T009/T011/T012 in parallel (different files).
- Phase 3: T015, T016, T017, T021 in parallel; T029 beside T026.
- Phase 4: the three owner sources T041/T042/T043 in parallel, and their tests T035.
- After PR-2: PR-3, PR-4, PR-6 and PR-7 can be built by different people at once.
- Phase 7: T064–T066 tests in parallel; Phase 10/11: T093–T096 and T101–T103 in parallel.

## Implementation strategy

MVP = PR-1 + PR-2 + PR-3 + PR-4: hand-entered rules answered in one hop on the storefront, never
listed in a sitemap, absent when off (US1, US3, US5, US8). Then the admin UI (PR-5) and import
(PR-6) make it usable for a real migration; automatic redirects (PR-7) close the category/CMS gap;
the 404 log and tester (PR-8) support cleanup and launch checks.

## Ruling traceability (2026-12-17)

| Ruling | Tasks |
| --- | --- |
| OQ-1 — `seo` and URL redirects are independent switches | T003, T020, T109, T111 |
| OQ-2 — no regex; regex-looking sources refused per row | T007, T008, T016, T024, T074, T075, T109 |
| OQ-3 — on by default; no rules ⇒ exactly as before | T003, T049, T112 |
| OQ-4 — 90 days, 20 000 paths, path + hits + first/last seen, flood-resistant LRU eviction; two-tier order and 2 000-new-paths cap accepted (follow-up, 2026-12-17) | T095, T095a, T097, T109 |
| OQ-5 as amended 2026-12-17 — own storefront origin auto-allowed (crawler-file preview's guards, shared helpers), allow-list (`settings:write`) for other hosts through `outboundFetch`, every hop re-checked, no cookies/credentials, time and byte bounds, per-run and per-second limits | T102, T102a, T103, T105, T109 |
| OQ-6 — public map with source-only resolve entries, resolve endpoint (60/min, burst 10, per IP and per session, route-wide, Redis-backed; UUID rule ids), closed channels — confirmed 2026-12-17 | T006, T007, T009, T033, T035, T037, T037a, T040a, T048a, T052, T058, T060, T064, T101, T109 |
