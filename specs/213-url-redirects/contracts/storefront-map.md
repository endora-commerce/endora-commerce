# Contract: the storefront map, the matcher, telemetry, the middleware step and lazy resolution

Two tiers (ruling of 2026-12-17 on B1, which replaces the "source-only resolve entries" part of
OQ-6; research R-20):

- the **public map** holds only rules whose outcome an anonymous visitor may see, with source and
  target. No other rule appears in it in any form — no source, no rule id, no marker;
- every other rule is in the **lazy set**, which never leaves the backend. It is consulted only
  when a request has missed the public map and a storefront route is about to answer 404 (§7).

## 1. `GET /api/v1/storefront/url-redirects/map`

- Public storefront route registered with `config: { salesChannelAccess: 'open' }` (as `seo`'s
  `robots-policy` route is), because the middleware reads it before any session exists. Channel =
  the request's resolved sales channel (`x-sales-channel`, else the default channel, as every
  storefront call). An unresolved or inactive channel answers the empty map — fail closed
  (Principle XII).
- **A channel closed to anonymous visitors answers the empty map** — the same bytes, apart from
  `channelId`, as a channel with no rules. Chosen over "the endpoint answers nothing" (a 404 or a
  refusal) because:
  1. the storefront drops its map only on `503 MODULE_DISABLED` (below); a refusal would be one
     more status it has to classify, and misclassifying it would either keep a stale map or drop a
     good one;
  2. an empty map is indistinguishable from "no rules", so the response does not even reveal that
     the closed channel has rules, and its revision never moves (the revision follows the public
     payload's hash, §2);
  3. the existing closed-store gate in the middleware already sends anonymous visitors to sign-in;
     nothing in the map is needed for that.
- `200 { data: CompiledRedirectMap }` with `ETag: "<channelId>.<revision>"`,
  `Cache-Control: no-cache`, `Vary: x-sales-channel`; `If-None-Match` equal → `304`.
- Module off → `503` with code `MODULE_DISABLED` (gated route).
- **Storefront reader** (`storefront/lib/redirects/redirect-map.ts`, research R-7):
  - `200` → replace; `304` → keep;
  - `503` whose body code is `MODULE_DISABLED` → **drop** the channel's map (off means absent);
  - anything else — a transport failure, a timeout, `502`, `504`, a `503` without that code, a
    `404` from an older backend, an unparseable body — **keeps** the last known map, as
    `createChannelCache` keeps the last robots policy. A proxy's outage page must not switch every
    redirect off during the outage.

- **An automatic rule is answered from a recent copy** (`readRecentRedirectMap`). Before the
  middleware answers one, a copy older than 2 s is checked with the same conditional GET, within the
  stale refresh budget of `createChannelCache`; the decision is then taken again. The compile drops
  such a rule once a page is back at its source, and a copy up to 15 s old would send visitors from
  a live page to an address that is gone. When the backend does not answer in time, the copy
  answers. The answer is `private, no-store` (research R-13).

## 2. `CompiledRedirectMap` (format version 1)

Types exported from `@endora-commerce/contracts/url-redirect-matcher`; Zod schema
`compiledRedirectMapSchema` in `url-redirects.ts`; the storefront validates with a hand-written guard
held equal to the schema by a test. The same type, with `entityTargets`, is the backend-only lazy set
(§7); the public schema refuses `entityTargets`.

```ts
interface CompiledRedirectMap {
  formatVersion: 1;
  channelId: string;
  revision: number;                // changes only when the public payload's hash changes
  caseSensitive: boolean;
  notFoundLog: boolean;            // url_redirects.not_found_log_enabled for this channel (§4 stamps a header from it)
  allowedHosts: string[];          // hosts an absolute target may name (research R-6)
  languages: string[];             // channel languages, for language-scoped keys
  targets: string[];               // distinct target templates (path or https URL), index-addressed
  // Columnar rule table; index i describes one rule, in the total order of §3.1.
  rules: {
    id: string[];                  // rule ids (hit counting) — public rules only
    status: number[];              // 301 | 302 | 307 | 308 | 410
    target: number[];              // index into targets, -1 for 410
    language: (string | null)[];   // null = raw path rule
    query: number[];               // 0 ignore | 1 pass | 2 match
    keepRemainder: boolean[];
    // Entity targets are pre-resolved: for a language-less rule to the channel default language's
    // full browser path; for a language rule to the logical path (prefixed at match time).
  };
  exact: Record<string, number[]>;      // key → rule indexes in §3.1 order; key = normalised raw path,
                                         // or `${language}\u0000${logicalPath}` for language rules
  queryConditions: Record<number, [string, string][]>; // rule index → required params (match mode)
  prefixes: Record<string, number[]>;   // normalised prefix (raw or language-keyed) → rule indexes
  patterns: Record<string, number[]>;   // first literal segment (or language-keyed) → rule indexes
  patternSources: Record<number, string>; // rule index → normalised pattern
  // Indexes, ascending, of the rules with origin `automatic`; absent when there is none.
  automatic?: number[];
  // Lazy set only (never in the public payload): rule index → the entity to ask about.
  entityTargets?: Record<number, { entityType: string; entityId: string }>;
}
```

**Adding a member.** `isCompiledRedirectMap` accepts only the members it knows. From 0.117.0 on, a
new member of the map therefore needs a new `formatVersion`, or a reader that tolerates it released
before the backend that writes it.

**Which tier a rule goes to** (compiler, research R-20):

| Rule | Open channel | Closed channel |
| --- | --- | --- |
| path target, allowed `https` target, or 410 | public | lazy |
| entity target the source reports `public` on the channel | public, target pre-resolved | lazy |
| entity target the source reports `restricted` | lazy | lazy |
| entity target missing, not on the channel, or its owner module absent | lazy (it answers `none` until the target is back) | lazy |
| a path target equal to the source of an automatic rule whose entity is restricted (research R-12 step 6) | lazy | lazy |

Dropped from both tiers (reported in the channel state's `warnings`): disabled rules; `if_not_found`
rules whose source is currently a live address; rules whose language the channel does not serve;
an inactive channel's rules; one rule of each loop (research R-12, #3280); targets failing the safety check.

**The revision.** `revision` increases when — and only when — the sha256 of the canonical public
payload changes. A change confined to the lazy set (a restricted target moved, a hidden rule added,
a target became missing) leaves the public map byte-identical, so its ETag reveals nothing either.

**What the public payload never contains** (asserted by the compiler test over the serialised JSON):
any source, id, target or count of a lazy rule; any address of an entity anonymous visitors may not
see; on a closed channel, any rule at all.

## 3. The matcher (`@endora-commerce/contracts/url-redirect-matcher`)

```ts
function matchRedirect(map: CompiledRedirectMap, request: {
  rawPath: string;          // pathname as received
  search: string;           // '?a=b' or ''
  language: { code: string; logicalPath: string; prefix: string } | null; // from the locale parse
}): RedirectDecision | null;

type RedirectDecision =
  | { kind: 'redirect'; ruleId: string; status: 301 | 302 | 307 | 308; location: string }
  | { kind: 'gone'; ruleId: string }
  | { kind: 'entity'; ruleId: string; status: 301 | 302 | 307 | 308; entityType: string; entityId: string;
      languageCode: string | null; remainder: string; search: string }; // lazy set only (§7)
```

### 3.1 Precedence — the one total order

This is the **single** statement of precedence; FR-007, research R-4 and the vectors (T006) cite it.
Among the rules that match a request, the first in this order wins and no other rule is tried:

0. **Tier**: every public rule before every lazy rule. (Structural: the lazy set is consulted only
   after the public map missed and the page would be a 404, §7.)
1. **Scope**: a rule of the request's channel before an all-channels rule.
2. **Match type**: `exact` with a query condition, then `exact`, then `pattern`, then `prefix`.
3. **Specificity**, within the match type:
   - `exact` with a query condition: more required parameters first;
   - `pattern`: more literal segments first, then fewer wildcards, then `*` before a trailing `**`,
     then the longer normalised source;
   - `prefix`: more segments first (the longest prefix).
4. **Addressing**: a raw-path rule (no language) before a language rule.
5. **Age**: older `created_at` first.
6. **Identity**: lower rule id (lexicographic) first — never reached for two rules with the same
   natural key, which the unique index forbids, but it makes the order total.

The compiler sorts every bucket in this order, so the matcher takes the first entry that matches;
the order is never recomputed per request.

### 3.2 Algorithm

Normalise (research R-5); for each of [raw key, language key] look up `exact` (query-conditioned
entries checked against `queryConditions`), `patterns` in the first-segment bucket, and `prefixes`
at each segment boundary; collect the candidates and take the first in §3.1 order (each bucket is
already ordered, so this is a merge of at most three short lists). Then build `location`: the target
template with `$n` substituted, the remainder appended for `keepRemainder`, the language prefix
added for a language rule with a path target, the query composed per `query`; then
`validateTarget(location, map.allowedHosts)` — failure ⇒ `null`. Pure and synchronous; no `RegExp`
constructed from data.

**Captures keep the visitor's spelling.** Matching runs on the case-folded path (unless the channel
is case-sensitive), but `$n` substitutes the captured segment from the **case-preserved** normalised
path, at the same segment index: `/Shop/Bosch-X.html` against `/shop/*/*.html` captures `Bosch-X`,
not `bosch-x`. For a `*` with literal parts inside a segment (`p-*`), the capture is the original
segment minus the literal prefix and suffix lengths; if case folding changed that segment's length
(a few Unicode characters do), the folded capture is used. Each capture is percent-encoded per
segment.

Also exported: `normalizeRequestPath`, `normalizeSource`, `validateTarget`, `isRedirectSource`,
`trailingSlashRedirect` (§4.0), `TRACKING_PARAMETERS`, `PROTECTED_PATHS` (technical addresses never
matched: `/api`, `/_next`, `/robots.txt`, `/sitemap.xml`, `/llms.txt`, `/manifest.webmanifest`,
`/auth/federated/*`, `/service-unavailable`, `/gone`).

## 4. Middleware step (`storefront/middleware.ts`)

### 4.0 Trailing slash (research R-21)

`storefront/next.config.js` gains `skipTrailingSlashRedirect: true`. Without it Next answers
`/x/` with its own `308` to `/x` **before** the middleware runs, so a rule on `/x` would cost two
hops. The middleware therefore reproduces Next's own redirect for every request it does not
redirect by a rule:

- **What Next did** (`next@15.5.29`, `dist/lib/load-custom-routes.js`, `trailingSlash: false`): the
  internal redirect `/:path+/` → `/:path+`, permanent (`308`), query kept, `Refresh: 0;url=<dest>`
  header on a 308, body = the destination; applied to every path but `/`.
- `trailingSlashRedirect(pathname, search)` in the matcher module is that rule as a pure function;
  its vectors are taken from Next's behaviour on the pre-change storefront.
- **Order** (re-review S2): a request whose path ends in `/` (other than `/`) is carried through the
  middleware with the slash removed for **parsing and matching only**: the locale parse runs on it,
  and the rule step of §4.1 matches it with its language — so `/en/c/x/` with a language rule on
  `/c/x` redirects in **one** hop, as `/x/` with a raw rule on `/x` does. Only when no rule answers
  does the middleware send the reproduced `308` (to the path as received, minus the slash), and it
  sends it **immediately after the rule step** — still before the outage gate, the closed-store
  check and the language redirect, which is where Next's redirect used to sit relative to them. The
  files branch does the same with its raw match. No response other than a rule's can come before
  this point: the facts read joined by the map read never rejects (`createChannelCache`).
- **Unconditional**: it runs whether or not the module is present and whether or not the channel has
  a map — the configuration change is static, so SC-007's identity holds only if the reproduction
  always runs.
- **Config redirects run before middleware.** `next.config.js`' own `redirects()` (`/cms/:path*` →
  `/:path*`) still runs before the middleware. So that its trailing-slash family answers exactly as
  before, an entry reproducing Next's slash removal for that family is placed before it; the identity
  test includes `/cms/`, `/cms/x/` and `/cms/x/y/`.
