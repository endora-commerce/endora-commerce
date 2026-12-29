# Contract: admin API (`url_redirects`)

Zod schemas live in `packages/contracts/src/url-redirects.ts` (Principle II) before any route.
Every route is registered through `ctx.routes` (gated on the module's effective presence; off ⇒
`503 MODULE_DISABLED`) and gated by `requireAdmin('<code>')` as its `preHandler`. Every write is
one Command (research R-15). Base path: `/api/v1/admin/url-redirects`.

## 1. Rules

| Method & path | Permission | Command | Notes |
| --- | --- | --- | --- |
| `GET /rules` | `url_redirects:read` | — | filters: `channelId` (uuid \| `all`), `languageCode`, `matchType`, `origin` (incl. `product`, `blog` for the read-only former keys), `statusCode`, `enabled`, `health`, `q` (source/target substring), `targetEntityType` + `targetEntityId`; sort `source`, `hits`, `lastHitAt`, `createdAt`; cursor pagination, 50 per page (max 200) |
| `GET /rules/:id` | `url_redirects:read` | — | includes `health` (from the last compile) and `resolvedTarget` per language |
| `POST /rules` | `url_redirects:write` | `url_redirect.create` | body `urlRedirectRuleInputSchema`; optional `confirmShadowing: true`, `flattenChains: true`, `notFoundEntryId`; `statusCode` omitted ⇒ `301` (FR-004) |
| `PATCH /rules/:id` | `url_redirects:write` | `url_redirect.update` | `expectedVersion` required; same options |
| `DELETE /rules/:id` | `url_redirects:write` | `url_redirect.delete` | not operator-undoable (amended 2026-12-17, research R-15); bulk delete gets an operator undo per owner ruling OD-1, specified in a separate amendment; refused `URL_REDIRECT_LOOP` when removing the rule would expose a loop (research R-12 amendment N1) |
| `POST /rules/bulk` | `url_redirects:write` | `url_redirect.bulk_update` | `{ ids: uuid[≤1000], action: 'enable' \| 'disable' \| 'delete' }`; `enable` meets a save's graph check, `disable` and `delete` the exposure walk of research R-12 amendment N1 — the whole batch refused, naming the cycle |
| `POST /rules/bulk/validate` | `url_redirects:read` | — | what a removal would leave behind, for its confirmation (T140): `{ ids: uuid[≤1000], action: 'disable' \| 'delete' }`; answers `{ warnings: Issue[] }`, today only `KEEP_REMAINDER_CHAIN_LEFT`; an unknown or switched-off rule leaves nothing; never refuses — a loop is refused by the write; writes nothing |
| `POST /rules/validate` | `url_redirects:read` | — | the form's live check: body as `POST /rules` (+ `id` when editing); answers `{ refusals: Issue[], warnings: Issue[], normalizedSource, resolvedTarget }`; writes nothing |
| `POST /rules/check-url` | `url_redirects:read` | — | `{ channelId, url }` → which rule (if any) matches, the redirect it gives, product/blog former-key matches, and whether the address is live |
| `GET /target-entity-types` | `url_redirects:read` | — | the entity types a rule's entity target may name (PR-5a, T157): `urlRedirectTargetEntityTypeListResponseSchema`, `{ data: [{ entityType }] }`, ordered by `entityType` — every type registered in the address-source registry whose contributing module is effectively present, so a type whose owner is switched off is not offered, and one a later module registers (spec 214's categories, landing pages) is, with no change here. The form reads it rather than listing types itself. Off ⇒ `503 MODULE_DISABLED` |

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
`importId`, `hitCount`, `lastHitAt`, `version`, `createdAt`, `updatedAt`, `health` (below), and for entity
targets `targetLabel` — the entity's name from its owner, **only when the caller may see it** (the
owner's admin read rule; otherwise absent, the address is shown instead; T159, below).

