# Research: URL redirects (feature 213)

**Rulings**: OQ-1 – OQ-6 were ruled on 2026-12-17 (spec.md § *Rulings*). Where a decision below
cites an `OQ-n`, it now follows that ruling; R-20 is the redesign the OQ-6 ruling asked for.

**Measured against**: `origin/master` `d7693f88` (2026-12-17). Every file cited below was read at
that commit. Decisions are numbered R-n; R-1 to R-11 answer the eleven scoping questions of the
task in order, R-12 onwards the cross-cutting ones.

Each decision is written as **Decision → Rationale → Alternatives rejected**.

## What exists today (grounding)

| Fact | Where |
| --- | --- |
| Product former keys: `product_url_redirects (sales_channel_id, language_code, key) → product_id`, `@GlobalEntity`, max 50 per product × channel, oldest dropped, never chained (target is the product, not a key) | `packages/modules/catalog/src/backend/entities/product-url-redirect.entity.ts`, `services/url-key.service.ts` |
| Product former keys **reserve** their key: a key held by another product's redirect needs `confirmTakeover` (`409 URL_KEY_REDIRECT_TAKEOVER_REQUIRED`); integrations never take over | `url-key.service.ts:343-411`, `packages/modules/catalog/docs/catalog/url-keys-and-redirects.md` |
| Product redirects are served by the backend per request (`GET /api/v1/catalog/products/resolve/:key`) and **only while `seo` is present** (163 Q-C, FR-111); an unavailable target answers the absent key's 404 (FR-071) | `services/url-key-resolution.service.ts:136-151`, `storefront/app/(catalog)/p/[slug]/resolution.ts` |
| Blog former keys: `blog_url_redirects (entity_kind, entity_id, language_code, key)`, not channel-scoped, same `seo` gate | `packages/modules/blog/src/backend/entities/blog-url-redirect.entity.ts`, `services/blog-url-keys.ts:96-170`, `blog/src/backend/index.ts:200,216` |
| CMS page address change leaves **no** redirect ("the old address stops answering") | `packages/modules/cms/docs/cms/index.md` § *Nested page addresses* |
| Category: one `slug` (unique per parent), served at `/c/<slug>` | `packages/modules/catalog/src/backend/entities/category.entity.ts` |
| Storefront middleware: one seam in front of every request; reads per-channel facts (robots policy, channel identity, blog routing) through a per-process cache that never rejects (fresh 60 s, 150 ms stale-refresh budget, 2 s cold-start wait, 256 channels max) | `storefront/middleware.ts`, `storefront/lib/seo/crawler-policy.ts` (`createChannelCache`), `storefront/lib/blog/blog-routing.ts` |
| Locale prefixes (spec 167): middleware parses the language prefix, issues 307/308 language redirects, then rewrites to the logical path; closed-store sign-in redirect is computed on the redirect's target | `storefront/middleware.ts` (`parseLocalePath`, `targetOf`), `packages/modules/sales_channels/docs/sales_channels/admin-usage.md#prefix-default-language` |
| Reserved storefront segments: hand-written list in the storefront, mirrored by the deployment into the `cms.reserved_slug_segments` setting | `storefront/app/reserved-segments.ts`, `packages/modules/cms/src/manifest.ts:49,82` |
| Backend sitemap per channel in `seo`, cached in `sitemap_cache`, stale after 6 h, marked stale by `product.updated.v1` field set | `packages/modules/seo/src/backend/services/sitemap-generator.service.ts`, `sitemap-staleness.ts`, `seo/src/backend/index.ts:191-200` |
| Storefront sitemap (separate, 5 000-product cap, #2667) | `storefront/app/sitemap.ts` |
| Import/export: closed adapter table inside `import_export`, owners reached through ports with `degrades-without` edges, per-entity `exportPermission` / `importPermission`, dry run supported, synchronous request with a 10 MB body limit | `packages/modules/import_export/src/manifest.ts`, `src/backend/services/adapter.ts`, `src/backend/routes.ts:32,60-110` |
| Cross-process cache invalidation: Redis pub/sub channel + local generation counter + TTL fallback | `packages/modules/custom_fields/src/backend/services/custom-field-definitions-cache.ts` |
| Contribution registries a non-deactivatable owner pushes into (`contributes-to`) | `catalog/src/manifest.ts:405-430` (`adminSearchProviderRegistry`, `promptActionToolRegistry`) |

---

## R-1 — A new `url_redirects` module, not an extension of `seo`

**Decision**: create `packages/modules/url_redirects` (`@endora-commerce/mod-url-redirects`),
deactivatable, activation setting `url_redirects.enabled`, default **on** (OQ-3).

**Rationale**:
- *Domain ownership.* The module owns five aggregates nobody else owns today — rules, the
  compiled per-channel map, imports (for undo), the not-found log, tester runs — plus a storefront
  contract (the map) and a contribution registry (R-19). `seo` owns metadata, sitemaps and crawler
  files: things that **describe** pages. A redirect **answers** a request; it is routing.
- *Independent switch.* An operator may want `seo` (robots, sitemap) while handling redirects at a
  CDN, or the reverse during a migration. Principle XVII makes that a module-level choice.
- *Dependency shape.* `seo` binds `catalog` and `cms` (`seo/src/manifest.ts`, "a sitemap that
  silently drops every product URL … must not be produced"). Redirects must not inherit that: a
  rule pointing at a path or an external host needs neither, and entity targets reach their owners
  through a contribution registry that degrades per entity type (R-19).
- *Size of `seo` is not the argument* (agent rules: justify by ownership, not code size).

**Alternatives rejected**:
- *Extend `seo`*: one switch would withdraw robots policy and migration redirects together (the
  description sentence of `seo` would have to say so); the `catalog`/`cms` binding would make a
  pure path-to-path migration unusable with `cms` off; and the 404 log and tester have nothing to do
  with metadata.
- *Extend `catalog`*: `catalog` is non-deactivatable; redirects would become an un-switchable
  capability and `catalog` would own CMS and blog addresses it does not own.
- *A storefront-only feature (rules in a storefront config file)*: no audit, no admin, no import,
  and a headless deployment's other storefronts could not share it — the exact defect in the issue.

## R-2 — Matching in the storefront middleware from a compiled per-channel map

**Decision**: the backend **compiles** each channel's rules into a versioned map; the storefront
middleware holds that map in process memory and matches every request against it with a pure
function published by `@endora-commerce/contracts` (subpath `url-redirect-matcher`, no Zod import,
so the middleware bundle stays small — the same reason `crawler-policy.ts` restates its types).

- **Backend side**: a BullMQ worker (`url_redirects.compile`, job id per channel, de-duplicated,
  2 s delay to coalesce bursts) reads the channel's rules plus all-channels rules, resolves every
  entity target to its current address per language through the address-source registry (R-19),
  drops rules whose entity target does not exist on the channel or whose "only when not found"
  source is currently live (FR-008, R-8), publishes rules whose target anonymous visitors may not
  see as **source-only resolve entries** (R-20, FR-022), detects exact-target chains/loops left by races
  (R-12), and writes the result to Redis (`url_redirects:map:<channelId>` = `{ revision, json }`)
  and a summary row to `url_redirect_channel_states` (revision, counts, warnings, compiled_at). It
  then publishes `b2b:url_redirects:map-changed` (the `custom_fields` pattern) so every API process
  drops its in-process copy.
- **Triggers**: any rule Command (`url_redirects.rules.changed.v1`, after commit); the address-move
  event (R-8); entity change events the registry's sources name (each source lists the event names
  that change its addresses — e.g. `product.updated.v1` with `urlKeys`/availability fields,
  `category.updated.v1`, `cms_page.*`), so an entity target follows its entity; channel setting
  changes (prefix switch, languages); and module activation.
- **Endpoint**: `GET /api/v1/storefront/url-redirects/map` for the request's resolved channel,
  answered from the API process's in-process copy (Redis on miss), with
  `ETag: "<channelId>.<revision>"`; `If-None-Match` → `304`. `Cache-Control: no-cache`,
  `Vary: x-sales-channel`.
- **Storefront side**: `storefront/lib/redirects/redirect-map.ts` keeps one entry per channel on
  `createChannelCache`'s terms (never rejects, cold-start wait ≤ 2 s once, stale served while the
  backend is unreachable) but with a **15 s** freshness window and a conditional GET, so a
  no-change check costs one 304. The middleware adds the read to its existing `Promise.all`, so a
  document still costs one round of backend latency at most, and normally none.
