# Contract: admin API (`url_redirects`)

Zod schemas live in `packages/contracts/src/url-redirects.ts` (Principle II) before any route.
Every route is registered through `ctx.routes` (gated on the module's effective presence; off ⇒
`503 MODULE_DISABLED`) and gated by `requireAdmin('<code>')` as its `preHandler`. Every write is
one Command (research R-15). Base path: `/api/v1/admin/url-redirects`.

## 1. Rules

| Method & path | Permission | Command | Notes |
| --- | --- | --- | --- |
| `GET /rules` | `url_redirects:read` | — | filters: `channelId` (uuid \| `all`), `languageCode`, `matchType`, `origin` (incl. `product`, `blog` for the read-only former keys), `statusCode`, `enabled`, `health`, `q` (source/target substring), `targetEntityType` + `targetEntityId`; sort `source`, `hits`, `lastHitAt`, `createdAt`; cursor pagination, 50 per page (max 200) |
| `GET /rules/:id` | `url_redirects:read` | — | includes `health`, `resolvedTarget` per language (from the last compile) |
| `POST /rules` | `url_redirects:write` | `url_redirect.create` | body `urlRedirectRuleInputSchema`; optional `confirmShadowing: true`, `flattenChains: true`, `notFoundEntryId`; `statusCode` omitted ⇒ `301` (FR-004) |
| `PATCH /rules/:id` | `url_redirects:write` | `url_redirect.update` | `expectedVersion` required; same options |
| `DELETE /rules/:id` | `url_redirects:write` | `url_redirect.delete` | not operator-undoable (amended 2026-12-17, research R-15); bulk delete gets an operator undo per owner ruling OD-1, specified in a separate amendment |
| `POST /rules/bulk` | `url_redirects:write` | `url_redirect.bulk_update` | `{ ids: uuid[≤1000], action: 'enable' \| 'disable' \| 'delete' }` |
| `POST /rules/validate` | `url_redirects:read` | — | the form's live check: body as `POST /rules` (+ `id` when editing); answers `{ refusals: Issue[], warnings: Issue[], normalizedSource, resolvedTarget }`; writes nothing |
| `POST /rules/check-url` | `url_redirects:read` | — | `{ channelId, url }` → which rule (if any) matches, the redirect it gives, product/blog former-key matches, and whether the address is live |

`urlRedirectRuleInputSchema` (summary):

```ts
{
  salesChannelId: uuid | null,
  languageCode: string | null,
  matchType: 'exact' | 'prefix' | 'pattern',
  source: string,                       // as typed; may include ?query for queryHandling 'match'
  queryHandling: 'ignore' | 'pass' | 'match',
  applies: 'always' | 'if_not_found',
  statusCode: 301 | 302 | 307 | 308 | 410,
  target:
    | { kind: 'path'; path: string; keepRemainder?: boolean }
    | { kind: 'url'; url: string }
    | { kind: 'entity'; entityType: string; entityId: uuid }
    | { kind: 'none' },                  // 410 only
  enabled: boolean,
  note?: string | null,
}
```

Response row (`urlRedirectRuleSchema`): the input fields plus `id`, `sourceDisplay`, `origin`,
`tier` (`public` \| `lazy` \| `none` — whether the last compile put the rule in the storefront's
public map, in the backend-only lazy set answered on a would-be 404, or in neither; research R-20),
`importId`, `hitCount`, `lastHitAt`, `version`, `createdAt`, `updatedAt`, `health`, and for entity
targets `targetLabel` — the entity's name from its owner's admin read **only when the caller may see
it** (product visibility rules; otherwise absent, the address is shown instead).

## 2. Imports (undo)

| Method & path | Permission | Command |
| --- | --- | --- |
| `GET /imports` | `url_redirects:read` | — |
| `POST /imports/:id/revert` | `url_redirects:write` | `url_redirect.import.revert` → `{ reverted: n, conflicts: [{ ruleId, reason }] }` |

The import itself runs through the import/export centre (`contracts/csv-format.md`).

## 3. Not-found log

| Method & path | Permission | Command |
| --- | --- | --- |
| `GET /not-found` | `url_redirects:read` | — (filters `channelId` required, `q`, `includeDismissed`; sort `hits` desc default, `lastSeenAt`) |
| `POST /not-found/:id/dismiss` | `url_redirects:write` | `url_redirect.not_found.dismiss` |

Promotion is `POST /rules` with `notFoundEntryId` (research R-10).

## 4. Tester and status