**The address of a target** (PR-5a, T156) is `resolvedTarget`: `[{ languageCode, location }]`.
`GET /rules/:id` carries it for every rule; a list row carries it for an **entity** target only — a
path or URL target is its own address — on rule rows and read-only former-key rows alike, whether
the caller may see the entity or not. For a path or URL target it is the target as stored. For an
entity target it is the entity's current storefront address on the rule's channel (an all-channels
rule: the list's channel, else the system-default channel), as its owner's address source answers
it: one entry for a language rule, in that language; one per language the entity has an address in
for a raw-path rule; each a browser path with the language's prefix. `location` is `null` where the
entity has no address on the channel (missing, unavailable, or its owner off).

`targetLabel` (T159, ruling 2026-12-19) is the entity's **name**, never an address, from its owner's
address source: the optional `UrlAddressSource.labels(ids, viewer, languageCode)` (research R-19)
answers names only for the ids the calling administrator may see under the owner's own admin read
rule — `catalog:read` and the product visibility rules for a product, `cms.read` for a CMS page,
`blog.read` for a blog post or category; the same rule the source's `visibleToAdmin` applies. The
service asks it **once per entity type present on a page**, in chunks of at most 100 ids (a page of
more than 100 rows of one type asks once per chunk), for list rows — rule rows and read-only
former-key rows — and for `GET /rules/:id`; a save's answer and the tester's matched rule carry no
name. The language asked for is, for `GET /rules/:id`, the rule's language, else the default language
of its channel (an all-channels rule: the system-default channel's); for a list page, the
`languageCode` filter, else the default language of the list's channel, else the system-default
channel's. The owner falls back to a name it has where it has none in that language; a product has
one Global name. `targetLabel` is **absent** when the owner is switched off (its source is not
listed), when its source has no `labels`, and when the id is hidden from the caller or missing.
`resolvedTarget` is unchanged by it.

**Tier and health** (PR-5a, T154) are read from the last compile of the rule's channel: the tier from
the rule ids of the two compiled maps, the health from the warnings stored on
`url_redirect_channel_states` (data-model.md §1). A channel rule is read on its own channel; an
all-channels rule on the channel the list is filtered by (`channelId=<uuid>`), else on the
system-default channel. In this order:

1. a disabled rule is `disabled` (tier `none`), compiled or not;
2. an inactive channel answers `channel_inactive` (tier `none`);
3. a rule whose source the storefront needs (`URL_REDIRECT_SOURCE_PROTECTED` refuses such a source on
   a save) answers `source_protected` (tier `none`), compiled or not;
4. a channel that never compiled, or a rule changed (`updatedAt`) after the compile read the rules,
   answers `not_compiled` (tier `none`) — a save's own response is therefore always `not_compiled`;
5. a rule in neither map answers the reason the compile dropped it (`language_not_served`,
   `unsafe_target`, `shadowed_by_live_page`, `dropped_loop`), else `not_compiled` — the stored
   warnings stop at 1 000 per channel;
6. a rule in a map answers its flag, the first of `target_missing`, `target_unavailable`,
   `shadows_live_page`, `lazy_only_when_not_found`, `target_moved`, else `in_force` (public map) or
   `in_force_lazy` (lazy set).

Reading the maps compiles a channel whose serving copy is missing, as the map route does
(data-model.md §6). The `health` filter accepts every value of `URL_REDIRECT_HEALTH`: `disabled` is a
column filter; any other value is computed over the rows the other filters leave, in the requested
order. One request reads at most **5 000** of those rows (`HEALTH_SCAN_WINDOW`; review of #2755,
nit 1) and the last compile once, for the filter and the answer alike, so a row always answers the
health it was filtered by. It answers the matches among the rows it read — `limit` of them, fewer,
or none — and a `nextCursor`, a position among those rows, while rows are left: a short or empty page
with a cursor means "keep going", not "no more". 5 000 is 25 pages of the largest page size, so a
common health fills a page in one request, and a channel at its 100 000-rule limit is read in at
most 20.

**Read-only former keys** (PR-5a, T155; research R-3). `origin=product` and `origin=blog` list the
former keys their owners keep, read through the address-source registry's `formerAddresses` of the
sources `catalog` (`product`) and `blog` contribute — never their tables — and nothing else; no other
origin value lists them. The response's `origin` is `urlRedirectListedOriginSchema` — the stored
origins (`URL_REDIRECT_ORIGINS`, unchanged) plus `product` and `blog`, marked `@extensible` — and each
row is shaped as a rule:

| Field | Value |
| --- | --- |
| `id` | a stable UUID derived from the entity type, channel, language and path — no rule's: `GET`, `PATCH` and `DELETE /rules/:id` answer `404 URL_REDIRECT_RULE_NOT_FOUND` |
| `salesChannelId`, `languageCode` | the former key's |
| `matchType`, `queryHandling`, `applies`, `statusCode` | `exact`, `ignore`, `if_not_found`, `308` — how the owner answers a former key: only when it is not a live key, with a permanent redirect |
| `source`, `sourceDisplay` | the logical path (`/p/<key>`, `/<blog prefix>/<key>`) |
| `target` | `{ kind: 'entity', entityType, entityId }` of the entity that keeps it |
| `enabled` | `true`; `note`, `importId`, `lastHitAt` `null`; `hitCount` `0`; `version` `1` |
| `tier`, `health` | `none` (no compile of this module holds it) and `kept_by_owner` (a value added to `URL_REDIRECT_HEALTH` for these rows only, marked `@extensible`) |
| `createdAt`, `updatedAt` | when the owner recorded the former key (`FormerAddress.createdAt`) |

The other filters apply to these rows as to rules (`channelId=all` lists none: every former key
belongs to a channel); the `sort` is not applied — the rows come in the owners' order, source by
source. The cursor carries the source and that source's own cursor. One request asks the sources
for at most **10** pages of 200 former keys (`FORMER_PAGES_PER_REQUEST`; review of #2755, nit 2):
`q`, `languageCode` and `targetEntityId` are applied to what the owners answer, so a selective one
would otherwise read every page in one request. A request that reaches the cap answers what it
found — fewer than `limit`, or none — with a `nextCursor` at the next page. Entity rows carry
`resolvedTarget` as rule rows do.

## 2. Imports (undo)

| Method & path | Permission | Command |
| --- | --- | --- |
| `GET /imports` | `url_redirects:read` | — |
| `POST /imports/:id/revert` | `url_redirects:write` | `url_redirect.import.revert` → `{ reverted: n, conflicts: [{ ruleId, reason }] }` |

The import itself runs through the import/export centre (`contracts/csv-format.md`).

## 2a. Bulk deletions (undo) — owner ruling OD-1, research R-22, FR-044

| Method & path | Permission | Command |
| --- | --- | --- |
| `GET /operations` | `url_redirects:read` | — newest first, cursor pagination, 50 per page (max 200); rows with `expires_at` in the past are not listed; `revert_state` is never returned |
| `POST /operations/:id/undo` | `url_redirects:write` | `url_redirect.operation.undo` |

**The bulk delete answers its operation.** `POST /rules/bulk` with `action: 'delete'` answers
`{ affected: number, operationId: uuid | null }` — `null` when no rule was deleted (nothing is
recorded then, as PR-1 already skips the audit). Additive to PR-1's `{ affected }`; `enable` and
`disable` answer `{ affected, operationId: null }`. The bulk delete's audit entry has the operation's
id as its `objectId`.

`urlRedirectOperationSchema` (a row of `GET /operations`):

```ts
{
  id: uuid,
  kind: 'bulk_delete',
  ruleCount: number,
  requestedByAdminUserId: uuid | null,
  requestedByName: string | null,         // T160, see §4; always present
  undoStatus: 'none' | 'reverted' | 'partially_reverted',
  undoneAt: string | null,                // ISO
  lastConflicts: UrlRedirectUndoConflict[] | null,
  expiresAt: string,                      // ISO
  createdAt: string,                      // ISO
}
```

`urlRedirectOperationUndoResponseSchema` (`200`):

```ts
{
  operationId: uuid,
  undoStatus: 'none' | 'reverted' | 'partially_reverted',
  restored: number,                       // rules restored by this call
  conflicts: UrlRedirectUndoConflict[],   // rules still not restored
}

type UrlRedirectUndoConflict = {
  ruleId: uuid,                           // the deleted rule's id
  sourceDisplay: string,                  // its source as typed — never a target label
  reason: 'source_taken' | 'changed_since_operation' | 'loop' | 'chain' | 'no_longer_valid',
  details?: {
    ruleId?: uuid,                        // source_taken: the rule that holds the natural key
    ruleIds?: uuid[],                     // loop, in cycle order
    chain?: uuid[],                       // chain
    code?: string,                        // no_longer_valid: the §5 code a save would answer today
  },
}
```

Rules of the undo (research R-22 §3): per rule, never overwriting; candidates are the records never
restored by this operation (a rule restored and deleted again is not brought back), taken in the
order `created_at`, `id`; natural keys are recomputed and checked as a save checks them on the rule's
channels (exact, or folded on a case-insensitive channel — owner ruling OD-2) against the rules in
force and the candidates accepted before; the graph check runs once; the limit admits candidates in
that order; `undoStatus` is computed over the whole operation (`reverted` only when every deleted
rule has been restored by some call). A `partially_reverted` operation may be undone again. The undo never flattens a chain and never confirms
shadowing (shadowing is not a refusal). Restricted administrators: the conflict list names a rule by
its source only; no target label is returned.

**Audit** (one entry, platform-global values allowed, `specs/conventions/audit-state.md` §5):
`action: 'url_redirect.operation.undo'`, `objectType: 'url_redirect_operation'`, `objectId` the
operation id; `stateBefore: { operationId, undoStatus }` (the status before this call);
`stateAfter: { operationId, undoOperationId, undoStatus, restoredRuleIds: uuid[], restoredCount,
conflictCount, conflicts: [{ ruleId, reason }] }` — ids and counts, not up to 1 000 full rule states
(the operation row holds them, and the bulk delete's entry recorded them).
Nothing is restored from the audit log (§4).

**Events**: when at least one rule was restored, `url_redirects.rules.changed.v1
{ salesChannelIds }` (the restored rules' channels, `null` if an all-channels rule is among them),
after commit — `contracts/events-and-ports.md` §1's "every rule Command" includes this one. Nothing
on rollback or when nothing was restored.

**Off-state (XVII)**: both routes are registered through `ctx.routes` and answer
`503 MODULE_DISABLED` while the module is off; the *Bulk deletions* page and the inline **Undo** are
absent with the module's admin surface; no operation row is deleted while off.

**Admin**:
- After a bulk delete, the rule list's inline status region (not a timed toast) reads
  `bulkDelete.done` with an **Undo** button (lucide `Undo2`, as the `custom_fields` form-layout
  editor), until the operator leaves the list or runs another bulk action. The result replaces the
  message: `bulkDelete.undone`, or `bulkDelete.undonePartly` with the conflicts listed by source and
  reason; focus stays on the status region.
- Sub-page *Bulk deletions* (`/url-redirects/deletions`, `url_redirects:read`; the **Undo** control
  shown only with `url_redirects:write`): when, who, how many, until when undoable, status, last
  conflicts; **Undo** on rows not `reverted`. Empty state `deletions.empty`.
- The bulk delete's confirmation dialog states the effect — visitors to the deleted addresses stop
  being redirected — and says the deletion can be undone for 180 days (`bulkDelete.confirm`).

**Strings** (`UR/i18n/en.json`, `UR/i18n/pl.json`, flat keys):

| Key | en | pl |
| --- | --- | --- |
| `bulkDelete.confirm` | Delete the selected redirects ({count})? Visitors to these addresses stop being redirected within a minute. You can undo this for 180 days under Bulk deletions. | Usunąć przekierowania ({count})? W ciągu minuty odwiedzający te adresy przestaną być przekierowywani. Możesz to cofnąć przez 180 dni w sekcji Usunięcia zbiorcze. |
| `bulkDelete.done` | Redirects deleted: {count}. | Usunięto przekierowania: {count}. |
| `bulkDelete.undo` | Undo | Cofnij |
| `bulkDelete.undoing` | Restoring… | Przywracanie… |
| `bulkDelete.undone` | Redirects restored: {count}. | Przywrócono przekierowania: {count}. |
| `bulkDelete.undonePartly` | Redirects restored: {restored}; not restored: {conflicts}. | Przywrócono przekierowania: {restored}; nie udało się przywrócić: {conflicts}. |
| `bulkDelete.undoFailed` | The deletion could not be undone. | Nie udało się cofnąć usunięcia. |
| `deletions.title` | Bulk deletions | Usunięcia zbiorcze |
| `deletions.empty` | No bulk deletion can be undone. | Brak usunięć zbiorczych do cofnięcia. |
| `deletions.column.createdAt` | Deleted | Usunięto |
| `deletions.column.requestedBy` | Deleted by | Usunięte przez |
| `deletions.column.ruleCount` | Redirects | Przekierowania |
| `deletions.column.expiresAt` | Undo possible until | Cofnięcie możliwe do |
| `deletions.column.status` | Status | Status |
| `deletions.status.none` | Not undone | Nie cofnięto |
| `deletions.status.partially_reverted` | Partly undone | Cofnięto częściowo |
| `deletions.status.reverted` | Undone | Cofnięto |
| `undoConflict.source_taken` | Another redirect now has this old address. | Inne przekierowanie ma teraz ten stary adres. |
| `undoConflict.changed_since_operation` | This redirect was restored and changed since. | To przekierowanie zostało przywrócone i od tego czasu zmienione. |
| `undoConflict.loop` | Restoring it would send visitors in a loop. | Przywrócenie spowodowałoby pętlę przekierowań. |
| `undoConflict.chain` | Restoring it would chain with another redirect. | Przywrócenie utworzyłoby łańcuch z innym przekierowaniem. |
| `undoConflict.no_longer_valid` | It would not be accepted if saved today. | Nie zostałoby dziś zapisane. |
| `errors.URL_REDIRECT_OPERATION_NOT_FOUND` | This bulk deletion does not exist or can no longer be undone. | To usunięcie zbiorcze nie istnieje lub nie można go już cofnąć. |
| `errors.URL_REDIRECT_OPERATION_ALREADY_UNDONE` | This bulk deletion has already been undone. | To usunięcie zbiorcze zostało już cofnięte. |

The `no_longer_valid` line is followed by the sentence of its `details.code` (`errors.*`), so the
operator reads why. Counts are `{count}`-style parameters, as in the module's other strings; both
languages put the number after a colon, so no sentence needs plural agreement.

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
| `GET /channels` | `url_redirects:read` | — per channel: revision, compiled at, counts, warnings (the compile warnings of data-model.md, `automatic_overflow` included), limits used, and `failedSince`, since when the compile fails after its retries (`null` once one succeeds, T150). Each warning is `{ ruleId, code, sourceDisplay, languageCode }`: the rule's source as written and its language (`null` for a raw-path rule), read from the rule as stored now, so the screen names the rule without a second request (designer review S12); all three are `null` on a channel-level warning, and `sourceDisplay` and `languageCode` are `null` for a rule deleted since the compile |

The two routes are separate so each `requireAdmin` is a literal the permission inventory reads.

**Administrator names (T160, owner ruling; the e-mail fallback is the coordinator's ruling).** A run
(`urlRedirectTestRunSchema`) answers `createdByName: string | null` beside `createdByAdminUserId` on
`GET /test-runs`, `GET /test-runs/:id`, `POST /test-runs/live` and `POST /test-runs/:id/cancel`;
§2a's operation answers `requestedByName` the same way. The name is "First Last", else the e-mail,
deleted administrators included, read through `admin_users`' `adminUserReadPort.findByIds` once per
answer — after the read, or after the Command commits, never inside a transaction. It is `null` when
the id is null, when `admin_users` is absent (a `degrades-without` edge in `nonBindingDependencies`,
not a dependency; presence is probed before the port is resolved) or when the id is unknown. The
Commands' results and audit state carry the id only. The admin's *Deleted by* resolves: a null id →
*Unknown*; the caller's own id → *You*; the name; otherwise the id. The *Tester* screen does not
show the author.

## 5. Error codes (manifest `errorCodes`, sentences in `i18n/{en,pl}.json` `errors.*`)

| Code | Status | When |
| --- | --- | --- |
| `URL_REDIRECT_RULE_NOT_FOUND` | 404 | unknown rule id, or an id that is not a UUID (`details.ruleId`) |
| `URL_REDIRECT_SOURCE_INVALID` | 422 | empty, `/`, not a path, too long, `.`/`..` segments, invalid encoding |
| `URL_REDIRECT_SOURCE_PROTECTED` | 422 | technical address, or a protected or reserved storefront area, behind a language prefix too (`details.segment`) |
| `URL_REDIRECT_SOURCE_TAKEN` | 409 | same natural key exists (`details.ruleId`) |
| `URL_REDIRECT_SOURCE_CASE_VARIANT` | 422 | another rule in force — stored, or saved or enabled in the same write — differs only in the case of its source, and a channel the rule covers is case-insensitive (owner ruling OD-2) (`details.ruleId`, `details.sourcePath` of that rule, `details.salesChannelIds` the case-insensitive channels) |
| `URL_REDIRECT_CASE_VARIANTS_EXIST` | 422 | a settings write would turn `url_redirects.case_sensitive` off on a channel whose rules in force differ only in case (owner ruling OD-2); answered by the settings route through the module's setting validator (`details.settingCode`, `details.salesChannelIds`, `details.groups`: `[{ salesChannelId, languageCode, matchType, sourcePathFolded, rules: [{ id, sourcePath }] }]`) |
| `URL_REDIRECT_SOURCE_REGEX_NOT_SUPPORTED` | 422 | the source looks like a regular expression (research R-4; Ruling OQ-2); the sentence names `*` and `**` and percent-encoding for literal characters (`details.token`) |
| `URL_REDIRECT_PATTERN_INVALID` | 422 | bad wildcard placement, > 8 wildcards, no leading literal |
| `URL_REDIRECT_TARGET_INVALID` | 422 | malformed path/URL, `$n` beyond the pattern's captures, missing target for non-410 |
| `URL_REDIRECT_TARGET_OFFSITE` | 422 | protocol-relative, backslash, non-https, host not allowed (`details.host`) |
| `URL_REDIRECT_TARGET_ENTITY_NOT_FOUND` | 422 | entity type not registered or entity missing |
| `URL_REDIRECT_LOOP` | 409 | `details.ruleIds` in cycle order, `details.sources` (`{ source, languageCode }[]`, each rule's source as written, in cycle order) and `details.sourceList` (the same joined, for the sentence); also on an update, a disable or a delete (single or bulk) that would expose a loop by taking a match away — including the loop a narrower rule closes once the rule answering for its address is gone (research R-12, amendment N1). A loop that was already in force, formed only by rules the write does not change, is refused all the same and carries `details.preexisting: true` and `details.code: 'preexisting'`, which picks the sentence `errors.URL_REDIRECT_LOOP.preexisting` (it says the loop already exists and names its rules) |
| `URL_REDIRECT_CHAIN` | 409 | `details.chain`; resend with `flattenChains: true` — except when `details.unflattenable` is set (`'keep_remainder'`: a keep-the-rest prefix followed by a non-prefix rule, research R-12 amendment N2) or the language branches disagree, which no flattening lifts |
| `URL_REDIRECT_SHADOWS_LIVE_PAGE` | 409 | `always` over a live address, unconfirmed; resend with `confirmShadowing: true` |
| `URL_REDIRECT_LIMIT_REACHED` | 422 | `details.limit` (`rules` 100 000 \| `patterns` 1 000) |
| `URL_REDIRECT_LANGUAGE_NOT_SERVED` | 422 | language not offered by the channel |
| `URL_REDIRECT_VERSION_CONFLICT` | 409 | `expectedVersion` stale |
| `URL_REDIRECT_TEST_HOST_NOT_ALLOWED` | 422 | the tester's base URL is neither the run channel's own configured storefront origin nor a host on `url_redirects.tester_allowed_hosts`, or an allow-listed host resolves to a private address the deployment does not list in `OUTBOUND_ALLOWED_CIDRS` |
| `URL_REDIRECT_TEST_LIMIT_REACHED` | 429 | a live run is already running for this administrator, two are running on the instance, or the list exceeds 10 000 addresses (`details.limit`) |
| `URL_REDIRECT_IMPORT_NOT_REVERTIBLE` | 409 | already reverted or pre-state purged |
| `URL_REDIRECT_BULK_CHANGE_IN_PROGRESS` | 409 | a writer could not take `url_redirects:rules` within its lock timeout (5 s) — an import or its undo holds it for its whole apply (T082 ruling); retryable |
| `URL_REDIRECT_OPERATION_NOT_FOUND` | 404 | unknown bulk deletion, or past its 180 days (§2a) |
| `URL_REDIRECT_OPERATION_ALREADY_UNDONE` | 409 | the bulk deletion's `undoStatus` is `reverted` (§2a) |

Warnings (in `validate` and dry runs, never refusals): `OVERRIDES_ENTITY_REDIRECT`,
`SHADOWED_BY_LIVE_PAGE` (if_not_found, inactive while the page lives), `TARGET_UNAVAILABLE`,
`PATTERN_TARGET_MAY_CHAIN`, `KEEP_REMAINDER_CHAIN_LEFT` (moving, switching off or deleting a rule
leaves a keep-the-rest prefix whose bare source reaches a non-prefix rule — the chain research R-12
amendment N2 refuses on a save, only reported for a removal; `details.ruleId`, `details.chain` and
`details.source`, the old address left; in a dry run on the row that removes or moves the rule, T140),
`LAZY_RULE_OVER_LIVE_PAGE` (the target is not public, so the rule is
consulted only on a would-be 404 and cannot hide the live page, research R-20 §6), `TARGET_MOVED`
(a path target equal to an automatic rule's source: served in one hop, better pointed at the entity,
research R-12 step 6), `LAZY_RULE_BEHIND_LANGUAGE_REDIRECT` (a rule with no language and an
unprefixed source that the compile can only put in the lazy tier, on a channel whose default
language is prefixed: the language redirect answers the address first, so the rule never applies;
`details.salesChannelId`, `details.prefixedSource`, `details.languageCode`; T153, ruling 2 on #2750), `TARGET_REPEATS_LANGUAGE_PREFIX` (a language
rule's path target that already starts with a language prefix, on a channel that adds the rule's own;
`details.salesChannelId`, `details.targetPath`, `details.languageCode`; #3263).

**Restricted administrators**: `targetLabel` is present only when the caller may see the entity
under its owner's admin read rule (§1, T159);
an entity picker lists only entities the caller may see; `GET /rules` shows a hidden entity target
as its address only. Import and export: `contracts/csv-format.md`.

## 6. Permissions and palette (manifest)

- `permissions`: `url_redirects:read` ("View URL redirects, the not-found log and tester runs"),
  `url_redirects:write` ("Create, import and delete URL redirects; run the tester against a
  storefront"), both with `adminRoles.permission.<code>` strings in en and pl.
- `actions` (Principle XVI): `open-url-redirects`, `new-url-redirect`, `open-not-found-log`,
  `open-redirect-tester` (targets and codes in research R-17), icon `Signpost`.
- Nav: one entry "URL redirects" (`requiredPermission: 'url_redirects:read'`) in the same group as
  SEO; sub-pages Rules, Not found, Tester, Imports, Bulk deletions (§2a).
