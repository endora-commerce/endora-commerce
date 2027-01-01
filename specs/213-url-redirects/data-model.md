# Data model: URL redirects (feature 213)

All tables belong to the new module `url_redirects` and are created by its own migrations
(scaffolded with `pnpm --filter backend run migration:new -- --module url_redirects --name <slug>`;
no number is chosen by hand — `specs/conventions/module-migrations.md`). Every entity is
`@GlobalEntity()` (platform-global, research R-14) and is classified in the entity ledger.
Constraints and partial indexes are raw SQL in the migration, as `catalog` does for
`product_url_redirects`. No column is added to another module's table.

Migration plan (by ownership and dependency, not by number):
1. `url_redirects_init` — the seven tables of §1–§5a. Depends on nothing but `core` (the `sales_channels`
   kernel table is referenced by id only, no foreign key, as `product_url_redirects` does).
2. No data migration: product and blog former keys are not moved (research R-3).
3. `url_redirects_operations` — the table of §5b (owner ruling OD-1, research R-22), its own migration
   in its own PR (tasks.md Phase 13); depends only on `url_redirects_init`, in the same module, so
   the module's timestamps order it. Additive: no existing table changes.

## 1. `url_redirect_rules` — `UrlRedirectRule`

| Column | Type | Null | Notes |
| --- | --- | --- | --- |
| `id` | uuid PK | no | |
| `sales_channel_id` | uuid | yes | `null` = all channels |
| `language_code` | varchar(16) | yes | `null` = raw browser path (FR-003); set = logical path in that language |
| `match_type` | varchar(8) | no | `exact` \| `prefix` \| `pattern` |
| `source_path` | varchar(2048) | no | normalised (research R-5); for `pattern`, normalised literal parts with `*`/`**` |
| `source_path_folded` | varchar(2048) | no | `source_path` case-folded (research R-5 step 5): what a channel with `url_redirects.case_sensitive` off matches. The natural key stays on `source_path`, case preserved (owner ruling OD-2, 2026-12-17) |
| `source_query` | jsonb | yes | `match` query handling only: `[["key","value"], …]` sorted by key, normalised |
| `source_query_key` | varchar(512) | no | canonical string of `source_query` (`''` when none) — part of the natural key |
| `source_display` | varchar(2048) | no | as typed or imported, for display and export |
| `query_handling` | varchar(8) | no | `ignore` (default) \| `pass` \| `match` |
| `applies` | varchar(16) | no | `always` (default for manual/import) \| `if_not_found` (default for automatic) |
| `status_code` | smallint | no | 301 \| 302 \| 307 \| 308 \| 410 |
| `target_kind` | varchar(8) | no | `path` \| `url` \| `entity` \| `none` (410 only) |
| `target_path` | varchar(2048) | yes | `path`: begins with `/` + non-`/`, non-`\`; may hold `$1`–`$9` |
| `target_url` | varchar(2048) | yes | `url`: `https://<allowed host>/…` |
| `target_entity_type` | varchar(32) | yes | `entity`: a registered address-source type (research R-19) |
| `target_entity_id` | uuid | yes | `entity` |
| `keep_remainder` | boolean | no | `prefix` only: append the remainder after the prefix to the target path |
| `enabled` | boolean | no | default true |
| `origin` | varchar(16) | no | `manual` \| `import` \| `automatic` \| `not_found_log` |
| `import_id` | uuid | yes | the `url_redirect_imports` row that last created or changed it |
| `note` | varchar(500) | yes | |
| `hit_count` | bigint | no | default 0; telemetry (research R-15) |
| `last_hit_at` | timestamptz | yes | telemetry |
| `natural_key_hash` | char(64) | no | sha256 (hex) of the canonical natural key — see Constraints |
| `version` | integer | no | optimistic concurrency, `expectedVersion` on update; undo conflict check. **Not** bumped by the hit counters |
| `created_at`, `updated_at` | timestamptz | no | |

**Constraints**:
- Natural key unique **on its hash**: `unique (natural_key_hash)`, where the service computes
  `sha256(coalesce(sales_channel_id::text, '*') ‖ '\0' ‖ coalesce(language_code, '') ‖ '\0' ‖
  match_type ‖ '\0' ‖ source_path ‖ '\0' ‖ source_query_key)` and a `check` recomputes it in SQL
  (`encode(sha256(convert_to(…, 'UTF8')), 'hex')`), so a row whose hash disagrees with its columns
  cannot be written. A composite unique over the raw columns would exceed PostgreSQL's btree tuple
  limit (≈ 2 700 bytes) for a 2 048-character source with a 512-character query key.