- **Lookup cost**: exact rules are two `Map` lookups (raw key; `language + logical path` key);
  patterns are bucketed by their first literal segment and capped at 1 000 per channel together
  with prefixes; prefixes are a `Map` probed once per path-segment boundary (O(segments)). No
  regular expression runs per request (R-4).
- **Memory**: the map is columnar — a string table of distinct targets, arrays of source keys and
  small integers — budgeted at < 40 MB of process heap per channel at 50 000 exact + 1 000 pattern
  rules (SC-001), measured by a perf bench before the storefront change merges. Hard cap 100 000
  rules per channel (FR-013/limit).

**Rationale**: the issue's performance requirement (no database query per request, O(1) exact
match at 50 000+ rules) rules out per-request backend calls; and the middleware is already *the*
seam in front of every request, already reads per-channel facts through a never-rejecting cache,
and already issues one-hop redirects (locale, blog prefix). Compiling entity targets on the backend
keeps the storefront ignorant of catalogue data and keeps "never chain" true by construction.
Publishing the matcher as one pure function means the middleware, the backend sitemap filter
(R-11), the storefront sitemap filter, the import dry run and the simulated tester (R-9) all give
the same answer for the same URL.

**Alternatives rejected**:
- *Backend matching per request* (middleware asks `GET /resolve?path=`): adds a backend round trip
  to every document request, including every page that is not a redirect (≈ all of them); a slow
  backend would slow the whole shop. Caching per path in the storefront moves the problem to an
  unbounded cache keyed by attacker-chosen paths.
- *Matching only on the "not found" path* (in `not-found.tsx` or the CMS catch-all): cannot honour
  "always" rules (they must win over a live page), cannot answer 410, and Next's not-found boundary
  has already committed a 404 status — the redirect would be a client-side hop, which search
  engines do not treat as a 301.
- *Push invalidation to the storefront* (Redis subscription or webhook into the storefront): the
  storefront has no Redis and no inbound endpoint today; a 15 s conditional poll gives the 60 s
  bound with one 304 per channel per 15 s per process, and no new infrastructure.
- *Bloom filter + backend fallback*: halves memory, but a positive still costs a backend round
  trip and the prefix/pattern rules need the full table anyway; not justified at the measured scale.
- *Next.js `redirects()` in `next.config.js`*: build-time only; a rule change would need a rebuild.
- *Nginx/CDN maps generated by the platform*: deployment-specific; the issue's point is to bring the
  map inside the platform. A deployment may still export the CSV into its CDN.

**Runtime note**: the middleware keeps its default runtime. The map lives in the middleware
runtime's module scope as the crawler-policy cache does (per process, per runtime). The perf bench
(SC-001) runs under `next start` of the standalone build; if the default runtime cannot hold the
budget, the fallback is Next 15.5's `runtime: 'nodejs'` for the middleware — recorded here so the
implementer does not discover it, and to be decided only on a measurement.

## R-3 — Product and blog redirects stay where they are

**Decision**: `product_url_redirects` and `blog_url_redirects` are **not** migrated. They keep
their storage, their reservation of keys, their 50-per-product limit, their backend resolution and
their `seo` gate. `url_redirects` only **reads** them, through the address-source registry (R-19):
for the rule list's read-only filter "Kept by products and blog", for the export (rows marked
`origin=product|blog`, ignored on import), for save/import warnings ("overrides the product's own
redirect", FR-017) and for the tester's explanations.

Because the middleware matches before the page renders, a manual rule on `/p/<former-key>` wins
over the product's own redirect — the operator's explicit override, reported as such.

**Rationale**:
- Former product keys are not just redirects: they **reserve** their key against other products
  (`url-key.service.ts:464-509`), and taking one over is an operator-confirmed flow with audit rows
  listing the lost redirects. Moving them out would put `url_redirects` — a deactivatable module —
  in `catalog`'s key-write transaction, and make a non-deactivatable module's invariants depend on
  a switchable one.
- They are resolved with the request's audience (`assertReachable` — product visible to this
  customer?), which a public compiled map cannot do (R-2, FR-022). Moving them into the map would
  either disclose audience-restricted products' keys or lose redirects for signed-in B2B buyers.
- Their `seo` gate is an owner ruling (163 Q-C) this feature does not reopen (OQ-1).
- Both work today; migration would be a data move with nothing to gain for visitors.

**Alternatives rejected**:
- *Migrate both into `url_redirect_rules`* (with `origin=product`): breaks the reservation and
  takeover flow, the per-request audience check, and the `seo` gate in one go; three owners' docs
  and tests would change for no visitor-visible gain.
- *Migrate only blog* (no reservation flow there): two answers to "where do automatic redirects
  live" instead of one clear line ("entities with keys keep their former keys; everything else is
  rules"), and blog redirects are not channel-scoped, so each would fan out into one rule per
  channel.
- *Export-only join without listing*: the operator could not see in the admin why `/p/x` redirects.

**Consequence for categories and CMS pages** (R-8): they get no former-address table of their own;
their moves become automatic rules in the shared table. The line is: *an entity whose key is
reserved against its siblings keeps its own former keys; an entity without reservation uses rules.*

## R-4 — Pattern language: prefix and segment wildcards, no regular expressions

**Decision**: three match types.

