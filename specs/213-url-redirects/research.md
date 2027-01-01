# Research: URL redirects (feature 213)

**Rulings**: OQ-1 – OQ-6 were ruled on 2026-12-17 (spec.md § *Rulings*). Where a decision below
cites an `OQ-n`, it follows that ruling. Rulings R1–R4 of 2026-12-17 settled the questions the
review revision raised: R1 (repeated slashes, R-21), R2 (sitemaps, R-11), R3 (negative cache,
R-20), R4 (how the rulings are labelled). R-20 follows the ruling of 2026-12-17 on review item B1,
which replaced the "source-only resolve entries" part of OQ-6 with lazy resolution in the not-found
branch. The review of PR #2676 also reshaped R-7 (when the storefront drops its map), R-8 (how
moves are observed durably), R-10 (exclusions and quotas), R-11 (hidden sources and sitemaps) and
added R-21 (trailing slashes). Owner ruling OD-1 (2026-12-17, spec.md § *Owner rulings*) added
R-22 (the undo of a bulk delete), placed after R-16 beside the import's undo.

**Measured against**: `origin/master` `d7693f88` (2026-12-17). Every file cited below was read at
that commit. Decisions are numbered R-n; R-1 to R-11 answer the eleven scoping questions of the
task in order, R-12 onwards the cross-cutting ones, R-21 the trailing-slash interplay with Next.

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
| The `EventBus` is in-process, buffered per scope and dispatched after commit, **not durable** | `packages/platform/src/events/bus.ts:1-13` |
| Command hooks: `afterCommit` handlers are delivered at least once through `command_outbox`, whose data is ids and codes only (≤ 128 characters, no whitespace, no `@`); a hook module must list the owner in its `dependencies` (`HookOwnerNotDependedOnError`) | `docs/docs/architecture/command-bus.md` § *Command hooks*, `packages/contracts/src/command-hooks.ts:29-60`, `packages/platform/src/commands/hooks/errors.ts:90` |
| A write port call is its own Command transaction after the caller's commit; atomicity with another module's write is a `beforeCommit` hook | `specs/conventions/module-composition.md` item 2a.7 |
| Next 15.5 answers a trailing slash (`/:path+/` → `/:path+`, 308) and repeated slashes or backslashes (308) **before** the middleware; `skipTrailingSlashRedirect` turns off only the first | `storefront/next.config.js` (sets neither option), `node_modules/next/dist/lib/load-custom-routes.js:486-535`, `dist/server/base-server.js:525-535`, `dist/server/lib/router-utils/resolve-routes.js:85-100` |
| The storefront forwards the visitor's address to the backend on a public write; the backend honours it only from a configured trusted proxy | `storefront/lib/api/forms.ts:95-110`, `packages/platform/src/http/trusted-proxy.ts` (`TRUSTED_PROXY_HOPS`, `TRUSTED_PROXY_ADDRESSES`) |
| CSV: `parseCsv` and `csvCell` / `readCsvCell` (formula neutralisation and its inverse) | `packages/contracts/src/csv-codec.ts:25`, `packages/contracts/src/csv-cell.ts:16-45` |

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
  drops rules whose "only when not found" source is currently live (FR-008, R-8), splits the rest
  into the **public map** (outcome visible to anonymous visitors) and the backend-only **lazy set**
  (R-20, FR-022), detects exact-target chains/loops left by races (R-12), and writes both to Redis
  (`url_redirects:map:<channelId>`, `url_redirects:lazy:<channelId>`) and a summary row to
  `url_redirect_channel_states` (revision, hashes, counts, warnings, compiled_at). The public
  revision moves only when the public payload's hash moves. It then publishes
  `b2b:url_redirects:map-changed` (the `custom_fields` pattern) so every API process drops its
  in-process copies.
- **Triggers**: any rule Command (`url_redirects.rules.changed.v1`, after commit); an automatic
  rule recorded by the reconcile (R-8); entity change events the registry's sources name (each source lists the event names
  that change its addresses — e.g. `product.updated.v1` with `urlKeys`/availability fields,
  `category.updated.v1`, `cms.content_changed.v1`), so an entity target follows its entity; channel setting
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
- *Matching only on the "not found" path* (in `not-found.tsx` or the CMS catch-all) **for every
  rule**: cannot honour "always" rules (they must win over a live page), cannot answer 410 or 301,
  and `not-found.tsx` itself renders after the status is committed. It is used, deliberately and
  only from the routes before they call `notFound()`, for the lazy set (R-20), where none of these
  costs applies.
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

