# Data model: URL redirects (feature 213)

All tables belong to the new module `url_redirects` and are created by its own migrations
(scaffolded with `pnpm --filter backend run migration:new -- --module url_redirects --name <slug>`;
no number is chosen by hand — `specs/conventions/module-migrations.md`). Every entity is
`@GlobalEntity()` (platform-global, research R-14) and is classified in the entity ledger.
Constraints and partial indexes are raw SQL in the migration, as `catalog` does for
`product_url_redirects`. No column is added to another module's table.

Migration plan (by ownership and dependency, not by number):
1. `url_redirects_init` — the five tables below. Depends on nothing but `core` (the `sales_channels`
   kernel table is referenced by id only, no foreign key, as `product_url_redirects` does).
2. No data migration: product and blog former keys are not moved (research R-3).

## 1. `url_redirect_rules` — `UrlRedirectRule`

| Column | Type | Null | Notes |
| --- | --- | --- | --- |
| `id` | uuid PK | no | |
| `sales_channel_id` | uuid | yes | `null` = all channels |
| `language_code` | varchar(16) | yes | `null` = raw browser path (FR-003); set = logical path in that language |
| `match_type` | varchar(8) | no | `exact` \| `prefix` \| `pattern` |
| `source_path` | varchar(2048) | no | normalised (research R-5); for `pattern`, normalised literal parts with `*`/`**` |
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
| `version` | integer | no | optimistic concurrency, `expectedVersion` on update; undo conflict check |
| `created_at`, `updated_at` | timestamptz | no | |

**Constraints**:
- Natural key unique: `(coalesce(sales_channel_id, '00000000-0000-0000-0000-000000000000'),
  coalesce(language_code, ''), match_type, source_path, source_query_key)`.
- `check`: `status_code = 410` ⇔ `target_kind = 'none'`; exactly the target column of
  `target_kind` is non-null; `keep_remainder` only with `match_type = 'prefix'`;
  `source_query` non-null ⇔ `query_handling = 'match'` ⇔ `match_type = 'exact'`;
  `origin = 'automatic'` ⇒ `target_kind = 'entity'` and `language_code is not null`.
- Indexes: `(sales_channel_id)`, `(target_entity_type, target_entity_id)` (deletion, entity
  change → recompile), `(import_id)`, `(origin)`, `(last_hit_at)`.

**Validation (service, before the Command writes; errors in `contracts/admin-api.md` §5)**:
source rules FR-013 and research R-4 (incl. the regex-looking refusal, Ruling OQ-2); target rules FR-019/FR-020 and research R-6; the graph check
of research R-12; per-channel limits (100 000 rules, 1 000 `prefix`+`pattern`); the language must be
one of the channel's languages (for an all-channels rule: of any channel's); the entity must exist
(registry `missing`).

**State**: `enabled` true/false only. Derived (not stored) health, computed at compile and read from
`url_redirect_channel_states.warnings`: `in_force`, `in_force_resolve` (published source-only, research R-20), `shadowed_by_live_page` (if_not_found over a live
address), `shadows_live_page` (always over a live address), `target_unavailable`, `target_missing`,
`language_not_served`, `channel_inactive`, `dropped_loop`, `unsafe_target`.

## 2. `url_redirect_channel_states` — `UrlRedirectChannelState`

One row per sales channel that has ever compiled; the Redis map is the serving copy.

| Column | Type | Notes |
| --- | --- | --- |
| `sales_channel_id` | uuid PK | |
| `revision` | bigint | increases on every compile whose output differs |
| `compiled_at` | timestamptz | |
| `rule_count` | integer | rules in force |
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

`url_redirect_test_runs`:

| Column | Type | Notes |
| --- | --- | --- |
| `id` | uuid PK | |
| `mode` | varchar(8) | `simulate` \| `live` |
| `sales_channel_id` | uuid null | simulate: the channel whose map is used |
| `base_url` | varchar(512) null | live: the channel's own storefront origin or an allow-listed origin |
| `base_kind` | varchar(12) null | live: `own_origin` \| `allow_listed` (which guard applies) |
| `status` | varchar(12) | `queued` → `running` → `completed` \| `failed` \| `cancelled` |
| `total`, `passed`, `failed`, `errored` | integer | |
| `created_by_admin_user_id` | uuid | to list "my runs"; also in the audit entry |
| `created_at`, `finished_at`, `expires_at` | timestamptz | `expires_at` = created + 14 days |

`url_redirect_test_results`: `(run_id, row_number)` PK, `input_url`, `expected_url` null,
`first_status` smallint null, `hops` smallint, `final_url` varchar(2048) null, `final_status` null,
`outcome` (`pass` \| `fail` \| `loop` \| `too_many_hops` \| `left_allowed_hosts` \| `error`),
`error_code` null, `matched_rule_id` uuid null (simulate), `chain` jsonb (each hop: url, status).
Deleted with the run.

## 6. Redis keys (derived, not authoritative)

| Key | Content | Writer |
| --- | --- | --- |
| `url_redirects:map:<channelId>` | `{ revision, json }` compiled map (`contracts/storefront-map.md`) | compile worker |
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
- Not-found path → rule: `resolved_rule_id`, set null if the rule is deleted.