| Type | Source syntax | Matches | Target substitution |
| --- | --- | --- | --- |
| `exact` | a normalised path, optionally with a query (R-5) | that path | none |
| `prefix` | a path ending at a segment boundary (`/old-blog/`) | that path and everything below it | optional "keep the rest": the remainder after the prefix is appended to the target path |
| `pattern` | literal segments, `*` (exactly one segment), a trailing `**` (one or more segments), and literal segment parts around `*` within a segment (`*.html`, `p-*`) | segment by segment, left to right | `$1`…`$9` in capture order |

Limits: ≤ 8 wildcards per pattern; ≤ 1 000 `prefix` + `pattern` rules per channel (all-channels
rules count against every channel); source ≤ 2 048 characters; at least one literal segment before
the first wildcard (so `/*` and `/**` are refused — they would swallow the shop); a target must
start with a literal `/` + literal character or an allowed `https://host/` before any capture
(FR-019).

**Matching cost**: segment-wise with a single wildcard kind per segment part and `**` only at the
end, matching is linear in the number of segments with **no backtracking** (a `*` inside a segment
with literal parts is matched by prefix/suffix test, one `*` per segment). Pattern rules are
bucketed by their first literal segment; a request probes one bucket. There is no regular
expression anywhere in the per-request path, so there is nothing to ReDoS.

**Precedence** (FR-007), evaluated in this order, first hit wins:
1. scope: rules of the request's channel, then all-channels rules;
2. within a scope: `exact` with a query condition → `exact` → `pattern` (more literal segments
   first, then longer source, then older `created_at`) → `prefix` (longest first);
3. within each of those: raw-path rules (no language) before language rules (the operator typed
   that exact browser address), then language rules for the request's language.

**Rationale**: every family in the issue and in typical Magento/PrestaShop/WooCommerce maps
(`/catalog/product/view/id/*`, `/index.php/**`, `/*.html`, `/category/**`) is a segment pattern;
id-based families need a per-id map anyway (export from the old platform → CSV of exact rules).
Determinism and linear cost matter more than expressiveness at the edge.

**Alternatives rejected**:
- *Full JavaScript regex with a timeout*: a timeout cannot interrupt a synchronous regex in JS;
  catastrophic backtracking would stall the middleware for every visitor.
- *Regex through RE2 (`re2` native binding or `re2-wasm`)*: a new runtime dependency (Principle IV),
  a native/wasm module in the middleware runtime, for expressiveness nobody has asked for with an
  example. **Ruled (OQ-2)**: no regex, no RE2.
- *A "safe regex" validator (star-height check)*: heuristics miss super-linear cases; the risk is
  per request at the edge, so "probably safe" is not enough.
- *Unlimited pattern count*: a channel with 50 000 patterns would make every request a linear scan.

**Regex-looking sources are refused, not guessed at** (Ruling OQ-2). A migration file exported from
an nginx or `.htaccess` map often carries regular expressions. Silently treating `^/shop/(.*)\.html$`
as a literal path would create a rule that never matches. So the validator (form and import alike)
refuses a source containing any of: a leading `^`, a trailing unescaped `$`, `.*`, `.+`, `\d`, `\w`,
`\s`, `\.`, `(?`, a group with `|`, a bracket class `[…]`, or a quantifier `{n}` / `{n,m}`, with
`URL_REDIRECT_SOURCE_REGEX_NOT_SUPPORTED`. The message, per import row too, says regular expressions
are not supported and names `*` and `**`. A literal character from that set in a real address is
entered percent-encoded (`%28`, `%5B`, …), which normalisation then matches as the same address.

## R-5 — Normalisation: case, slashes, encoding, query string

**Decision**: one normalisation function in the published matcher, applied identically to sources
on save and to requests at match time:

1. Path only (fragment never reaches a server). Split off the query.
2. Percent-decode, reject invalid UTF-8 (no match), re-encode with one canonical encoding (RFC 3986
   unreserved characters plain, everything else upper-case `%XX`), so `/żółw` ≡ `/%C5%BC%C3%B3%C5%82w`.
3. Collapse repeated `/`; resolve no `.`/`..` segments — a source containing them is refused, a
   request containing them does not match (Next normalises them before middleware anyway).
4. Drop one trailing `/` except for `/` itself.
5. Lower-case (Unicode `toLowerCase`, locale-independent) unless the channel's
   `url_redirects.case_sensitive` setting is on (default off — old platforms and crawlers mix case).
6. Query, per rule (FR-011): **ignore** (default) drops the query but carries the tracking
   parameters `utm_*`, `gclid`, `fbclid`, `msclkid` over; **pass** carries all parameters over
   (the target's own win on a clash); **match** requires each `key=value` of the source's query
   (keys and values normalised as in step 2, keys case-sensitive) to be present in the request,
   others ignored for matching and then treated as under *ignore*.

The rule keeps `source_display` (as typed/imported) beside `source_path` (normalised); uniqueness is
on the normalised form.

**Rationale**: the issue's "every variant of an old address reaches its target in one hop".
Redirecting `/Old-Page/` → `/old-page` → target would be two hops; matching normalised forms gives
one. Tracking parameters are kept by default because a campaign link to a migrated address must not
lose its attribution, while session/legacy parameters (`SID`, `id_lang`) are exactly what should be
dropped.

**Alternatives rejected**:
- *Redirect to the canonical spelling first, then apply the rule*: two hops.
- *Case-sensitive by default*: most legacy platforms served case-insensitively and crawlers have both
  spellings indexed; a sensitive default would need every variant in the map.
- *Exact query-string equality for "match"*: any appended tracking parameter would defeat the rule.
- *Normalising in the storefront and the backend with separate code*: they would drift; the import
  dry run would then promise what the middleware does not do.

## R-6 — Open-redirect guard

**Decision**:
- A **path target** must start with `/` followed by a character that is neither `/` nor `\`, contain
  no control character, no `\`, and no scheme. After `$n` substitution the same test is repeated at
  match time; captures are percent-encoded as path segments (a `*` capture cannot contain `/`; a
  `**` capture can, but never in first position because the target's first segment must be
  literal — R-4).
- An **absolute target** must be `https://` and its host must be (a) one of the hosts of the
  channels' `sales_channels.storefront_url` settings (moving traffic between the platform's own
  channels), or (b) on `url_redirects.allowed_external_hosts` (exact host names, no wildcards,
  edited by `settings:write`). `http://`, user-info (`user@host`), ports other than 443, IP literals
  and IDN homograph spellings are refused (host compared after IDNA `toASCII`).
- The compiled map carries the allowed host set (empty on a closed channel, R-20, where a resolve
  answer carries the hosts its one target needs); the **storefront re-validates** every target it is
  about to send in `Location` (FR-021) — the same defence-in-depth the product page applies
  (`isProductPagePath`, `resolution.ts:79`). A failing target is not redirected and the rule is
  flagged in the next compile's warnings.