- Paths outside the middleware matcher (`/_next/static/…`) no longer get Next's slash redirect;
  nothing addresses them with a trailing slash.
- **Repeated slashes and backslashes** are not affected by this setting: Next 15.5 answers them with
  its own `308` (`normalizeRepeatedSlashes`, `base-server.js` and `router-utils/resolve-routes.js`)
  before the middleware, with no option to turn it off. **Ruled (R1, 2026-12-17)**: the one-hop
  promise covers case, trailing-slash, encoding and query variants; a repeated-slash or backslash
  variant takes Next's normalising hop first and then the rule's. A deployment that wants one hop for
  those too collapses them at its reverse proxy or CDN — an optional hardening step, with an nginx
  example in research R-21 and on the module page.
- **Not a rule, not this module's promise**: a trailing slash on an address the storefront's own
  routes answer with a redirect — a product's or (spec 214) a category's non-effective key,
  `/c/<key>/` — gets the reproduced `308` and then the route's own redirect, two hops, exactly as a
  product's non-effective key does today. The middleware does not know those keys; the promise is
  about redirect rules.

### 4.1 Rules

1. Files branch (`!isDocumentPath`): read the map with the other facts; `matchRedirect` on the raw
   path only (`language: null`) — legacy image and download addresses can be redirected; a match
   answers the redirect (with the robots header), otherwise unchanged.