- `check`: `status_code = 410` ⇔ `target_kind = 'none'`; exactly the target column of
  `target_kind` is non-null; `keep_remainder` only with `match_type = 'prefix'`;
  `source_query` non-null ⇔ `query_handling = 'match'` ⇔ `match_type = 'exact'`;
  `origin = 'automatic'` ⇒ `target_kind = 'entity'` and `language_code is not null`.
- Indexes: `(sales_channel_id)`, `(target_entity_type, target_entity_id)` (deletion, entity
  change → recompile), `(import_id)`, `(origin)`, `(last_hit_at)`, `(match_type, source_path_folded)`
  (case-variant lookups, OD-2).

**Hit counters are telemetry, written outside the entity** (research R-15): the maintenance worker
runs one raw statement per batch —
`update url_redirect_rules set hit_count = hit_count + $n, last_hit_at = greatest(last_hit_at, $t)
where id = $id` — through the connection, never through the entity manager, so `version` and
`updated_at` do not move and an operator's edit or an import undo never meets a spurious version
conflict.

**Validation (service, before the Command writes; errors in `contracts/admin-api.md` §5)**:
source rules FR-013 and research R-4 (incl. the regex-looking refusal, Ruling OQ-2); target rules FR-019/FR-020 and research R-6; the graph check
of research R-12; per-channel limits (100 000 rules, 1 000 `prefix`+`pattern`); the language must be
one of the channel's languages (for an all-channels rule: of any channel's); the entity must exist
(registry `missing`).

**State**: `enabled` true/false only. Derived (not stored) health, computed at compile and read from
`url_redirect_channel_states.warnings`: `in_force` (public map), `in_force_lazy` (lazy set —
answered only on a would-be 404 to a visitor who may see the target, research R-20),
`shadowed_by_live_page` (if_not_found over a live address), `shadows_live_page` (always over a live
address), `lazy_only_when_not_found` (an `always` rule in the lazy set over a live address: it cannot
hide the page), `target_moved` (a path target equal to an automatic rule's source; served in one hop,
research R-12 step 6), `automatic_overflow` (a channel-level warning, no rule id: the number of
moves the reconcile could not record because the channel is at its 100 000-rule cap; their known
rows are left unchanged so a later pass retries them, research R-8), `target_unavailable`, `target_missing`, `language_not_served`,
`channel_inactive`, `dropped_loop`, `unsafe_target`, `source_protected` (the source lies in an area
the storefront needs, protected since the rule was saved: the rule is in neither map). How a rule's tier and health are read from
the last compile, and `kept_by_owner` for the read-only former-key rows, is `contracts/admin-api.md` §1
(PR-5a, T154, T155).

## 2. `url_redirect_channel_states` — `UrlRedirectChannelState`

One row per sales channel that has ever compiled; the Redis map is the serving copy.

| Column | Type | Notes |
| --- | --- | --- |
| `sales_channel_id` | uuid PK | |
| `revision` | bigint | the public map's revision: increases only when `public_hash` changes |
| `public_hash` | char(64) | sha256 of the canonical public payload |
| `lazy_hash` | char(64) | sha256 of the lazy set (decides whether the lazy copy in Redis is rewritten; never served) |
| `compiled_at` | timestamptz | |
| `failed_since` | timestamptz null | since when the compile fails after its retries (T150); `null` once one succeeds. A row whose hashes are all zeros has never compiled |
| `rule_count` | integer | rules in force (public + lazy; admin only) |
| `exact_count`, `pattern_count`, `prefix_count` | integer | |
| `byte_size` | integer | serialised map size |
| `warnings` | jsonb | `[{ ruleId, code }]`, at most 1 000, then a truncated count |

## 3. `url_redirect_imports` — `UrlRedirectImport`

| Column | Type | Notes |
| --- | --- | --- |
| `id` | uuid PK | |
| `file_name` | varchar(255) | |
| `created_count`, `updated_count`, `deleted_count`, `unchanged_count` | integer | |
| `pre_state` | jsonb | the full rows the import updated or deleted, as they were (for undo) |
| `reverted_at` | timestamptz null | set by `url_redirect.import.revert` |
| `created_at` | timestamptz | actor is in the audit entry |

Retention: kept 180 days, then `pre_state` is cleared by the maintenance job (undo no longer
offered; documented).

## 4. `url_redirect_not_found_paths` — `UrlRedirectNotFoundPath`

| Column | Type | Notes |
| --- | --- | --- |
| `id` | uuid PK | |
| `sales_channel_id` | uuid | |
| `path` | varchar(512) | normalised, no query; `truncated` flag if longer |
| `truncated` | boolean | |
| `hits` | bigint | |
| `first_seen_at`, `last_seen_at` | timestamptz | |
| `dismissed_at` | timestamptz null | |
| `resolved_rule_id` | uuid null | set when a rule is created from it |

