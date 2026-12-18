---
description: "Task list for feature 213 — URL redirects"
---

# Tasks: URL redirects — migration maps, automatic address moves, a 404 log and a map tester

**Input**: `specs/213-url-redirects/` — `plan.md`, `spec.md`, `research.md` (R-1 – R-22),
`data-model.md`, `contracts/` (`admin-api.md`, `storefront-map.md`, `events-and-ports.md`,
`csv-format.md`), `quickstart.md`.
**Measured against**: `origin/master` `d7693f88`.

**Tests**: required — Constitution III (TDD, NN). In every phase a test task comes **before** the
implementation task it proves, and must be seen **failing** before the implementation starts. Each
PR ends with its own verification task (typecheck, lint, targeted tests, the package suites).

**Rulings**: Rulings dated 2026-12-17, made on the owner's behalf; owner informed, no override
(spec.md § *Rulings*) — OQ-1 – OQ-6 (OQ-6 as amended after review item B1) and R1 – R4. No task is
blocked. A task that implements a ruling says so with `(ruling OQ-n)` in its text, and the index at
the end lists them, so an override finds every task it touches. The review of PR #2676 is traced the
same way (`(review Bn)`, `(review n)`, re-review `(S n)`), indexed at the end. Spec 214's hand-off
(`specs/214-category-url-keys/contracts/ports-and-events.md` §7, at `1eb71b0101`) is folded into
T035, T036, T041, T075, T077, T084, T090 and T109, marked `(214 §7.n)`. **Owner ruling OD-1**
(2026-12-17, spec.md § *Owner rulings*) — operator undo of a bulk delete — is Phase 13 (PR-10),
marked `(OD-1)`. The review of PR #2706 (PR-1) is traced as `(review N1)` … `(review N8)`, indexed
at the end; N1 and N2 block PR-2, N4 – N8 are follow-ups marked **follow-up, not a PR-2 blocker**.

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
| **PR-2** compiler, map and lazy endpoint | 4 | address-source registry, `catalog`/`cms`/`blog` sources, compile worker (two tiers), map endpoint, lazy resolve endpoint; the graph check's exposure walk and keep-the-rest chain (review N1, N2) | PR-1 |
| **PR-3** storefront | 5 | trailing-slash reproduction, map reader, middleware step, internal headers, `/gone`, lazy helper in four routes, hit counter (counting only), SC-001 bench, SC-007 | PR-2 |
| **PR-4** sitemap filter | 6 | `seo` and storefront sitemap filters | PR-2; **must merge before or with PR-3** (see note) |
| **PR-5** admin UI | 7 | rules list, form, channel status | PR-1 (PR-2 for health and tier) |
| **PR-6** import/export | 8 | adapter, dry run, flatten, undo, visibility | PR-2 |
| **PR-7** automatic redirects | 9 | tracking sources, known addresses, reconcile, purge | PR-2 |
| **PR-8** 404 log and tester | 10, 11 | telemetry, not-found log, tester (simulate + live) | PR-3, PR-5 |
| **PR-9** docs and release | 12 | module page EN+PL, owner-page updates, 0.116.0 upgrade note | all |
| **PR-10** bulk-delete undo (OD-1) | 13 | `url_redirect_operations`, the bulk delete writing it, the undo Command and routes, inline Undo, *Bulk deletions* page, purge | PR-1, PR-5; **merges before PR-9** |

**Release gate** (review 14). The module is on by default (ruling OQ-3) and PR-3 makes rules
effective before the admin UI, the import and the automatic redirects exist. So no release may
contain part of the series:
- **T000** Create the integration branch `integration/213-url-redirects` from `origin/master`. PR-1
  … PR-10 each target it, each reviewed on its own; only the complete series merges into `master`, in
  one merge request opened after PR-9. The integration branch is rebased on `master` between PRs,
  and the backend suite (`backend-suite.yml`, `workflow_dispatch`) is run on it before that final
  merge request, since D-198 keeps the suite off pull requests.