2. Documents: the map read joins the existing `Promise.all` (policy, reachability, identity, blog
   routing). Immediately after the locale parse and **before** the outage gate, the closed-store
   check and the language redirect:
   - `language` = the parse's render language and logical path; when the parse is a language
     redirect, the target is re-parsed (`targetOf`) so a language rule matches in one hop;
   - a `redirect` decision: `NextResponse.redirect(location, status)` with the caching headers of
     research R-13;
   - a `gone` decision: `NextResponse.rewrite('/gone', { status: 410 })` with `X-Robots-Tag: noindex`
     and the internal request header of §6;
   - every redirect or gone answered increments the in-process hit counter for `ruleId`.
3. No map for the channel, or an empty map (module on, no rules — ruling OQ-3; or a closed channel)
   ⇒ the rule step is skipped and the response is byte-identical to today's (SC-007). §4.0 still runs.

### 4.2 Request headers the middleware stamps

Every incoming request has these headers **removed** first, whatever their value, so a visitor can
never set them:

| Header | Set when | Read by |
| --- | --- | --- |
| `x-endora-not-found-log: 1` | the channel's map says `notFoundLog: true` | the not-found reporter (§5) — so the render runtime holds no copy of the map |
| `x-endora-gone: 1` | a `gone` decision rewrites to `/gone` | `app/gone/page.tsx` (§6) |