**Rationale**: an operator account or an imported file is the attack surface (a malicious CSV can
turn a trusted domain into a phishing redirector); refusing at save and re-checking at the edge
means neither a bypassed validator nor a corrupted Redis entry produces an open redirect.

**Alternatives rejected**:
- *Relative paths only*: blocks legitimate cross-channel moves (`old.example` channel → `new.example`
  channel) and moves to a partner site the merchant controls.
- *Wildcard allowed hosts (`*.example.com`)*: one forgotten subdomain takeover becomes an open
  redirect; exact hosts cost the operator one line per host.
- *Warn only*: an open redirect is a security finding, not a style issue.

## R-7 — Off-state (Principle XVII)

**Decision**: when `url_redirects` is not effectively present:
- the map endpoint answers `503 MODULE_DISABLED` through `ctx.routes`; the storefront's reader
  treats any non-200/304 as "no map" and **drops** its cached map for that channel (it does not keep
  serving the last known one — off means absent, within the 15 s freshness window);
- no telemetry is accepted (route gated), so no 404 is logged and no hit counted; the storefront's
  not-found reporter skips while the map read says "no map";
- the compile worker and the address-move subscriber are gated (`ctx.worker`, `ctx.subscribe`):
  slug changes while off create **no** automatic rules (Story 4 scenario 6, documented);
- `seo`'s sitemap filter resolves `urlRedirectMapPort` through a `degrades-without` edge; with the
  module absent it filters nothing — which is exactly right, because nothing redirects;
- `import_export` withdraws the "URL redirects" entity (its adapter lists `owners: ['url_redirects']`);
- admin: no nav entry, palette actions, settings group (enabled-set filtering, as for every module);
- nothing is deleted (rules, log, runs, settings, Redis map stays until the next compile).

**Existing product and blog redirects keep working unchanged** whatever this module's state: they
are owned by `catalog`/`blog` and gated on `seo` (R-3, OQ-1). That is consistent with "as if never
installed": before this module existed, they worked.

**Storefront byte-identity** (SC-007): the middleware's added branch is reached only when a map is
present for the channel; with none, the code path is the one that exists today.

**Rationale**: XVII rule 5 and the activation convention (`specs/conventions/module-activation.md`).
Dropping the cached map (rather than serving the stale one until restart) is what makes "off"
observable within a bounded time, the same bound as a rule change.

**Alternatives rejected**:
- *Keep serving the last map while off*: an operator switching the module off to stop a bad import
  would see no effect.
- *Make `url_redirects` depend on `seo`* (one gate for all redirects): rejected by Ruling OQ-1; both modules' pages state that the switches are independent. Originally recorded for the
  owner, not adopted.
- *Back-fill automatic rules for moves made while off* (replay): would need `catalog`/`cms` to keep
  address history for a module that might never be on — the "as if never installed" rule says no.

## R-8 — Automatic redirects on category and CMS page moves; open to landing pages

**Decision**:
- A **generic event** `storefront_address.moved.v1` in `@endora-commerce/contracts`
  (`packages/contracts/src/storefront-address.ts`):
  `{ entityType, entityId, moves: [{ salesChannelId, languageCode, formerPath, currentPath }] }`,
  paths **logical** (without language prefix), at most 500 moves per event (the emitter chunks).
- **Emitters**, each from inside its own Command so the event is co-transactional (outbox):
  `catalog` — the category update Command when `slug` changes (and the category Command port's
  update; same factory); `cms` — the `cms_page.update` Command (`cms-page-service.ts:829`) and the
  move/parent-change paths, for the page **and every descendant** whose public path changed, per
  channel and language (cms already computes public paths per channel: `cmsPagePublicPaths`, `packages/modules/cms/src/backend/services/page-paths.ts`).
  Neither emitter knows `url_redirects` exists; with no subscriber the event costs one outbox row.
- **Subscriber** (`ctx.subscribe`, gated): one Command `url_redirect.automatic.record` under the
  system scope, `source = 'storefront_address.moved'`, creating per move an **exact, language-scoped,
  "only when not found", 308, entity-target** rule, unless (a) the automatic setting is off,
  (b) a manual rule with the same source and scope exists (FR-024), or (c) an automatic rule exists
  for it already (then it is re-pointed to the entity — idempotent under at-least-once delivery).
  A later move of the same entity needs no rewrite: targets are entities, so `a → b → c` leaves
  `a → entity` and `b → entity`, both landing on `/c` (Story 4 scenario 3).
- **Live-page precedence**: automatic rules are "only when not found" (R-2 compile drops a rule
  whose source is a live address), so a slug re-used by another page is served (Story 4 scenario 4)
  without any reservation logic in `catalog` or `cms`.
- **Deletion**: a daily maintenance job (`url_redirects.maintenance`) asks the registry which entity
  targets no longer exist and removes automatic rules pointing at them (one Command per batch,
  `url_redirect.automatic.purge`); manual rules are kept and flagged "target missing".
- **Landing pages (#2668)**: their module registers an address source for `landing_page` (R-19) and
  emits `storefront_address.moved.v1` — no change to `url_redirects`.

**Rationale**: an event keeps the owners decoupled (Principle I) and lets future entity types join
without a port per type; the event-from-inside-the-Command placement means a rolled-back slug change
emits nothing. "Only when not found" + entity target removes the two hard problems products solve
with reservation (key re-use) and pointer-to-entity (chains).

**Alternatives rejected**:
- *Port call from `catalog`/`cms` into `url_redirects` inside their Command* (`beforeCommit` hook):
  makes the owners' saves fail when `url_redirects` is off or broken unless guarded, and gives each
  owner a new edge to a deactivatable module; an event achieves the same with at-least-once delivery.
- *Each owner keeps its own former-address table* (the product/blog shape): two more tables, two more
  admin lists, two more resolution paths — and CMS has no reservation flow that would justify it.
- *Subscribe to `category.updated.v1` and diff slugs in `url_redirects`*: the event carries only the
  id (`packages/contracts/src/catalog.ts:3705-3730`); `url_redirects` would have to keep a shadow copy
  of every category's and page's address to know the former one.
- *Automatic rules as "always"*: would hide a page that legitimately takes over the address.

## R-9 — Map tester: simulated and live

**Decision**:
- **Simulate** (synchronous, ≤ 10 000 rows): evaluates each URL with the published matcher against
  the channel's current compiled map (or, from an import dry run, against the draft map), following
  rule-to-rule hops up to 10 — no network. Also reports product/blog former keys the registry knows.
- **Live** (BullMQ worker `url_redirects.test_run`, ≤ 10 000 rows): `GET` each URL with
  `redirect: 'manual'`, follow `Location` up to 10 hops, record first status, each hop, final URL and
  status, loop detection (repeated URL), timing; compare with the optional expected target
  (normalised). Limits (Ruling OQ-5): per run ≤ 10 000 addresses and ≤ 50 000 requests in total,
  concurrency 4; one live run at a time per administrator and two per instance; per second ≤ 5
  requests per host across all runs (a Redis token bucket keyed by host); 10 s timeout per
  request, `User-Agent: EndoraRedirectTester/1`, optional HTTP basic credentials from the secret
  setting `url_redirects.tester_basic_auth`.
- **Where a live run may go** (Ruling OQ-5 as amended on 2026-12-17). It follows the precedent of
  `seo`'s crawler-file preview (`GET /api/v1/admin/seo/crawler-files/preview`,
  `packages/modules/seo/src/backend/services/crawler-file-preview.service.ts`), which already calls
  the configured storefront origin from the backend. Two kinds of destination:
  1. **The channel's own origin — allowed automatically.**
     - It is the origin (scheme, host, port) of the address `StorefrontAddressService` resolves for
       the run's channel, from the `setting` or `env` rung only — never `fallback`, "an address
       nobody configured", which the preview refuses for the same reason.
     - An address carrying `user:password@` is not an origin.
     - Like the preview, private, loopback and link-local addresses are **not** refused here. A
       storefront is routinely reached at one (localhost, a container service name, a cluster
       address), the platform already posts to it there (`StorefrontRevalidator`), and the address
       is the operator's own configured storefront, set by a `settings:write` holder.
     - A staging instance, whose own storefront address is the staging host, therefore tests itself
       with zero setup.
  2. **Hosts on `url_redirects.tester_allowed_hosts`** (exact host names, writable only with
     `settings:write`) — for anything else, such as the old shop or a CDN.
     - Each request goes through the platform's `outboundFetch` guard
       (`packages/platform/src/http/outbound-destination.ts`, published on
       `@endora-commerce/platform/http`).
     - It refuses loopback, private, link-local, CGNAT and the rest **inside the connection's own
       lookup**, so a DNS answer cannot change between check and connect.
     - It does that unless the **deployment** lists the network in `OUTBOUND_ALLOWED_CIDRS`. That is
       the platform's one explicit, operator-of-the-deployment override, and it is how "unless the
       operator lists them explicitly" is read here — not a shop setting.