| Method & path | Permission | Command |
| --- | --- | --- |
| `POST /test-runs/simulate` | `url_redirects:read` | — **not a Command**: a read that persists nothing (research R-9). Body `{ channelId, rows: [{ url, expected? }] (≤ 10 000) }` or a CSV text; answers the per-row results inline, each with `tier` (`public` \| `lazy` \| `none`) |
| `POST /test-runs/live` | `url_redirects:write` | `url_redirect.test_run.create` — body `{ channelId, baseUrl, rows }`; answers `202` with the run id |
| `GET /test-runs`, `GET /test-runs/:id`, `GET /test-runs/:id/results.csv` | `url_redirects:read` | — live runs only; every cell of `results.csv` through `csvCell` (remote `final_url` and hop URLs included) |
| `POST /test-runs/:id/cancel` | `url_redirects:write` | `url_redirect.test_run.cancel` |
| `GET /channels` | `url_redirects:read` | — per channel: revision, compiled at, counts, warnings (the compile warnings of data-model.md, `automatic_overflow` included), limits used |

The two routes are separate so each `requireAdmin` is a literal the permission inventory reads.

## 5. Error codes (manifest `errorCodes`, sentences in `i18n/{en,pl}.json` `errors.*`)

| Code | Status | When |
| --- | --- | --- |
| `URL_REDIRECT_NOT_FOUND` | 404 | unknown rule id |
| `URL_REDIRECT_SOURCE_INVALID` | 422 | empty, `/`, not a path, too long, `.`/`..` segments, invalid encoding |
| `URL_REDIRECT_SOURCE_PROTECTED` | 422 | technical address or reserved storefront area (`details.segment`) |
| `URL_REDIRECT_SOURCE_TAKEN` | 409 | same natural key exists (`details.ruleId`) |
| `URL_REDIRECT_SOURCE_REGEX_NOT_SUPPORTED` | 422 | the source looks like a regular expression (research R-4; Ruling OQ-2); the sentence names `*` and `**` and percent-encoding for literal characters (`details.token`) |
| `URL_REDIRECT_PATTERN_INVALID` | 422 | bad wildcard placement, > 8 wildcards, no leading literal |
| `URL_REDIRECT_TARGET_INVALID` | 422 | malformed path/URL, `$n` beyond the pattern's captures, missing target for non-410 |
| `URL_REDIRECT_TARGET_OFFSITE` | 422 | protocol-relative, backslash, non-https, host not allowed (`details.host`) |
| `URL_REDIRECT_TARGET_ENTITY_NOT_FOUND` | 422 | entity type not registered or entity missing |
| `URL_REDIRECT_LOOP` | 409 | `details.ruleIds` in cycle order |
| `URL_REDIRECT_CHAIN` | 409 | `details.chain`; resend with `flattenChains: true` |
| `URL_REDIRECT_SHADOWS_LIVE_PAGE` | 409 | `always` over a live address, unconfirmed; resend with `confirmShadowing: true` |
| `URL_REDIRECT_LIMIT_REACHED` | 422 | `details.limit` (`rules` 100 000 \| `patterns` 1 000) |
| `URL_REDIRECT_LANGUAGE_NOT_SERVED` | 422 | language not offered by the channel |
| `URL_REDIRECT_VERSION_CONFLICT` | 409 | `expectedVersion` stale |
| `URL_REDIRECT_TEST_HOST_NOT_ALLOWED` | 422 | the tester's base URL is neither the run channel's own configured storefront origin nor a host on `url_redirects.tester_allowed_hosts`, or an allow-listed host resolves to a private address the deployment does not list in `OUTBOUND_ALLOWED_CIDRS` |
| `URL_REDIRECT_TEST_LIMIT_REACHED` | 429 | a live run is already running for this administrator, two are running on the instance, or the list exceeds 10 000 addresses (`details.limit`) |
| `URL_REDIRECT_IMPORT_NOT_REVERTIBLE` | 409 | already reverted or pre-state purged |

Warnings (in `validate` and dry runs, never refusals): `OVERRIDES_ENTITY_REDIRECT`,
`SHADOWED_BY_LIVE_PAGE` (if_not_found, inactive while the page lives), `TARGET_UNAVAILABLE`,
`PATTERN_TARGET_MAY_CHAIN`, `LAZY_RULE_OVER_LIVE_PAGE` (the target is not public, so the rule is
consulted only on a would-be 404 and cannot hide the live page, research R-20 §6), `TARGET_MOVED`
(a path target equal to an automatic rule's source: served in one hop, better pointed at the entity,
research R-12 step 6).

**Restricted administrators**: `targetLabel` is present only when the caller may see the entity;
an entity picker lists only entities the caller may see; `GET /rules` shows a hidden entity target
as its address only. Import and export: `contracts/csv-format.md`.

## 6. Permissions and palette (manifest)

- `permissions`: `url_redirects:read` ("View URL redirects, the not-found log and tester runs"),
  `url_redirects:write` ("Create, import and delete URL redirects; run the tester against a
  storefront"), both with `adminRoles.permission.<code>` strings in en and pl.
- `actions` (Principle XVI): `open-url-redirects`, `new-url-redirect`, `open-not-found-log`,
  `open-redirect-tester` (targets and codes in research R-17), icon `Signpost`.
- Nav: one entry "URL redirects" (`requiredPermission: 'url_redirects:read'`) in the same group as
  SEO; sub-pages Rules, Not found, Tester, Imports.