Unique `(sales_channel_id, path)`; index `(sales_channel_id, hits = 1, last_seen_at)` for eviction.
Bound (Ruling OQ-4): ≤ 20 000 rows per channel; at the bound the least recently hit rows are evicted,
rows with `hits = 1` before rows hit more often (`selectEvictions`, research R-10); ≤ 2 000 new paths
per channel per five-minute window; rows with `last_seen_at` older than the retention setting
(default 90 days) deleted. The row holds path, hits, first seen, last seen and the dismiss/resolve
markers — no personal data column exists.

## 5. `url_redirect_test_runs` / `url_redirect_test_results`

**Live runs only.** A simulate run is a read: it answers inline, persists nothing and runs no
Command (research R-9); its CSV is built in the admin from the inline result through `csvCell`.

`url_redirect_test_runs`:

| Column | Type | Notes |
| --- | --- | --- |
| `id` | uuid PK | |
| `sales_channel_id` | uuid | the channel whose own origin decides `base_kind` |
| `base_url` | varchar(512) | the channel's own storefront origin or an allow-listed origin |
| `base_kind` | varchar(12) | `own_origin` \| `allow_listed` (which guard applies) |
| `status` | varchar(12) | `queued` → `running` → `completed` \| `failed` \| `cancelled` |
| `total`, `passed`, `failed`, `errored` | integer | |
| `created_by_admin_user_id` | uuid | to list "my runs"; also in the audit entry |
| `created_at`, `finished_at`, `expires_at` | timestamptz | `expires_at` = created + 14 days |

`url_redirect_test_results`: `(run_id, row_number)` PK, `input_url`, `expected_url` null,
`first_status` smallint null, `hops` smallint, `final_url` varchar(2048) null, `final_status` null,
`outcome` (`pass` \| `fail` \| `loop` \| `too_many_hops` \| `left_allowed_hosts` \|
`restricted_not_checked` \| `error`), `error_code` null, `chain` jsonb (each hop: url, status).
Deleted with the run. `final_url` and every hop URL are remote values: the results CSV writes them
through `csvCell` (`packages/contracts/src/csv-cell.ts`).

## 5a. `url_redirect_known_addresses` — `UrlRedirectKnownAddress`

The last storefront address `url_redirects` observed for each tracked entity (research R-8), so a
move is detected by comparison and survives a lost event. Only entity types whose source declares
`tracksMoves` (category, cms_page; later landing pages) have rows.

| Column | Type | Notes |
| --- | --- | --- |
| `entity_type` | varchar(32) | |
| `entity_id` | uuid | |
| `sales_channel_id` | uuid | |
| `language_code` | varchar(16) | |
| `logical_path` | varchar(2048) | without language prefix |
| `path_hash` | char(64) | sha256 of `logical_path` (index-sized) |
| `observed_at` | timestamptz | |

PK `(entity_type, entity_id, sales_channel_id, language_code)`; index `(sales_channel_id,
language_code, path_hash)`. Not audited (a derived observation, like the compiled map); the
automatic rules it leads to are Commands. Rows of an entity type whose source is absent are left
untouched; rows of an entity the source reports `missing` are deleted with its automatic rules.

## 5b. `url_redirect_operations` — `UrlRedirectOperation` (owner ruling OD-1, research R-22)

One row per bulk delete of rules, written by the same `url_redirect.bulk_update` Command that
deletes them, holding what `url_redirect.operation.undo` restores. Platform-global
(`@GlobalEntity()`), like the rules it restores (research R-14; spec FR-043): rules are channel
configuration, not organisation data, so no tenant column exists or is needed. Classified in the
entity-classification ledger.

| Column | Type | Null | Notes |
| --- | --- | --- | --- |
| `id` | uuid PK | no | also the bulk delete's audit `objectId`, and the undo's |
| `kind` | varchar(16) | no | `bulk_delete`; a `check` allows only that value, so a second kind is a deliberate migration |
| `rule_count` | integer | no | rules the delete removed (1 – 1 000) |
| `revert_state` | jsonb | no | never returned by any route; `RevertRecord[]` (`@endora-commerce/platform/commands`), one per deleted rule: PR-1's `before: { version, row }` plus `before.telemetry: { hitCount, lastHitAt, createdAt }`, `after: { version: null }`. Never copied into an audit entry (audit-state.md §4) |
| `requested_by_admin_user_id` | uuid | yes | who deleted; `null` for a system actor. For "deleted by" in the list; the audit entry is authoritative |
| `restored_rule_ids` | uuid[] | no | default `'{}'`; every rule id this operation has restored, in any call. A retry considers only records whose id is not in it, so a rule restored and deleted again is never brought back (research R-22 §3 step 2) |
| `undo_status` | varchar(20) | no | `none` (default) \| `reverted` \| `partially_reverted` — computed over the **whole operation** from `restored_rule_ids` against `rule_count`, never from one call's `applyUndo` result (R-22 §3) |
| `undone_at` | timestamptz | yes | last undo that restored at least one rule |
| `undo_operation_id` | uuid | yes | links that undo's audited action, as the precedents do |
| `last_conflicts` | jsonb | yes | the last undo's conflicts — the union of the module's checks and `applyUndo`'s — `[{ ruleId, sourceDisplay, reason, details }]`, shown on the *Bulk deletions* page; `null` before any undo and after a full one |
| `expires_at` | timestamptz | no | `created_at` + 180 days |
| `created_at` | timestamptz | no | |