- **Every hop is re-checked.** The tester never lets a client follow redirects: each request is made
  with `redirect: 'manual'`, and each `Location` is a new request. Before it is made, the hop's
  origin must be the own origin, or its host must be on the allow-list. Otherwise the row ends with
  `left_allowed_hosts` and nothing is fetched, and the hop goes through the matching guard above.
- **What a request carries.** `GET` with `User-Agent: EndoraRedirectTester/1` and nothing else: no
  cookies, no caller headers, no `Authorization`. The one exception is the tester's own basic
  credentials (`url_redirects.tester_basic_auth`, a `secret` setting), when configured, sent only to
  the run's **starting** origin and never to a hop on another origin.
- **Bounds.** Each request has a 10 s timeout (connect, headers and body) and reads at most 64 KiB
  of body, counted while reading and never taken from `Content-Length`; the read is cancelled at
  the cap. The tester needs status and headers, not pages.
- **One helper, not two.** The preview's origin rule (`crawlerFileTarget` minus its fixed path) and
  `StorefrontAddressService`'s rung selection are extracted as pure functions,
  `storefrontOriginOf(address)` and `pickStorefrontAddress({ setting, env })`, in
  `packages/contracts/src/storefront-address.ts`. `seo` keeps its behaviour by calling them, and its
  existing tests are the proof. The tester calls the same two functions, reading the same setting
  through `settingsReadPort` and the same `STOREFRONT_BASE_URL` environment variable. `outboundFetch`
  is reused as it is.
- Results in `url_redirect_test_results`, downloadable as CSV; runs expire after 14 days (maintenance
  job).

**Rationale**: the simulate mode answers "are my rules right?" without a staging deploy; the live mode
answers "does the deployed storefront actually do it?" (proxy, CDN, middleware runtime) — both are in
the issue. Running live tests from the backend avoids browser CORS and keeps credentials server-side.

**Alternatives rejected**:
- *Browser-side tester in the admin*: blocked by CORS on a foreign storefront; would leak basic-auth
  credentials to the browser.
- *Arbitrary hosts*: the backend would become an SSRF proxy into the operator's network.
- *Synchronous live run*: 10 000 requests at 100 ms spacing is minutes; Principle X.

## R-10 — The not-found log

**Decision**:
- **Reporting**: the storefront records a not-found in its render runtime — a small server helper
  called by `app/not-found.tsx` with the `x-pathname`/channel headers the middleware already stamps —
  into an in-process aggregator (path → count, last seen; ≤ 1 000 distinct paths per window, excess
  dropped and counted). Rule hits are aggregated the same way by the middleware (rule id → count,
  last hit). Each runtime flushes at most once per 60 s, piggy-backed on a request (fire-and-forget
  `POST /api/v1/storefront/url-redirects/telemetry`, body ≤ 64 KB), as the crawler-policy cache relies
  on the standalone process outliving the response.
- **Exclusions at source and at ingest**: query string never sent; technical addresses and every
  path whose first segment is in the deployment's reserved list except the entity-addressed areas
  (`p`, `c`, the blog prefixes) — so `/returns/track/<token>`, `/account/…`, `/password-reset/…` are
  never logged; paths > 512 characters truncated and marked; only document requests (no images).
- **Ingest**: public storefront route, rate-limited per client IP like other public writes, channel
  from the request scope (never from the body). Counts go to Redis (`ZINCRBY` per channel key, plus a
  hash for first/last seen) — O(1) per path, no Postgres write per report.
- **Persistence**: the maintenance worker every 5 minutes moves Redis aggregates into
  `url_redirect_not_found_paths` (upsert: hits += n, last_seen = max) and rule hits into
  `url_redirect_rules.hit_count / last_hit_at` (a plain counter update, R-15); then deletes rows
  unseen for the retention period (`url_redirects.not_found_retention_days`, default 90) and trims
  to 20 000 rows per channel.
- **Eviction at the bound** (Ruling OQ-4; the two-tier order and the 2 000-new-paths cap below were
  accepted by the follow-up ruling of 2026-12-17), a pure function `selectEvictions(rows, cap)` so it is
  unit-tested without a database: evict **least recently hit first**, and among them entries hit
  only once go before entries hit more than once. A flood of one-off junk paths therefore evicts
  older junk, then itself, but never a path that keeps being requested. Two more guards bound
  churn: at most 2 000 **new** paths per channel are accepted per five-minute persistence window
  (the rest are counted as dropped and shown as a number on the log screen), and the storefront
  aggregator holds at most 1 000 distinct paths per flush. Each row keeps only path, hits,
  first seen and last seen (and dismiss/resolve markers).
- **Aggregation key**: normalised path (R-5) per channel; no language split (the prefix is part of
  the path).
- **Privacy**: no IP, user agent, cookie, referrer or customer id is stored anywhere (the IP is used
  only by the rate limiter, in memory). Documented on the module page.
