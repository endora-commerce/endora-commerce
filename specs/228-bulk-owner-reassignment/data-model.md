# Data model: Bulk change of the responsible person

Migrations are scaffolded (`pnpm --filter backend run migration:new -- --module <id> --name <slug>`), never numbered.
No foreign key crosses a module: record and administrator ids are plain `uuid`. Decisions: `research.md`.

## 1. `record_handovers` (new module; slice 5, substitution columns slice 11a)

All three entities are `@GlobalEntity()`: a run crosses organisations. No route returns a row directly; every read goes
through the participants' `visibleTo` (research R-19).

### `record_handover_runs`

| Column | Type | Notes |
| --- | --- | --- |
| `id` | uuid pk | Also the operation id |
| `kind` | varchar(16) | `handover`, `return`; check |
| `from_admin_user_id`, `to_admin_user_id` | uuid not null | check: different |
| `ordered_by_admin_user_id` | uuid null | Null only on a return started by the clock |
| `request_id` | uuid null | Unique with `ordered_by_admin_user_id` |
| `include_closed` | boolean not null default false | |
| `state` | varchar(16) | `pending`, `running`, `waiting`, `completed`; check |
| `lease_until` | timestamptz null | |
| `started_at`, `finished_at`, `notified_at` | timestamptz null | `notified_at` makes the bell entries once-only |
| `created_at` | timestamptz not null | |
| *slice 11a* `parent_run_id` | uuid null | Self-reference; unique where not null: one return per substitution |
| *slice 11a* `last_day` | date null | Only on `handover` |
| *slice 11a* `substitution_state` | varchar(16) null | `active`, `returning`, `returned`, `blocked`; null when permanent |
| *slice 11a* `version` | integer not null default 1 | Optimistic lock for a changed last day |

Indexes: `(state, lease_until)`, partial `(last_day) where substitution_state = 'active'`, `(created_at desc, id)`.

State of a run: `pending → running → completed`, or `running → waiting → running` while a return waits for a module.
There is no `failed`: a failing type is reported on the type, and the run completes. An expired lease lets another
worker continue a `running` run.

State of a substitution: `active → returning → returned`; `returning → blocked` when A is inactive; `active → returning`
early and `blocked → returning`, both by hand. The return run is inserted at the first start; a later start wakes it.
**Open** means `active`, `returning` or `blocked`: not a run state, but a filter of its own (`contracts/admin-api.md`
§2).

### `record_handover_run_types`

| Column | Type | Notes |
| --- | --- | --- |
| `run_id`, `record_type` | pk | |
| `owner_module_id` | varchar(64) not null | A type whose module is off is left out of a report |
| `position` | integer not null | The order of FR-017, fixed at confirmation |
| `state` | varchar(16) | `pending`, `running`, `waiting`, `done`, `stopped`, `failed`; check |
| `stop_reason` | varchar(32) null | `actor_lost_access`, `recipient_not_eligible`, `error` |

### `record_handover_items`

| Column | Type | Notes |
| --- | --- | --- |
| `id` | uuid pk | Time-ordered, for keyset paging |
| `run_id` | uuid not null | on delete cascade |
| `list_type` | varchar(64) not null | The type it is counted under |
| `record_type`, `record_id` | varchar(64), uuid | A followed opportunity is listed under quotes, so the two types can differ |
| `outcome` | varchar(16) | `moved`, `unchanged`, `skipped`, `kept_closed`, `arrived`, `baseline`; check |
| `reason` | varchar(48) null | Set exactly for `skipped`; check |
| `because_type`, `because_id` | varchar(64) null, uuid null | The opportunity a quote was listed for (FR-014); both or neither, check. The row is shown and counted only for a reader who may see both records (research R-5). Copied to the return's item. Never served |
| *slice 11a* `restore` | jsonb null | Read only by the participant; never served |
| *slice 11a* `return_run_id` | uuid null | Set when a return has dealt with the item |
| `created_at` | timestamptz not null | |

Unique `(run_id, record_type, record_id)`. Index `(run_id, list_type, outcome, id)`. Slice 11a adds
`(record_type, record_id) where outcome = 'moved' and return_run_id is null`, for overlapping substitutions.

`baseline` rows (research R-14) are never served or counted. No column holds a name, a number, a title or money
(FR-026). Rows are not deleted.

The restore state, per type:

| Type | `restore` |
| --- | --- |
| Quote, opportunity | `{ wasClosed, previousHolder }`; `previousHolder` is null for a quote under FR-014 |
| Organisation | `{ holders: [{ adminUserId, orderedAt }], recipient: { rowId, before: { orderedAt, ref } \| null } }` |
| Project | `{ wasClosed, holders: [{ adminUserId, roleIds }], recipient: { rowId, addedRoleIds, before: { roleIds, ref } \| null } }` |
| Task | `{ wasClosed, holders: [{ adminUserId, assignedAt }], recipient: { rowId, before: { ref } \| null } }` |

## 2. `organizations`

`organization_sales_rep_assignments`:

- slice 3: `ordered_at timestamptz not null default now()`. Backfill `ordered_at = created_at`. Index
  `(organization_id, ordered_at, id)`. `down()` drops the column.
- slice 11a: `handover_ref uuid null`.

## 3. `quote_requests` and `crm` (slice 11a)

`quote_requests` and `crm_opportunities` each get `handover_ref uuid null` and a trigger:

```sql
-- before update of assigned_admin_user_id, for each row
if new.assigned_admin_user_id is distinct from old.assigned_admin_user_id
   and new.handover_ref is not distinct from old.handover_ref then
  new.handover_ref := null;
end if;
```

A run sets the assignee and `handover_ref = <run id>` in one statement, so its own marker survives. A follow of a
paired opportunity sets no marker: the opportunity returns with its quote.

## 4. `tasks` (slice 11a) and `projects` (slice 11b)

`task_assignees.handover_ref uuid null` and `project_members.handover_ref uuid null`. No trigger: the row's id says
whether B has held the place since, and the marker only whether B leaves (research R-14).

## 5. When a record returns

| Type | B has held it since | B leaves |
| --- | --- | --- |
| Quote, opportunity | `handover_ref` = this run | always: A is the assignee again |
| Organisation, task | the row `recipient.rowId` exists | `before` is null and the row's `handover_ref` is this run |
| Project | the row `recipient.rowId` exists | as above, and no role is left after removing `addedRoleIds` |

If B stays, B's earlier place, roles and marker come back unless a later action set the marker. In that case the later
item's `recipient.before` takes this item's value, in the same transaction.

## 6. Audit state

| Command | Object | Keys |
| --- | --- | --- |
| `quote_request.assign`, `crm.opportunity.assign` | the record | as today, plus `operationId`, `substitutionId` |
| `projects.project.member_set`, `tasks.task.assignees_change` | the record | as today, plus the same two |
| `organization.sales_rep_replace` (new) | organisation | before `{ adminUserIds }`, after `{ adminUserIds, operationId, substitutionId }` |
| `record_handover.order` (new) | run | `fromAdminUserId`, `toAdminUserId`, `recordTypes`, `includeClosed`, `lastDay` |
| `record_handover.change_last_day`, `record_handover.start_return` (new) | run | `lastDay`, `substitutionState` |

Identifiers, codes, booleans and dates only. Claims, leases and progress are Commands with `skipAudit`.

## 7. Merge and deletion

- `record_handover_items.record_id` may name an organisation or a project that is merged later. The manifest declares
  the reference as `kept`, as `admin_notifications` does. The item stays with the archived record, and `visibleTo`
  leaves it out.
- A deleted record stays an item that no reader sees. A removed administrator stays an id and is shown as removed.