## 5. `POST /api/v1/storefront/url-redirects/telemetry`

- Body (≤ 64 KB): `{ hits: [{ ruleId, count, lastAt }] (≤ 2 000), notFound: [{ path, count, firstAt, lastAt }] (≤ 1 000), dropped?: number }`.
- `salesChannelAccess: 'open'`. Channel from the request scope; `ruleId`s not in the channel's
  current public map are ignored; paths are re-normalised and re-filtered server-side with the same
  `notFoundPathAdmissible` function the storefront uses (research R-10: logical path, reserved
  segments, `@`, secret-looking segments); answers `202` with no body. Module off ⇒ `503` (the
  reporter then stops until the map is back).
- **Quotas inside the five-minute window** (research R-10): a flush whose socket peer is a trusted
  proxy (the storefront, listed in `TRUSTED_PROXY_*`) and that carries no forwarded client address
  counts against the channel's 2 000 new paths only; any other caller is a **direct** caller, limited
  to 200 new paths per client IP per channel per window, and direct callers together to 500 per
  channel per window. Over a quota the paths are counted as dropped. Ordinary per-IP rate limit on
  top, like other public writes. **Without the storefront in `TRUSTED_PROXY_*`**, the backend cannot
  tell the storefront's flush from a direct caller, so it gets the direct quotas (200 new paths per
  window); the module page says so beside the resolve prerequisite (re-review nit).