- **Promotion**: there is no separate promote write — the admin opens the rule form prefilled; the rule Command takes an optional `notFoundEntryId` and
  marks the entry resolved in the same transaction (origin `not_found_log`). Dismiss is its own
  Command (`url_redirect.not_found.dismiss`); a dismissed path that keeps getting hits is not shown
  again unless the operator filters for dismissed entries.
- A path that matches a rule in force is not logged (it never reaches not-found).

**Rationale**: logging in the backend's own 404 answers would miss CMS catch-all and route-level
not-founds the storefront decides itself; logging in the render runtime sees exactly what the visitor
got. Aggregating before persistence bounds the write rate under a crawler flood or an attacker; the
row cap bounds storage. Since any visitor can produce a 404 by requesting a URL, an unauthenticated
ingest endpoint grants nothing more than browsing does (counts are advisory, documented).

**Alternatives rejected**:
- *Per-request insert*: a crawler scanning `/wp-admin/*` would write thousands of rows a minute.
- *Sampling as the primary bound*: loses rare-but-important broken links; aggregation keeps all
  distinct paths up to the cap. (A sampling setting is not added — YAGNI; the cap and the window
  bound do the job.)
- *Store referrer hosts to show "where the broken link comes from"*: useful, but personal-data
  adjacent and not asked for; left as a follow-up.
- *Use the `analytics` module*: it records commerce events for reporting, not path aggregates with
  a promotion workflow; coupling would make the log disappear with analytics.

## R-11 — Redirected addresses never appear in a sitemap