**Precedence** (FR-007) is one total order, stated once in `contracts/storefront-map.md` §3.1 and
encoded in the shared vectors: tier (public before lazy), scope (channel before all-channels), match
type (exact with query, exact, pattern, prefix), specificity within the type, raw-path before
language rule, older first, lower id first. It is not restated here or in the spec, so the three
cannot drift again (review of PR #2676, item 2).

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
   request containing them does not match (Next normalises them before middleware anyway). Next
   also answers repeated slashes and backslashes with its own 308 before the middleware sees them
   (R-21), so for those variants the collapse matters only to sources, to the tester, and to a
   deployment that collapses them at its proxy (R-21's optional hardening).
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

**Owner ruling OD-2 (2026-12-17) — case is kept, and folded where the channel ignores it.**
`source_path` is stored normalised by steps 1–4 with its **case preserved**; the natural key and its
unique constraint are on that form (no `lower()`). `source_path_folded` beside it is step 5 applied,
and is what a case-insensitive channel matches. Because `url_redirects.case_sensitive` is a
per-channel setting, a rule's source cannot be folded once at save for every channel it applies to:
an all-channels rule may meet a sensitive and an insensitive channel at once. On a channel that
ignores case, two rules whose sources differ only in case would both match one request, so a save or
a bulk enable that would create such a pair there is refused with `URL_REDIRECT_SOURCE_CASE_VARIANT`
(`422`); and turning `url_redirects.case_sensitive` off on a channel while such pairs exist is
refused by a setting-write validator with `URL_REDIRECT_CASE_VARIANTS_EXIST` (`422`), which lists
them. The rule validator and the graph check read the setting per channel (ruling Q4).

**Rationale**: the issue's "every variant of an old address reaches its target in one hop" — for
case, trailing slash, encoding and query variants (ruling R1); repeated-slash variants take Next's
own hop first (R-21).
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
- The public map carries the allowed host set (a closed channel's map is empty, R-20; a lazy answer
  is validated on the backend and re-checked by the storefront against the channel's own hosts);
  the **storefront re-validates** every target it is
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
  **drops** its cached map for that channel on exactly that answer — a `503` carrying the code
  `MODULE_DISABLED` — and on nothing else (off means absent, within the 15 s freshness window). A
  `502`, `504`, a `503` without the code (a proxy's outage page), a `404` or a transport failure
  keeps the last known map: an outage must not switch every redirect off while it lasts (review
  item 1);
- the resolve endpoint answers `503`; the storefront's lazy helper treats it as `none`;
- no telemetry is accepted (route gated), so no 404 is logged and no hit counted; the storefront's
  not-found reporter skips while the map read says "no map";
- the compile, reconcile and maintenance workers and the change-event subscribers are gated
  (`ctx.worker`, `ctx.subscribe`): slug changes while off create **no** automatic rules — on the
  way back on, the reconcile re-baselines without creating rules (Story 4 scenario 6, R-8);
- `seo`'s sitemap filter resolves `urlRedirectMapPort` through a `degrades-without` edge; with the
  module absent it filters nothing — which is exactly right, because nothing redirects;
- `import_export` withdraws the "URL redirects" entity (its adapter lists `owners: ['url_redirects']`);
- admin: no nav entry, palette actions, settings group (enabled-set filtering, as for every module);
- nothing is deleted (rules, log, runs, settings, Redis map stays until the next compile).

**Existing product and blog redirects keep working unchanged** whatever this module's state: they
are owned by `catalog`/`blog` and gated on `seo` (R-3, OQ-1). That is consistent with "as if never
installed": before this module existed, they worked.

**Storefront byte-identity** (SC-007): the middleware's rule branch is reached only when a map is
present for the channel; with none, the code path is the one that exists today. The trailing-slash
reproduction (R-21) runs always — it replaces a Next behaviour the configuration turns off, so it
is part of "today's" path, not of the module.

**Rationale**: XVII rule 5 and the activation convention (`specs/conventions/module-activation.md`).
Dropping the cached map (rather than serving the stale one until restart) is what makes "off"
observable within a bounded time, the same bound as a rule change.

**Alternatives rejected**:
- *Keep serving the last map while off*: an operator switching the module off to stop a bad import
  would see no effect.
- *Make `url_redirects` depend on `seo`* (one gate for all redirects): rejected by Ruling OQ-1; both modules' pages state that the switches are independent. Originally recorded for the
  owner, not adopted.
- *Back-fill automatic rules for moves made while off* (replay): the known-address table (R-8)
  would make it possible, but "as if never installed" says a move made while off leaves nothing; the
  table is re-baselined instead.

## R-8 — Automatic redirects on category and CMS page moves, observed durably; open to landing pages

**Decision**: `url_redirects` **observes** address moves itself, through the address-source
registry (R-19), and keeps the last address it saw for each tracked entity in
`url_redirect_known_addresses` (data-model §5a). A move is a difference between that table and the
source's current answer, so it is detected whether or not any event reached the module.

- **Tracked types**: a source declares `tracksMoves: true` and implements
  `addressesOf(ids, { includeDependents })` and `listAddresses(channelId, cursor, limit)` (R-19).
  Today: `category` (catalog, over spec 214's `categoryStorefrontPaths` /
  `listCategoryStorefrontPaths`, on every sales channel where they answer the category — not filtered
  by `sales_channel_categories` membership, since the storefront serves categories on every channel;
  `specs/214-category-url-keys/contracts/ports-and-events.md` §4) and `cms_page` (cms;
  `includeDependents` adds every descendant whose path includes a named page). Products and blog keep their own former keys (R-3) and do not track.
  Landing pages (#2668) join by registering a tracking source — no change to `url_redirects`, no
  event to emit (FR-026).
- **Fast path**: the source's existing `changeEvents` are already subscribed for recompiles (R-2) —
  for categories `category.updated.v1` **and** `category.url_keys.updated.v1` (a Channel or
  Channel × language key change under spec 214 emits only the second), plus `category.created.v1`
  and `category.deleted.v1`; for CMS pages `cms.content_changed.v1`. The same subscription adds each
  id the source's optional `changedIds(event, payload)` answers (T089a; absent, `'*'`: the whole type) to a Redis set per entity type (`url_redirects:reconcile-pending:<entityType>`) and
  enqueues one de-duplicated `url_redirects.reconcile` job for that type (2 s delay). The job drains
  the set and reconciles those ids on every active channel. **Ids accumulate; none is dropped**: an
  event arriving while a job waits or runs adds its ids to the set, and the job — or the next one —
  drains them (re-review S4). In the fault-free case a move becomes a rule in seconds, well inside
  SC-006's 60 s.
- **Guarantee**: a periodic reconcile (every 15 minutes, `ctx.worker` repeatable job) pages through
  `listAddresses` of every tracking source for every active channel and language and does the same
  comparison. A lost event — a process that died between commit and dispatch, a subscriber that
  threw, Redis down when the job was enqueued — is therefore repaired within one interval.
- **The comparison**, per (entity, channel, language): no known row ⇒ record it, no rule (a new
  entity, or a first observation); known path = current path ⇒ nothing; **no current path** (the
  entity dropped out of `listAddresses` — unpublished, deactivated, unreachable) ⇒ keep the known row
  and create no rule, so a later republication under a new address is still a move from the last
  address it had (re-review nit); known path ≠ current path ⇒ a move.
- **One Command per reconcile page, not per move** (re-review S5): the moves found in one page of at
  most 1 000 entities are recorded by **one** `url_redirect.automatic.record` Command (system actor,
  `source: 'address_reconcile'`), which creates per move an **exact, language-scoped, "only when not
  found", 308, entity-target** rule from the known path, and updates the known rows in the same
  transaction. Its audit entry carries the counts and the entity ids (`audit-state.md`), not one
  entry per rule: renaming a CMS parent with 5 000 descendants on 3 channels × 3 languages is about
  45 batches of Commands, not 45 000. Per move the Command skips (a) everything while
  `url_redirects.automatic_enabled` is off — the known rows are still updated, so switching it on
  later does not replay old moves — (b) a source held by a manual rule at the same scope (FR-024),
  and (c) a source an automatic rule already holds (it is re-pointed to this entity; idempotent under
  a repeated reconcile).
- **At the 100 000-rule cap** of a channel the Command records the moves it has room for; for the
  rest it leaves the known rows **unchanged** (so each later pass retries them once there is room)
  and writes the channel warning `automatic_overflow` with the number of moves not recorded, shown
  on the channel status screen (re-review S5).
- **Chains cannot form**: targets are entities, so `a → b → c` leaves `a → entity` and
  `b → entity`, both landing on `/c` (Story 4 scenario 3). **Moving back** (`a → b → a`) leaves
  `b → entity` in force and `a → entity` dormant — `a` is a live address again, so the "only when
  not found" rule is dropped at compile — and no loop exists because no rule targets a path
  (review item 8a; T086).
- **Live-page precedence**: automatic rules are "only when not found", so a slug re-used by another
  page is served (Story 4 scenario 4) without any reservation logic in `catalog` or `cms`.
- **A manual rule pointing at a former path** (`/promo → /c/drills` by path, then `drills` moves):
  the compiler serves it in one hop by following the automatic rule to the entity's current address
  (R-12 step 6) and flags it `target_moved` with the suggestion to target the category itself. The
  operator's rule is not rewritten behind their back (review item 8b).
- **Deletion**: the daily maintenance job asks each **present** source which tracked or targeted
  entities are `missing`; for those it removes the automatic rules and the known rows
  (`url_redirect.automatic.purge`, one Command per batch); manual rules are kept and flagged
  `target_missing`. **An absent source means unknown, not missing**: while `cms` is off, no CMS
  page's rules or known rows are purged, and none is re-baselined (review item 8c; Principle XVII).
- **Off and back on**: while `url_redirects` is off nothing runs. On its transition back to present
  (and on a tracking source's owner coming back), the first reconcile of each affected type runs in
  **baseline mode** — it records current addresses and creates no rule — so a move made while off
  leaves no redirect (Story 4 scenario 6).
- **Cost**: one row per tracked entity × channel × language (5 000 categories and 5 000 pages on
  three channels with three languages ≈ 90 000 rows); the periodic pass reads them in pages of 1 000
  and the sources' batched path reads. Measured by the reconcile bench (T091a); if a pass
  exceeds 60 s at that size, the interval is lengthened, not the guarantee dropped.

**SC-006 as now stated**: every address change made while both `url_redirects` and the entity's
owner are present, and still in place one reconcile interval later, has its rule within 15 minutes;
in the fault-free path within 60 seconds. An address held for less than one interval whose fast-path
event was lost leaves no rule — documented.

**Rationale**: the first draft's event (`storefront_address.moved.v1`, emitted from inside the
owners' Commands) rode the in-process `EventBus`, which is not durable, so its "100 %" could not
hold (review item B3). The platform's one durable delivery is the Command-hook outbox, and it does
not fit here:
- a hook module must list the hookable action's owner in its manifest `dependencies`
  (`HookOwnerNotDependedOnError`), so hooks on `cms_page.update` would make `url_redirects`
  require `cms` — switched off with it — and every future address owner (landing pages) would add
  another such dependency, against R-1 and FR-026;
- `afterCommit` outbox data is ids and codes of at most 128 characters, so the former path (up to
  2 048 characters) cannot ride the row, and after the commit the former address is gone unless the
  owner keeps a history — which is the table this decision keeps, on the consumer's side;
- an in-transaction port call from the owner into `url_redirects` is ruled out by composition item
  2a.7 (a port call is its own transaction after the caller's commit).
Observation through the registry needs no new infrastructure (Principle IV): one table, one BullMQ
job, and reads the sources already serve.

**Alternatives rejected**:
- *`beforeCommit` command hooks on `category.update` and `cms_page.update`* (atomic, exactly once):
  the `dependencies` cost above; it also makes a defect in `url_redirects` fail every category and
  page save.
- *`afterCommit` command hooks with an owner-side address history*: two owners each keep a history
  table for a consumer that may be off, and the outbox row still carries only ids.
- *A new platform-level durable event bus or outbox for events*: new infrastructure for one feature.
- *The `storefront_address.moved.v1` event with "at most once" stated and no repair*: loses moves
  silently, and silently is exactly the defect the issue describes.
- *Each owner keeps its own former-address table* (the product/blog shape): two more tables, two
  more admin lists, two more resolution paths — and CMS has no reservation flow that would justify
  it.
- *Automatic rules as "always"*: would hide a page that legitimately takes over the address.

## R-9 — Map tester: simulated and live

**Decision**:
- **Simulate** (synchronous, ≤ 10 000 rows): evaluates each URL with the published matcher against
  the channel's current public map and then its lazy set (or, from an import dry run, the draft of
  both), following rule-to-rule hops up to 10 — no network. A lazy hit is reported as
  `restricted`: "a 404 for anonymous visitors; for signed-in visitors who may see <target>, a
  redirect to it". Also reports product/blog former keys the registry knows. **Simulate is a read**:
  it persists nothing and runs no Command, so `url_redirects:read` is enough and nothing is audited
  (review item 12); the report is returned inline and the admin builds its CSV with `csvCell`.
- **Live** (BullMQ worker `url_redirects.test_run`, ≤ 10 000 rows; Command
  `url_redirect.test_run.create`, `url_redirects:write`; cancel is `url_redirect.test_run.cancel`):
  `GET` each URL with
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
     - The address is writable only by a `settings:write` holder — the same gate as the allow-list.
       `sales_channels.storefront_url` and the instance-wide `STOREFRONT_BASE_URL` are therefore
       the only inputs that reach the unguarded path, and neither is a `url_redirects` setting; a
       test asserts that a holder of `url_redirects:write` alone cannot write
       `sales_channels.storefront_url` (review item 15).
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
- **Hidden targets in a live run.** A live run sees what an anonymous client sees (plus basic
  auth). A row whose address the simulate pass places in the lazy set is reported
  `restricted_not_checked`, not `fail`.
- **One helper, not two.** The preview's origin rule (`crawlerFileTarget` minus its fixed path) and
  `StorefrontAddressService`'s rung selection are extracted as pure functions,
  `storefrontOriginOf(address)` and `pickStorefrontAddress({ setting, env })`, in
  `packages/contracts/src/storefront-address.ts`. `seo` keeps its behaviour by calling them, and its
  existing tests are the proof. Contracts is bundled into the admin and the storefront, so the file
  must stay pure (review item 17):
  - `pickStorefrontAddress` takes the setting's value and the environment variable's value **as
    arguments** and never reads `process.env` or a setting itself; the callers (`seo`'s service, the
    tester) read the setting through `settingsReadPort` and `STOREFRONT_BASE_URL` from
    `process.env` and pass the values in;
  - an import-purity test asserts that the file references no `process`, `fetch`, `node:` module or
    `@endora-commerce/platform` import.
  `outboundFetch` is reused as it is.
- **The capped read is the tester's own copy.** `seo`'s `readCapped` is private to `seo` and is not
  imported. Rather than add it to `@endora-commerce/platform/http`'s published surface — a
  contract-surface entry with its deprecation obligations, for some twenty lines — the tester keeps
  `readBodyCapped` in `tester-http.ts`, proved by its own test (a 10 MB stream cut at 64 KiB). If a
  third caller appears, moving both copies into `platform/http` beside `outboundFetch` is the
  follow-up.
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
  dropped and counted). Whether the channel's log is on reaches the render runtime as the request
  header `x-endora-not-found-log`, stamped by the middleware from its map and stripped from
  incoming requests (`contracts/storefront-map.md` §4.2), so the render runtime holds no copy of the
  map (review item 13). Rule hits are aggregated by the middleware (rule id → count, last hit). Each
  runtime flushes at most once per 60 s (`POST /api/v1/storefront/url-redirects/telemetry`, body
  ≤ 64 KB) through `event.waitUntil` in the middleware and `after()` in the render runtime, so the
  flush is not cut off when the response ends.
- **Exclusions at source and at ingest**, one pure function `notFoundPathAdmissible(path,
  { reservedSegments, languagePrefixes })` in the matcher module, run by the storefront and again by
  the backend (review item 4):
  - query string never sent;
  - the test is on the **logical** path — the language prefix is removed first — so
    `/en/returns/track/<token>`, `/en/compare/share/<token>` and `/en/invitations/<token>` are
    excluded exactly like their unprefixed forms;
  - technical addresses, and every path whose first logical segment is in the storefront's
    `RESERVED_TOP_LEVEL_SEGMENTS` (`storefront/app/reserved-segments.ts`; the backend reads the
    deployment's mirror `cms.reserved_slug_segments` together with the built-in
    `PROTECTED_STOREFRONT_SEGMENTS`) except the entity-addressed areas (`p`, `c`,
    the blog prefixes);
  - any path containing `@` (an e-mail address in a link) after percent-decoding;
  - any path with a **secret-looking segment** (`looksLikeSecretSegment`, tested against real slugs
    and real tokens): a UUID; 32 or more hex characters; 20 or more characters from
    `[A-Za-z0-9_-]` that contain a digit and both an upper- and a lower-case letter (slugs are lower
    case, base64url tokens are mixed); or 20 or more such characters with a letter and a digit and
    no `-` at all (a slug of that length has hyphens);
  - paths > 512 characters truncated and marked; only document requests (no images).
- **Ingest**: public storefront route, rate-limited per client IP like other public writes, channel
  from the request scope (never from the body). **Quotas inside the five-minute window** (review
  item 5): the storefront's own flush — socket peer a configured trusted proxy, no forwarded client
  address — counts only against the channel's 2 000 new paths; any other caller is direct, limited
  to 200 new paths per client IP and, all direct callers together, to 500 per channel. A direct
  flood therefore cannot take more than a quarter of a window's new-path budget, and the eviction
  order protects paths that keep being requested. The residual (a distributed flood filling the
  direct quarter every window) is recorded in plan.md § Complexity Tracking. Counts go to Redis (`ZINCRBY` per channel key, plus a
  hash for first/last seen) — O(1) per path, no Postgres write per report.
- **Persistence**: the maintenance worker every 5 minutes moves Redis aggregates into
  `url_redirect_not_found_paths` (upsert: hits += n, last_seen = max) and rule hits into
  `url_redirect_rules.hit_count / last_hit_at` (a raw counter `update` that leaves `version` and
  `updated_at` alone, data-model §1, review item 6); then deletes rows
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
- **Backend sitemap (`seo`)**: for each URL it is about to emit, `seo` asks
  `urlRedirectMapPort.redirectSources(channelId, candidates)` (batched, booleans only) whether a
  **public** rule in force on the channel matches `(rawPath = the localized path, languageCode,
  logicalPath)` with the published matcher, and omits those URLs. Lazy rules are not considered
  (ruling R2, 2026-12-17; re-review S6): see below. `seo` declares a `degrades-without` edge (`whenAbsent`: "the sitemap lists every
  address, as before; nothing redirects while URL redirects is off") and subscribes to
  `url_redirects.rules.changed.v1` and `url_redirects.map.compiled.v1` → `markAllStale()` (FR-039).
  The backend sitemap is served without a session, so it is itself a public surface: had it omitted
  a live public URL because a lazy rule covered it, comparing the sitemap with the live site would
  show where a hidden rule sits (re-review S6). Considering public rules only closes that.
- **Storefront sitemap (`storefront/app/sitemap.ts`)**: filters every product, category, CMS page
  and blog URL it emits through the **public map** with the same matcher. To keep no resident copy
  of the map in the render runtime (review item 13), it fetches the channel's public map once per
  generation and lets it go; it does not use the middleware's cache. With no map it filters nothing.
- **Why neither sitemap needs the hidden sources.** Neither needs an exclusion set, because of what
  they list. It enumerates only entities anonymous visitors may see,
  at their **current** addresses — every URL in it is a live page that answers `200` to an anonymous
  crawler. A lazy rule is consulted only on a would-be 404 (R-20), so a lazy rule whose source is
  one of those live addresses never redirects anyone there; the compiler flags it
  `lazy_only_when_not_found`. A lazy rule whose source is not a live page cannot be in either
  sitemap at all. So no sitemap leaks a hidden source by construction, and nothing about the lazy set
  crosses to the storefront.
  - **A live public page that is also a lazy rule's source** (for instance an "always" rule to a
    restricted product placed over a live category address) is **listed in both sitemaps** (ruling
    R2, 2026-12-17): it answers the page to every visitor. The validator warns when such a rule is
    saved (`LAZY_RULE_OVER_LIVE_PAGE`, a warning, never a refusal), so the operator learns that the
    rule will not hide the page.
- Because "only when not found" rules whose source is live are dropped at compile (R-2), the only
  public rules that can hit a sitemap URL are "always" rules (and rules whose target is a live page
  are by definition not sitemap URLs).
- Test fixture (SC-005): an "always" rule over a live address of each entity type, a pattern and a
  prefix rule covering live addresses — asserted absent from both sitemaps, and listed again once
  the rules are deleted; and a lazy rule over a live address — asserted **listed** in both. The
  redirect filtering of the two sitemaps agrees (SC-005 as narrowed by the owner, 2026-12-18): the
  storefront's public map, applied to the unfiltered backend sitemap, gives exactly the filtered
  backend sitemap. The two sitemaps do not list the same addresses in the first place (static
  routes, blog, product cap — #2667), so address-for-address parity is not asserted.
- `llms.txt` page lists (`storefront/lib/seo/llms-txt-pages.ts`) are not sitemaps; the same filter
  is a one-line follow-up there and is listed in the plan's follow-ups, not in scope.

**Rationale**: one matcher means the sitemaps cannot disagree with what the middleware does. The
port is a read with a natural degrade (absent ⇒ no rules ⇒ nothing to omit), which is the textbook
`degrades-without` case; answering booleans about public rules only keeps the lazy set inside
`url_redirects`, and the two sitemaps apply the same rule set.

**Alternatives rejected**:
- *Publish the hidden sources to the storefront sitemap* (a list, a hash set, a Bloom filter): any
  of them is a public download of exactly what the B1 ruling forbids publishing; a hash of a path is
  checkable by anyone who guesses the path.
- *A storefront-sitemap filter endpoint taking candidate paths*: an anonymous oracle for "is this
  path a hidden source".
- *The backend sitemap also omitting lazy sources* (this design before ruling R2): a public listing
  that differs from the live site exactly where hidden rules sit, and de-indexes pages that work.
- *Have the storefront sitemap proxy the backend sitemap*: #2667's rewrite, not this feature's.
- *`url_redirects` refuses "always" rules over live addresses*: the operator legitimately overrides
  live pages (e.g. merging two categories by redirecting one while it still exists).
- *Sitemap asks the backend per URL*: 50 000 round trips per generation.

---

## R-12 — Chains and loops

**Decision**: one graph check, used on single save, on import (whole file + existing rules), and at
compile:
1. Build the draft rule set (existing ∪ changed).
2. For each rule with a **path** target, run the matcher on the target as if it were a request on the
   rule's channel (and language). For a **same-platform absolute** target — its host is one of the
   channels' `sales_channels.storefront_url` hosts — run it on **the channel that host belongs to**,
   not the rule's channel (review nit). Both tiers' rules are candidates. A hit on another rule is an
   edge.
   Entity targets have no edge (they land on a live entity by construction); 410 has no target.
3. A cycle is a **loop** → refused (save/import) or the involved rules dropped from the map with a
   warning (compile; reachable only through a race between two saves).
4. An edge without a cycle is a **chain** → refused unless `flatten` is chosen; flatten rewrites the
   upstream rule's target to the chain's final target (and, if every hop is permanent, keeps the
   upstream status; else uses 302), in the same Command, recorded in its audit state.
5. Edges also include product/blog former keys (through the registry's `classifyPaths`): a target
   that is a product's former key is a chain through `catalog` → refused with the hint to target the
   product instead.

6. **At compile only**, a path target that equals the source of an **automatic** rule on the same
   channel and language is not a chain the operator made: the entity moved under it (R-8). The
   compiler serves the rule in one hop by giving it the entity's current address, takes the
   automatic rule's entity visibility (restricted ⇒ the rule goes to the lazy set), and flags it
   `target_moved` so the operator can point it at the entity itself. Save and import never meet
   this case as a chain — they refuse it as one, with the hint to target the entity.

**Amendment (issue #3280, 2026-12-26) — one rule of a loop is left out at compile (replaces step 3's
"the involved rules dropped").** A race between two saves is not the only way in: a record's address
moves without a save, and may close a loop through a capture target or an absolute one. So the compile
walks what the save check walks, over the compiled targets (`loop-walk.ts`): a record is walked at its
address, restricted or not, and has no edge without one. A repeated request is a loop; so is an
address that still changes after the hop limit. One rule of each loop is dropped, the first of these
deciding: (1) a rule answering at a live address, restricted or not — of two, the public one, since a
lazy rule hides no page (R-20); (2) a rule of the lazy tier before a public one; (3) an automatic rule
before an operator's; (4) exact, then pattern, then prefix; (5) the latest `updatedAt`, then
`createdAt`, then id. A loop that shares a dropped rule is looked at again on what is left. The warning
names up to five other rules of the loop, by source and language, never the record they lead to.
*Accepted*: without a live address in the loop the rest leads to a page not found. A visitor who may
not see a restricted page gets "not found" at its address, as with the redirect in force, one step
earlier; the public map only lacks a rule, as after a delete, and names no record. *Rejected*: the
lazy rule first even over a live address — the public rule left would send those who may see the page
away from it; the newest rule alone — an automatic rule is often the newest, and dropping it for an
older rule at the record's new address would hide the page.

**Ruling (issue #3280, T148, 2026-12-26).** An address an operator types may lead to a closed sales
channel of the shop; that is a decision made on purpose, and the channel asks for sign-in itself. A
target chosen as a record gives no address away: one not public on the channel is compiled into the
lazy tier by its id alone (R-20), and is answered only to a visitor its owner shows it to.

Pattern targets with captures are checked by substituting each capture with a sentinel segment;
a substituted target that matches a rule is a chain warning (not a refusal — the concrete values
are unknown); the tester finds the real ones.

**Amendment (ruling Q2, 2026-12-17).** The sentinel-substituted target is walked like any other. If
the walk returns to the start rule, the rule is refused as a loop, because it loops for every value
no more specific rule intercepts. Any other sentinel hit stays the `PATTERN_TARGET_MAY_CHAIN`
warning.

**Amendment (ruling Q1, 2026-12-17) — languages.** Step 2's "and language" means the storefront's
own parse (`parseLocalePath`, minus the `lang` cookie and Accept-Language), applied to every hop on
the channel the hop lands on: a file (`isDocumentPath`) or a language-neutral path is matched on its
raw path only; a prefixed language's prefix (any case) gives that language and the rest; the
unprefixed default's prefix is dropped and the rest re-parsed; a split alias, or an unprefixed
address while the default language is prefixed, fans out over its variants or over every channel
language; an unprefixed address under an unprefixed default is the default language. A language
rule's first location is its target under its language's prefix (FR-003); every later location is
the matcher's as it stands. Each branch keeps its own visited set, bounded by the same hop limit; a
loop on any branch refuses the rule, and branches that disagree are a chain with no single target,
refused even when flattening is chosen. `check-url` uses the same parse, taking the storefront's own
fallback where it would choose.

**Amendment (review of #2706, N1, 2026-12-18) — what a write takes away.** Walking only the changed
rules and the stored rules that feed a changed rule's **new** source misses a loop that a write
*exposes* by taking a match away. Example: X exact `/a` → `/b`, Y prefix `/b` → `/a`, C exact
`/b` → `/c`. While C is in force, `/b` is answered by C; moving C's source, disabling C or deleting C
hands `/b` to Y, and `/a` → `/b` → Y → `/a` is live. So the check also takes the **previous** state of
each changed rule — its stored source, match type, language and channel scope — and walks, against
the graph **after** the change, every stored rule whose target the previous state answered. A loop
found on that walk refuses the write as `URL_REDIRECT_LOOP` (`details.ruleIds` in cycle order). A
chain found on it is **not** reported: the feeder already reached the changed rule, so it was the
head of a chain the earlier save allowed, and the write does not make it one; flattening it would
rewrite a rule the operator did not touch. The walk runs on update (any change to source, match
type, language or channel scope, and `enabled` going to `false`), on bulk disable, and on delete.

*Delete — decision*: an operator's delete runs the **same** walk and is refused on a loop — the
single delete, the bulk delete (one Command, so the whole batch is refused, naming the cycle) and an
import's `action=delete` rows. The refusal names every rule of the cycle; deleting or disabling them
in the same bulk action, or re-pointing one, clears it. The compiler's drop (step 3) stays the
defence only for writes no operator makes — the automatic purge of a rule whose entity is gone
(research R-8), and races — and is not the stated defence for any operator write.
*Rationale*: one invariant for every operator write, "no write puts or leaves a loop in force",
which is the ground research R-22 §3 already gives for refusing an undo ("the compiler's drop is a
race guard, not a path an operator action may take on purpose"). Disable is refused on the same walk,
so a delete that was not would be the way round it — and would lose the rule's hit counts besides.
The compiler's drop is safe but silent at the point of the action: it takes **both** X and Y out of
the map, so `/a` and every `/b/…` stop redirecting, and the operator learns of it only from the
channel status. *Alternatives rejected*: *make the compiler's drop the defence for delete* — a
deletion would quietly switch off two rules it never named, and contradict R-22 §3; *refuse only
the single delete and let the bulk delete through* — the bulk path is the one that removes many
masks at once; *warn and confirm* (a `confirmLoopExposure` flag) — a confirmed loop still reaches
the compiler's drop, which is the outcome being avoided, and it adds a parameter to `DELETE`.

**Amendment (review of #2706, N2, 2026-12-18) — a keep-the-rest prefix followed by a non-prefix
rule.** A keep-the-rest prefix `/old` → `/mid` followed by an exact (or pattern) rule `/mid` → `/new`
is a two-hop chain for the bare address `/old`, while `/old/x` → `/mid/x` is answered in one hop. It
is a **chain that flattening cannot remove**: rewriting the prefix to `/new` would break every
`/old/x`. It is refused as `URL_REDIRECT_CHAIN` with `details.unflattenable: 'keep_remainder'`, and
`flattenChains` does not lift the refusal — as Q1's disagreeing language branches are refused. It is
a chain only while the prefix rule itself answers its bare source (matched on its channel and
language): when a more specific rule intercepts `/old`, no visitor takes the two hops and nothing is
reported. The refusal sentence names the three ways out: an exact rule from the bare source to the
final target (`/old` → `/new`), making the downstream rule a keep-the-rest prefix (then the chain is
an ordinary, flattenable one), or pointing the prefix elsewhere. *Rationale*: R-12 refuses every
chain a save can see, so that a redirect takes one hop (SC-004); the bare address is the section's
landing page, the one most links point at; a warning is kept for the pattern sentinel only, where
the concrete values are unknown — here the hop is concrete. *Alternative rejected*: *warn*
(`PREFIX_MAY_CHAIN`) — the only chain a save would let through knowingly, and the walk already holds
the evidence to refuse it.

**Reviewer rulings on the amendments above (2026-12-18).** *N1*: a delete that exposes a loop answers
`409 URL_REDIRECT_LOOP`. A delete of the cycle's own rules in the same bulk action clears it. The
refusal carries every rule of the cycle as `details.ruleIds`, `details.sources` (each source as
written, `sourceDisplay`, with its `languageCode`, in cycle order — review of #2726) and
`details.sourceList` (the same joined, a language rule's source followed by its language). `errors.URL_REDIRECT_LOOP` names them through
`{sourceList}`, so the operator knows what to delete alongside. *N2*: refused as
`URL_REDIRECT_CHAIN` with `details.unflattenable: 'keep_remainder'`. The refusal also carries
`details.code: 'keep_remainder'`, the token that selects the three-ways-out sentence
`errors.URL_REDIRECT_CHAIN.keep_remainder`. *Delta check of #2726* (T141, T143): the walk also
covers the addresses of other stored rules that the removed rule was answering for, so a narrower
rule it was shadowing shows the loop it closes. A loop already in force before the write, formed
only by rules the write does not change, is still refused (owner decision: this amendment is
unchanged); the refusal carries `details.preexisting: true` and `details.code: 'preexisting'`, whose
sentence `errors.URL_REDIRECT_LOOP.preexisting` says the loop already exists and names its rules.
*N6* (T136): the preferred fix, with no fallback.
`settings` runs its write validators inside the Command that stores the value and hands them its
transaction as the optional `SettingWriteValidationInput.em`. The `case_sensitive` validator takes
`url_redirects:rules` there.

## R-13 — Statuses

**Decision**: 301 (default manual/import), 302, 307, 308 (automatic), 410. Permanent answers carry
`Cache-Control: public, max-age=3600` (the bound the locale and blog redirects already use, because
an operator can change them); temporary answers `Cache-Control: private, no-store`, and so do
automatic redirects, although they are `308`: the system takes such a rule back when a page returns
to its former address, and a browser that kept the old answer beside the new, opposite one would go
round in a circle until the hour is over. 410 is a
middleware `rewrite` to a new storefront route `/gone` with `status: 410` (the 503 outage precedent,
`middleware.ts` `unavailable()`), which renders a translated page with `noindex`; `gone` joins
`RESERVED_TOP_LEVEL_SEGMENTS` and the language-neutral handling. The page renders only behind the
internal request header `x-endora-gone`, which the middleware stamps on its own rewrite and strips
from every incoming request, so `/gone` requested directly is an ordinary 404 with the module on or
off (review item 9). An existing CMS page with the slug `gone` becomes unreachable; the upgrade note
warns. 404-as-a-rule is not offered (no rule needed for "not found").

A rule in the **lazy set** (R-20) is answered by a route component, which can only send 307 or 308:
301 and 308 rules answer 308, 302 and 307 rules answer 307, and a 410 rule answers the ordinary 404.
Lazy answers are given only to signed-in visitors, never to an anonymous crawler, so the difference
has no indexing effect.

## R-14 — Tenancy (XI) and channel scoping (XII)

**Decision**: every table is `@GlobalEntity()` (platform-global), classified in the entity ledger.
Rules are **channel-scoped configuration**, not organisation data: a storefront address belongs to a
sales channel, and the middleware matches before any session or organisation is known. Channel
scoping (XII): each rule carries `sales_channel_id` (or null = all channels), the map endpoint
resolves the request channel through the kernel's resolver and fails closed (unresolved ⇒ empty map,
never all channels' rules); entity-target availability is decided by each owner's source using the
sanctioned membership accessor (`SalesChannelMembershipPort`), never by `url_redirects` reading a
bridge table. Workers run under `enterSystemScope(reason)`. The one request-scoped read is R-20's
lazy resolve endpoint: it runs in the visitor's ordinary storefront context (customer session,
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
`url_redirect.test_run.create` (live runs only), `url_redirect.test_run.cancel`. Create/update/delete
are reversible (per-record pre-state). Each committed rule Command emits
`url_redirects.rules.changed.v1 { salesChannelIds: string[] | null }`.

**Amendment (ruling Q3, 2026-12-17).** There is no operations table in PR-1, so nothing stores a
revert record for an operator to undo: single-rule create/update/delete are not operator-undoable;
bulk delete gets an operator undo per owner ruling OD-1 (2026-12-17), specified in a separate
amendment. The rule Commands are therefore not marked `reversible` (the `payment_methods` precedent,
`payment-method.commands.ts`). They keep returning their per-record `RevertRecord`s and the module
keeps exporting `ruleRevertHandlers`: imports stay revertible through `url_redirect_imports.pre_state`
(R-16, PR-6), which reuses those handlers.

A **simulate** run is not a Command: it reads and persists nothing (R-9).

**Not Commands** (stated so the coverage check's ledger entry has its reason): the hit counters on
rules and the not-found aggregates written by the maintenance worker. They are telemetry (like a
"last seen" stamp), not domain mutations; auditing each flush would write an audit row every five
minutes per channel recording nothing an operator decided. The hit counters are written by a raw
`update` that leaves `version` and `updated_at` alone, so they never cause a version conflict on an
operator's edit or an import undo (data-model §1). The compiled map and lazy set in Redis,
`url_redirect_channel_states` and `url_redirect_known_addresses` are derived artefacts, rebuilt from
the rules and the sources.

## R-16 — CSV import and export through `import_export`

**Decision**: a `url-redirects` adapter in `import_export`
(`packages/modules/import_export/src/backend/services/adapters/url-redirects.adapter.ts`),
`owners: ['url_redirects']`, `exportPermission: 'url_redirects:read'`,
`importPermission: 'url_redirects:write'`, reaching the module through two ports declared
`degrades-without` in `import_export`'s manifest: `urlRedirectRuleReadPort.exportRows(filter, cursor)`
and `urlRedirectRuleCommandPort.importRules(rows, { dryRun, flattenChains, fileName })`. The
column grammar is in `contracts/csv-format.md`. The adapter parses with the existing `parseCsv`
(`packages/contracts/src/csv-codec.ts:25` — verified; there is no
`packages/modules/import_export/src/backend/services/csv-codec.ts`) and writes cells with `csvCell`
(`packages/contracts/src/csv-cell.ts`); on import every cell passes through `readCsvCell`, the
inverse of the formula neutralisation, so an exported `note` that began with `=`, `+`, `-` or `@`
re-imports unchanged (US2 scenario 9). Validation, graph checks and the write are the owner's.

**Restricted administrators** (review item 11): the import resolves business keys (SKU, slug path)
through the source's `resolveKeys` **within the calling administrator's visibility** — a product
hidden from the caller is reported as an unknown target, the same answer as a SKU that does not
exist. The export omits rules whose entity target is hidden from the caller and reports how many
it omitted (`omittedNotVisible`), so no hidden product's id leaves through the file. Apply
runs one `url_redirect.import` Command: bulk insert/update/delete in one transaction, an
`url_redirect_imports` row holding counts and the pre-state of updated/deleted rules (for undo), each
created/updated rule stamped with `import_id`; audit state carries the import id and counts, not
100 000 rows (the import row holds the detail). Undo (`url_redirect.import.revert`) deletes the
import's created rules and restores its pre-states where the rule's `version` is unchanged, or its
content is what the import wrote (amended 2026-12-26: another undo puts the content back under a new
version; each record keeps a digest of it); others are returned as conflicts.

**Size**: ≤ 100 000 rows per file fits the existing 10 MB body limit at typical row sizes (≈ 100
bytes); the plan's perf task measures dry run and apply at 50 000 rows (SC-003). If apply exceeds the
request budget, the fallback is a BullMQ job behind the same port (Principle X) — decided on the
measurement.

**Alternatives rejected**: *a separate upload screen in `url_redirects`* (the issue asks for the
centre; two import UIs would diverge); *one Command per row* (100 000 audit rows, no whole-import
undo); *a port per request shape* (composition item 2a: the aggregate's command port carries it).

## R-22 — Operator undo of a bulk delete (owner ruling OD-1)

**Measured against**: `origin/integration/213-url-redirects` `fab0206ecc` for the precedents, and
PR-1 (`origin/feat/213-pr1-module-core` `a9019a4afc`, #2706) for the rule Commands this builds on.
FR-044 and User Story 9 state the behaviour; data-model.md §5b and `contracts/admin-api.md` §2a the
shapes.

**What PR-1 already gives.** `url_redirect.bulk_update` (`rule.commands.ts`) deletes up to 1 000
rules in one Command and one audit entry and returns a `RevertRecord` per rule —
`before: { version, row: ruleAuditState }`, `after: { version: null }` — and the module exports
`ruleRevertHandlers` for the platform's `applyUndo` (`@endora-commerce/platform/commands`,
`packages/platform/src/commands/reversible.ts`). What is missing is where those records live after
the request, a Command and a route that run them, and the checks a restore needs beyond `version`.

### 1. Where the pre-state lives — `url_redirect_operations`

**Decision**: the bulk delete writes, in the same Command and transaction, one
`url_redirect_operations` row holding its `RevertRecord[]` as `revert_state`; the undo reads only
that row. Precedents: `custom_field_form_layout_operations`
(`packages/modules/custom_fields/src/backend/entities/form-layout-operation.entity.ts`) and
`catalog_bulk_operations.revert_state` (`packages/modules/catalog/src/backend/entities/bulk-operation.entity.ts`).
The bulk delete's audit entry takes the operation's id as its `objectId` (it is a random id in PR-1
today), so the audit screen finds the deletion and its undo under one id without a new field in the
removal's after-state.

**Rationale**: `specs/conventions/audit-state.md` §4 — a reversible Command keeps its pre-state in
its own operation row, never in the audit entry, and nothing reverts from
`audit_log_entries.stateBefore`, even though this module's rules are platform-global and their
audit state carries full values (§5). The operation row is written by the deleting Command, so a
rolled-back delete leaves neither.

**Alternatives rejected**: *reverting from the audit entry* — forbidden by §4, and the audit row is
read under `audit_log:read`, not `url_redirects:write`. *Soft delete (`deleted_at` on the rule)* —
every reader of `url_redirect_rules` (compiler, graph check, natural-key uniqueness, export, the
limit count) would need a filter, and a soft-deleted row would hold its natural key against a new
rule. *Reusing `url_redirect_imports`* — an import row is referenced by rules' `import_id` and is
counted in the Imports screen; a deletion is neither.

### 2. Window and retention — 180 days, the same as an import's undo

**Decision**: an operation is undoable for 180 days; the daily `url_redirects.maintenance` job then
**deletes the row** (`expires_at < now()`, in batches of at most 500 rows per statement, repeated
until a batch comes back short). The route treats an expired row still waiting for the job
as gone.

**Rationale**: one retention number for both undo kinds in the module (an import's `pre_state` is
cleared after 180 days, data-model §3); an operator learns one rule. A wrongly deleted rule is
noticed when its old address shows up in the not-found log, which keeps 90 days by default — the
window outlasts it. Size is bounded: at most 1 000 rules per operation, each at most a few kilobytes.
The row is deleted rather than cleared because nothing references it (rules point at imports, not
at deletions); the audit log keeps the history.

**Alternatives rejected**: *no limit* (the `custom_fields` precedent) — that row is a few kilobytes
per save of a configuration screen; a deletion can be megabytes, and the module already purges its
other retained state. *A short window (minutes, or the session)* — undo would then be the toast's
alone, and a deletion noticed the next day could not be undone, which is the case OD-1 is about.
*Pausing the clock while the module is off* — no other retention in the module pauses; the job does
not run while off (it is gated), and expired rows go at its first run after.

### 3. Conflicts — per rule, never overwrite, never touch another rule

**Decision**: the undo does not hand the operation's records to `applyUndo` as they are. It runs
these steps, in this order, inside the undo Command's transaction (review of #2712, S1–S5):

1. **Lock.** The operation row under `PESSIMISTIC_WRITE`. Then one transaction-scoped advisory lock
   per candidate's **folded natural key** — the natural key with the normalised source case-folded,
   whatever the channel's setting, so case variants share a lock — taken with `pg_advisory_xact_lock` in ascending
   order of the lock key, so two writers never deadlock. Every other path that writes a rule's
   natural key — `url_redirect.create`, `.update`, `.automatic.record` — takes the same
   locks through one helper (`lockNaturalKeys(em, keys)`) before its own duplicate check. The import
   and its revert take `url_redirects:rules` alone (T082 ruling): a file of 50 000 keys exceeds a
   default `max_locks_per_transaction`, and every writer's re-checks run under
   `url_redirects:rules`, which is what serialises them. A writer waits for `url_redirects:rules` at
   most 5 s (`lock_timeout`, set for that statement alone); one that cannot take it in that time —
   a single save while an import holds it for its whole apply — answers
   `409 URL_REDIRECT_BULK_CHANGE_IN_PROGRESS`, retryable. The lock
   key is the first 8 bytes, as a signed bigint, of `sha256('url_redirects:nk' ‖ '\n' ‖ folded key)`;
   a collision only serialises two unrelated writes. **After** the natural-key locks, the undo takes
   the rules' own transaction-scoped lock `url_redirects:rules`
   (`pg_advisory_xact_lock(hashtextextended('url_redirects:rules', 0))`), under which step 5's graph
   check runs — the order every PR-1 write path uses (`RuleService` in
   `packages/modules/url_redirects/src/backend/services/rule.service.ts`: `lockNaturalKeys`, then
   `lockRules`, on save and on bulk enable), so the undo and a save never wait on each other in
   opposite orders.
2. **Candidates.** Only the operation's records whose rule id is **not** in `restored_rule_ids` —
   the ids this operation has already restored, in this or an earlier call (data-model §5b). A rule
   restored once and deleted again is never brought back by a retry of the first operation: PR-1's
   `readCurrent` reads a missing rule as `{ version: null }`, equal to the delete's `after`, so
   without this filter `applyUndo` would restore it again (S1). Candidates are taken in one
   deterministic order — `created_at` of the deleted rule, then `id` — and every later step that
   accepts candidates one at a time uses it.
3. **Natural key.** For each candidate the natural key and `natural_key_hash` are **recomputed** with
   the current `naturalKeyHash` from the stored columns, never compared or written from the stored
   hash: under owner ruling OD-2 the key is over the case-preserved normalised source, so a hash
   stored before OD-2 would be stale and fail the table's `check` (S4). The duplicate check is the
   rule validator's own, read **per channel** from `url_redirects.case_sensitive`: on a
   case-sensitive channel an equal key is a duplicate; on a case-insensitive one a **folded**
   (case-variant) key is too (OD-2). It runs against the rules in force **and the candidates already
   accepted** in the step 2 order, so two case-variant candidates on a case-insensitive channel
   restore the first and refuse the second. An all-channels rule is checked on every channel, as the
   save path checks it.
4. **Validity.** The rule validator's other refusals as a save would answer them today (FR-013,
   FR-019 – FR-020, entity target `missing`, language not served), **except the limit**.
5. **Graph.** The R-12 graph check **once**, over the rules in force plus every candidate still
   accepted; every candidate in a loop or a chain is refused, with no choice between them.
6. **Limit** (S5). Per channel: count the rules in force (all-channels rules counted on every
   channel, as for a save), then accept the remaining candidates in the step 2 order while the
   channel stays within 100 000 rules and 1 000 `prefix` + `pattern` rules; the rest are refused
   with `URL_REDIRECT_LIMIT_REACHED`.
7. **Restore.** `applyUndo` with `ruleRevertHandlers` over the accepted candidates, writing the
   recomputed hash. Its own `changed_since_operation` (a rule with the candidate's id exists and
   differs) and `missing` results join the conflicts; `missing` cannot arise with PR-1's handlers
   (a missing rule reads as `{ version: null }`) and is reported as `changed_since_operation` if it
   ever does. A rule with the candidate's id that equals its `before` counts as restored
   (`matchesBefore`).

| Reason | When (step) |
| --- | --- |
| `source_taken` | another rule — in force, or a candidate accepted earlier in the order — holds the candidate's natural key, or its folded key on a case-insensitive channel (3) — `details.ruleId` |
| `no_longer_valid` | a save would refuse it today (4), or the channel's limit is reached in the stated order (6) — `details.code` |
| `loop` | in a cycle with the rules in force and the accepted candidates (5) — `details.ruleIds` |
| `chain` | its target is another rule's source, or another rule's target is its source (5) — `details.chain` |
| `changed_since_operation` | a rule with its id exists and differs from its `before` (7) |

**Status over the whole operation** (S2): after the call, `restored_rule_ids` = the earlier ones ∪
the ids restored now; `undo_status` is `reverted` when that set holds every record of the operation,
`none` when it is empty, `partially_reverted` otherwise — never `applyUndo`'s status, which sees only
the records passed to it. `last_conflicts` is the union of steps 3–7's conflicts of this call. A
`partially_reverted` operation may be undone again; a `reverted` one answers
`409 URL_REDIRECT_OPERATION_ALREADY_UNDONE`.

**Concurrency** (S3): with the advisory locks of step 1, a create on a deleted rule's key either
commits before the undo's lock — and the candidate is `source_taken` — or waits for the undo to
commit and is then refused `URL_REDIRECT_SOURCE_TAKEN` by its own check. So the undo never reaches
`url_redirect_rules_natural_key_hash_unique` with a duplicate and is never rolled back as a `500` by
a `23505`. The locks are needed on the save paths in any case: under OD-2 a folded duplicate on a
case-insensitive channel is refused by the service, not by the unique index, so two concurrent
creates of `/A` and `/a` would otherwise both pass.

A restore never flattens and never confirms anything: flattening rewrites another rule, which an
undo must not do. Shadowing a live page is not a refusal (the rule was confirmed when it was first
saved); the rule list shows its health as for any rule.

**Rationale**: the newer rule is a later operator decision and wins, as an import's undo leaves rules
changed since (FR-031). A restore is judged as a save is judged today — the `custom_fields`
precedent's `no-longer-valid` — so an undo cannot put into force a loop, a chain, a folded duplicate
or an off-site target that the save path would refuse (SC-004 promises one hop; FR-019 – FR-021
guard redirects). The order `created_at`, `id` is the one the rules had before the delete and is
stable across retries.

**Alternatives rejected**: *refuse the whole undo on any conflict* — one re-created rule would block
999 rules from coming back, which is the opposite of what OD-1 asks for. *Overwrite the newer rule*
— silently discards a later decision. *Restore loops and let the compiler drop them* (R-12 step 3) —
the compiler's drop is a race guard, not a path an operator action may take on purpose. *Iterate to a
fixed point inside one undo* — the order of refusals would decide which rule of a pair comes back;
a single pass plus an operator retry is deterministic. *Catch `23505`, roll back and re-run once* —
it covers only the exact key the unique index sees, not OD-2's folded duplicates, and a second race
on the re-run would still answer `500`. *A per-record "restored" flag inside `revert_state`* — the
same information as `restored_rule_ids`, but it rewrites a megabyte-sized document on every call.

### 4. What a restored rule looks like

**Decision**: the rule comes back with its own **id**, every column of `ruleAuditState` but
`natural_key_hash` (recomputed, §3 step 3), its `hit_count`, `last_hit_at` and `created_at` as they
were at the delete, `version` one above the deleted version, `updated_at` now. `import_id` is
restored only while that import row still exists, otherwise `null`. The not-found log's
`resolved_rule_id`, cleared by the delete, is not re-linked.

**Precedence consequence**: keeping `created_at` keeps the rule's place in the age step of the one
total order (`contracts/storefront-map.md` §3.1, step 5). A restored rule therefore wins over a rule
of equal specificity created while it was deleted that matches the same request (two patterns, for
example) — as it did before the delete. Stated in FR-044 and covered by a matcher vector (T115).

**Rationale**: the undo should look like the delete never happened: an id keeps links in the audit
log, the hit-count sort keeps its meaning (a zeroed rule would look unused in a cleanup) and the
precedence among overlapping rules is what it was. The counters and `created_at` are not in PR-1's
`ruleAuditState`, so the bulk delete stores them beside it in the operation row only
(`before.telemetry`), never in the audit entry. The restored rule has a new
`version` and the content the import wrote, so a later revert of that import still takes it (amended
2026-12-26; it was a conflict before). `resolved_rule_id` is a derived marker,
not a rule value.

**Alternatives rejected**: *a new `created_at`* — the restored rule would silently lose to rules it
used to win against, which is a change the operator did not make.

### 5. Scope — bulk delete only (YAGNI)

**Decision**: only `url_redirect.bulk_update` with `action: 'delete'` writes an operation. Bulk
enable and disable get no undo; single-rule create, update and delete are not operator-undoable (as
PR-1 records); imports keep `url_redirect.import.revert`; automatic rules' purge is a system action
with no undo.

**Rationale**: OD-1 names bulk delete, the one bulk action that loses data. A bulk enable or disable
loses nothing — the opposite bulk action on the same selection reverses it, and the audit entry
lists the ids. A single delete is confirmed first and loses one rule, which the audit entry holds in
full. Undo for those would add an operation row per click for a case nobody asked for.

**Alternatives rejected**: *one generic operation for every rule Command* — an operation row on
every single save, and an undo list nobody reads. *Undo for bulk enable/disable* — duplicates the
opposite bulk action.

### 6. Command, route, permission, events, admin, off-state

- **Command** `url_redirect.operation.undo` (objectType `url_redirect_operation`, objectId the
  operation's id), loading the row under `PESSIMISTIC_WRITE` so two undos cannot both restore. Not
  reversible itself (the precedents' choice: undoing an undo is a new bulk delete). One audit entry
  with the restored rule **ids**, the counts and the conflicts — not up to 1 000 full rule states;
  the operation row already holds them, and the bulk delete's own entry recorded them in full. An
  attempt that restores nothing is still recorded, as the `custom_fields` precedent records it.
- **Route** `POST /api/v1/admin/url-redirects/operations/:id/undo`, the shape of
  `custom_fields`' `/forms/operations/:operationId/undo` and `catalog`'s
  `/bulk-operations/:id/undo`; `GET /operations` lists them, never with `revert_state`.
- **Permission**: `url_redirects:write` for the undo, `url_redirects:read` for the list — no new code.
  Whoever may delete the rules may restore them; a separate code would be a role-editor choice with
  no case behind it (`specs/conventions/module-admin-surfaces.md` § *Admin permissions*). Any holder
  may undo any administrator's deletion, as in both precedents.
- **Events**: the undo emits `url_redirects.rules.changed.v1` with the restored rules' channels
  (`null` when an all-channels rule is among them), after commit, when at least one rule was
  restored — the compile trigger and `seo`'s stale marking need nothing new. No new event.
- **Admin**: the rule list's inline status region (`useInlineStatus`, the `custom_fields`
  form-layout editor's pattern, `FormLayoutEditorPage.tsx`) says how many rules were deleted, with an
  **Undo** button; it is not a timed toast, so it does not vanish while the operator reads it (WCAG
  2.2.1). A *Bulk deletions* sub-page lists operations within the window, with **Undo** and the last
  undo's conflicts, because the inline offer ends when the operator leaves the list and the window is
  180 days. No palette action: the module's existing actions reach the list, and the Imports sub-page
  has none either.
- **Off-state (XVII)**: the routes are registered through `ctx.routes` (`503 MODULE_DISABLED`), the
  sub-page and inline Undo are absent with the module, the maintenance job is gated, and no
  operation row is deleted while off — the 180 days run on, and an expired row goes at the job's
  first run after the module is back.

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
  readonly changeEvents: readonly string[]; // events after which the map must recompile and named entities be reconciled
  readonly tracksMoves: boolean;          // true ⇒ url_redirects records automatic rules for this type (R-8)
  /**
   * For compiling: per id, its addresses (logical path per language) and whether anonymous visitors
   * may see it on the channel; an id that does not exist on the channel is absent.
   */
  compileAddresses(channelId: string, ids: readonly string[]): Promise<Map<string, { visibility: 'public' | 'restricted'; paths: Map<string, string> }>>;
  /** For R-20's lazy resolve: the entity's address in `languageCode` if **this request's visitor** may see it, else null. Runs in the storefront request scope. */
  visibleAddress(request: StorefrontVisitorContext, id: string, languageCode: string): Promise<string | null>;
  /** Which of these (language, logical path) pairs are a live address on the channel, or a former key kept by the owner. */
  classifyPaths(channelId: string, items: readonly { languageCode: string; logicalPath: string }[]): Promise<Map<string, AddressClass>>;
  /** Entity ids from business keys (SKU, slug path, slug) for the CSV, within the calling administrator's visibility. */
  resolveKeys(keys: readonly string[], viewer: AdminViewerContext): Promise<Map<string, string>>;
  /** Which of these ids the calling administrator may see under the owner's own admin read rule (export filtering, import, labels). */
  visibleToAdmin(ids: readonly string[], viewer: AdminViewerContext): Promise<Set<string>>;
  /** Optional (T159): names, never addresses, in languageCode (else a name the owner has), for the ids the viewer may see under the same rule; hidden and missing ids absent. */
  labels?(ids: readonly string[], viewer: AdminViewerContext, languageCode: string): Promise<Map<string, string>>;
  /** Which of these ids no longer exist (deleted). */
  missing(ids: readonly string[]): Promise<Set<string>>;
  /** Former keys the owner keeps (products, blog) for the read-only list and export; empty for others. */
  formerAddresses(channelId: string | null, cursor: string | null, limit: number): Promise<FormerAddressPage>;
  /** tracksMoves only: current addresses of these ids, plus — with includeDependents — every entity whose address depends on them. */
  addressesOf?(ids: readonly string[], options: { includeDependents: boolean }): Promise<TrackedAddress[]>;
  /** tracksMoves only: every current address on the channel, paged, for the periodic reconcile. */
  listAddresses?(channelId: string, cursor: string | null, limit: number): Promise<{ items: TrackedAddress[]; next: string | null }>;
}
```

The two tracking methods and `labels` are the only optional members, and a source that declares
`tracksMoves` must implement both tracking methods — the registry refuses the registration otherwise,
and refuses a `labels` that is not a method (an interface-level rule, so `check:port-shape`'s refusal
of optional port methods does not apply: this is a contribution descriptor, not a port).

**Names (T159, ruling 2026-12-19).** A rule's `targetLabel` is the entity's name, which only its
owner has. `labels` answers it for the ids the calling administrator may see under the **owner's own
admin read rule** — the permission the owner's admin list needs — and `visibleToAdmin` and
`resolveKeys` apply the same rule, so a name, a visible id and a resolved key agree: `catalog:read`
plus the product visibility rules for a product (named by its Global name, one name in every
language), `cms.read` for a CMS page (named through `cmsLocalizedPage`), `blog.read` for a blog post
or category (its name in the language, else a name it has, else its slug). The owners read the
permission through `admin_roles`' `permissionService` (`listPermissions`, the wildcard included);
the system caller (`adminUserId: null`) sees everything. `url_redirects` asks `labels` once per
entity type present on a page (chunks of at most 100 ids) for list rows and `GET /rules/:id`
(`contracts/admin-api.md` §1); an absent owner's type is not listed, so it is not asked and its rows
carry no name. *Alternatives rejected*: reading names through each owner's own read port —
one `degrades-without` edge and one code path per type in `url_redirects`, the shape this section
rejects for addresses; letting `visibleToAdmin` keep "exists" for CMS pages and blog entities — an
administrator without `cms.read` or `blog.read` would read names the owner's own screens refuse
them.

Contributors: `catalog` (product; category through spec 214's
`categoryStorefrontPaths` / `listCategoryStorefrontPaths` / `classifyCategoryPaths`, every channel
where they answer, always `public`, `live` for every current key), `cms` (cms_page), `blog`
(blog_post, blog_category),
each from a contribution-only boot hook, `contributes-to` edge (catalog's existing shape for
`adminSearchProviderRegistry`). The registry enumerates only sources whose module is effectively
present; with `cms` off, CMS-page targets resolve to nothing (rule shown as "target unavailable",
not redirected), CMS paths are not classified, and CMS pages are neither reconciled nor purged
(R-8: absent means unknown) — the fail-closed answer.

**Rationale**: entity-agnostic (XIV) and open to #2668 without touching `url_redirects`; the owners
already have the batched reads this needs (`ProductUrlKeyReadService.effectiveKeys`,
`catalogProductAvailabilityPort`, `cmsLocalizedPage`, blog's `findCurrentKeyHolder` equivalents),
so each source is a thin adapter over existing services.

**Alternatives rejected**: *`url_redirects` resolves `catalogProductUrlKeyReadPort`,
`cmsPageReadPort` … directly* — one `degrades-without` edge and one code path per entity type in
`url_redirects`, closed to new types without editing it; *storing target paths instead of entities*
— reintroduces chains whenever an entity moves (the very defect products avoid).

## R-20 — Targets only some buyers may see: lazy resolution in the not-found branch

**Ruling** (2026-12-17, on review item B1; it replaces the "source-only resolve entries" part of
OQ-6): the public per-channel map holds only rules whose target an anonymous visitor can see, with
source and target, and no other rule in any form. A rule's source is sensitive whenever its target
is restricted — the former address of a restricted page as much as an old Magento path on a closed
B2B channel. Every other rule is resolved lazily, by path, in the not-found branch.

**Decision**:

1. **Two tiers at compile** (`contracts/storefront-map.md` §2). On an open channel a rule is
   **public** when its outcome is one an anonymous visitor may see: a path target, an allowed
   `https` target, a 410, or an entity target the source reports `public`. Every other enabled rule
   — a restricted or missing entity target, and on a closed channel **every** rule — goes to the
   **lazy set**, written to Redis under its own key and never served by any route. Missing targets
   go to the lazy set too (they answer `none` until the target is back), so a target going missing,
   becoming restricted or coming back changes only the lazy set, and the public revision — the hash
   of the public payload — does not move (review item 3).
2. **Closed channel**: the map endpoint answers the empty map, byte-identical (apart from
   `channelId`) to a channel with no rules. Rationale in `contracts/storefront-map.md` §1: one
   storefront code path, no status to misclassify, and the response does not even reveal that
   rules exist. The existing closed-store gate sends an anonymous visitor to sign-in with the old URL
   as the return address; after sign-in that URL misses the empty map, the route is about to answer
   404, and the lazy call (point 3) redirects the now signed-in visitor.
3. **Lazy call** (`contracts/storefront-map.md` §7). When a request has missed the public map and
   the category route, the product route, the blog route or the CMS catch-all is about to call
   `notFound()`, it calls `notFoundOrRedirect` instead. Signed-in visitors only — an anonymous
   visitor gets the plain 404 without a call, because the answer could only be `none`. The backend
   is asked **by path**, with the visitor's own session; it matches the lazy set, asks the owner's
   `visibleAddress` in the visitor's context for an entity target, and answers
   `redirect` / `gone` / `none`, with one `none` for every negative case.
4. **Cost and abuse**:
   - it runs only on would-be 404s, only for signed-in visitors;
   - the storefront keeps a 60 s, per-process negative cache keyed by
     `(channel, normalised path + query, visitorKey)` — `visitorKey` the session hash for a signed-in
     visitor, the constant `anonymous` for everyone else, so a negative answer is never shared
     between a signed-in visitor and anyone else (ruling R3, 2026-12-17); a positive answer is never
     cached;
   - the backend's limiter (60 per minute, burst 10, Redis-backed — the OQ-6 numbers) is keyed on
     the **visitor**, on **IP and session together** (re-review S1): every call spends from its
     session bucket, and also from its client-IP bucket when the IP was taken from a trusted proxy
     hop (`packages/platform/src/http/trusted-proxy.ts`; the storefront forwards `x-forwarded-for`
     as `storefront/lib/api/forms.ts:109` does, the deployment lists the storefront in
     `TRUSTED_PROXY_*`, and a proxy in front of the storefront sets the header); both must have room.
     It is never the storefront server's own address, so one shop is never one bucket (review item
     B2). Forged forwarded addresses still spend the session's bucket. An anonymous call answers
     `none` before the limiter; a junk session cookie is a session of its own and drains only its
     own bucket;
   - every answer is held to a floor sized from the measured p99 of the owners' `visibleAddress`
     (at least 50 ms), so "your target is hidden" and "no rule" do not differ by timing (residual
     risk in plan.md § Risks).
5. **Statuses** (R-13): a route component answers 308 for a permanent rule and 307 for a temporary
   one, and a lazy 410 is the plain 404. Lazy answers reach only signed-in visitors, so search
   engines never see the difference.
6. **Precedence**: every public rule precedes every lazy rule (`contracts/storefront-map.md` §3.1
   tier 0) — a request a public rule matches never reaches the lazy set. Consequences, stated rather
   than hidden: a lazy rule acts as "only when not found" whatever its `applies` value (it cannot
   hide a live page), which the validator warns about (`LAZY_RULE_OVER_LIVE_PAGE`) and
   the compiler flags (`lazy_only_when_not_found`); and a public rule lower in the old single order
   now wins over a lazy rule that would have outranked it, for every visitor alike.
7. **Sitemaps** (R-11; ruling R2, 2026-12-17): both sitemaps omit the sources of public rules and
   consider no lazy rule. Neither needs the hidden sources: a sitemap lists only live public pages,
   where a lazy rule never fires, and a live public page that is also a lazy rule's source is
   **listed in both** — it answers `200` to every visitor. The `LAZY_RULE_OVER_LIVE_PAGE` warning
   stays.
8. **Closed channels give up four things** (re-review S3; `contracts/storefront-map.md` §7.1a):
   an "always" rule over a live page never applies; a 410 answers 404; 301/302 answer 308/307; a
   rule on a file path never applies (the files branch calls no route helper). FR-022a and the
   module page say so.
9. **Tester**: simulate evaluates both tiers and reports a lazy hit as `restricted` (R-9); a live
   run, anonymous by design, reports such rows `restricted_not_checked`. **Hit counts**: a lazy
   redirect is counted by the backend when it answers.

**Oracle analysis.** The public map contains nothing about the lazy set — no source, id, count, or
revision movement. The lazy endpoint takes a path and answers `none` to every anonymous caller
without reading anything, so an anonymous prober learns nothing. A signed-in buyer learns a redirect
only when they may open its target, which is what browsing would show them; for a target hidden from
them the answer is the same `none` as for no rule, held to the same time floor. Rule ids never leave
the backend for lazy rules.

**Rationale**: the public map stays cheap and makes middleware matching possible (R-2); the rare
visitor-dependent decision moves to the one moment it is needed — a page that would otherwise be a
404 — the way the product page already resolves its own former keys per request (R-3).

**Alternatives rejected**:
- *Source-only resolve entries in the public map* (the OQ-6 design before this ruling): the
  source itself is sensitive — the former address of a restricted page, a closed B2B shop's old
  paths — and the map published it (review item B1).
- *A resolve call in the middleware for every request that misses the map*: a backend round trip on
  every page view, the cost R-2 exists to avoid.
- *Drop restricted targets*: signed-in B2B buyers lose redirects to their own catalogue.
- *Per-session or per-audience maps*: multiply compile cost and memory by the number of audiences
  and put organisation-dependent data in a storefront cache.
- *Calling the lazy endpoint from `app/not-found.tsx`*: it renders after the 404 status is
  committed, so a redirect there is a client-side hop.
- *Negative cache keyed by channel and path alone*: one buyer's `none` (target hidden from them)
  would hide another buyer's redirect for up to 60 s; the session hash in the key prevents it.
- *Limiter keyed on IP **or** session* (this design before re-review S1): with no proxy setting
  `X-Forwarded-For`, a buyer forging the header would get a fresh bucket per forged address.
- *Encrypting targets in the public map*: the key would have to be in the storefront, so it would be
  obfuscation, not protection.

## R-21 — Trailing slashes and Next's own redirects (review item B4; ruling R1)

**Decision**: set `skipTrailingSlashRedirect: true` in `storefront/next.config.js` and reproduce
Next's trailing-slash redirect in the middleware (`contracts/storefront-map.md` §4.0):
- for every request, module present or not, a path ending in `/` (other than `/`) is parsed and
  matched **without** its slash: the locale parse runs on it and the rule step matches it with its
  language, so `/x/` with a raw rule on `/x` **and** `/en/c/x/` with a language rule on `/c/x` each
  redirect in **one** hop (re-review S2). Only when no rule answers does the middleware send Next's
  own `308` to the path without the slash, with Next's `Refresh` header and body — immediately
  after the rule step, still before the outage gate, the closed-store check and the language
  redirect;
- `trailingSlashRedirect` is a pure function in the matcher module, its vectors taken from Next's
  behaviour on the pre-change storefront; SC-007's identity list carries trailing-slash variants
  (raw and language-prefixed), `/cms/…` variants (the `next.config.js` `redirects()` entry still
  runs before the middleware, so an entry reproducing the slash removal for that family precedes
  it) and `/`;
- an end-to-end test against `next start` proves `/x/` and `/en/c/x/` with rules answer one hop,
  and without a rule answer exactly what the pre-change storefront answered.

**Rationale**: `next@15.5.29` adds the internal redirect `/:path+/` → `/:path+` (308) for
`trailingSlash: false` in `dist/lib/load-custom-routes.js` and answers it in routing, before the
middleware, so a rule on `/x` reached as `/x/` cost two hops. The option exists precisely to let
middleware decide. A trailing slash is inside the one-hop promise (ruling R1), so the reproduction
must wait for the language-aware rule step rather than run before the locale parse.

**Repeated slashes and backslashes — ruled (R1, 2026-12-17): option A.** Next answers `//` and `\`
in a path with its own `308` (`normalizeRepeatedSlashes`, `dist/server/base-server.js` and
`dist/server/lib/router-utils/resolve-routes.js`) before the middleware, and no configuration turns
that off. The one-hop promise (FR-010, SC-004) therefore covers **case, trailing-slash, encoding and
query variants**; a repeated-slash or backslash variant takes Next's normalising hop and then the
rule's, both permanent.

**Optional hardening — option C** (documented on the module page and in quickstart §8): a
deployment that wants one hop for repeated slashes too collapses them at its reverse proxy or CDN
before the request reaches the storefront. With nginx in front of the standalone server:

```nginx
location / {
    # A request whose path holds "//" is forwarded with nginx's normalised URI, in which
    # merge_slashes (on by default) has collapsed the repeated slashes. Every other request
    # is forwarded exactly as the client sent it. "rewrite … break" inside "if" is one of
    # the uses nginx documents as safe.
    if ($request_uri ~ "^[^?]*//") {
        rewrite ^ $uri break;
    }
    proxy_pass http://storefront_upstream;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
}
```

Caveats, stated with the example: the storefront then serves a page at the collapsed address
instead of Next's `308` (its canonical link still names the one-slash address); backslashes are not
rewritten by this example — a CDN normalisation rule is needed for those; verify the result with the
tester's live mode before relying on it.

**Rejected**:
- **(B) A custom Node server** in front of Next that collapses slashes in `req.url`: a change to how
  every deployment and every client instance scaffolded from this tree runs the storefront, for
  malformed links rather than addresses an old platform published.

**Two hops this feature accepts** (spec 214 composition,
`specs/214-category-url-keys/contracts/ports-and-events.md` §6):
1. **Recompile window**: between a category key write and the recompile it triggers (seconds,
   through `category.url_keys.updated.v1`), a public rule's precomputed target may still be the
   previous effective path, which 214's route redirects once more. Bounded by the recompile.
2. **A trailing slash on an address a route redirects by itself** — `/c/<current but non-effective
   key>/` under 214, or a product's non-effective key today: the middleware's reproduced `308`, then
   the route's own `308`. Checked against re-review S2: S2 is about **rules**, which the middleware
   matches; these keys are not rules and the middleware does not know them, so the promise does not
   cover them. Making them one hop would need the middleware to know catalogue keys — the cost R-2
   avoids.

## Implementation notes — PR-1 (module core, Phases 1–3)

Decisions taken while implementing, where the plan left a choice open:

- **Error code rename.** `URL_REDIRECT_NOT_FOUND` collided in meaning with the catalogue's
  not-found codes and with the not-found log this feature adds; the shipped code is
  `URL_REDIRECT_RULE_NOT_FOUND`.
- **Natural key.** `natural_key_hash` is the SHA-256 of channel (`*` for all channels), language,
  match type, normalised source and query key, joined with a newline rather than a NUL byte, so the
  database check constraint can compute the same value with `chr(10)`. `source_path` is stored
  normalised with its case preserved, and the natural key is on that form; `source_path_folded`
  carries the case-folded form a case-insensitive channel matches (owner ruling OD-2, R-5 —
  corrected 2026-12-17: an earlier version of this note said the source was stored case-folded).
- **Placeholders until the compiler (PR-2).** A rule's `tier` is `none` and its `health` is
  `not_compiled` (or `disabled`); the list cursor is an opaque offset. *Superseded by PR-5a (T154):
  both are read from the last compile.* The graph check walks only the
  changed rules and the rules feeding their sources, loading rules per channel walked, and reads
  `url_redirects.case_sensitive` per channel (ruling Q4).
- **Entity labels.** `UrlAddressSource` has no "name" method, so `targetLabel` is the entity's
  current storefront address, given only when `visibleToAdmin` admits the id. *Superseded by PR-5a (T156): the address is
  `resolvedTarget`, and `targetLabel` is absent until a name read exists.*
- **`check-url`** reports `formerKey: null` — `classifyPaths` returns a classification, not an
  entity id. The product/blog `origin` filter lists nothing until those sources exist. *Superseded by
  PR-5a (T155): it lists the owners' former keys.*
- **Undo.** The rule Commands return `RevertRecord`s and the module exports `ruleRevertHandlers`;
  no undo route is added in PR-1, and the Commands are not marked `reversible` (R-15 amendment,
  ruling Q3).
- **`lockNaturalKeys(em, keys)`** (`services/natural-key.ts`) ships in PR-1, ahead of T125, because
  under OD-2 the unique index cannot see two case variants racing on a case-insensitive channel. It
  is R-22 §3 step 1's helper: one `pg_advisory_xact_lock` per distinct folded natural key, in
  ascending order of the lock key — the first 8 bytes, as a signed bigint, of
  `sha256('url_redirects:nk' ‖ '\n' ‖ folded key)`, where the folded key is joined exactly as
  `naturalKeyHash` joins the natural key (channel or `*`, language or `''`, match type, folded
  source, query key, newline-separated). Create and update (the new key and the one it leaves),
  the rules a flattening rewrites and bulk enable take it inside the Command's transaction, before
  the `url_redirects:rules` lock and the case-variant re-check on that transaction. PR-10's undo
  calls the same helper; the import and its revert do not (T082 ruling, R-22 §3 step 1); `backend/test/integration/url_redirects/concurrent-case-variants.test.ts`
  races `/Race` against `/race` in both orders.
- **Shape refusals** carrying a module code (regex source, pattern, target) answer `422` with that
  code rather than the generic `400 VALIDATION_FAILED`. An unknown sales channel answers
  `422 UNKNOWN_SALES_CHANNEL`.
- **Ports.** PR-1 provides no port, and so publishes no port interface either: `check:port-shape`
  refuses a `Container name:` that nothing registers. `UrlRedirectMapPort` is added to
  `contracts/url-redirects.ts` with T039, the read and command ports with T079. The storefront off-state probes (map, resolve, telemetry) arrive with
  those routes.
- **Error codes withdrawn until raised.** `URL_REDIRECT_TEST_HOST_NOT_ALLOWED`,
  `URL_REDIRECT_TEST_LIMIT_REACHED` and `URL_REDIRECT_IMPORT_NOT_REVERTIBLE` are not declared in
  PR-1 — `check:error-translations` refuses a declared code nothing raises. They return, with their
  `errors.*` sentences and routing-ledger entries, in the tester and import phases.
- **Setting descriptions** were shortened to the 120-character `check:text-budget`; the longer
  explanations live on the module's documentation page.
- **Bundle keyword allowlist.** `'301'` is allowlisted in
  `backend/test/unit/_i18n/registered-bundles-shape.test.ts` because the palette keywords name the
  status; drop it if Phase 7's copy stops doing so.