- **Order with spec 214** (coordinator ruling, 2026-12-18, replacing "spec 214 first"). The
  category address source (T041b) needs spec 214's category URL keys and
  `category.url_keys.updated.v1`, which are on `integration/214-category-url-keys` (PR #2719)
  only, while 214's release-gate test T061 needs 213 on `master` with that source. The order is:
  (1) 213's integration merge request into `master`, without T041b; (2) 214's integration merge
  request; (3) T041b together with 214's T061, in the merge request right after 214's. **No release
  is cut until all three are on `master`**: a release between them would ship redirects with no
  automatic category moves, and category targets unresolved.

**Note on PR-4.** FR-038 is an invariant: once PR-3 makes rules effective, an "always" rule over a
live page would be listed in a sitemap until PR-4 lands. PR-4 needs only PR-2, so it merges into the
integration branch no later than PR-3. Each PR carries its own docs fragment and changeset; PR-9
completes and translates them.

---

## Phase 1: Setup (PR-1)

- [x] T001 Create the package skeleton `UR/package.json` (`@endora-commerce/mod-url-redirects`, version in the lockstep group, `files` incl. `i18n`, `docs`), `UR/tsconfig.json`, `UR/tsconfig.build.json`, `UR/eslint` wiring, copying the layout of `packages/modules/seo/` (no `test/` directory: tests sit beside their subjects).
- [x] T002 [P] Create `UR/src/manifest.ts` with id, name, description (sentence the `/platform/modules` screen shows, saying what switching off withdraws), version, `i18n: { bundlesDir: 'i18n' }`, `docs: { dir: 'docs' }`, empty `permissions`/`actions`/`settings` to be filled in Phase 3, and `UR/i18n/{en,pl}.json` with the module name.
- [x] T003 Declare `dependencies: ['auth', 'settings']` — **not** `seo` (ruling OQ-1: independent switches), and **not** `catalog`/`cms`/`blog` (research R-8) — and `activation: { settingCode: 'url_redirects.enabled', default: true }` (ruling OQ-3) in `UR/src/manifest.ts` (`contracts/events-and-ports.md` §4).
- [x] T004 Run `pnpm --filter backend run composer:generate`, `pnpm --filter backend run manifests:generate` and `pnpm install --lockfile-only`; commit the generated registries and the lockfile change.
- [x] T005 [P] Add the changeset `.changeset/2666-url-redirects-module.md` (`@endora-commerce/mod-url-redirects` and `@endora-commerce/contracts`: minor) describing the new module and the contracts additions.

## Phase 2: Foundational — contracts and matcher (PR-1)

**Blocking**: every later phase uses these shapes and the matcher.

- [x] T006 [P] Write `CON/url-redirect-matcher.vectors.ts`: shared vectors `{ map, request, expected }` covering
  - every row of research R-4 (exact, prefix with/without keep-remainder, `*`, `*.html`, trailing `**`);
  - R-5 (case, trailing slash, double slash, percent-encoding, `/żółw` ≡ encoded, query ignore with tracking kept, pass with target precedence, match subset);
  - **captures in the visitor's spelling** (`/Shop/Bosch-X.html` against `/shop/*/*.html` → `$2` = `Bosch-X`; a segment whose case folding changes its length uses the folded capture) (review nit);
  - R-6 (targets that would become `//` or `/\` after substitution → no decision; off-list host → no decision);
  - **the total order of `contracts/storefront-map.md` §3.1, one vector per tie-break step** — tier (a lazy-set map consulted only after the public one), scope, match type, each specificity rule, raw before language, `created_at`, id (review 2);
  - language rules (logical path + prefix), 410, protected paths never matched;
  - a lazy-set map with `entityTargets` answering `{ kind: 'entity' }`;
  - `trailingSlashRedirect` vectors taken from `next@15.5.29` on the pre-change storefront (`/x/` → 308 `/x`, query kept, `/` untouched, `/.well-known/x/`, `/en/x/`) (review B4);
  - repeated-slash and backslash sources normalise to the one-slash form (ruling R1: the matcher collapses them; the two-hop path through Next is a storefront fact, asserted in T048b, not a matcher vector);
  - `notFoundPathAdmissible` vectors: `/en/returns/track/<token>`, `/en/compare/share/<token>`, `/en/invitations/<token>` refused like their unprefixed forms; a path with `@` or `%40`; a UUID, 40 hex characters, `AbC123dEf456GhI789jKl0`; real slugs such as `cordless-drill-18v-bosch-professional-gsr` accepted (review 4).
- [x] T007 Write failing `CON/url-redirect-matcher.test.ts` running the vectors, plus property tests: normalisation is idempotent; no generated input yields a `location` starting `//` or `/\`; match time is linear on adversarial inputs (10 000-segment path, 1 000 patterns) within a fixed budget; `matchRedirect` constructs no `RegExp` from map data (spy on `RegExp`) (ruling OQ-2); the candidates of every bucket come out in §3.1 order whatever order the rules were created in (shuffled-input property).
- [x] T008 Implement `CON/url-redirect-matcher.ts` per `contracts/storefront-map.md` §2–§4.0 (types, `normalizeRequestPath`, `normalizeSource`, `matchRedirect`, `validateTarget`, `isRedirectSource`, `trailingSlashRedirect`, `notFoundPathAdmissible`, `looksLikeSecretSegment`, `looksLikeRegex` (ruling OQ-2), `TRACKING_PARAMETERS`, `PROTECTED_PATHS`) with no import of `zod` or of any other contracts file that imports it; T007 green.
- [x] T009 [P] Write failing `CON/url-redirects.test.ts`: schema tests for `urlRedirectRuleInputSchema` (every refusal of `contracts/admin-api.md` §5 that is shape-only; `statusCode` defaults to `301` — FR-004), `urlRedirectCsvRowSchema`, `compiledRedirectMapSchema` (parses every public vector map of T006 and **refuses** a map carrying `entityTargets`) (ruling OQ-6 as amended), `urlRedirectResolveRequestSchema` (`path` ≤ 2 048, `search` ≤ 1 024, `language` nullable, body ≤ 4 KB) and `urlRedirectResolveAnswerSchema` (`redirect` | `gone` | `none`), the two events, `UrlAddressSource` shape (a source with `tracksMoves: true` must have `addressesOf` and `listAddresses`). **`entityType` is an open, validated string** (`^[a-z][a-z0-9_]{1,31}$`), never an enum — product, category, cms_page, blog_post, blog_category today; `landing_page` (#2668) and whatever spec 214 (#2670) needs later without a contracts change.
- [x] T010 Implement `CON/url-redirects.ts` (admin API, CSV row, map and resolve schemas, ports `UrlRedirectMapPort` (with `redirectSources`) / `UrlRedirectRuleReadPort` / `UrlRedirectRuleCommandPort` with `Container name:` markers, events `url_redirects.rules.changed.v1` / `url_redirects.map.compiled.v1`, `UrlAddressSource`, `AddressClass`, `TrackedAddress`, error and warning codes) and export from `CON/index.ts`; T009 green. *PR-1 note:* the three port interfaces were withdrawn again before merge — `check:port-shape` refuses a `Container name:` that nothing registers (`container-name-unregistered`, no ledger entry wanted), so `UrlRedirectMapPort` lands with T039 and the read/command ports with T079.
- [x] T011 [P] Failing `CON/url-redirect-matcher.purity.test.ts` (the storefront middleware imports this file): the module source references no `process`, `fetch`, `node:` module, `zod` or `@endora-commerce/platform` import; make it green.
- [x] T012 [P] Add `'Signpost'` to `KnownIconNameSchema` in `CON/admin-actions.ts` and its admin icon map entry (find it with `grep -rn "KnownIconName" packages/admin-kit/src`); extend the icon test that enumerates the schema.
- [x] T013 Add the two event names to the internal (not offered) list in `CON/webhook-offered-events.test.ts`.
- [x] T014 `pnpm run build:packages`; `pnpm --filter @endora-commerce/contracts run test`.

## Phase 3: US1/US8 — module core: rules, Commands, admin API (PR-1)

**Goal**: rules can be created, validated, listed and deleted through an audited API; the module is
absent when off. **Independent test**: `BT/contract/url_redirects/rules-api.test.ts` green.

### Tests first

- [x] T015 [P] [US1] Failing entity/migration test `UR/src/backend/entities/entities.test.ts`: the seven tables of data-model.md §1–§5a exist with their constraints; the natural key is unique **through `natural_key_hash`** and the SQL `check` refuses a row whose hash disagrees with its columns; a rule with a 2 048-character source and a 512-character query key inserts (no btree tuple-size failure) (review 7); every entity `@GlobalEntity()`; failing entry in the entity-classification ledger test (find it with `grep -rln "GlobalEntity" backend/test/unit | head`).
- [x] T016 [P] [US1] Failing `UR/src/backend/services/rule-validator.test.ts`: regex-looking sources (`^/a`, `/a$`, `/a/.*`, `/a\d+`, `/(a|b)`, `/[a-z]`, `/a{2}`, `(?i)`) refused with `URL_REDIRECT_SOURCE_REGEX_NOT_SUPPORTED` naming the offending token, while literal addresses such as `/a%28b%29`, `/a+b`, `/a$b` and `/price%24` are accepted (a `$` is refused only at the end; a trailing literal `$` is written `%24`) (ruling OQ-2); every refusal of `contracts/admin-api.md` §5 (source invalid/protected/taken, pattern invalid, target invalid/off-site/entity not found, language not served, limit 100 000 rules and 1 000 prefix+pattern per channel counting all-channels rules) and warnings (`OVERRIDES_ENTITY_REDIRECT`, `SHADOWED_BY_LIVE_PAGE`, `LAZY_RULE_OVER_LIVE_PAGE` for an entity target the source reports `restricted` over a live address), using a fake address-source registry. The protected list = `PROTECTED_PATHS` + `cms.reserved_slug_segments` minus the entity-addressed segments `p`, `c` and the blog prefixes.
- [x] T017 [P] [US1] Failing `UR/src/backend/services/graph-check.test.ts` (research R-12): loop of 2 and of 3, self-loop after normalisation, chain refused, chain flattened (status rule: all permanent ⇒ keep, else 302), chain through a product former key (fake source answers `former`), pattern target sentinel ⇒ warning only, entity and 410 targets have no edge; **a same-platform absolute target is matched on the channel its host belongs to, not the rule's channel** (a rule on channel A targeting `https://b.example/x` chains with B's rule on `/x` and not with A's) (review nit).
- [x] T018 [US1] Failing Command tests `UR/src/backend/commands/rule.commands.test.ts`: `url_redirect.create|update|delete|bulk_update` write exactly one audit entry each with full before/after values (platform-global, `specs/conventions/audit-state.md`), are reversible (create/update/delete undo restores; conflict when `version` moved), emit `url_redirects.rules.changed.v1` with the affected channel ids (`null` for an all-channels rule) once after commit and nothing on rollback; `expectedVersion` stale ⇒ `URL_REDIRECT_VERSION_CONFLICT`; **a create without `statusCode` stores 301** (FR-004) (review nit).
- [x] T019 [US1] Failing contract test `BT/contract/url_redirects/rules-api.test.ts`: every route of `contracts/admin-api.md` §1 with `requireAdmin` literals (`url_redirects:read` / `:write`), 401/403 before validation, list filters and cursor, `validate` writes nothing, `check-url`, `confirmShadowing` and `flattenChains` round trips, error envelope codes, `targetLabel` absent for an entity hidden from the caller.
- [x] T020 [US8] Failing off-state test `BT/contract/url_redirects/off-state.test.ts`: with `url_redirects.enabled = false` (and, separately, platform-disabled), every admin and storefront route — map, resolve, telemetry — answers `503` with code `MODULE_DISABLED`, no palette action/nav entry/settings group in the effective enabled-set, rows untouched; re-enable restores. Includes: product former-key resolve (`GET /api/v1/catalog/products/resolve/:key`) answers as before in both states (it follows `seo`, not this module — ruling OQ-1); and with `seo` off and `url_redirects` on, the map is still served and rules still apply (the other half of the independence).
- [x] T021 [P] [US1] Failing cross-channel test `BT/contract/url_redirects/channel-scope.test.ts` (Principle XII): a rule of channel A never appears in channel B's list filter result nor `check-url` on B; an all-channels rule appears on both.

### Implementation

- [x] T022 [US1] Scaffold the migration with `pnpm --filter backend run migration:new -- --module url_redirects --name init` and write the seven tables, constraints (incl. the `natural_key_hash` unique index and its recomputing `check`) and indexes of data-model.md §1–§5a in raw SQL; entities in `UR/src/backend/entities/*.entity.ts`; export the `entities` array from `UR/src/backend/index.ts`; register in the entity-classification ledger. T015 green.
- [x] T023 [US1] Implement `UR/src/backend/services/address-source-registry.ts` (`urlAddressSourceRegistry`: register — refusing a `tracksMoves` source without both tracking methods — enumerate only effectively present contributors with the contributor's module id on each entry, lookup by `entityType`, and `isKnown(entityType)` that answers false while the owner is absent) — the generic seam for every entity type (spec 214 categories, #2668 landing pages register here, no change to this module).
- [x] T024 [US1] Implement `UR/src/backend/services/rule-validator.ts` (uses the contracts normaliser; reads `cms.reserved_slug_segments` and `sales_channels.storefront_url` through `lazyPort(ctx, 'settingsReadPort')`; entity checks through the registry; regex refusal via `looksLikeRegex`, ruling OQ-2; natural-key hash). T016 green.
- [x] T025 [US1] Implement `UR/src/backend/services/graph-check.ts` over the contracts matcher on a draft of both tiers. T017 green.
- [x] T026 [US1] Implement the Commands in `UR/src/backend/commands/rule.commands.ts` and the service `UR/src/backend/services/rule.service.ts` (Command Bus, reversible capture, event after commit). T018 green.
- [x] T027 [US1] Implement `UR/src/backend/routes.admin.ts` (§1, §6 of admin-api.md; `targetLabel` only when the caller may see the entity, through the source's `visibleToAdmin`) and wire everything in `UR/src/backend/index.ts` via `ctx.di.register`, `ctx.di.providePort`, `ctx.routes`. T019, T021 green.
- [x] T028 [US1] Fill the manifest: `permissions` (two codes with labels), `errorCodes` (admin-api.md §5), `actions` (`open-url-redirects`, `new-url-redirect`, `open-not-found-log`, `open-redirect-tester`, icon `Signpost`, `requiredPermission` per research R-17, `keywordsKey`), settings group and the eight settings of research R-17 (`tester_basic_auth` with value type `secret`); `adminRoles.permission.*`, `actions.*`, `errors.*`, warning labels, settings labels in `UR/i18n/en.json` and `UR/i18n/pl.json`.
- [x] T029 [P] [US1] Contribute the host-list setting validators (`allowed_external_hosts`, `tester_allowed_hosts`: exact host names, IDNA ASCII, no wildcard, no IP literal) to `settingWriteValidatorRegistry` from a contribution-only `ctx.onBoot` in `UR/src/backend/index.ts`, with `UR/src/backend/services/host-list-validator.test.ts` written first.
- [x] T030 [US8] Make T020 green (gating comes from `ctx.routes`/`providePort`; fix any seam that does not).
- [x] T031 Regenerate (`composer:generate`, `manifests:generate`, `pnpm install --lockfile-only`); run `pnpm --filter backend exec vitest run test/contract/admin_users/permission-inventory.test.ts`, `test/unit/_i18n/registered-bundles-shape.test.ts`, `pnpm --filter admin exec vitest run test/unit/palette-coverage.test.ts` (the palette targets exist from Phase 7; until then register the routes as placeholder pages in `UR/src/admin/index.ts` that render the module title — replaced in T071).
- [x] T032 PR-1 verification: `pnpm -r run typecheck`, `pnpm -r run lint`, `pnpm --filter backend run test:unit:fast`, targeted contract tests above, `pnpm --filter '!backend' run test` for contracts and the new package, `check:port-dependencies`, `check:port-catches`, `check:module-boundary`, `check:subscribe-seam`, `check:entry-presence`, `pnpm run check:naming && pnpm run check:language`.

## Phase 4: US1 — compiler, address sources, map and lazy endpoints (PR-2)

**Goal**: each channel has a compiled public map and a backend-only lazy set; entity targets resolve
to current addresses. **Independent test**: `BT/integration/url_redirects/compile.test.ts` green.

### Tests first

- [x] T033 [P] [US1] Failing `UR/src/backend/services/compiler.test.ts` with a fake registry (ruling OQ-6 as amended; review B1, 3, 16):
  - columnar public output per `contracts/storefront-map.md` §2, every bucket in §3.1 order;
  - **tier assignment** per the table of §2: path/URL/410 and public entity targets public on an open channel; restricted, missing and absent-owner targets lazy; **every** rule lazy on a closed channel; a path target equal to an automatic rule's source served in one hop with the entity's address, in the tier of that entity, flagged `target_moved` (review 8b);
  - **serialisation assertions over the public JSON**: no source, id or target of any lazy rule appears anywhere in it; **no former address of a restricted category or CMS page** (an automatic rule to a restricted entity) appears; on a closed channel the map equals the empty map apart from `channelId`;
  - **revision**: adding, changing or removing a lazy rule, a target becoming restricted, missing or back, leaves `revision` and the serialised public map byte-identical; a public change bumps it;
  - **cross-channel**: a rule of channel A is in neither tier of channel B; an all-channels rule is in both channels' output;
  - dropped with the right warning code: disabled, `if_not_found` over a live address, language not served, inactive channel, loop members, unsafe target; `lazy_only_when_not_found` for an `always` lazy rule over a live address;
  - language-less entity target resolved to the channel default language's full browser path, language rule to the logical path.
  *PR-2b note:* `compiler.test.ts`, 19 cases. The compiler does its own loop detection over the placed rules (a functional graph over public-then-lazy matching), not `graph-check.ts`; warnings are stored for problems and flags only, capped at 1 000 with a `{ truncated }` entry.
- [x] T034 [P] [US1] Failing `UR/src/backend/services/map-store.test.ts`: Redis write `url_redirects:map:<channelId>` and `url_redirects:lazy:<channelId>`, pub/sub `b2b:url_redirects:map-changed` drops other processes' in-process copies, generation guard against a stale fill (the `custom_fields` cache pattern), TTL fallback when pub/sub is down; no route or port method returns the lazy copy except the resolve service and `redirectSources`.
  *PR-2b note:* 9 cases. `redirectSources` reads the public tier only (contract `events-and-ports.md` §2, R2); the lazy copy is read by the resolve service alone.
- [x] T035 [P] [US1] Failing source tests in the owners, each co-located (category: 214 §7.2, §7.4, §7.5):
  - `packages/modules/catalog/src/backend/services/url-address-sources.test.ts` — product: `compileAddresses` answers `public` with paths for anonymous-available products and `restricted` (with paths) for audience-restricted ones, absent for products not on the channel; `visibleAddress` answers through the product page's reachability check for a signed-in buyer of the audience and `null` otherwise (FR-022); `classifyPaths` answers `live` for current keys and `former` for `product_url_redirects` keys; `resolveKeys` by SKU **only among products the calling administrator may see** and `visibleToAdmin` (review 11); `missing`; `formerAddresses` paged; `tracksMoves: false`. Category, a thin adapter over spec 214's `categoryStorefrontPaths(em, categoryIds, channel)` / `listCategoryStorefrontPaths(em, channel, cursor, limit)` / `classifyCategoryPaths(em, channel, items)` (214 §4; `/c/<slug>` for every language until 214 lands): addresses on **every** sales channel where `categoryStorefrontPaths` answers — a category with no `sales_channel_categories` row on a channel still has its address there; `compileAddresses` always `visibility: 'public'`, an unreachable category absent; `classifyPaths` answers `live` for **every current key** at (channel, language) — effective, Channel or Global — and never `former`; `resolveKeys` by slug path and by a bare Global key; `formerAddresses` empty;
  - `packages/modules/cms/src/backend/services/url-address-source.test.ts` — public paths per channel and language via `page-paths.ts`, published only, nested;
  - `packages/modules/blog/src/backend/services/url-address-sources.test.ts` — post/category paths under the channel's blog prefix; former keys from `blog_url_redirects`; `tracksMoves: false`.
  *PR-2b note:* product, CMS page, blog post and blog category tests are DB-backed and live in `BT/integration/{catalog,cms,blog}/` rather than co-located, because the package suites run without Postgres. The category part moved to **T041b** (gated on spec 214). Administrator visibility in `resolveKeys` / `visibleToAdmin` is tested under system scope only; a restricted administrator's case is left to T075/T077.
- [x] T036 [US1] Failing `BT/integration/url_redirects/compile.test.ts`: rule Commands and owner change events (`product.updated.v1` with `urlKeys`, `category.updated.v1`, **`category.url_keys.updated.v1`** (214 §7.1), `category.created.v1`, `category.deleted.v1`, CMS page update, channel language/prefix change) each enqueue one de-duplicated compile per affected channel; a product key change yields a map whose rule points at the new key (US1 scenario 2); a product moved out of the channel leaves the public map (US1 scenario 7).
  *PR-2b note:* 11 cases, with a recording queue in place of BullMQ. Owner change events ask for a compile of every channel, because the events do not name channels. The category events (`category.updated.v1`, `category.url_keys.updated.v1`, created, deleted) moved to **T041b**.
- [x] T037 [US1] Failing contract test `BT/contract/url_redirects/storefront-map.test.ts`: `GET /api/v1/storefront/url-redirects/map` (`salesChannelAccess: 'open'`) answers the request channel's map with `ETag`, `304` on `If-None-Match`, `Vary: x-sales-channel`; unresolved/inactive channel ⇒ empty map; **closed channel ⇒ the empty map, equal apart from `channelId` to a channel with no rules, and its ETag unchanged when a rule is added** (ruling OQ-6 as amended); a channel with no rules ⇒ an empty map; **channel B's map never contains channel A's rule** (review 16); module off ⇒ `503` with code `MODULE_DISABLED`.
  *PR-2b note:* 7 cases; the inactive-channel case is refused `400` by the channel resolver before the route runs, so the empty map is asserted for an unknown or inactive channel at the service level (`compile.test.ts`).
- [x] T037a [US1] Failing contract test `BT/contract/url_redirects/resolve.test.ts` for `POST /api/v1/storefront/url-redirects/resolve` (`contracts/storefront-map.md` §7; ruling OQ-6 as amended; review B1, B2):
  - a buyer of the product's audience asking **by path** gets `{ kind: 'redirect', location }` with `Cache-Control: private, no-store`; a buyer outside the audience gets `{ kind: 'none' }`;
  - an anonymous caller gets `none` **without any read** (spy on the source and on Redis);
  - the **same** `200 { kind: 'none' }` — byte-identical body and headers — for no matching rule, a hidden target, a deleted target, a disabled rule, an anonymous caller and a rate-limited caller;
  - the answer is never sent earlier than the configured floor after receipt, for hits and for every negative;
  - **rate limit keyed on the visitor, IP and session together** (S1): with the storefront's address in `TRUSTED_PROXY_ADDRESSES`, two client addresses forwarded through **one** storefront address get **separate** IP buckets (60/min, burst 10 each); **one session rotating forged `X-Forwarded-For` values is stopped after its session bucket** (burst 10, then 60/min); several sessions from one forwarded address are stopped by that address's bucket; without the trusted-proxy setting, only the session bucket applies; a junk session cookie is anonymous and drains nothing; the limiter holds across two API instances sharing Redis;
  - **channel scope**: channel B's resolve never answers channel A's rule (review 16);
  - anonymous caller on a closed channel refused by channel access; a signed-in caller on a closed channel gets path, URL and 410 rules' outcomes;
  - module off ⇒ `503`.
  *PR-2b note:* 16 cases, plus the resolve route in `off-state.test.ts`. The trusted proxy is configured through `TRUSTED_PROXY_ADDRESSES` before the server is built; a second instance without it shares Redis.
- [x] T130 [US1] **Exposure walk — failing tests** (review N1; research R-12 amendment N1). The reviewer's case, seeded straight into the store (however it arose — a row saved before T133, a pattern target, which is only ever a warning, or a race): X exact `/a` → `/b`, Y prefix `/b` → `/a`, C exact `/b` → `/c`, all in force on one channel.
  - `UR/src/backend/services/graph-check.test.ts` (`memoryGraphStore`): C's source moved to `/z`, C disabled, and C deleted each report the loop `[X, Y]` in cycle order. Controls: the same three changes with Y absent report nothing; a change to C's target or status alone (its source, match type, language and scope unchanged) reports nothing new; an exposed **chain** (Y prefix `/b` → `/d`, nothing on `/d`) is not reported; an all-channels C is walked on every channel; a language (`en`) C moved walks its feeders under `/en`; a feeder with a same-platform absolute target on channel B's host is found when C is on B.
  - `UR/src/backend/commands/rule.commands.test.ts`, through `RuleService` and the real `CommandBus`: `PATCH` moving C's source, `PATCH` with `enabled: false`, `POST /rules/bulk` `disable` and `delete` of `[C]`, and `DELETE /rules/:id` of C are each refused `URL_REDIRECT_LOOP` with `details.ruleIds`. Nothing is written, no audit entry is made and no event is sent. A bulk `delete` of `[C, X]` or `[C, Y]` succeeds, because the cycle leaves with it. With the walk re-run in the Command's guard under `url_redirects:rules`, a create of Y committed while C's delete waits for the lock still refuses the delete.
  - `BT/contract/url_redirects/rules-api.test.ts`: the five routes answer `409` with that code.
  - *Done (2026-12-18).* Reviewer ruling on N1: the refusal carries `details.ruleIds`, `details.sources` (each rule's source, in cycle order) and `details.sourceList` (the same joined, for the sentence's `{sourceList}`), and `errors.URL_REDIRECT_LOOP` (en, pl) names them. The `RuleService` cases run in `BT/contract/url_redirects/rules-api.test.ts` against Postgres rather than in `rule.commands.test.ts`, whose in-memory entity manager cannot answer the graph's queries. `rule.commands.test.ts` holds the delete Command's guard (a refusal there writes, records and sends nothing). The race case is written since the review of #2726: `BT/integration/url_redirects/rules-lock.test.ts` holds `url_redirects:rules` on a second connection, switches Y on there, waits until C's delete shows in `pg_locks` as waiting, then commits; the delete is refused `URL_REDIRECT_LOOP`.
  - *Review of #2726 (2026-12-18).* `details.sources` names each rule by its source as written (`sourceDisplay`, the stored source when there is none) with its `languageCode`, and `details.sourceList` shows a language rule's source followed by its language (`UR/src/backend/services/issues.ts` `loopSourceDetails`, `issues.test.ts`). The `errors.URL_REDIRECT_LOOP` sentences render `{sourceList}` and are unchanged.
- [x] T132 [US1] **Keep-the-rest prefix then a non-prefix rule — failing tests** (review N2; research R-12 amendment N2).
  - `UR/src/backend/services/graph-check.test.ts`: X prefix, keep-the-rest, `/old` → `/mid`, and Y exact `/mid` → `/new` report the chain `[X, Y]` with `flattened: null` and `unflattenable: 'keep_remainder'`, whichever of the two is saved second. The same holds with Y a pattern rule.
  - Controls: Y a keep-the-rest prefix ⇒ the ordinary flattenable chain, unchanged. X without keep-the-rest ⇒ the ordinary flattenable chain, unchanged. An exact rule `/old` → `/new` intercepting X's bare source ⇒ nothing reported. A language X is judged on its own language's bare source.
  - `UR/src/backend/commands/rule.commands.test.ts` and `BT/contract/url_redirects/rules-api.test.ts`: the save is refused `409 URL_REDIRECT_CHAIN` with `details.unflattenable`, **also with `flattenChains: true`**, and nothing is rewritten.

### Implementation

- [x] T038 [US1] Implement `UR/src/backend/services/compiler.ts` and `UR/src/backend/workers/compile.worker.ts` (`ctx.worker`, queue `url_redirects.compile`, job id per channel, 2 s delay, `enterSystemScope`), the subscriptions to `url_redirects.rules.changed.v1` and to every source's `changeEvents` (`ctx.subscribe`), the two tiers, `public_hash` / `lazy_hash` / `revision` upkeep in `url_redirect_channel_states`; emit `url_redirects.map.compiled.v1` when either tier changed. T033, T036 green.
  *PR-2b note:* `services/compile-service.ts` holds the job, the scheduler and the state upkeep; the BullMQ worker is created in the module's `ctx.routes` hook through `ctx.worker`, where `processRunsWorkers` holds, rather than in a separate `workers/compile.worker.ts`. A per-channel advisory lock serialises compiles across processes. No queue (or a failed enqueue) drops the serving copies, and the next read compiles.
- [x] T039 [US1] Implement `UR/src/backend/services/map-store.ts` and provide `urlRedirectMapPort` (`compiledFor`, `redirectSources`). T034 green.
  *PR-2b note:* `UrlRedirectMapPort` added to `CON/url-redirects.ts` (additive) and provided gated.
- [x] T040 [US1] Implement the map route in `UR/src/backend/routes.storefront.ts` and `GET /api/v1/admin/url-redirects/channels` (admin-api.md §4). T037 green.
  *PR-2b note:* the channel status route lives in `UR/src/backend/routes.status.ts`.
- [x] T040a [US1] Implement the resolve route in `UR/src/backend/routes.storefront.ts` and `UR/src/backend/services/resolve.service.ts`: anonymous ⇒ `none` first; the limiter keyed on the trusted-proxy client address (`request.ip` differs from the socket peer and the peer is a configured trusted proxy, `packages/platform/src/http/trusted-proxy.ts`) else the session hash, Redis-backed, 60/min, burst 10; `matchRedirect` over the lazy set; `visibleAddress` in the request context; query composition; `validateTarget`; 50 ms floor; hit counted in Redis. T037a green.
  *PR-2b note:* the limiter spends the session bucket always and the forwarded-address bucket as well when present (S1), one Lua script over both, Redis clock; a store failure or timeout answers `none`. Hits go to `url_redirects:hits` (`<ruleId>` count, `<ruleId>:last` epoch ms).
- [x] T040b [P] [US1] Bench `BT/perf/url_redirects/visible-address.bench.ts`: p99 of each registered source's `visibleAddress` under the seed data; the resolve floor is set to `max(50 ms, measured p99)` and recorded with the number in the PR (re-review nit). T040a reads the floor from that recorded constant.
  *PR-2b note:* 2026-12-18, dev box at load ~10, 2 000 entities per type, 500 calls, two runs: product p99 12.6 / 11.8 ms, cms_page 36.0 / 22.6 ms, blog_post 10.5 / 10.2 ms, blog_category 5.9 / 7.8 ms. Floor `URL_REDIRECT_RESOLVE_FLOOR_MS = 50`.
- [x] T041 [P] [US1] Implement the `catalog` sources in `packages/modules/catalog/src/backend/services/url-address-sources.ts` over existing services (no new table); register from a **contribution-only** boot hook in `packages/modules/catalog/src/backend/index.ts`; add the `contributes-to` entry for `urlAddressSourceRegistry` to `packages/modules/catalog/src/manifest.ts`. The category source is a thin adapter over `packages/modules/catalog/src/backend/services/category-storefront-paths.ts` with spec 214's signatures and adapter table (214 §4, §7.3): `categoryStorefrontPaths(em, categoryIds, channel)`, `listCategoryStorefrontPaths(em, channel, cursor, limit)`, `classifyCategoryPaths(em, channel, items)`; whichever of 214's PR-1 and this PR lands first creates that file with those signatures (answering `/c/<slug>` for every language until 214 lands), the other imports it. Category `changeEvents`: `category.updated.v1`, `category.url_keys.updated.v1`, `category.created.v1`, `category.deleted.v1` (214 §7.1).
  *PR-2b note:* the product source only. The category source, its test, its subscription to `category.url_keys.updated.v1` and the category part of T036 are **T041b**. `tracksMoves: false` until T090.
- [ ] T041b [US1] **Category address source — gated on spec 214 landing on `master`** (coordinator ruling, 2026-12-18; order in the *Release gate* above: 213's MR, then 214's, then this task with 214's T061, all before the next release). `category.url_keys.updated.v1` and the category URL-key fields and ports (`setUrlKeys`, `effectiveUrlKeys`) exist only on `integration/214-category-url-keys` (PR #2719), so PR-2b ships without them. Once 214 is on `master` and the 213 integration branch is rebased onto it:
  - the category adapter in `packages/modules/catalog/src/backend/services/url-address-sources.ts` over 214's `category-storefront-paths.ts` (`categoryStorefrontPaths`, `listCategoryStorefrontPaths`, `classifyCategoryPaths`), registered from catalog's existing contribution hook, `changeEvents` `category.updated.v1`, `category.url_keys.updated.v1`, `category.created.v1`, `category.deleted.v1`, `tracksMoves: true` per 214 §7.6 (T090);
  - its test: the category part of T035, in `BT/integration/catalog/url-address-sources.test.ts`;
  - the category part of T036: each of the four events asks for a compile of every channel.
- [x] T042 [P] [US1] Implement the `cms` source in `packages/modules/cms/src/backend/services/url-address-source.ts`, its contribution hook and manifest entry.
  *PR-2b note:* `tracksMoves: false` until T084/T090; change event `cms.content_changed.v1`.
- [x] T043 [P] [US1] Implement the `blog` sources in `packages/modules/blog/src/backend/services/url-address-sources.ts`, contribution hook and manifest entry. T035 green.
  *PR-2b note:* blog sources declare no `changeEvents`: blog publishes no content-change event today, so a blog slug change reaches the map only through the next compile another trigger asks for. Follow-up: a blog change event, or the reconcile pass of T089.
- [x] T044 [P] [US1] Perf bench `BT/perf/url_redirects/compile.bench.ts`: 50 000 exact + 1 000 pattern rules, 20 000 entity targets ⇒ compile ≤ 10 s; record the result in the PR description.
  *PR-2b note:* 2026-12-18, dev box: compile 3.9 s cold, 3.7 s warm, 5.7 MiB public map (budget 10 s).
- [x] T131 [US1] **Exposure walk — implementation** (review N1). Changes to `checkRuleGraph` in `UR/src/backend/services/graph-check.ts`:
  - It takes `previous` (the stored state of each updated, disabled or deleted rule) and `removed` (ids of deleted rules, filtered out by `overlay`).
  - New starts: every stored rule whose static target a previous state answers, found as today's feeder search does (`mapOf(context, [previous])` on the previous rule's channels) and walked against the post-change graph.
  - Walks from these starts are kept for **loops** even when no hop is a changed rule (today's `walks.filter(… changed.has …)`), and they contribute no chain.
  - `RuleService` passes the stored row on `update` and runs the check on bulk `disable` and `delete` and on `delete`: before the Command, and again in its `RuleWriteGuard` under `lockRules`. A removal writes no natural key, so it takes the rules' lock only. `makeDeleteRuleCommand` gains the guard.
  - The import (T079) passes its `action=delete` rows and updated rows the same way. The automatic purge (T089) runs no walk: the compiler's drop answers it (research R-12 amendment N1).
  - T130 green.
  - *Done (2026-12-18)*, except the import bullet: the import does not exist yet, so T079 owes it (`RuleService.graph(drafts, em, { previous, removed })` is the entry). A previous state whose source, query, match type, language and scope equal the draft's, with the draft still on, starts no exposure walk.
  - *Review of #2726, finding 1 (2026-12-18).* The feeder search skips a rule with a capture target and finds no keep-the-rest prefix whose target the previous state did not answer, so two loops went unreported: P pattern `/a/*` → `/b/$1` with Y prefix `/b` → `/a/x`, and K keep-the-rest `/a` → `/b` with Y prefix `/b/x` → `/a/x`, each once C exact `/b/x` → `/c` goes. `checkRuleGraph` now also walks, as a request with no start rule, each address a previous state answered, on the graph after the change: an exact rule's source (under its language's prefix, with a `match` rule's parameters), a prefix rule's source and a placeholder segment below it, a pattern rule's source with each wildcard a placeholder. Those walks report loops only, after the rule starts. Tests in `graph-check.test.ts` (both cases for move, disable and delete; a prefix C walked below its source; a language C; two controls).
  - *Review of #2726, nit on N2 (2026-12-18).* A removal is still refused only for a loop; the ruling is not extended. A stored keep-the-rest prefix that a removal leaves answering its bare source into a non-prefix rule is reported as the warning `KEEP_REMAINDER_CHAIN_LEFT` (`details.ruleId`, `details.chain`), added to `URL_REDIRECT_WARNING_CODES` with en and pl sentences, and returned by `POST /rules/validate`. A `DELETE` and a bulk action have no validate step, so they report nothing: T140.
- [x] T133 [US1] **Keep-the-rest chain — implementation** (review N2):
  - In `chainOf`, a walk whose upstream rule is a keep-the-rest prefix and whose first hop is not a prefix rule is a chain `{ flattened: null, unflattenable: 'keep_remainder' }` when the upstream rule answers its own bare source. That is decided by `matchRedirect` over the channel's map, for each of `hopLanguages` of the bare source.
  - `GraphChain` gains `unflattenable?: 'keep_remainder'`, and `graphRefusals` carries it into `details`.
  - If `CON/url-redirects.ts` types the issue details, add it there with a schema test.
  - Add an en + pl sentence naming the three ways out of research R-12 amendment N2, for the form (T065).
  - T132 green.
  - *Done (2026-12-18).* `CON/url-redirects.ts` types issue details as an open record, so nothing changes there. The refusal also carries `details.code: 'keep_remainder'`, a token declared on `URL_REDIRECT_CHAIN` in the manifest. The error envelope therefore answers with `errors.URL_REDIRECT_CHAIN.keep_remainder` (en, pl), which is the sentence naming the three ways out. The form (T065) reads the same key. Reviewer ruling on N2: `details.unflattenable: 'keep_remainder'`, refused also with `flattenChains: true`.
- [x] T045 Regenerate generated artefacts; changesets for `mod-catalog`, `mod-cms`, `mod-blog` (patch: address source contribution); PR-2 verification as T032.
  *PR-2b note:* `composer:generate` (catalog, cms, blog reference pages, Polish mirrored and re-pinned), `manifests:generate` and `pnpm install --lockfile-only` (bullmq and ioredis for `mod-url-redirects`). Changesets: `213-address-sources` (catalog, cms, blog patch), `213-url-redirects-compiled-map` (url-redirects and contracts minor), `213-cli-channel-rule-vary` (cli patch: the channel-resolution rule no longer reports a `Vary: X-Sales-Channel` value). The new contributes-to edges joined `contribution-absent-owner.test.ts`, the registry joined `CONTRIBUTION_POLICY_STATED`, and the product source joined the `ProductAudience` ledger.
- [ ] T140 [US1] (review of #2726, nit on N2; **follow-up, not a PR-2 blocker**) Surface `KEEP_REMAINDER_CHAIN_LEFT` where a removal has no validate step. Today only `POST /rules/validate` returns it, so the form's switch-off and source move warn and a `DELETE` or a bulk `disable` or `delete` says nothing. Show it in the delete and bulk confirmations of the rules list (PR-5, T065's neighbours) through a dry check of the same walk, and in the import dry run for `action=delete` and moving rows (T075, T079). Tests first, beside the surfaces that gain it. *Ruling (reviewer, 2026-12-18): placement approved as written. The rules-list delete and bulk confirmations call validate and show `KEEP_REMAINDER_CHAIN_LEFT` before the operator confirms, and the import dry run reports it.*
- [x] T141 [US1] (review of #2726 delta, D1) **A narrower rule the removed rule was answering for.** The address walk of T131 misses a loop that a rule the removed rule was shadowing closes. Example: C, a channel prefix `/b` → `/c`, answers `/b/x` ahead of G, an all-channels exact `/b/x` → `/a/x`; with P, a pattern `/a/*` → `/b/$1`, moving, disabling or deleting C puts `/a/x` → P → `/b/x` → G → `/a/x` in force. Neither C's own addresses nor the feeder search reach G.
  - Tests first: `UR/src/backend/services/graph-check.test.ts` — the reviewer's case for move, disable and delete; G a pattern narrower than C's placeholder address; G an all-channels language rule walked under its language prefix; controls (G ending somewhere; C never answering G's address). `BT/contract/url_redirects/rules-api.test.ts` — `DELETE` of C answers `409 URL_REDIRECT_LOOP` naming G and P.
  - `checkRuleGraph` also walks, on the graph after the change, each answered address (as `answeredAddresses` gives it, under the rule's language prefix) of another stored rule that the graph **before** the change sent to the rule being taken away. The graph before the change is the stored rules with each previous state in place of its rule. A candidate address is matched against the removed rule alone first. Like the other address walks, only loops are reported.
  - *Done (2026-12-18).* The compiler's drop stays the defence only for writes no operator makes (research R-12 amendment N1).
- [x] T142 [US1] (review of #2726 delta, D2; test-only) `BT/integration/url_redirects/rules-lock.test.ts` counted any session of the database waiting for `url_redirects:rules`, so a session of another suite waiting on the same lock let a case pass while the write under test never waited. The poll now counts only the backends the app's own pool hands out from the moment the write starts, recorded from the `pg` pool's `acquire` event (the server process id of each connection it hands out; the pool from `getNativeClient()`).
  - *Done (2026-12-18).* Checked both ways with temporary edits: stopping the record before the write starts fails all three cases ("the write did not wait"); with a separate connection waiting on the lock while the "write" takes none, the previous query counts one waiter and the narrowed one none.
- [x] T143 [US1] (review of #2726 delta, D3) **A loop that was already in force.** A write leading into a loop formed only by rules it does not change, and in force before it, is still refused `URL_REDIRECT_LOOP` — owner decision: research R-12 amendment N1 is unchanged — but the refusal says so.
  - Tests first: `graph-check.test.ts` (a delete leading into the loop and a new rule pointing into it are listed under `GraphReport.preexisting`; a loop the change closes, or puts in force by taking a match away, is not), `UR/src/backend/services/issues.test.ts` (`loopRefusal`), `BT/contract/url_redirects/rules-api.test.ts` (`DELETE`).
  - `GraphReport.preexisting` lists such loops: none of the cycle's rules is changed, and the graph before the change answers every request of the cycle with the same rule (each walk records the request each rule of its cycle answered). The refusal adds `details.preexisting: true` and the token `details.code: 'preexisting'` (declared on `URL_REDIRECT_LOOP` in the manifest), which picks `errors.URL_REDIRECT_LOOP.preexisting` (en, pl): the loop already exists, its rules are named through `{sourceList}`, and it is to be fixed first. Each loop is its own refusal, so the flag is per loop. `contracts/admin-api.md` §5 updated; the contracts package types issue details as an open record, so its schema is unchanged.
  - *Done (2026-12-18).*

### Follow-ups from the review of PR #2735 (PR-2b)

Fixed in PR-2b, each test before its fix: S1 (a compile asked for while one runs chains one more
compile instead of joining it), S2 (the serving copy is written under the per-channel compile lock,
before the commit), S3 (the serving maps are dropped when the module comes back on), S4 (the
limiter's Redis-away tests; an answer other than the integer 1 now refuses), and the nit on loop
dropping (iterated until no loop is left). The rest are tasks:

- [ ] T144 [US1] (review S5) **Recompile only on a change that moves an address.** Today every `product.updated.v1` (and every other source change event) schedules every channel (`UR/src/backend/index.ts`, `subscribeToSource`). Schedule only when the event says URL keys, status or channel membership changed — T036 says "with `urlKeys`" — and only for the channels holding an enabled entity rule of that type (a query on `url_redirect_rules` by `target_entity_type`, all-channels rules meaning every channel). Tests first in `BT/integration/url_redirects/compile.test.ts`: a name-only update enqueues nothing; a key change enqueues only the channels with product rules.
- [ ] T145 [US1] (review S6) **Product publication windows.** A product whose publication window opens or closes changes its anonymous visibility without an event, so the tier it compiles into goes stale. Either the product source reports the next window boundary among its entities and the compile schedules a delayed job for it, or a periodic compile (BullMQ repeatable job, Principle X) runs per channel. Decide, then tests first in `BT/integration/url_redirects/compile.test.ts` with a window boundary inside the test.
- [ ] T146 [US1] (review S7) **Storefront heap for the parsed map against SC-001 (40 MB).** Measure the parsed public map's retained heap in the storefront process at 50 000 and 100 000 rules (the review estimates 15–25 MB per channel at 50 000, doubled at 100 000), beside T044's compile bench. If over budget per deployment's channel count, tighten the public-tier cap or compact the map format (a contracts change, versioned).
- [ ] T147 [US1] (review nit) **The compile's loop backstop is partial.** `findLoops` in `UR/src/backend/services/compiler.ts` follows path targets only: a `$` target, a same-platform absolute target (a host of this or another channel) and the other branches of `hopLanguages` are not followed. Extend it to what `graph-check.ts` walks, or state in research R-12 that the save-time check is the defence for those shapes. Tests first in `compiler.test.ts`.
- [ ] T148 [US1] (review nit) **Hosts of closed channels in `allowedHosts`.** `RuleValidator.allowedHosts` lists every channel's storefront host, closed or not, so a public-tier redirect may send an anonymous visitor to a channel that will ask them to sign in. Decide whether that is wanted (a redirect to a closed sister shop) or the public tier excludes those hosts; record the ruling and test it in `compiler.test.ts`.
- [ ] T149 [US1] (review nit) **Limiter keys under Redis Cluster.** The resolve script names the session and the address bucket in one call, which a cluster refuses with `CROSSSLOT` unless both carry one hash tag. Only if Redis Cluster is a supported deployment: tag both keys (for example `url_redirects:rl:{<session hash>}:…`, with the address bucket keyed separately per call), update data-model.md §6, and test the key shapes in `resolve-limiter.test.ts`.
- [ ] T150 [US1] (review nit) **Failed compiles, durably.** A compile job that fails after its retries is only logged, and the channel keeps serving its previous map. Record the failure on `url_redirect_channel_states` (last failure time and code) and show it in `GET /api/v1/admin/url-redirects/channels` and the channel status screen (T064). Tests first in `BT/contract/url_redirects/storefront-map.test.ts`.
- [ ] T151 [US1] (review nit) **Race `visibleAddress` against the floor.** The floor is applied after the owner answers, so an owner slower than the floor lengthens only the answers that asked it — a timing difference the floor exists to remove. Consider answering `none` when the owner has not answered by a deadline at the floor, or measure that the T040b p99 keeps the gap closed. Decide and record; tests in `BT/contract/url_redirects/resolve.test.ts` if behaviour changes.

### Follow-ups from the review of #2706 (not PR-2 blockers)

These ride with PR-2 because they touch the graph check and the rules lock it already changes. A
task not done by PR-2's merge moves to the next PR into the integration branch, and the series does
not merge into `master` (T114) with one open.

- [x] T134 [US5] (review N4; **follow-up, not a PR-2 blocker**) `?lang=` in the hop parse.
  - The storefront honours an explicit `?lang=` naming a channel language (`storefront/lib/i18n/locale-path.ts`, both settings branches). `hopLanguages` in `UR/src/backend/services/hop-language.ts` reads no query, so a hop whose target carries `?lang=` is parsed into the wrong language, and the save is refused with the wrong code.
  - Make `hopLanguages` take the hop's query and let `?lang=` choose the language exactly where `parseLocalePath` would.
  - Tests first in `hop-language.test.ts` (each settings branch; an unknown `lang` value ignored) and in `graph-check.test.ts`: a loop through `/x?lang=en` is refused as `URL_REDIRECT_LOOP`.
  - *Done (2026-12-18).* `hopLanguages(pathname, channel, search)`: on an unprefixed address (row 4 of `parseLocalePath`), the first `lang` value naming a channel language — exact in any case, else by primary subtag — gives that language alone, in both settings branches; a value naming none, and `?lang=` after a language prefix, an alias or on a file, change nothing; after the unprefixed default's own prefix the query is kept for the re-parse. The graph check passes each hop's query, and `check-url` the address's. Graph tests: a loop through `/c/x?lang=de` with the default unprefixed is refused; with the default prefixed, `/c/x?lang=en` takes English only, where the German branch looped before.
- [x] T135 [US5] (review N5; **follow-up, not a PR-2 blocker**) Bound language branching in `follow` (`UR/src/backend/services/graph-check.ts`).
  - Each branch copies its visited set, so a walk whose hops each fan out over several languages multiplies per hop.
  - Add a cap on the total number of steps one `follow` call takes (1 000). Reaching it ends the walk the way reaching `MAX_HOPS` does — a refusal as a loop — so the check stays fail-closed.
  - A visited set shared across branches is rejected: it would report a branch that merely meets another branch's rule as a cycle.
  - Test first: a fixture fanning out over three languages at each of ten hops finishes within a fixed time budget and is refused; today's language-branch vectors are unchanged.
  - *Done (2026-12-18).* `MAX_STEPS = 1000` counts every step of one `follow` call over all its branches. Reaching it records one walk through the rules the cut-off branch took as a cycle and ends the rest. The fixture (3^10 branches) took about 0.8 s and reported no loop before; it is now refused. The test asserts the bound through the `onWalkStep` probe (no walk takes more than `GRAPH_WALK_MAX_STEPS` steps, and this one reaches it), not by timing it (reviewer, 2026-12-18).
- [x] T136 [US5] (review N6; **follow-up, not a PR-2 blocker**) The `url_redirects.case_sensitive` setting validator (`UR/src/backend/services/case-sensitivity-validator.ts`) should take `url_redirects:rules`.
  - Without it, a save of `/A` beside a stored `/a` can race a write turning case sensitivity off, and both pass.
  - [NEEDS CLARIFICATION] `SettingWriteValidationInput` (`CON/settings.ts`) carries no transaction, so a transaction-scoped lock taken by the validator does not cover the settings write's commit.
  - First establish whether `settings` calls its validators inside its write transaction (`packages/modules/settings/src/backend/index.ts`). If it does, add an optional transaction executor to the input. That change is additive, owned by `settings`, and goes through `specs/conventions/contract-surface.md` and a changeset. The validator then takes the lock through the same helper as `lockRules`, before `variantGroups`.
  - If it does not, take the fallback, which is safe because the matcher's §3.1 order picks one variant deterministically: the compiler reports a `case_variant` warning on the channel status for variants it finds on a case-insensitive channel.
  - Tests first, in `case-sensitivity-validator.test.ts` and an integration test racing the two writes.
  - *Resolved (2026-12-18), reviewer ruling on N6: take the preferred fix.* `settings` did **not** call its validators inside the write transaction. `runWriteValidators` ran on the service's own entity manager before the Command. It is now the Command's `guard`, run first on the Command's transaction and still before the version check. `SettingWriteValidationInput` gains an optional `em?: unknown` (`CON/settings.ts`, typed `unknown` as `catalog`'s `options.em` is), and `settings` passes the transaction there. Changesets: `@endora-commerce/contracts` minor (additive, optional), `@endora-commerce/mod-settings` patch. The validator takes `lockRules` (now exported from `UR/src/backend/services/natural-key.ts`) on `input.em` before `variantGroups` and reads the groups on it. Tests: `case-sensitivity-validator.test.ts`, `BT/integration/settings/write-validators.test.ts` (validators receive the Command's own `em`), and the race in `BT/integration/url_redirects/concurrent-case-variants.test.ts`.
  - *Review of #2726, finding 2 (2026-12-18): opt-in.* Moving every validator into the write transaction held it, and its connection, through `outboundDestinationSettingValidator`'s DNS lookup and through the blog and cms validators' reads on their own connections. `SettingWriteValidator` gains an optional `transactional?: boolean`. A validator without it runs before the Command again, on the service's own entity manager, and receives no `em`; one with `transactional: true` runs as the Command's guard and receives the transaction as `em`. Only the `case_sensitive` validator opts in. Tests: `packages/modules/settings/src/backend/services/settings-admin-commands.test.ts`, `BT/integration/settings/write-validators.test.ts`, `case-sensitivity-validator.test.ts`. Changesets: `@endora-commerce/contracts` minor, `@endora-commerce/mod-settings` patch, both describing the opt-in.
  - *Review of #2726, finding 3 (2026-12-18): no known gap left.* `settings` drops its cache only after its commit, so a rule save holding `url_redirects:rules` used to read `case_sensitive` through the cache and could see the value from before. Reviewer ruling: the preferred fix. `SettingsReadPort.getMany` takes an optional `SettingsReadOptions`; with `em` the settings service reads on that entity manager, past the cache, and caches nothing (`@endora-commerce/platform` minor, additive). Under the lock, every rule write reads `case_sensitive` that way, on its own transaction: the case-variant re-check in each guard and the graph check run in the guards of a save, a bulk enable, a bulk disable or delete, and a delete. Reads outside the lock still use the cache. Tests: `BT/unit/settings/settings-resolver.test.ts`, `rule-validator.test.ts`, `BT/integration/url_redirects/concurrent-case-variants.test.ts` (a stored value changed underneath a cached `true`), and `BT/integration/url_redirects/rules-lock.test.ts`, which drives both orders through the lock: turning case sensitivity off waits for a rule write, and a rule save waits for the setting.

## Phase 5: US1/US5/US8 — storefront: trailing slash, middleware, lazy helper (PR-3)

**Goal**: redirects are answered by the storefront in one hop; visitor-dependent rules are
answered on a signed-in visitor's would-be 404. **Independent test**:
`SF/test/redirects/middleware-redirects.test.ts` green and quickstart §1.

### Tests first

- [ ] T046 [P] [US1] Failing `SF/test/redirects/redirect-map.test.ts`: per-channel reader on `createChannelCache` terms with a 15 s freshness window, conditional GET (`If-None-Match` → 304 keeps the map), cold-start wait ≤ 2 s once; **only a `503` whose body code is `MODULE_DISABLED` drops the map**; a transport failure, a timeout, `502`, `504`, a `503` without that code, a `404` and an unparseable body each **keep** the last map (review 1); unknown `formatVersion` ⇒ no map; guard equal to `compiledRedirectMapSchema` (shape test as `crawler-policy.test.ts` does).
- [ ] T047 [P] [US5] Storefront run of the shared vectors `SF/test/redirects/matcher-vectors.test.ts` importing `@endora-commerce/contracts/url-redirect-matcher` (proves the subpath resolves in the storefront build and carries no zod).
- [ ] T048 [US1] Failing `SF/test/redirects/middleware-redirects.test.ts`: files branch (legacy `.jpg` source redirected; non-matching file unchanged); documents: raw rule, language rule under `/en`, language rule after a default-prefix 307 is reparsed (one hop), status and `Cache-Control` per research R-13, `410` rewrite to `/gone` with `X-Robots-Tag: noindex`, closed store + anonymous ⇒ the existing sign-in redirect (the closed channel's map is empty), redirect answered before the outage gate, unsafe target in the map ⇒ no redirect (FR-021), protected paths never redirected, hit counter incremented only for redirects actually given; **internal headers**: an incoming `x-endora-gone` or `x-endora-not-found-log` is removed from every request; `x-endora-not-found-log: 1` is stamped when the map says so and absent otherwise (review 9, 13).
- [ ] T048a [US1] Failing `SF/test/redirects/lazy-resolve.test.ts` (ruling OQ-6 as amended; research R-20; review B1, B2):
  - no signed-in customer session ⇒ plain 404 and **no** backend call;
  - a session ⇒ one call **by path**, forwarding the session cookie and the visitor's `x-forwarded-for` as received; `redirect` for a 301/308 rule ⇒ a real HTTP `308`, for a 302/307 rule ⇒ `307`; `gone` ⇒ 404; `none`, a `503`, a 5xx or a > 1.5 s timeout ⇒ 404;
  - negative cache (ruling R3): a second request for the same path and session within 60 s makes no call; the same path with another session does call; after 60 s it calls again; errors and timeouts are not cached; a positive answer is never cached; **a negative answer is never shared between a signed-in visitor and anyone else** — signed-in A's cached `none` is not used for signed-in B, nor for an anonymous visitor, and an anonymous visitor's entry (the shared `anonymous` key per channel and path) is never used for a signed-in visitor, who still gets one call;
  - each of `app/(catalog)/c/[slug]/page.tsx`, `app/(catalog)/p/[slug]/page.tsx`, `app/blog/[[...slug]]/page.tsx` and `app/(content)/[...slug]/page.tsx` answers a real HTTP status (no `loading.tsx` boundary above it);
  - a static test lists every `notFound()` call in a document route under `SF/app/` and requires `notFoundOrRedirect` there.
- [ ] T048b [US5] Failing `SF/test/redirects/trailing-slash.test.ts` (research R-21; review B4; S2): `SF/next.config.js` sets `skipTrailingSlashRedirect: true`; `/x/` with a raw rule on `/x` **and `/en/c/x/` with a language (`en`) rule on `/c/x`** each answer in **one** hop; the reproduced 308 is sent only after the rule step and before the outage gate, the closed-store check and the language redirect (a request that would hit the outage gate still gets the 308 first, as with Next); `//x` reaches the middleware already normalised by Next's own 308 (ruling R1: two hops, documented); without a rule it answers Next's own redirect — `308`, `Location` as Next wrote it, query kept, `Refresh: 0;url=<dest>`, body = destination — for document paths, file paths, `/en/x/` and `/.well-known/x/`, and leaves `/` alone; it runs with the module off and with no map; `/cms/`, `/cms/x/` and `/cms/x/y/` answer the same first hop as before the change.
- [ ] T049 [US8] Failing `SF/test/redirects/off-state-identity.test.ts` (SC-007): a fixed list of 200 addresses — **including trailing-slash variants and the `/cms/` family** — answers identical status, `Location` and headers (a) with no map (module off) and (b) with the module **on and an empty map** (ruling OQ-3), each against the storefront as built before this feature; no telemetry is sent in either case.
- [ ] T050 [P] [US1] Failing `SF/test/redirects/gone-page.test.tsx`: `/gone` renders translated copy (en, pl) with `robots: { index: false }` **only** when the request carries `x-endora-gone: 1`; `GET /gone` from outside — header sent by the client or not — answers the ordinary 404 with the module on and off (review 9); `gone` is in `RESERVED_TOP_LEVEL_SEGMENTS` and language-neutral; `check:storefront-indexability` passes.

### Implementation

- [ ] T051 [US1] Implement `SF/lib/redirects/redirect-map.ts`. T046 green.
- [ ] T051a [US5] Set `skipTrailingSlashRedirect: true` in `SF/next.config.js`, add the `/cms` slash entry before the existing `redirects()` entry, and add the trailing-slash step as the middleware's first step through `trailingSlashRedirect`. T048b green.
- [ ] T052 [US1] Add the redirect step to `SF/middleware.ts` per `contracts/storefront-map.md` §4.1–§4.2 (map read joins the existing `Promise.all`; rule step skipped with no map or an empty map; header strip and stamp). T047, T048, T049 green.
- [ ] T052a [US1] Implement `SF/lib/redirects/lazy-resolve.ts` (`notFoundOrRedirect`) and replace `notFound()` with it in the four routes of T048a. T048a green. The helper forwards the visitor's `x-forwarded-for` as received, beside the session cookie (`contracts/storefront-map.md` §7.1 step 3): without it `request.ip` is the storefront server itself and only the session bucket applies (§7.4). State it in the module page's deployment prerequisites (T109) and test it in T048a (review of PR #2735, nit).
- [ ] T053 [P] [US1] Add `SF/app/gone/page.tsx` (header-gated), its messages (en, pl), the reserved and language-neutral segment entries in `SF/app/reserved-segments.ts`, and the `cms.reserved_slug_segments` documentation note. T050 green.
- [ ] T054 [US1] Implement the in-process hit aggregator in `SF/lib/redirects/telemetry.ts` (counting only; the flush is enabled in Phase 10) with `SF/test/redirects/telemetry.test.ts` first.
- [ ] T055 [US1] **Gate** — bench `SF/test/perf/redirect-map.bench.ts` under `next start` of the standalone build: 50 000 exact + 1 000 pattern/prefix rules ⇒ added p95 < 1 ms, heap < 40 MB per channel (SC-001). If the default middleware runtime misses the budget, switch the middleware to `runtime: 'nodejs'` and re-measure (plan § Risks); record numbers in the PR.
- [ ] T056 [US1] End-to-end `BT/integration/url_redirects/storefront-e2e.test.ts` (or the storefront conformance harness, whichever already starts both) against `next start`: a rule saved through the admin API is in force on a running storefront within 60 s (SC-002); a deleted rule stops within 60 s; module off ⇒ map dropped within 60 s; `/x/` with a rule on `/x` ⇒ one hop, without ⇒ Next's 308 (review B4); a signed-in buyer of a restricted product's audience gets the lazy 308 and an anonymous visitor the 404.
- [ ] T056a [US1] Failing then green `BT/integration/url_redirects/closed-channel.test.ts` (or the same harness as T056) for the four closed-channel limits of FR-022a (S3): with a signed-in buyer on a closed channel, an "always" rule over a live page leaves the page served; a 410 rule answers 404; a 301 rule answers 308 and a 302 rule 307; a rule on a file path (`/img/old.jpg`) does nothing.
- [ ] T057 Changeset (storefront is not a published package: `pnpm changeset --empty` if nothing published changes); PR-3 verification incl. `pnpm --filter storefront run test`, `pnpm --filter storefront run build`.

## Phase 6: US3 — sitemaps never list a redirected address (PR-4)

**Independent test**: SC-005 fixture green in both sitemaps.

- [ ] T058 [P] [US3] Failing `packages/modules/seo/src/backend/services/sitemap-redirect-filter.test.ts`: URLs for which `urlRedirectMapPort.redirectSources` answers true are omitted per language — always-rule over a live product, category, CMS page, blog URL; pattern and prefix covering live URLs; a live URL that is a **lazy** rule's source is **listed** (ruling R2; S6); module absent ⇒ nothing omitted; the port is resolved only after `effectiveState.isPresent('url_redirects')` and never inside a `catch` (`check:port-catches`).
- [ ] T058a [P] [US3] Failing `UR/src/backend/services/redirect-sources.test.ts`: `redirectSources` answers booleans for **public** rules only — false for a lazy rule's source (ruling R2) — and nothing else (no rule, target or tier in its result type or value).
- [ ] T059 [P] [US3] Failing `BT/integration/seo/sitemap-redirects.test.ts`: `url_redirects.rules.changed.v1` and `url_redirects.map.compiled.v1` mark every cached sitemap stale; deleting the rule lists the URL again (US3 scenarios 1–4); **the backend sitemap and the storefront sitemap of the fixture channel list the same URLs** (SC-005, S6).
- [ ] T060 [P] [US3] Failing `SF/test/seo/sitemap-redirects.test.ts`: `SF/app/sitemap.ts` drops URLs matched by the **public** map; it fetches the map once per generation and keeps no module-scope copy; no map ⇒ unchanged output; the fixture's live page that is also a lazy rule's source stays listed (ruling R2).
- [ ] T061 [US3] Implement the filter in `packages/modules/seo/src/backend/services/sitemap-generator.service.ts` through `lazyPort<UrlRedirectMapPort>(ctx, 'urlRedirectMapPort')`; the two subscriptions in `packages/modules/seo/src/backend/index.ts`; the `degrades-without` entry (with `whenAbsent` from `contracts/events-and-ports.md` §5) in `packages/modules/seo/src/manifest.ts`. Implement `redirectSources` in `UR/src/backend/services/map-store.ts`. T058, T058a, T059 green.
- [ ] T062 [US3] Implement the storefront filter in `SF/app/sitemap.ts`. T060 green.
- [ ] T063 Changeset (`mod-seo`: minor); regenerate; PR-4 verification incl. `check:port-dependencies` (the deactivation-consequence ledger entry).

## Phase 7: US1/US5 — admin UI (PR-5)

**Independent test**: `admin/test/modules/url_redirects/*.test.tsx` green; designer review signed.

- [ ] T064 [P] [US1] Failing `admin/test/modules/url_redirects/RulesList.test.tsx`: admin-kit data table, filters of admin-api.md §1 incl. the read-only "Kept by products and blog" origin filter (rows not editable), sort by hits/last hit, bulk enable/disable/delete, health badges and the **tier** marker ("served to everyone" / "for signed-in buyers who may see the target, only where the page would be not found", research R-20) with labels from `UR/src/admin/lib/labels.ts` (`defineEnumLabels`); a hidden entity target shown by address only.
- [ ] T065 [P] [US1] Failing `admin/test/modules/url_redirects/RuleForm.test.tsx`: target kinds (path, URL, entity, none for 410), entity picker per registered type listing only entities the administrator may see, live validation (debounced `POST /rules/validate`) showing refusals and warnings (incl. `LAZY_RULE_OVER_LIVE_PAGE`, `TARGET_MOVED`), `confirmShadowing` and `flattenChains` confirmations, `expectedVersion` conflict message, query handling and "applies" fields with explanations, status defaulting to 301, prefill from `?notFoundEntryId=` (used in Phase 10). A `URL_REDIRECT_LOOP` refusal's `details.sources` is `{ source, languageCode }[]` in cycle order (review of #2726 delta, D4) — render each entry as the source followed by its language when there is one, never as a plain string; a refusal with `details.preexisting: true` says the loop already exists (T143).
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

- [ ] T074 [P] [US2] Write the fixture `specs/213-url-redirects/fixtures/migration-sample.csv` (1 000 rows; planted: loop, chain, off-site target, live-page shadow, product former-key override, unknown SKU, a SKU of a product hidden from the test administrator, duplicate in file, read-only product row, three regex-looking sources such as `^/shop/(.*)\.html$`, rows without `status`, and notes beginning with `=`, `+`, `-` and `@`) and its expected report `migration-sample.expected.json`.
- [ ] T075 [P] [US2] Failing `UR/src/backend/services/rule-import.test.ts`: `importRules` dry run writes nothing and reports exactly the fixture's findings; apply writes one `url_redirect.import` audit entry with the import id and counts; `url_redirect_imports.pre_state` holds updated/deleted rows; `flattenChains`; natural-key upsert and `action=delete`; each regex-looking row refused with `URL_REDIRECT_SOURCE_REGEX_NOT_SUPPORTED` and the per-row sentence naming `*`/`**` (ruling OQ-2), the other rows unaffected; entity business keys (a category by slug path or bare Global key, tried first when the value has no `/` — 214 §7.5, §7.7) resolved through the registry (`resolveKeys`) **within the calling administrator's visibility** — the hidden product's SKU is refused exactly like the unknown one (review 11); unknown `target_type` refused; read-only rows skipped; a row without `status` stores 301 (FR-004); an `action=delete` row, or an update row moving a source, that would expose a loop is refused for that row with `URL_REDIRECT_LOOP` (review N1; research R-12 amendment N1).
- [ ] T076 [P] [US2] Failing `UR/src/backend/commands/import-revert.test.ts`: revert deletes created rules, restores pre-states, lists rules whose `version` moved as conflicts — and a rule whose only change since is its **hit counter** is **not** a conflict (review 6); second revert ⇒ `URL_REDIRECT_IMPORT_NOT_REVERTIBLE`.
- [ ] T077 [P] [US2] Failing `packages/modules/import_export/src/backend/services/adapters/url-redirects.adapter.test.ts`: column grammar of `contracts/csv-format.md` through `parseCsv` (`packages/contracts/src/csv-codec.ts`); every cell written with `csvCell` and read back through `readCsvCell`; **export round trip** (export → import ⇒ all `unchanged`, notes beginning with `=`, `+`, `-`, `@` included — US2 scenario 9, review 10); entity targets exported by id; a bare category Global key in the target column imports (214 §7.7); rules whose entity target the exporting administrator may not see are omitted and counted (`omittedNotVisible`, review 11); `owners: ['url_redirects']`; entity withdrawn when the module is off (404 as an unknown slug).
- [ ] T078 [US2] Failing contract test `BT/contract/import_export/url-redirects.test.ts`: per-entity gate `url_redirects:read` (export) / `url_redirects:write` (import); the any-of centre gate admits a holder of either code.
- [ ] T079 [US2] Implement `UR/src/backend/services/rule-import.ts`, the Commands `url_redirect.import` and `url_redirect.import.revert`, `urlRedirectRuleReadPort.exportRows` and `urlRedirectRuleCommandPort.importRules` (doc blocks per composition item 2a), and the `GET /imports`, `POST /imports/:id/revert` routes. T075, T076 green.
- [ ] T080 [US2] Implement `packages/modules/import_export/src/backend/services/adapters/url-redirects.adapter.ts`, add it to the adapter table and `ImportExportPorts`, add `url_redirects:read`/`:write` to `anyImportExportCode` in `packages/modules/import_export/src/backend/routes.ts` (and its `routes.test.ts` union assertion), and the two `degrades-without` entries in `packages/modules/import_export/src/manifest.ts`. T077, T078 green.
- [ ] T081 [P] [US2] Imports list with undo `UR/src/admin/pages/Imports.tsx` with its test first (`admin/test/modules/url_redirects/Imports.test.tsx`); dry-run report rendering in the import centre uses its existing report view (codes labelled from `UR/i18n`).
- [ ] T082 [US2] Bench `BT/perf/url_redirects/import.bench.ts`: dry run and apply of 50 000 rows ≤ 60 s each (SC-003). If apply misses it, move apply behind the same port onto a BullMQ job (research R-16) before merging.
- [ ] T083 Changesets (`mod-import-export`: minor; `mod-url-redirects`: minor); regenerate; PR-6 verification.

## Phase 9: US4 — automatic redirects, observed durably (PR-7)

**Independent test**: quickstart §4; SC-006 (with events deliberately dropped).

- [ ] T084 [P] [US4] Failing `packages/modules/catalog/src/backend/services/category-address-tracking.test.ts`: the category source declares `tracksMoves: true`; `addressesOf(ids)` and `listAddresses(channel, cursor, limit)` answer through `categoryStorefrontPaths` / `listCategoryStorefrontPaths` (T041) one `TrackedAddress` per (category, channel, language) on **every** sales channel where those functions answer the category, membership or not (214 §7.2); `visibility: 'public'`; paging is stable.
- [ ] T085 [P] [US4] Failing `packages/modules/cms/src/backend/services/cms-page-address-tracking.test.ts`: the CMS source declares `tracksMoves: true`; `addressesOf([parent], { includeDependents: true })` returns the parent and every descendant whose public path includes it (slug, a language's slug, parent with parent path included, toggling `parentPathInUrl`), per channel and language; `listAddresses` pages every published page.
- [ ] T086 [P] [US4] Failing `UR/src/backend/services/address-reconcile.test.ts` with a fake registry (research R-8):
  - first observation of an entity ⇒ a known row, **no** rule;
  - changed paths ⇒ **one** `url_redirect.automatic.record` Command **per reconcile page** (system actor, `source: 'address_reconcile'`, audit entry with counts and entity ids), creating per move an exact, language-scoped, `if_not_found`, 308, entity rule and updating the known rows in the same transaction — a page with 1 000 moves writes one audit entry, not 1 000 (S5);
  - an entity that **drops out** of `listAddresses` (unpublished, deactivated) ⇒ known row kept, no rule; republished under a new address ⇒ a rule from the last known address (re-review nit);
  - **at the 100 000-rule cap** ⇒ the moves with room are recorded; the rest leave their known rows unchanged and the channel gets `automatic_overflow` with their count; freeing room ⇒ the next pass records them (S5);
  - a source held by a manual rule at the same scope ⇒ no rule (FR-024); an automatic rule on the same source ⇒ re-pointed (idempotent: running the same reconcile twice creates nothing more);
  - `url_redirects.automatic_enabled` off ⇒ known rows updated, no rule — switching it on later replays nothing;
  - `a → b → c` ⇒ both former addresses land on the entity; **`a → b → a` ⇒ `b → entity` in force, `a → entity` dormant while `/a` is live, and no loop in the graph check or the compiled map** (review 8a);
  - baseline mode (module or owner just back on) records current addresses and creates no rule;
  - a tracking source whose owner is absent is skipped entirely.
- [ ] T086a [P] [US4] Failing `BT/integration/url_redirects/automatic-durability.test.ts` (review B3; S4): with the change-event subscriber prevented from running (the event dropped), renaming a category and a CMS parent page still yields their rules on the next periodic reconcile; with the subscriber running, within 60 s; **two events naming different categories inside the 2 s window both yield their rules through the fast path** (ids accumulate in `url_redirects:reconcile-pending:category`, the job drains both); ids left in the set by a killed job are drained by the next job.
- [ ] T087 [P] [US4] Failing `UR/src/backend/workers/maintenance.purge.test.ts`: `url_redirect.automatic.purge` removes automatic rules and known rows of entities a **present** source reports `missing`; manual rules kept and flagged `target_missing`; **while `cms` is off, no CMS page's automatic rule or known row is purged, and none is re-baselined; after `cms` comes back, nothing was lost** (review 8c); a purge that exposes a loop is not refused — the next compile drops the loop's members with their warning (review N1; research R-12 amendment N1, a write no operator makes).
- [ ] T088 [US4] Failing `BT/integration/url_redirects/automatic.test.ts`: Story 4 scenarios 1–10 end to end through the compiler (incl. a new category taking the old slug ⇒ live page wins; module off during the change ⇒ no rule after re-enable; a manual path rule to the moved address served in one hop and flagged `target_moved`).
- [ ] T089 [US4] Implement `UR/src/backend/services/address-reconcile.ts`, `UR/src/backend/workers/reconcile.worker.ts` (`ctx.worker`; the sources' `changeEvents` subscriptions `SADD` the named ids to `url_redirects:reconcile-pending:<entityType>` and enqueue one de-duplicated job per type with a 2 s delay, which drains the set with `SPOP` in batches and reconciles on every active channel; a repeatable job every 15 minutes; baseline mode on the module's and an owner's transition to present), the batch Command `url_redirect.automatic.record` (one per reconcile page; `automatic_overflow` at the cap), and the purge in `UR/src/backend/workers/maintenance.worker.ts` (daily). T086, T086a, T087 green. Add the audit-coverage ledger entry for the known-address writes with the plan's Complexity Tracking reason.
- [ ] T090 [US4] Implement the category tracking methods in `packages/modules/catalog/src/backend/services/url-address-sources.ts` through `categoryStorefrontPaths` / `listCategoryStorefrontPaths` (`tracksMoves: true`; spec 214 chose automatic rules over former keys, 214 research R-5 — 214 §7.6). T084 green.
- [ ] T091 [US4] Implement the CMS tracking methods in `packages/modules/cms/src/backend/services/url-address-source.ts` over `page-paths.ts`. T085, T088 green.
- [ ] T091a [P] [US4] Perf bench `BT/perf/url_redirects/reconcile.bench.ts`: one periodic pass over 90 000 tracked addresses ≤ 60 s; record in the PR (plan § Risks).
- [ ] T092 Changesets (`mod-catalog`, `mod-cms`: patch — tracking methods on their sources); PR-7 verification.

## Phase 10: US6 — telemetry, not-found log and hit counts (PR-8)

**Independent test**: quickstart §5.

- [ ] T093 [P] [US6] Failing `SF/test/redirects/not-found-reporter.test.ts`: `SF/app/not-found.tsx` reports the path (no query) for the CMS catch-all and a route-level `notFound()` **only when `x-endora-not-found-log: 1` is on the request** and reads no map (review 13); exclusions through `notFoundPathAdmissible` on the **logical** path — `/returns/track/abc`, `/en/returns/track/abc`, `/en/compare/share/abc`, `/en/invitations/abc`, a path with `@`, a path with a secret-looking segment are never reported, `p`, `c` and blog prefixes are (US6 scenario 3, review 4); aggregator bounded at 1 000 paths per window; flush at most every 60 s through `after()` (render runtime) and `event.waitUntil` (middleware hit counts).
- [ ] T094 [P] [US6] Failing contract test `BT/contract/url_redirects/telemetry.test.ts`: `POST /api/v1/storefront/url-redirects/telemetry` (`salesChannelAccess: 'open'`, body ≤ 64 KB, rate-limited, `202`), channel from scope only, `ruleId`s not in the channel's public map ignored, paths re-filtered server-side with `notFoundPathAdmissible`; **quotas** (review 5): a flush from a trusted-proxy peer without a forwarded address counts only against the 2 000; a direct caller is cut at 200 new paths per IP per window; direct callers together at 500; two direct IPs flooding cannot stop the storefront's flush from adding its paths; module off ⇒ 503.
- [ ] T095 [P] [US6] Failing `UR/src/backend/workers/maintenance.telemetry.test.ts` (ruling OQ-4): Redis aggregates persisted every 5 min into `url_redirect_not_found_paths` (path, hits, first seen, last seen) and rule `hit_count`/`last_hit_at` **by a raw update that leaves `version` and `updated_at` unchanged** — an operator's `PATCH` with the `expectedVersion` read before the flush still succeeds (review 6); trim to 20 000 per channel through `selectEvictions`; at most 2 000 new paths per channel per window (the rest counted as dropped); delete unseen beyond `not_found_retention_days` (default 90); no IP/UA/referrer column or value anywhere (schema assertion).
- [ ] T095a [P] [US6] Failing unit test `UR/src/backend/services/not-found-eviction.test.ts` for the pure `selectEvictions(rows, cap)` (ruling OQ-4): evicts least recently hit first; single-hit rows before multi-hit rows; a flood scenario — 20 000 real paths each hit ≥ 2 times over the last week, then 50 000 one-off junk paths in an hour — keeps every real path; ties broken by path for determinism; implement in `UR/src/backend/services/not-found-eviction.ts`.
- [ ] T096 [P] [US6] Failing `UR/src/backend/commands/not-found.commands.test.ts`: `url_redirect.not_found.dismiss`; `POST /rules` with `notFoundEntryId` resolves the entry in the same transaction (origin `not_found_log`).
- [ ] T097 [US6] Implement the telemetry route, quotas and Redis writers (`UR/src/backend/services/telemetry.service.ts`), the persistence and trimming in the maintenance worker (raw counter update), the not-found routes of admin-api.md §3, and the dismiss Command; trimming uses `selectEvictions` (T095a). T094–T096 green. Add the audit-coverage ledger entry for the telemetry writes with the plan's Complexity Tracking reason.
- [ ] T137 [US6] (review N7; **follow-up, not a PR-2 blocker**) `VALIDATION_FAILED` for an unknown or foreign `notFoundEntryId` answers `422`, from the module's `REFUSAL_STATUS` (`UR/src/backend/services/issues.ts`). The platform answers that code with `400` (`packages/platform/src/http/error-envelope.ts`), and one code should have one status everywhere. Answer it with `400`, `details.field: 'notFoundEntryId'`, and drop `VALIDATION_FAILED` from `REFUSAL_STATUS`. Tests first: a case in `UR/src/backend/commands/not-found.commands.test.ts` (T096) and one in `BT/contract/url_redirects/rules-api.test.ts`.
- [ ] T098 [US6] Implement `SF/lib/redirects/telemetry.ts` flush and the reporter call in `SF/app/not-found.tsx`. T093 green.
- [ ] T099 [P] [US6] Failing then implement `UR/src/admin/pages/NotFoundLog.tsx` (`admin/test/modules/url_redirects/NotFoundLog.test.tsx`): per-channel list sorted by hits, first/last seen, **Create redirect** (opens the form prefilled), **Dismiss**, include-dismissed filter, the dropped count.
- [ ] T100 [US6] Integration `BT/integration/url_redirects/not-found-log.test.ts`: Story 6 scenarios 1–6.

## Phase 11: US7 — map tester (PR-8)

**Independent test**: quickstart §6.

- [ ] T101 [P] [US7] Failing `UR/src/backend/services/tester-simulate.test.ts`: simulate ≤ 10 000 rows against the channel's public map then its lazy set (and against a draft of both), following rule hops ≤ 10, loop outcome, expected-target comparison after normalisation, product/blog former keys explained, lazy hits reported `restricted` (research R-20); **no Command runs, no row is written, no audit entry appears** (review 12).
- [ ] T102 [P] [US7] Failing `UR/src/backend/services/tester-live-guard.test.ts` (ruling OQ-5 as amended 2026-12-17), each case through a stub resolver and stub HTTP servers, no real socket:
  - **own origin auto-allowed**: a run against the origin of the channel's `sales_channels.storefront_url` (and, with no setting, of `STOREFRONT_BASE_URL`) starts with an **empty** `tester_allowed_hosts`; the configured path/query is dropped (origin only); the `fallback` rung is never auto-allowed; a configured address with `user:password@` is not an origin; the own origin resolving to `127.0.0.1` or a container address is **allowed** (the crawler-file preview's rule);
  - **who can move the own origin** (review 15): writing `sales_channels.storefront_url` requires `settings:write` — a holder of `url_redirects:write` alone is refused on the settings route;
  - **allow-listed hosts**: any other host is refused (`URL_REDIRECT_TEST_HOST_NOT_ALLOWED`) until it is on `tester_allowed_hosts`; the setting is writable only with `settings:write`; an allow-listed host resolving to a private, loopback, link-local or CGNAT address is refused through `outboundFetch` unless `OUTBOUND_ALLOWED_CIDRS` lists it, and a DNS answer flipping to `127.0.0.1` between check and connect is refused (lookup-time check);
  - **hop re-check**: own origin → 301 to an allow-listed host is followed through the outbound guard; own origin → 301 to an unlisted host ends `left_allowed_hosts` and the stub for that host records **zero** requests; allow-listed → 302 to the own origin is followed; a hop to `http://169.254.169.254/` is never requested; a protocol-relative `Location` is resolved against the current URL and then checked;
  - **what is sent**: no `Cookie`, no caller headers, no `Authorization` — except the configured basic credentials, sent only to the run's starting origin and **not** to a hop on another origin; the credentials are never returned by any route or written to results;
  - **bounds**: a 10 s timeout per request and a 64 KiB body cap counted while reading (a stub streaming 10 MB is cut at the cap; `Content-Length` is ignored) — through the tester's own `readBodyCapped`, not `seo`'s private `readCapped` (review 17).
- [ ] T102a [P] [US7] Extract the shared pure helpers `storefrontOriginOf(address)` and `pickStorefrontAddress({ setting, env })` into `CON/storefront-address.ts` with their tests first (`CON/storefront-address.test.ts`): origin only, credentials ⇒ null, non-http(s) ⇒ null, rung order setting → env → fallback with the rung named, **values passed in as arguments**; and an **import-purity test** in the same file asserting that `CON/storefront-address.ts` references no `process`, `fetch`, `node:` module or `@endora-commerce/platform` import (review 17). Refactor `packages/modules/seo/src/backend/services/crawler-file-preview.service.ts` (`crawlerFileTarget`) and `storefront-address.service.ts` to read the setting and `STOREFRONT_BASE_URL` themselves and call the helpers with the values, **no behaviour change** — their existing tests stay green unmodified; changeset `mod-seo` patch.
- [ ] T103 [P] [US7] Failing `UR/src/backend/workers/test-run.worker.test.ts` with a stub HTTP server (ruling OQ-5 limits): `redirect: 'manual'`, ≤ 10 hops, concurrency 4, per run ≤ 10 000 addresses and ≤ 50 000 requests (row outcome `error`/`limit` beyond), one live run per administrator and two per instance (`URL_REDIRECT_TEST_LIMIT_REACHED`), ≤ 5 requests per second per host across concurrent runs (Redis token bucket, asserted with two runs on one host), 10 s timeout, cancel, a lazy-tier address reported `restricted_not_checked`, results rows and CSV; runs expire after 14 days (maintenance).
- [ ] T104 [US7] Failing contract test `BT/contract/url_redirects/tester-api.test.ts`: `/test-runs/simulate` (`url_redirects:read`, writes nothing, audits nothing), `/test-runs/live` (`url_redirects:write`), list/get/results.csv/cancel; `url_redirect.test_run.create` and `url_redirect.test_run.cancel` audited; **a stub storefront answering `Location: =HYPERLINK("x")` appears in `results.csv` neutralised by `csvCell`** (review 10).
- [ ] T105 [US7] Implement `UR/src/backend/services/tester.service.ts`, `UR/src/backend/services/tester-http.ts` (own-origin requests with the preview's bounds and the module's own `readBodyCapped`; allow-listed requests through `outboundFetch` from `@endora-commerce/platform/http` with `redirect: 'manual'`; per-hop destination decision; basic credentials only to the starting origin), `UR/src/backend/workers/test-run.worker.ts` (`ctx.worker`, `enterSystemScope`), routes of admin-api.md §4 (`base_kind` recorded per run). T101–T104 and T102 green.
- [ ] T106 [P] [US7] Failing then implement `UR/src/admin/pages/Tester.tsx` (`admin/test/modules/url_redirects/Tester.test.tsx`): paste or upload, simulate/live switch, progress, per-row report, download (the simulate CSV built in the admin with `csvCell`).
- [ ] T107 [US8] Off-state additions to `BT/contract/url_redirects/off-state.test.ts`: telemetry refused, compile/reconcile/test-run/maintenance workers paused (job left waiting, not failed), a category rename while off creates no rule and the next reconcile after re-enable runs in baseline mode.
- [ ] T108 Changesets; regenerate; PR-8 verification incl. storefront tests and build.

## Phase 12: Documentation, release note, polish (PR-9, plus a fragment in each earlier PR)

- [ ] T109 [P] Write `UR/docs/url-redirects.md` (operator and integrator page: rules, match types, normalisation, query handling, statuses, targets and allowed hosts, precedence (one total order), automatic redirects — how moves are observed, the 15-minute guarantee, "nothing is created while the module is off", nothing purged while an owner is off — product/blog former keys and their `seo` gate, with an explicit paragraph that switching `seo` off does not stop these rules and switching this module off does not stop product/blog former-key redirects (ruling OQ-1); import/export columns and visibility; not-found log, its exclusions and privacy; tester and its host rules; sitemaps; settings, permissions, errors, off-state; **the public map and what it never contains, and how visitor-dependent rules and closed channels are served on a would-be 404 (ruling OQ-6 as amended)**; the `TRUSTED_PROXY_*` prerequisite; trailing slashes (research R-21); **the four closed-channel limits** (FR-022a; S3); the prerequisites — the storefront in `TRUSTED_PROXY_*` (without it the storefront's telemetry flush is a direct caller, 200 new paths per window) and a reverse proxy that sets `X-Forwarded-For` (S1); repeated slashes take two hops (ruling R1) and **the optional nginx hardening of research R-21**; spec 214's two accepted two-hop cases (recompile window; a trailing slash on a route-redirected key) beside R-21 (214 §7.8); the regex refusal and how to write a pattern instead (ruling OQ-2); the not-found log bounds and eviction (ruling OQ-4); the tester's own-origin rule, allow-list, hop re-check, what it sends and its limits (ruling OQ-5 as amended)). Each earlier PR adds the section for what it ships; this task completes it.
- [ ] T110 [P] Polish translation `docs/i18n/pl/docusaurus-plugin-content-docs/current/modules/url-redirects.md` with its translation-cache entry, per `docs/docs/contributing/documentation-i18n.md`; `pnpm --filter backend run check:docs-translations` and `check:module-docs` clean.
- [ ] T111 [P] Update owner pages EN + PL: `packages/modules/cms/docs/cms/index.md` (replace "there is no automatic redirect from it" with the automatic redirect behaviour), `packages/modules/catalog/docs/catalog.md` (category slug changes), `packages/modules/catalog/docs/catalog/url-keys-and-redirects.md` (manual rules override former keys), `packages/modules/seo/docs/seo.md` (sitemap omission, and the same independence paragraph as T109 — ruling OQ-1), the `import_export` page (new entity), `packages/modules/sales_channels/docs/sales_channels/admin-usage.md` (prefix switch vs raw and language rules), and their Polish counterparts.
- [ ] T112 Add the 0.116.0 upgrade note section "URL redirects module" to `docs/docs/upgrading-an-instance/0.116.0.md` and `docs/i18n/pl/docusaurus-plugin-content-docs/current/upgrading-an-instance/0.116.0.md`: the module is on by default (ruling OQ-3); **an instance with no rules answers every storefront request exactly as before**; what changes over time is that category and CMS address changes now leave redirects and not-found paths are logged (path only); how to switch either off; storefront upgrade (`skipTrailingSlashRedirect` and the middleware's reproduction of Next's trailing-slash redirect; the `/gone` route — **an existing CMS page with the slug `gone` becomes unreachable at `/gone`, with how to find one**; `cms.reserved_slug_segments` gains `gone`; the lazy helper in four routes); **list the storefront server in `TRUSTED_PROXY_ADDRESSES` / `TRUSTED_PROXY_HOPS`, and make sure a reverse proxy in front of the storefront sets `X-Forwarded-For`**; optionally collapse repeated slashes at that proxy (research R-21's nginx example); a custom storefront applies rules by reading the map and the published matcher. If the release is cut after the series merges but before this section, move it to that release's page.
- [ ] T113 [P] Run `quickstart.md` end to end on a local stack; fix every divergence in docs or code.
- [ ] T139 Before the merge request into `master` (T114) — and again after each rebase of the integration branch on `master` — run, on the integration branch head, `pnpm run build:packages`, then `pnpm --filter backend run test:unit:fast` and the **full** `pnpm -r run lint` (every workspace member, no `--filter`). Paste both results into the merge request description. Fix any failure by a pull request into `integration/213-url-redirects` first, never in the merge request itself.
- [ ] T114 Final repository checks on the integration branch (after T139, with T134 – T138 done; T000): `pnpm run build:packages`, `pnpm -r run typecheck`, `pnpm -r run lint`, `pnpm --filter backend run test:unit:fast`, `pnpm --filter '!backend' run test`, targeted contract/integration suites of `url_redirects`, `seo`, `import_export`, `catalog`, `cms`; the backend suite by `workflow_dispatch`; `pnpm run check:naming && pnpm run check:language`; grep `backend/test/**` for every path renamed or removed; `composer:generate`/`manifests:generate` produce no diff; `pnpm changeset:status` lists the expected packages. Then open the one merge request from `integration/213-url-redirects` into `master` (T000).

---

## Phase 13: US9 — operator undo of a bulk delete (PR-10, owner ruling OD-1)

**Goal**: FR-044, User Story 9, research R-22 — a bulk delete is undoable for 180 days, per rule,
with conflicts reported and never overwritten. **Independent test**: quickstart §2a;
`BT/contract/url_redirects/operations-api.test.ts` and `UR/src/backend/commands/operation-undo.test.ts`
green. Builds on PR-1's `url_redirect.bulk_update` and `ruleRevertHandlers` and PR-5's rule list; its
own pull request into `integration/213-url-redirects`, merged before PR-9 so the series never reaches
`master` without it (T000, T114).

### Tests first

- [ ] T115 [P] [US9] Failing schema tests in `CON/url-redirects.test.ts` (OD-1): `urlRedirectOperationSchema`, `urlRedirectOperationUndoResponseSchema` and `UrlRedirectUndoConflict` (the five reasons and their `details`) of admin-api.md §2a; the bulk response `{ affected, operationId: uuid | null }`; an unknown reason or `kind` is refused; the operation schema has no `revert_state`. Add a vector to `CON/url-redirect-matcher.vectors.ts`: two equal-specificity pattern rules matching one address, the older `created_at` wins — the case of a restored rule against one created while it was deleted (research R-22 §4).
- [ ] T116 [P] [US9] Failing entity/migration additions to `UR/src/backend/entities/entities.test.ts` (OD-1): `url_redirect_operations` of data-model.md §5b exists with its columns, the `kind = 'bulk_delete'` check and the `(created_at)`, `(expires_at)` indexes; the entity is `@GlobalEntity()`; a failing entry in the entity-classification ledger test.
- [ ] T117 [P] [US9] Failing additions to `UR/src/backend/commands/rule.commands.test.ts` (OD-1): `url_redirect.bulk_update` with `delete` writes **one** `url_redirect_operations` row in the same transaction — `rule_count`, `expires_at` = created + 180 days, `revert_state` one `RevertRecord` per deleted rule with `before.row` (PR-1's `ruleAuditState`) and `before.telemetry` (`hitCount`, `lastHitAt`, `createdAt`) — and answers its `operationId`; the audit entry's `objectId` is that id and its state carries no `telemetry`; a rolled-back delete leaves neither row nor entry; `enable`, `disable` and a delete of no existing id write no row and answer `operationId: null`.
- [ ] T118 [US9] Failing `UR/src/backend/commands/operation-undo.test.ts` through the real `CommandBus` (OD-1, research R-22 §3–§4):
  - **full restore**: every rule back with its id, `ruleAuditState` values, `hit_count`, `last_hit_at`, `created_at`, `version` = deleted + 1, and a `natural_key_hash` **recomputed** by the current `naturalKeyHash` — a record whose stored hash is stale (written before OD-2's case-preserved key) restores with the fresh hash and passes the table's `check`; `import_id` kept while the import row exists, `null` after it is purged; `undo_status = 'reverted'`, `restored_rule_ids` = every id, `undone_at`, `undo_operation_id` set; one audit entry `url_redirect.operation.undo` with admin-api.md §2a's states — ids and counts, no rule state; `url_redirects.rules.changed.v1` once after commit with the restored channels (`null` with an all-channels rule among them);
  - **`source_taken`**, both channel modes (owner ruling OD-2): on a case-sensitive channel a rule created since on the deleted rule's exact key is a conflict and one differing only in case is not; on a case-insensitive channel both are conflicts; two deleted case-variant rules on a case-insensitive channel restore the older (`created_at`, `id`) and refuse the other with `details.ruleId` the first; an all-channels candidate is a conflict when any case-insensitive channel holds a folded duplicate; the newer rule is untouched; the other rules are restored (`partially_reverted`);
  - **concurrent create** (S3): a `url_redirect.create` on a deleted rule's key, and one on a case variant of it on a case-insensitive channel, started while the undo holds its locks, waits and is then refused `URL_REDIRECT_SOURCE_TAKEN`; one committed before the undo takes its locks makes the candidate `source_taken`; in neither order does the undo answer `500` or roll back, and no `23505` is raised;
  - **`changed_since_operation`**: a rule restored by an earlier partial undo and edited since is not overwritten; one restored and unchanged counts as restored;
  - **`loop`** (A→B deleted, B→A created since, then A restored — and a three-rule cycle across candidates and rules in force): every candidate in the cycle refused with `details.ruleIds`; **`chain`** in both directions (the candidate's target is a rule's source; a rule's target is the candidate's source), with `details.chain`; no other rule is rewritten (no flattening);
  - **`no_longer_valid`**, one case per `details.code`: `URL_REDIRECT_SOURCE_PROTECTED` (a segment added to `cms.reserved_slug_segments` since), `URL_REDIRECT_TARGET_OFFSITE` (a host removed from `allowed_external_hosts`), `URL_REDIRECT_TARGET_ENTITY_NOT_FOUND`, `URL_REDIRECT_LANGUAGE_NOT_SERVED`; shadowing a live page is **not** a conflict;
  - **limit order** (S5): a channel filled since to 99 998 rules, five candidates on it with shuffled insertion order — exactly the two oldest by (`created_at`, `id`) are restored, the other three are `no_longer_valid` with `URL_REDIRECT_LIMIT_REACHED`, and a re-run gives the same split; the same for the 1 000 `prefix` + `pattern` limit; an all-channels candidate counts on every channel;
  - **retry**: after the cause of a conflict is removed, undoing the `partially_reverted` operation again restores only records never restored; **a rule restored by the first undo and deleted again (by a single delete or another bulk delete) is not brought back by the retry** (S1), and the operation still reaches `reverted` once every other record is restored; a `reverted` operation answers `409 URL_REDIRECT_OPERATION_ALREADY_UNDONE` and records nothing; an unknown id or a row past `expires_at` answers `404 URL_REDIRECT_OPERATION_NOT_FOUND`; an attempt that restores nothing is audited, emits no event and leaves `undone_at` as it was;
  - **status over the whole operation** (S2): a call in which every record handed to `applyUndo` restores while the module's checks refused others ends `partially_reverted`, not `reverted`, and a retry is still accepted; `last_conflicts` holds the conflicts of both sources; a call where only refusals remain from an earlier `partially_reverted` keeps `partially_reverted`;
  - **concurrency**: two undos of one operation started together restore each rule once (row lock);
  - **interplay with an import**: a rule an import created, bulk-deleted and restored is a conflict for that import's revert (its `version` moved, FR-031).
- [ ] T119 [US9] Failing contract test `BT/contract/url_redirects/operations-api.test.ts` (OD-1): `GET /operations` (`url_redirects:read`, newest first, cursor, expired rows hidden, no `revert_state` in any row) and `POST /operations/:id/undo` (`url_redirects:write`) with `requireAdmin` literals; `401`/`403` before validation; response schemas of admin-api.md §2a; `POST /rules/bulk` `delete` answers `operationId`; a restricted administrator's conflict list carries `sourceDisplay` only, no target label; `permission-inventory.test.ts` green with no new code.
- [ ] T120 [US8] Failing additions to `BT/contract/url_redirects/off-state.test.ts` (OD-1): while off, both routes answer `503 MODULE_DISABLED` and no operation row is deleted (the maintenance job left waiting); switched back on, the undo restores the rules.
- [ ] T121 [P] [US9] Failing `UR/src/backend/workers/maintenance.operations.test.ts` (OD-1): the daily `url_redirects.maintenance` run deletes operation rows with `expires_at < now()` by a raw statement in batches of at most 500, repeated until a batch is short (1 201 expired rows ⇒ three statements, all gone), and keeps the rest; no audit entry; the audit-coverage ledger entry for it fails until T125 adds it.
- [ ] T122 [P] [US9] Failing admin tests (OD-1): `admin/test/modules/url_redirects/BulkDeleteUndo.test.tsx` — the confirmation names the 180 days (`bulkDelete.confirm`); after the delete the inline status region reads `bulkDelete.done` with **Undo**, is not dismissed by a timer, and goes on navigation or the next bulk action; a full undo reads `bulkDelete.undone`; a partial one `bulkDelete.undonePartly` with each conflict's source and reason label (`undoConflict.*`, `no_longer_valid` followed by its `errors.*` sentence); focus stays on the status region; `admin/test/modules/url_redirects/Deletions.test.tsx` — the list's columns and statuses, **Undo** only for `url_redirects:write` and only on rows not `reverted`, last conflicts shown, empty state; both with axe.

### Implementation

- [ ] T123 [US9] Implement the schemas in `CON/url-redirects.ts` (admin-api.md §2a). T115 green; `pnpm run build:packages`.
- [ ] T124 [US9] Scaffold the migration with `pnpm --filter backend run migration:new -- --module url_redirects --name operations` and write data-model.md §5b in raw SQL (no number chosen; `specs/conventions/module-migrations.md`); entity `UR/src/backend/entities/url-redirect-operation.entity.ts`, added to the module's `entities`; entity-classification ledger entry; `composer:generate`. T116 green.
- [ ] T125 [US9] In `UR/src/backend/commands/rule.commands.ts`, make the bulk delete write the operation row (pre-generated id as the audit `objectId`, `before.telemetry` beside PR-1's records) and answer `operationId`. Add `lockNaturalKeys(em, keys)` (`pg_advisory_xact_lock` per folded natural key, ascending, research R-22 §3 step 1) and call it from every path that writes a natural key — create, update, import, automatic record — before its duplicate check. Implement `url_redirect.operation.undo` in `UR/src/backend/commands/operation-undo.commands.ts` as research R-22 §3 steps 1–7: the row under `PESSIMISTIC_WRITE`; candidates = records not in `restored_rule_ids`, ordered by `created_at`, `id`; the advisory locks, then `url_redirects:rules` (`lockRules`) — PR-1's order (research R-22 §3 step 1); the recomputed natural key and the validator's duplicate checks per channel mode (OD-2) against the rules in force and the accepted candidates; the other validator refusals (through `revalidateStored`, T138); the R-12 graph check **once**; the limit in that order; `applyUndo` with `ruleRevertHandlers` for the rest, writing the recomputed hash, restoring `before.telemetry` and dropping a purged `import_id`; `restored_rule_ids`, `undo_status` over the whole operation, `undone_at`, `undo_operation_id`, `last_conflicts` (both sources); the audit state (ids and counts) and event of admin-api.md §2a. The service methods and the two routes in `UR/src/backend/routes.admin.ts` through `ctx.routes`; `URL_REDIRECT_OPERATION_NOT_FOUND` and `URL_REDIRECT_OPERATION_ALREADY_UNDONE` in the manifest `errorCodes` with `errors.*` sentences in en and pl and their routing-ledger entries. The batched purge in `UR/src/backend/workers/maintenance.worker.ts` (whichever of PR-7, PR-8 and PR-10 lands first creates the worker), with its audit-coverage ledger entry. T117–T121 green.
- [ ] T138 [US9] (review N8; **follow-up, not a PR-2 blocker**; lands with PR-10 because T125 needs the same helper) Bulk-enable validation parity.
  - Today `RuleService.bulk` checks `enable` for case variants and the graph only. A save also refuses a protected source (`cms.reserved_slug_segments` may have grown since the rule was disabled), an off-site target (`allowed_external_hosts` may have shrunk), a missing entity target and a language not served.
  - Extract `revalidateStored(row, channels)` from `UR/src/backend/services/rule-validator.ts`. It answers a save's refusals for a stored rule except the natural-key duplicate and the limit, which is exactly research R-22 §3 step 4.
  - Call it from bulk `enable`, which refuses the batch naming the rule and the code, and from the undo's step 4 (T125): one helper, two callers.
  - Tests first in `UR/src/backend/commands/rule.commands.test.ts`: one bulk-enable case per refusal, and one rule still valid enabling as today.
- [ ] T126 [US9] Admin: the inline status and **Undo** in `UR/src/admin/pages/RulesList.tsx` (`useInlineStatus`, lucide `Undo2`), the page `UR/src/admin/pages/Deletions.tsx`, its route, sub-page entry and breadcrumbs in `UR/src/admin/index.ts`, the client in `UR/src/admin/lib/api.ts`, labels for statuses and conflict reasons in `UR/src/admin/lib/labels.ts` (`defineEnumLabels`), and every string of admin-api.md §2a in `UR/i18n/{en,pl}.json`; `pnpm --filter backend run i18n:hardcoded` clean. T122 green.
- [ ] T127 [US9] Designer review (endora-commerce-designer) of the inline Undo, the confirmation copy and the *Bulk deletions* page against `.claude/skills/ux-laws/SKILL.md`; record the outcome in the PR.
- [ ] T128 [P] [US9] Docs fragment (OD-1): the "Undoing a bulk delete" section of `UR/docs/url-redirects.md` — what comes back, the 180 days, the five conflict reasons and how to clear them, what is not undoable (bulk enable/disable, single-rule writes) — which T109 completes and T110 translates; quickstart §2a.
- [ ] T129 Changeset (`@endora-commerce/mod-url-redirects` and `@endora-commerce/contracts`: minor, additive); `composer:generate`, `manifests:generate`, `pnpm install --lockfile-only`; PR-10 verification as T032 plus `pnpm --filter admin run test`, `pnpm --filter admin run build` and `BT/contract/admin_users/permission-inventory.test.ts`.

---

## Dependencies

- T000 first. Phase 1 → Phase 2 → Phase 3 (PR-1). Phase 4 (PR-2) needs PR-1.
- PR-3 (Phase 5), PR-4 (Phase 6), PR-6 (Phase 8), PR-7 (Phase 9) each need PR-2 and are independent
  of each other; **PR-4 merges no later than PR-3**.
- PR-5 (Phase 7) needs PR-1; its health, tier and status views need PR-2.
- PR-8 (Phases 10, 11) needs PR-3 (storefront telemetry) and PR-5 (admin form prefill).
- PR-10 (Phase 13, owner ruling OD-1) needs PR-1 (the bulk delete and `ruleRevertHandlers`) and
  PR-5 (the rule list); it merges before PR-9.
- PR-9 last; every earlier PR carries its own doc section and changeset. The integration branch
  merges into `master` only after PR-9 (T114).

Story completion: US1 + US5 + US8 after PR-3; US3 after PR-4; US2 after PR-6; US4 after PR-7;
US6 + US7 after PR-8; US9 after PR-10.

## Parallel opportunities

- Phase 2: T006/T009/T011/T012 in parallel (different files).
- Phase 3: T015, T016, T017, T021 in parallel; T029 beside T026.
- Phase 4: the three owner sources T041/T042/T043 in parallel, and their tests T035.
- After PR-2: PR-3, PR-4, PR-6 and PR-7 can be built by different people at once.
- Phase 7: T064–T066 tests in parallel; Phase 9: T084, T085, T086, T086a, T087 in parallel;
  Phase 10/11: T093–T096 and T101–T103 in parallel.

## Implementation strategy

MVP = PR-1 + PR-2 + PR-3 + PR-4: hand-entered rules answered in one hop on the storefront, never
listed in a sitemap, absent when off (US1, US3, US5, US8). Then the admin UI (PR-5) and import
(PR-6) make it usable for a real migration; automatic redirects (PR-7) close the category/CMS gap;
the 404 log and tester (PR-8) support cleanup and launch checks. Nothing reaches `master` before the
whole series is on the integration branch (T000).

## Ruling traceability (2026-12-17)

| Ruling | Tasks |
| --- | --- |
| OQ-1 — `seo` and URL redirects are independent switches | T003, T020, T109, T111 |
| OQ-2 — no regex; regex-looking sources refused per row | T007, T008, T016, T024, T074, T075, T109 |
| OQ-3 — on by default; no rules ⇒ exactly as before | T003, T049, T112 |
| OQ-4 — 90 days, 20 000 paths, path + hits + first/last seen, flood-resistant LRU eviction; two-tier order and 2 000-new-paths cap accepted | T095, T095a, T097, T109 |
| OQ-5 as amended — own storefront origin auto-allowed (crawler-file preview's guards, shared helpers), allow-list (`settings:write`) for other hosts through `outboundFetch`, every hop re-checked, no cookies/credentials, time and byte bounds, per-run and per-second limits | T102, T102a, T103, T105, T109 |
| OQ-6 as amended (B1) — public map with only anonymously visible outcomes, nothing of a hidden rule in it; closed channel ⇒ empty map; lazy resolution by path in the not-found branch with the visitor's session, one `none`; limiter 60/min burst 10 keyed on the visitor; negative cache ≈ 60 s, positives never shared (sitemap clause superseded by R2) | T006, T009, T033, T034, T035, T037, T037a, T040a, T048, T048a, T052a, T056, T058, T058a, T060, T064, T101, T109 |
| R1 — FR-010 narrowed to case, trailing-slash, encoding and query variants; repeated slashes and backslashes take two hops; optional nginx collapse documented | T006, T048b, T109, T112 |
| R2 — a live page that is a lazy rule's source stays in both sitemaps; `LAZY_RULE_OVER_LIVE_PAGE` warning kept | T058, T058a, T059, T061 |
| R3 — negative cache keyed on channel + path + session hash; one shared anonymous key; never shared between a signed-in visitor and anyone else | T048a |
| R4 — rulings labelled as made on the owner's behalf | header; spec.md § *Rulings* |
| **OD-1 (owner ruling)** — operator undo of a bulk delete, from the start: 180 days, per-rule conflicts, retry, no undo for bulk enable/disable or single-rule writes | T115–T129 |
| **OD-2 (owner ruling)** — case-preserved source and key; folded duplicates refused on case-insensitive channels; the undo's duplicate checks follow it (PR-1 implements storage; PR-2 match time) | T118, T125 |

## Review traceability (PR #2676)

| Item | Tasks |
| --- | --- |
| B1 — no hidden source in the public map | T009, T033, T037, T037a, T048a, T052a, T058a, T060 |
| B2 — limiter keyed on the visitor, not the storefront | T037a, T040a, T048a, T112 |
| B3 — durable automatic redirects | T084–T091a (T086a: dropped event) |
| B4 — trailing slash in one hop | T006, T048b, T049, T051a, T056, T112 |
| 1 — drop the map only on `MODULE_DISABLED` | T046 |
| 2 — one total order | T006, T007 |
| 3 — no signal from hidden changes | T033, T037 |
| 4 — 404 exclusions on the logical path, `@`, tokens | T006, T093, T094 |
| 5 — telemetry quotas | T094, T097 |
| 6 — hit counters do not bump `version` | T076, T095 |
| 7 — natural key by hash | T015, T022 |
| 8 — automatic rules: A→B→A, moved path targets, absent owners | T086, T033, T088, T087 |
| 9 — `/gone` behind an internal header; CMS slug `gone` | T048, T050, T053, T112 |
| 10 — CSV codec, `readCsvCell` round trip, `csvCell` in results | T077, T104 |
| 11 — administrator visibility in import and export | T035, T075, T077 |
| 12 — simulate is a read; cancel is a Command | T101, T104 |
| 13 — no map in the render runtime; `waitUntil` / `after()` | T048, T060, T093 |
| 14 — release gate | T000, T114 |
| 15 — `sales_channels.storefront_url` needs `settings:write` | T102 |
| 16 — channel A's rule never in channel B's map | T033, T037, T037a |
| 17 — pure helpers, import purity, the capped read | T011, T102, T102a, T105 |
| Nits — captures keep case; same-platform target channel; FR-004 tested | T006, T017, T018, T075 |
| S1 — limiter keyed on IP **and** session; proxy must set `X-Forwarded-For` | T037a, T040a, T109, T112 |
| S2 — trailing slash on a language address in one hop | T048b, T056 |
| S3 — closed-channel limits stated and tested | T056a, T109 |
| S4 — fast path drops no entity (Redis pending set drained by the job) | T086a, T089 |
| S5 — one Command per reconcile page; `automatic_overflow` at the cap | T086, T089 |
| S6 — sitemap parity, closed by R2 | T058, T059, T061 |
| Re-review nits — floor sized from the measured p99; bench citation T091a; dropped-out entity keeps its row; telemetry without `TRUSTED_PROXY_*` | T040b, T086, T109, T112 |

## Spec 214 hand-off (`ports-and-events.md` §7, at `1eb71b0101`)

| Item | Tasks |
| --- | --- |
| 1 — `category.url_keys.updated.v1` (and created/deleted) in `changeEvents` and the recompile | T036, T041 |
| 2 — every sales channel, no membership filter | T035, T084 |
| 3 — adopt `category-storefront-paths.ts` and its signatures; first PR to land creates it | T041 |
| 4 — always public; unreachable category absent | T035 |
| 5 — `classifyPaths` live for every current key; `formerAddresses` empty; `resolveKeys` by bare Global key | T035, T075, T077 |
| 6 — `tracksMoves: true` kept | T090 |
| 7 — CSV target accepts a bare category Global key | T075, T077 |
| 8 — two accepted two-hop cases documented | T109 |

## Review traceability (PR #2712, the OD-1 amendment)

| Item | Tasks |
| --- | --- |
| S1 — a retry never restores a rule restored and deleted again (`restored_rule_ids`) | T118, T125 |
| S2 — `undo_status` over the whole operation; `last_conflicts` from both sources | T118, T125 |
| S3 — advisory locks per folded natural key on the undo and every key-writing path; no `23505` | T118, T125 |
| S4 — natural key recomputed at restore; duplicate checks for both channel modes (OD-2) | T118, T125 |
| S5 — the limit admits candidates by `created_at`, `id` | T118, T125 |
| Nits — `created_at` kept and its precedence vector; no `revert_state` on the list; audit with ids and counts; batched purge | T115, T118, T119, T121, T125 |

## Review traceability (PR #2706, PR-1 re-review)

| Item | Tasks |
| --- | --- |
| N1 — a write that takes a match away walks the feeders of the changed rule's previous source; delete included (research R-12 amendment N1) | T130, T131, T075, T087 |
| N2 — a keep-the-rest prefix followed by a non-prefix rule is an unflattenable chain, refused (research R-12 amendment N2) | T132, T133 |
| N3 — `contracts/admin-api.md` §5 codes (`URL_REDIRECT_RULE_NOT_FOUND`, `URL_REDIRECT_SOURCE_CASE_VARIANT`, `URL_REDIRECT_CASE_VARIANTS_EXIST`); the undo's `url_redirects:rules` lock after the natural-key locks (data-model §5b, research R-22 §3 step 1) | fixed in the spec, no task |
| N4 — `?lang=` in the hop parse (follow-up) | T134 |
| N5 — a cap on language branching in `follow` (follow-up) | T135 |
| N6 — the `case_sensitive` validator under `url_redirects:rules` (follow-up) | T136 |
| N7 — `VALIDATION_FAILED` answers `400` (follow-up) | T137 |
| N8 — bulk-enable validation parity (follow-up) | T138 |
| Lint and fast unit suite on the integration branch before the merge request into `master` | T139 |

## Review traceability (PR #2726, PR-2a)

| Item | Tasks |
| --- | --- |
| Finding 1 — a removal's loop through a capture target or a keep-the-rest prefix: walk the address the previous state answered | T131 (amended), T130 |
| Finding 2 — settings validators inside the write transaction only on `transactional: true` | T136 |
| Finding 3 — `case_sensitive` read on the rule write's transaction, past the settings cache | T136 |
| Nit — a removal leaving a keep-the-rest chain (N2): a validate-time warning, not a refusal | T131 (amended), T140 |
| Nit — `details.sources` as written, with the language | T130 |
| Nit — the create-during-delete race and the lock timing driven through `url_redirects:rules`; each fix after its failing test | T130, T136 |

## Review traceability (PR #2726, delta check at `5d89666959`)

| Item | Tasks |
| --- | --- |
| D1 — a removal walks the addresses of narrower rules the removed rule was answering for | T141 |
| D2 — the lock-wait poll counts only the app's own backends | T142 |
| D3 — a loop already in force is still refused, and says so (`details.preexisting`) | T143 |
| D4 — `details.sources` is `{ source, languageCode }[]`; the form reads that shape | T065 |