**Decision**:
- `url_redirects` publishes `urlRedirectMapPort.compiledFor(channelId)` (capability read port). The
  backend `seo` sitemap generator, for each URL it is about to emit, runs the published matcher on
  `(rawPath = the localized path, languageCode, logicalPath)` and **omits** URLs that match a rule in
  force. `seo` declares a `degrades-without` edge (`whenAbsent`: "the sitemap lists every address, as
  before; nothing redirects while URL redirects is off"). `seo` subscribes to
  `url_redirects.rules.changed.v1` and `url_redirects.map.compiled.v1` → `markAllStale()` (FR-039) —
  the map changes when an entity target or a live-address check changes the outcome too.
- `storefront/app/sitemap.ts` reads the same map through the storefront reader (route-handler
  runtime's own copy) and filters every product, category, CMS page and blog URL it emits with the
  same matcher before returning entries; with no map it filters nothing.
- Because "only when not found" rules whose source is live are dropped at compile (R-2), the only
  rules that can hit a sitemap URL are "always" rules (and rules whose target is a live page are by
  definition not sitemap URLs). The filter does not need to know which kind matched — and a
  **resolve entry** (R-20) counts as a match: its source is a redirect source for somebody, so it
  is excluded from both sitemaps too (the matcher answers `{ kind: 'resolve' }`, which the filter
  treats like any other decision).
- Test fixture (SC-005): an "always" rule over a live address of each entity type, a pattern and a
  prefix rule covering live addresses, asserted absent from both sitemaps; deleting the rules
  restores them.
- `llms.txt` page lists (`storefront/lib/seo/llms-txt-pages.ts`) are not sitemaps; the same filter
  is a one-line follow-up there and is listed in the plan's follow-ups, not in scope.

**Rationale**: one matcher means the sitemap cannot disagree with what the middleware does. The port
is a read with a natural degrade (absent ⇒ no rules ⇒ nothing to omit), which is the textbook
`degrades-without` case.

**Alternatives rejected**:
- *`url_redirects` refuses "always" rules over live addresses*: the operator legitimately overrides
  live pages (e.g. merging two categories by redirecting one while it still exists).
- *Sitemap asks the backend per URL*: 50 000 round trips per generation.
- *Storefront sitemap left alone (it is #2667's to rewrite)*: the guarantee would hold for one
  sitemap and not the other; the filter is small and survives #2667's rewrite as a step of it.

---

## R-12 — Chains and loops

**Decision**: one graph check, used on single save, on import (whole file + existing rules), and at
compile:
1. Build the draft rule set (existing ∪ changed).
2. For each rule with a **path or same-platform absolute** target, run the matcher on the target as
   if it were a request on the rule's channel (and language). A hit on another rule is an edge.
   Entity targets have no edge (they land on a live entity by construction); 410 has no target.
3. A cycle is a **loop** → refused (save/import) or the involved rules dropped from the map with a
   warning (compile; reachable only through a race between two saves).
4. An edge without a cycle is a **chain** → refused unless `flatten` is chosen; flatten rewrites the
   upstream rule's target to the chain's final target (and, if every hop is permanent, keeps the
   upstream status; else uses 302), in the same Command, recorded in its audit state.
5. Edges also include product/blog former keys (through the registry's `classifyPaths`): a target
   that is a product's former key is a chain through `catalog` → refused with the hint to target the
   product instead.

Pattern targets with captures are checked by substituting each capture with a sentinel segment;
a substituted target that matches a rule is a chain warning (not a refusal — the concrete values
are unknown); the tester finds the real ones.

## R-13 — Statuses

**Decision**: 301 (default manual/import), 302, 307, 308 (automatic), 410. Permanent answers carry
`Cache-Control: public, max-age=3600` (the bound the locale and blog redirects already use, because
an operator can change them); temporary answers `Cache-Control: private, no-store`. 410 is a
middleware `rewrite` to a new storefront route `/gone` with `status: 410` (the 503 outage precedent,
`middleware.ts` `unavailable()`), which renders a translated page with `noindex`; `gone` joins
`RESERVED_TOP_LEVEL_SEGMENTS` and the language-neutral handling. 404-as-a-rule is not offered (no
rule needed for "not found").

## R-14 — Tenancy (XI) and channel scoping (XII)

**Decision**: every table is `@GlobalEntity()` (platform-global), classified in the entity ledger.
Rules are **channel-scoped configuration**, not organisation data: a storefront address belongs to a
sales channel, and the middleware matches before any session or organisation is known. Channel
scoping (XII): each rule carries `sales_channel_id` (or null = all channels), the map endpoint
resolves the request channel through the kernel's resolver and fails closed (unresolved ⇒ empty map,
never all channels' rules); entity-target availability is decided by each owner's source using the
sanctioned membership accessor (`SalesChannelMembershipPort`), never by `url_redirects` reading a
bridge table. Workers run under `enterSystemScope(reason)`. The one request-scoped read is R-20's
resolve endpoint: it runs in the visitor's ordinary storefront context (customer session,
organisation, channel), and the owner's `visibleAddress` applies the owner's own audience rules there.
So a buyer is redirected only to what their organisation may open. Audit state may carry full values (the
records are platform-global, `specs/conventions/audit-state.md`).

**Alternatives rejected**: *organisation-scoped rules* (a B2B customer's private catalogue
redirects) — not asked for, impossible at the edge without a session, and would put per-org data in
a public map. *Channel binding through a `sales_channel_url_redirects` membership bridge* — a rule
belongs to exactly one channel or all; a bridge models many-to-many membership of catalogue content
and would add a join to every compile for nothing. `product_url_redirects.sales_channel_id` is the
precedent.

## R-15 — Command Bus (XIII)

Commands (actions are audit strings): `url_redirect.create`, `url_redirect.update`,
`url_redirect.delete`, `url_redirect.bulk_update` (enable/disable/delete by ids, ≤ 1 000),
`url_redirect.import` (reversible as a whole, R-16), `url_redirect.import.revert`,
`url_redirect.automatic.record`, `url_redirect.automatic.purge`, `url_redirect.not_found.dismiss`,
`url_redirect.test_run.create`. Create/update/delete are reversible (per-record pre-state). Each
committed rule Command emits `url_redirects.rules.changed.v1 { salesChannelIds: string[] | null }`.

**Not Commands** (stated so the coverage check's ledger entry has its reason): the hit counters on
rules and the not-found aggregates written by the maintenance worker. They are telemetry (like a
"last seen" stamp), not domain mutations; auditing each flush would write an audit row every five
minutes per channel recording nothing an operator decided. The compiled map in Redis and
`url_redirect_channel_states` are derived artefacts, rebuilt from the rules.

## R-16 — CSV import and export through `import_export`

**Decision**: a `url-redirects` adapter in `import_export`
(`packages/modules/import_export/src/backend/services/adapters/url-redirects.adapter.ts`),
`owners: ['url_redirects']`, `exportPermission: 'url_redirects:read'`,
`importPermission: 'url_redirects:write'`, reaching the module through two ports declared
`degrades-without` in `import_export`'s manifest: `urlRedirectRuleReadPort.exportRows(filter, cursor)`
and `urlRedirectRuleCommandPort.importRules(rows, { dryRun, flattenChains, fileName })`. The
column grammar is in `contracts/csv-format.md`. The adapter parses with the existing
`packages/contracts/src/csv-codec.ts`; validation, graph checks and the write are the owner's. Apply
runs one `url_redirect.import` Command: bulk insert/update/delete in one transaction, an
`url_redirect_imports` row holding counts and the pre-state of updated/deleted rules (for undo), each
created/updated rule stamped with `import_id`; audit state carries the import id and counts, not
100 000 rows (the import row holds the detail). Undo (`url_redirect.import.revert`) deletes the
import's created rules and restores its pre-states where the rule's `version` is unchanged; others
are returned as conflicts.

**Size**: ≤ 100 000 rows per file fits the existing 10 MB body limit at typical row sizes (≈ 100
bytes); the plan's perf task measures dry run and apply at 50 000 rows (SC-003). If apply exceeds the
request budget, the fallback is a BullMQ job behind the same port (Principle X) — decided on the
measurement.

**Alternatives rejected**: *a separate upload screen in `url_redirects`* (the issue asks for the
centre; two import UIs would diverge); *one Command per row* (100 000 audit rows, no whole-import
undo); *a port per request shape* (composition item 2a: the aggregate's command port carries it).

## R-17 — Admin surfaces, palette, i18n, settings

- Permissions (`manifest.ts`): `url_redirects:read`, `url_redirects:write`.
- Palette actions (XVI): `open-url-redirects` → `/url-redirects` (`url_redirects:read`),
  `new-url-redirect` → `/url-redirects/new` (`url_redirects:write`), `open-not-found-log` →
  `/url-redirects/not-found` (`url_redirects:read`), `open-redirect-tester` →
  `/url-redirects/tester` (`url_redirects:read`). Icon: a new `Signpost` entry in
  `KnownIconNameSchema` (`packages/contracts/src/admin-actions.ts`).
- Settings (Settings module, group `url_redirects`): `url_redirects.enabled` (activation),
  `url_redirects.case_sensitive` (boolean, channel-scopable), `url_redirects.automatic_enabled`
  (boolean, default true), `url_redirects.allowed_external_hosts` (multiline string),
  `url_redirects.not_found_log_enabled` (boolean, channel-scopable, default true),
  `url_redirects.not_found_retention_days` (integer 7–365, default 90),
  `url_redirects.tester_allowed_hosts` (multiline string), `url_redirects.tester_basic_auth`
  (`secret`, `user:password`). Host lists are validated by a write validator the module contributes
  to `settingWriteValidatorRegistry` (the `seo` crawler-text precedent).
- i18n: module bundles `i18n/{en,pl}.json` (screens, labels, error sentences for every error code);
  storefront `/gone` page strings in the storefront's own messages (en, pl).
- Documentation: `packages/modules/url_redirects/docs/url-redirects.md` (+ Polish under
  `docs/i18n/pl/…/modules/url-redirects.md`), and updates to `catalog/docs/catalog.md` (category
  moves), `cms/docs/cms/index.md` (replace "there is no automatic redirect"), `seo/docs/seo.md`
  (sitemap omission), `import_export` docs (new entity).

## R-18 — Where the matcher and the map format live

**Decision**: `packages/contracts/src/url-redirect-matcher.ts` — pure TypeScript, no dependencies,
exporting `normalizeRequestPath`, `normalizeSource`, `matchRedirect(map, request)`,
`validateTarget(target, allowedHosts)`, and the map's TypeScript types; `packages/contracts/src/url-redirects.ts`
holds the Zod schemas of the admin API, the CSV row, the events and the ports. The storefront
imports the matcher by subpath (`@endora-commerce/contracts/url-redirect-matcher`), the precedent
being `@endora-commerce/contracts/accept-language` and `@endora-commerce/contracts/seo` in the
storefront. A shape test in the storefront holds its hand-written map guard to the Zod schema
(`crawler-policy.ts`' pattern). A change to the map format bumps `formatVersion`; the storefront
ignores a map with an unknown major version (serves no redirects, logs once).

## R-19 — Entity targets: the address-source registry

**Decision**: `url_redirects` owns `urlAddressSourceRegistry` (container name), a contribution
registry like `adminSearchProviderRegistry`. A source registers per entity type:

```ts
interface UrlAddressSource {
  readonly entityType: string;            // 'product' | 'category' | 'cms_page' | 'blog_post' | 'blog_category' | …
  readonly changeEvents: readonly string[]; // events after which the map of a channel must recompile
  /**
   * For compiling: per id, its addresses (logical path per language) when anonymous visitors may see
   * it on the channel, `restricted` when it exists there but only some buyers may see it; an id that
   * does not exist on the channel is absent.
   */
  compileAddresses(channelId: string, ids: readonly string[]): Promise<Map<string, { kind: 'public'; paths: Map<string, string> } | { kind: 'restricted' }>>;
  /** For R-20's resolve: the entity's address in `languageCode` if **this request's visitor** may see it, else null. Runs in the storefront request scope. */
  visibleAddress(request: StorefrontVisitorContext, id: string, languageCode: string): Promise<string | null>;
  /** Which of these (language, logical path) pairs are a live address on the channel, or a former key kept by the owner. */
  classifyPaths(channelId: string, items: readonly { languageCode: string; logicalPath: string }[]): Promise<Map<string, AddressClass>>;
  /** Entity ids from business keys (SKU, slug path, slug) for the CSV. */
  resolveKeys(keys: readonly string[]): Promise<Map<string, string>>;
  /** Which of these ids no longer exist (deleted). */
  missing(ids: readonly string[]): Promise<Set<string>>;
  /** Former keys the owner keeps (products, blog) for the read-only list and export; empty for others. */
  formerAddresses(channelId: string | null, cursor: string | null, limit: number): Promise<FormerAddressPage>;
}
```

Contributors: `catalog` (product, category), `cms` (cms_page), `blog` (blog_post, blog_category),
each from a contribution-only boot hook, `contributes-to` edge (catalog's existing shape for
`adminSearchProviderRegistry`). The registry enumerates only sources whose module is effectively
present; with `cms` off, CMS-page targets resolve to nothing (rule shown as "target unavailable",
not redirected) and CMS paths are not classified — the fail-closed answer.

**Rationale**: entity-agnostic (XIV) and open to #2668 without touching `url_redirects`; the owners
already have the batched reads this needs (`ProductUrlKeyReadService.effectiveKeys`,
`catalogProductAvailabilityPort`, `cmsLocalizedPage`, blog's `findCurrentKeyHolder` equivalents),
so each source is a thin adapter over existing services.

**Alternatives rejected**: *`url_redirects` resolves `catalogProductUrlKeyReadPort`,
`cmsPageReadPort` … directly* — one `degrades-without` edge and one code path per entity type in
`url_redirects`, closed to new types without editing it; *storing target paths instead of entities*
— reintroduces chains whenever an entity moves (the very defect products avoid).

## R-20 — Targets only some buyers may see: source-only resolve entries (Ruling OQ-6)

**Decision**: the per-channel map stays public, and it never holds an address an anonymous
visitor may not see.

1. **Compile.** A rule whose entity target the source reports `restricted` (exists on the channel,
   not visible to anonymous visitors — an audience-restricted product, a page for signed-in buyers)
   is published as a **resolve entry**: its source, match type, language, query handling and
   precedence position, with `resolve: true`, no target, and no status. A rule whose target does not
   exist on the channel is dropped, as before.
2. **Closed channel** (anonymous access off). The endpoint **answers**. The alternative — refusing
   the map — would leave a B2B migration with no redirects, because the middleware reads the map
   before any session exists. Instead, **every** entry of a closed channel's map is a resolve entry,
   including path, URL and 410 rules, and `allowedHosts` is empty. The public payload is then only
   the list of old source paths, which were the old shop's public addresses anyway. This is the whole
   payload for a closed channel.
3. **Matching.** The matcher answers `{ kind: 'resolve', ruleId }` for a resolve entry, in the same
   precedence as any rule. A resolve entry that wins decides the request: if the visitor may not see
   the target, **no other rule is tried** and the request proceeds as if it had no rule. Falling back
   to a lower rule would make what an anonymous visitor sees depend on the hidden target.
4. **Middleware.**
   - No session cookie on an open channel: the call is skipped and the request proceeds unchanged.
     The answer could only be "none", and skipping saves the round trip.
   - No session cookie on a closed channel: the visitor is sent to sign-in with the requested URL as
     the return address. After sign-in the return lands on the old address, which now resolves.
   - A session: one backend call, `POST /api/v1/storefront/url-redirects/resolve`, with a 1.5 s
     timeout. On failure the request proceeds unchanged and nothing is cached.
   - A redirect obtained this way carries `Cache-Control: private, no-store` and `Vary: Cookie`
     whatever its status: it depends on the visitor.
5. **Resolve endpoint** (`contracts/storefront-map.md` §7):
   - **Caller.** It runs with the visitor's own session (the storefront transport forwards it, as for
     every server call). The channel comes from the request scope. It has the platform's normal
     channel access, not `open`, so an anonymous caller on a closed channel is refused before it
     runs.
   - **Request.** It takes `{ ruleId, revision, languageCode, search }` and **no path**. `ruleId`
     must be a resolve entry of the channel's current (or immediately previous) compiled map, so it
     can only ask about rules the public map already lists.
   - **What it computes.** It loads the rule and asks the source's `visibleAddress` in the visitor's
     context. For a closed channel's path, URL or 410 rule, it answers the rule's own target once the
     visitor passes the channel access check. It then composes the query and validates the target.
   - **Answer shape.** Always `200`: either `{ kind: 'redirect', status, location }`,
     `{ kind: 'gone' }`, or `{ kind: 'none' }`. The `none` answer is the same for a hidden target, a
     missing target, a rule that is not a resolve entry, an unknown rule and a stale revision. No
     timing branch reads the entity for an unknown rule.
   - **Limits.** Explicit, so rule ids cannot be probed cheaply (confirmed 2026-12-17):
     - one limiter shared by every call to the route: 60 requests per minute with a burst of 10,
       counted **both** per client IP **and** per session, so both must have room;
     - its state is in Redis, so the limit holds across API processes;
     - over the limit, the answer is the ordinary `{ kind: 'none' }`.

     Rule ids are random UUIDs (`randomUUID()`), never sequential. An id that is not in the
     channel's public map answers `none` without any read, so guessing ids yields nothing the map
     does not already list. The answer is `Cache-Control: private, no-store`.
6. **Oracle analysis.** The only input is a rule id taken from the public map. The only extra output
   is the target, and only for a visitor who may open that target anyway — the same disclosure the
   product page's own resolve makes. The public payload reveals that *some* rule exists for an old
   path whose target is not public. It does not reveal what or where that target is. That is
   accepted.
7. **Sitemaps** exclude resolve-entry sources (R-11). **Hit counts** count only redirects actually
   given. The **tester** in simulate mode reports `resolve (depends on the visitor)`. In live mode it
   sees what an anonymous client sees, plus basic auth: the report notes that such rows need a
   signed-in check.

**Rationale**: it keeps the cheap public map, which is what makes middleware matching possible
(R-2), and moves only the rare visitor-dependent decision to a per-request call that the product page
already makes for its own former keys. FR-022's guarantee becomes structural: the compiler never
writes a restricted address into the public payload.

**Alternatives rejected**:
- *Drop restricted targets* (the first draft): signed-in B2B buyers lose redirects to their own
  catalogue, which breaks B2B migrations.
- *Per-session maps*: a map per customer group or organisation multiplies compile and memory by the
  number of audiences, and puts organisation-dependent data in a storefront cache.
- *Refuse the map on closed channels*: no redirects at all for closed B2B stores.
- *A resolve endpoint that takes a path*: it would be an oracle for which arbitrary paths have
  hidden rules.
- *Encrypting targets in the public map*: the key would have to be in the storefront, so it would be
  obfuscation, not protection.
