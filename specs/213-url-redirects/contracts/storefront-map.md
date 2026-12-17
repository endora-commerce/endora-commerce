# Contract: the storefront map, the matcher, telemetry and the middleware step

## 1. `GET /api/v1/storefront/url-redirects/map`

- Public storefront route registered with `config: { salesChannelAccess: 'open' }` (as
  `seo`'s `robots-policy` route is), because the middleware reads it for anonymous visitors of a
  store closed to them. Channel = the request's resolved sales channel (`x-sales-channel`, else
  the default channel, as every storefront call). An unresolved or inactive channel answers an empty
  map (`rules: []`) — fail closed (Principle XII).
- `200 { data: CompiledRedirectMap }` with `ETag: "<channelId>.<revision>"`,
  `Cache-Control: no-cache`, `Vary: x-sales-channel`; `If-None-Match` equal → `304`.
- Module off → `503 MODULE_DISABLED` (gated route). The storefront treats anything but 200/304 as
  "no map" and drops its cached map (research R-7) — except a transport failure (timeout, refused
  connection), which keeps the last known map, as `createChannelCache` keeps the last robots policy.

## 2. `CompiledRedirectMap` (format version 1)

Types exported from `@endora-commerce/contracts/url-redirect-matcher`; Zod schema
`compiledRedirectMapSchema` in `url-redirects.ts`; the storefront validates with a hand-written guard
held equal to the schema by a test.

```ts
interface CompiledRedirectMap {
  formatVersion: 1;
  channelId: string;
  revision: number;
  caseSensitive: boolean;
  allowedHosts: string[];          // hosts an absolute target may name (research R-6)
  languages: string[];             // channel languages, for language-scoped keys
  targets: string[];               // distinct target templates (path or https URL), index-addressed
  // Columnar rule table; index i describes one rule. Channel-specific rules precede all-channels rules.
  rules: {
    id: string[];                  // rule ids (hit counting)
    status: number[];              // 301 | 302 | 307 | 308 | 410
    target: number[];              // index into targets, -1 for 410
    language: (string | null)[];   // null = raw path rule
    query: number[];               // 0 ignore | 1 pass | 2 match
    keepRemainder: boolean[];
    // Entity targets are pre-resolved: for a language-less rule to the channel default language's
    // full browser path; for a language rule to the logical path (prefixed at match time).
  };
  exact: Record<string, number[]>;      // key → rule indexes, best first; key = normalised raw path,
                                         // or `${language}\u0000${logicalPath}` for language rules;
                                         // several entries only when query-matched rules share a path
  queryConditions: Record<number, [string, string][]>; // rule index → required params (match mode)
  prefixes: Record<string, number[]>;   // normalised prefix (raw or language-keyed) → rule indexes
  patterns: Record<string, number[]>;   // first literal segment (or language-keyed) → rule indexes, best first
  patternSources: Record<number, string>; // rule index → normalised pattern
}
```

Rules dropped at compile (not in the map): disabled; `if_not_found` whose source is currently a live
address; entity target unavailable to anonymous visitors or missing; language not served; channel
inactive; members of a loop; targets failing the safety check. Each appears in the channel state's
`warnings`.

## 3. The matcher (`@endora-commerce/contracts/url-redirect-matcher`)

```ts
function matchRedirect(map: CompiledRedirectMap, request: {
  rawPath: string;          // pathname as received
  search: string;           // '?a=b' or ''
  language: { code: string; logicalPath: string; prefix: string } | null; // from the locale parse
}): RedirectDecision | null;

type RedirectDecision =
  | { kind: 'redirect'; ruleId: string; status: 301 | 302 | 307 | 308; location: string }
  | { kind: 'gone'; ruleId: string };
```

Algorithm (research R-4, R-5): normalise; for each of [raw key, language key] look up `exact`
(query-conditioned entries first, checking `queryConditions`), then `patterns` in the first-segment
bucket, then `prefixes` at each segment boundary from longest to shortest — channel rules precede
all-channels rules because the compiler orders indexes so. Build `location`: target template with
`$n` substituted (each capture percent-encoded per segment), remainder appended for `keepRemainder`,
language prefix added for language rules with a path target, query composed per `query`; then
`validateTarget(location, map.allowedHosts)` — failure ⇒ `null`. Pure and synchronous; no RegExp
constructed from data.

Also exported: `normalizeRequestPath`, `normalizeSource`, `validateTarget`, `TRACKING_PARAMETERS`,
`PROTECTED_PATHS` (technical addresses never matched: `/api`, `/_next`, `/robots.txt`, `/sitemap.xml`,
`/llms.txt`, `/manifest.webmanifest`, `/auth/federated/*`, `/service-unavailable`, `/gone`).

## 4. Middleware step (`storefront/middleware.ts`)

1. Files branch (`!isDocumentPath`): read the map with the other facts; `matchRedirect` on the raw
   path only (`language: null`) — legacy image and download addresses can be redirected; a match
   answers the redirect (with the robots header), otherwise unchanged.
2. Documents: the map read joins the existing `Promise.all` (policy, reachability, identity, blog
   routing). Immediately after the locale parse and **before** the outage gate, the closed-store
   check and the language redirect:
   - `language` = the parse's render language and logical path; when the parse is a language
     redirect, the target is re-parsed (`targetOf`) so a language rule matches in one hop;
   - a `redirect` decision: if the store is closed to anonymous visitors and there is no session,
     the sign-in redirect is computed on the decision's location (as today for the language target);
     otherwise `NextResponse.redirect(location, status)` with the caching headers of research R-13;
   - a `gone` decision: `NextResponse.rewrite('/gone', { status: 410 })` with `X-Robots-Tag: noindex`;
   - every decision increments the in-process hit counter for `ruleId`.
3. No map for the channel ⇒ the step is skipped entirely (SC-007).

## 5. `POST /api/v1/storefront/url-redirects/telemetry`

- Body (≤ 64 KB): `{ hits: [{ ruleId, count, lastAt }] (≤ 2 000), notFound: [{ path, count, firstAt, lastAt }] (≤ 1 000), dropped?: number }`.
- `salesChannelAccess: 'open'`. Channel from the request scope; `ruleId`s not in the channel's current map are ignored; paths are
  re-normalised and re-filtered (protected and reserved areas) server-side; rate-limited per client
  IP; answers `202` with no body. Module off ⇒ `503` (the reporter then stops until the map is back).
- Storefront side: `storefront/lib/redirects/telemetry.ts`, one aggregator per runtime, flush at most
  every 60 s piggy-backed on a request, fire-and-forget (a failure drops the batch; counts are
  approximate, FR-035). The not-found reporter is called by `app/not-found.tsx` and skips when
  `url_redirects.not_found_log_enabled` is off for the channel (the flag rides in the map).

## 6. `/gone`

New storefront route `app/gone/page.tsx`: translated "This page no longer exists" with links to home
and search, `robots: { index: false }`. `gone` is added to `RESERVED_TOP_LEVEL_SEGMENTS` and to the
language-neutral segments; `check:storefront-indexability` sees it as non-indexable.