- **Storefront side**: `storefront/lib/redirects/telemetry.ts`, one aggregator per runtime.
  The middleware's hit counts flush through `event.waitUntil` (`NextFetchEvent`); the not-found
  reporter, called by `notFoundOrRedirect()` right before `notFound()`, once per request and only
  when `x-endora-not-found-log` is present, and never for a 404 only the page number of a list caused
  (the log keeps no query, so it would list a page that exists), flushes through `after()` from `next/server`. Not by
  `app/not-found.tsx`: Next renders it into the payload of every page, the found ones included. Flush at most every 60 s; a failure drops the batch (counts
  are approximate, FR-035).

## 6. `/gone`

New storefront route `app/gone/page.tsx`: translated "This page no longer exists" with links to home
and search, `robots: { index: false }`. **It renders only when the request carries
`x-endora-gone: 1`** (stamped by the middleware's rewrite, §4.2); a request for `/gone` itself —
which the middleware stripped of that header — answers the ordinary not-found, with the module on
or off. `gone` is added to `RESERVED_TOP_LEVEL_SEGMENTS` and to the language-neutral segments;
`check:storefront-indexability` sees it as non-indexable. An existing CMS page with the slug `gone`
becomes unreachable at `/gone`; the upgrade note says so and how to find one.

## 7. Lazy resolution — `POST /api/v1/storefront/url-redirects/resolve` (research R-20)

### 7.1 Where the storefront calls it

Only in the **not-found branch**: a storefront route that is about to call `notFound()` for a
document path calls `notFoundOrRedirect(context)` (`storefront/lib/redirects/lazy-resolve.ts`)
instead. The call sites are the category route `app/(catalog)/c/[slug]/page.tsx`, the product route
`app/(catalog)/p/[slug]/page.tsx`, the blog route `app/blog/[[...slug]]/page.tsx` and the CMS
catch-all `app/(content)/[...slug]/page.tsx`, which receives every path no other route claims. A
static test lists every `notFound()` in a document route and requires the helper.

The helper:

1. **No signed-in customer session ⇒ plain 404, no call.** The backend's answer to an anonymous
   caller is `none` by construction: every lazy rule's outcome is one anonymous visitors may not see
   (on an open channel), and on a closed channel the middleware's closed-store gate has already sent
   an anonymous visitor to sign-in with the old URL as the return address. The backend enforces the
   same rule independently (§7.3).
2. **Negative cache** (ruling R3, 2026-12-17): a per-process LRU (≤ 5 000 entries, 60 s) keyed by
   `(channelId, normalised path + query, visitorKey)`, where `visitorKey` is `sha256(session
   cookie)` for a signed-in visitor and the constant `anonymous` for everyone else — so anonymous
   visitors share one key per channel and path, and a negative answer is **never** shared between a
   signed-in visitor and anyone else (another signed-in visitor or an anonymous one). The anonymous
   key's answer is `none` by construction (point 1), so it needs no call to fill it. A hit ⇒ plain
   404, no call. Positive answers are **never** cached.
3. Otherwise one call, 1.5 s timeout, forwarding the session cookie and the visitor's
   `x-forwarded-for` as received (the `storefront/lib/api/forms.ts` precedent). `none`, an error or a
   timeout ⇒ plain 404 (errors and timeouts are not cached).
4. `redirect` ⇒ `permanentRedirect(location)` (308) for a 301/308 rule, `redirect(location)` (307)
   for a 302/307 rule — a route component cannot answer 301 or 302. `gone` ⇒ the plain 404. Both are
   acceptable because a lazy answer is never given to an anonymous crawler (research R-20 §5).
   The routes keep no `loading.tsx` boundary, so the status is a real HTTP status, not a client-side
   hop; a test asserts it per route.

### 7.1a What a closed channel gives up (re-review S3)

On a channel closed to anonymous visitors every rule is in the lazy set, so it is answered only by
the helper above, for a signed-in visitor, on a would-be 404. Consequently, on a closed channel:
- an "always" rule over a live page never applies — the page is served;
- a 410 rule answers the ordinary 404;
- a 301 rule answers 308, and a 302 rule answers 307;
- a rule on a **file** path (an image, a download) never applies — the middleware's files branch
  calls no route helper.

FR-022a states these, the module page says so, and T056a tests them.

### 7.2 Request and answer

- Ordinary storefront channel access (not `open`): on a closed channel an anonymous caller is refused
  before the handler runs.
- **Body** (`urlRedirectResolveRequestSchema`, ≤ 4 KB): `{ path: string (≤ 2 048, the raw request
  path), search: string (≤ 1 024), language: { code, logicalPath, prefix } | null }`.
- **Answer**: always `200` with `Cache-Control: private, no-store`:
  `{ kind: 'redirect', status, location }` | `{ kind: 'gone' }` | `{ kind: 'none' }`. `none` is the
  **single** answer for: no lazy rule matches; the target is hidden from this visitor; the target is
  missing; the caller is anonymous; the caller is over the rate limit. No other status code, no
  error code, no field that differs.
- **Response time floor**: every answer is sent no earlier than a floor after the request was
  received, so "a rule matched but its target is hidden from you" is not distinguishable by timing
  from "no rule". The floor is **sized from the measured p99 of the owners' `visibleAddress`**
  (bench T040b; at least 50 ms), recorded with the measurement, and re-measured when a source
  changes (re-review nit). The residual is in plan.md § Risks.
- Module off ⇒ `503` (the helper treats it as `none`).

### 7.3 What the backend computes

1. No authenticated customer session ⇒ `none`, without reading anything.
2. Rate limit (§7.4); over ⇒ `none`.
3. `matchRedirect` over the channel's **lazy set** (Redis `url_redirects:lazy:<channelId>`, never
   served). No match ⇒ `none`.