Indexes: `(created_at desc)` for the list; `(expires_at)` for the purge. No foreign key: the rules it
names are deleted when the row is written, and `requested_by_admin_user_id` is an id of the kernel's
admin users, held by id as `url_redirect_test_runs` holds its creator.

**Retention**: the daily `url_redirects.maintenance` job deletes rows with `expires_at < now()` by a
raw statement in batches of at most 500 rows (`delete … where id in (select id … where expires_at <
now() order by expires_at limit 500)`), repeated until a batch deletes fewer than 500 — retention, not an operator decision, so not a Command (audit-coverage ledger entry
with that reason, beside the test-run expiry). Not run while the module is off (the worker is
gated); nothing is deleted while off, and the window is not paused.

**Concurrency**: the undo loads the row with `PESSIMISTIC_WRITE`; two undos of one operation run one
after the other, and the second finds `reverted` (`409`) or retries only records never restored.
Against rule writers, the undo and every path that writes a natural key take
`pg_advisory_xact_lock` per folded natural key in ascending lock-key order (research R-22 §3 step 1),
so a concurrent create is either seen as `source_taken` or refused itself — the undo never meets
`23505`. **After** those natural-key locks the undo takes the rules' lock `url_redirects:rules`
(`pg_advisory_xact_lock(hashtextextended('url_redirects:rules', 0))`) for its graph check, the order
PR-1's save and bulk-enable paths use (`lockNaturalKeys`, then `lockRules`, in
`packages/modules/url_redirects/src/backend/services/rule.service.ts`), so no two writers take the
two kinds of lock in opposite orders. A restored rule's `natural_key_hash` is recomputed, never copied from `revert_state`
(owner ruling OD-2).

## 6. Redis keys (derived, not authoritative)

| Key | Content | Writer |
| --- | --- | --- |
| `url_redirects:map:<channelId>` | `{ revision, json }` public map (`contracts/storefront-map.md` §2) | compile worker |
| `url_redirects:lazy:<channelId>` | `{ hash, json }` lazy set — **never served** by any route | compile worker |
| `url_redirects:rl:resolve:session:<hash>` | token bucket of the resolve limiter per session — always spent | resolve route |
| `url_redirects:rl:resolve:ip:<addr>` | token bucket per trusted-proxy client IP — spent as well when present; a call needs room in both | resolve route |
| `url_redirects:reconcile-pending:<entityType>` | set of entity ids named by change events, drained by the reconcile job | change-event subscribers / reconcile worker |
| `url_redirects:reconcile-pending-channels:<entityType>` | set of channel ids whose every entity of the type may have moved (issue #2966); apart from the ids, because a worker of the release before reads each of those as an entity id | change-event subscribers / reconcile worker |
| `url_redirects:nf-quota:<channelId>:<window>` | hash: `trusted`, `direct`, `ip:<addr>` → new paths accepted | telemetry route |
| `url_redirects:nf:<channelId>` | sorted set path → hits since last flush | telemetry route |
| `url_redirects:nf-seen:<channelId>` | hash path → first/last seen | telemetry route |
| `url_redirects:hits` | hash ruleId → hits, `ruleId:last` → timestamp | telemetry route |
| channel `b2b:url_redirects:map-changed` | pub/sub `{ channelId, revision }` | compile worker |

Losing Redis loses at most five minutes of telemetry and forces a recompile on the next map read
(the API process compiles on a miss through the same job, de-duplicated).

## 7. Relationships

- Rule → sales channel: by id (kernel table), no FK; deactivated channel ⇒ rules inert.
- Rule → entity: `(target_entity_type, target_entity_id)` resolved through the address-source
  registry; no FK into another module's table (Principle I).
- Rule → import: `import_id`, set null when the import is purged.
- Operation → rules: by id inside `revert_state` only; a restored rule keeps its id. A restored rule's
  `import_id` is written only while that import row exists, otherwise `null` (research R-22 §4).
- Not-found path → rule: `resolved_rule_id`, set null if the rule is deleted.
- Known address → entity: `(entity_type, entity_id)` through the registry; no FK.