4. An `entity` decision ⇒ the source's `visibleAddress(visitorContext, entityId, languageCode)`;
   `null` ⇒ `none`; else the location is composed (remainder, query per the rule's mode) and checked
   with `validateTarget` against the channel's storefront hosts.
   A `redirect`/`gone` decision (closed channel's path, URL and 410 rules) is answered as it is —
   the caller passed the channel's access check.
5. A redirect or gone answered increments the rule's hit counter in Redis directly.

### 7.4 Rate limit (OQ-6 numbers, confirmed 2026-12-17; key per the B1 ruling)

- One limiter for the whole route, 60 requests per minute with a burst of 10, Redis-backed so it
  holds across API processes.
- **Keyed on the visitor, never on the storefront server — on IP *and* session** (re-review S1). A
  call proceeds only if **every** applicable bucket has room:
  - **always** the session bucket (`sha256` of the session id) — every call that reaches the limiter
    has one, because anonymous calls are answered before it (§7.3 step 1);
  - **and**, when present, the client-IP bucket: the client IP **only** when the platform's
    trusted-proxy resolution (`packages/platform/src/http/trusted-proxy.ts`) took it from a forwarded
    hop — the request's socket peer is a configured trusted proxy (`TRUSTED_PROXY_ADDRESSES` /
    `TRUSTED_PROXY_HOPS` lists the storefront server) and `request.ip` differs from the peer.

  A signed-in buyer who forges `X-Forwarded-For` values therefore still spends one session bucket;
  a buyer rotating sessions from one real address still spends one IP bucket.
- **Deployment prerequisites**, stated on the module page and in the upgrade note:
  1. the storefront server is listed in `TRUSTED_PROXY_*`; without it only the session bucket
     applies (still per visitor) — and the storefront's own telemetry flush counts as a **direct**
     caller (§5), limited to 200 new paths per window;
  2. a reverse proxy in front of the storefront **sets** `X-Forwarded-For` (overwrites or appends the
     client's address), because the storefront forwards the header as received; without one, the
     IP bucket is keyed on whatever the client sent, and the session bucket is what limits.
- Because the call happens only on would-be 404s, only for signed-in visitors, and behind a 60 s
  negative cache, an ordinary buyer does not approach the limit.

## 8. Not-found eviction (Ruling OQ-4)

Server-side only; listed here because the storefront's aggregator bound is part of it. The storefront
sends at most 1 000 distinct paths per flush; the backend accepts at most 2 000 new paths per channel
per five-minute window (with the direct-caller quotas of §5); the table holds at most 20 000 per
channel, evicting by `selectEvictions(rows, cap)` — least recently hit first, single-hit entries
before multi-hit ones (research R-10).
