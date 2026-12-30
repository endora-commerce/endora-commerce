# Data model: 223 project value, Organization roles, close reasons

Migrations are scaffolded with `pnpm --filter backend run migration:new -- --module <id> --name <slug>`
and registered with `pnpm --filter backend run composer:generate`. No number or timestamp is assigned
here. Each has a working `down()`. No new cross-module foreign key and no new manifest dependency.

## 1. `custom_field_definitions` — migration in `custom_fields` (PR-1)

| Column | Type | Rule |
| --- | --- | --- |
| `web_address` | `boolean not null default false` | `true` only with `value_type = 'text'`, held by the service |

`down()` drops the column. Stored values are untouched in both directions.

## 1a. Orders waiting to join — migration in `projects` (PR-2)

**`project_order_joins`**: `order_id uuid` primary key (no foreign key: another module's record), `created_at`,
`attempts integer default 0`, `next_attempt_at timestamptz default now()`, `settled_at timestamptz null`,
`outcome text null` (`linked`, `no_project`, `organization_mismatch`, `already_linked`, `no_source`,
`by_hand`, `given_up`), with
`check ((settled_at is null) = (outcome is null))` and a partial index on `next_attempt_at` where unsettled. It holds
no Organization, number or amount. Rows are kept, so an order is considered once. A row is
settled or put off only `where settled_at is null`; `link_add` and `link_remove` of an order settle it in their transaction. `down()` drops the table; links
already made stay.

## 2. Organization roles — migration in `projects` (PR-3)

**`project_organization_roles`**: the columns and constraints of `project_roles` (`id`, `code` unique,
`name jsonb`, `default_name`, `is_system`, `archived_at`, `position`, `created_at`, `updated_at`).
**No row is seeded** (FR-027), so `is_system` is always `false`.

**`project_organizations`** gains `role_id uuid null references project_organization_roles(id) on delete
restrict`, with a partial index `where role_id is not null` for "is it in use".

`down()` drops the column, then the table: roles are lost, Organizations and links are kept.

Lifecycle of a role: active ⇄ archived; deleted only while no row names it.

## 3. Computed value — migration in `projects` (PR-4)

New columns on `projects`:

| Column | Type | Meaning |
| --- | --- | --- |
| `computed_amount` | `numeric(18,2) null` | the stored figure |
| `computed_currency` | `char(3) null` | its currency |
| `computed_source` | `text null` | `orders`, `quote`, or `null` for nothing to compute from |
| `computed_agreement` | `text null` | the quote's published agreement: `agreed`, `partial`, `none` |
| `computed_quote_request_id` | `uuid null` | the quote the figure comes from; the reach check of research R-1 asks for it |
| `computed_at` | `timestamptz null` | when the last stored read **began** |
| `value_retry_at` | `timestamptz null` | set after a failure: not tried before |
| `value_revision` | `integer not null default 1` | raised by whatever may change the figure |
| `computed_revision` | `integer not null default 0` | the revision the figure was computed at |

Constraints:

- `computed_source in ('orders','quote')`, `computed_agreement in ('agreed','partial','none')`;
- amount and currency are both null or both set;
- `computed_source is null` implies no amount; `computed_source = 'orders'` implies an amount;
- `computed_agreement` only with `computed_source = 'quote'`;
- `computed_quote_request_id` is set exactly when `computed_source = 'quote'` **and** there is an amount.

Source `quote` **without** an amount is the *awaiting* state: Quote Requests was off when the project was
computed (research R-4). It never arises otherwise, as quotes without an amount are passed over.

Indexes, all partial on `merged_into_project_id is null`: `((value_revision > 1) desc, id) where computed_revision <> value_revision`;
`(id) where computed_source = 'quote' and computed_amount is null`; `(computed_at nulls first)`.

Adding columns with constant defaults rewrites no table. Existing projects start **due** and are computed
only while the setting is on. `down()` drops the columns; manual values are untouched.

**Who writes them**: only the sweep, plus `value_revision` raised by the writers of research R-2, always in plain
SQL. None moves `version`, `configuration_version` or `updated_at`.

## 4. Override — migration in `projects` (PR-6)

`projects.value_overridden boolean not null default false`, `check (not value_overridden or value_amount is not null)`, and the
trigger `projects_value_override_needs_amount`, `before insert or update`, which sets the flag to false when the amount is
null. The trigger runs before the check, so the version now deployed can clear an amount (research R-6).
It writes no history: the new code sets the flag itself and records it.

`down()` drops the trigger, its function, the check and the column: overridden projects return to automatic with the amount kept as
the manual value.

| From | Event | To |
| --- | --- | --- |
| automatic | `valueOverride: true` with an amount given or stored | overridden |
| overridden | `value` written | overridden, new amount |
| overridden | `valueOverride: false` | automatic, amount kept |
| overridden | `value: null`, or an empty choice in a merge | automatic, no manual value |
| either | the setting turned off or on | unchanged |

## 5. Close reasons — migration in `projects` (PR-5)

- **`project_win_reasons`**: the shape of `project_loss_reasons`. No row is seeded.
- **`project_close_loss_reasons`** (`project_id` → `projects` on delete cascade, `loss_reason_id` →
  `project_loss_reasons` on delete restrict), primary key on both, index on `loss_reason_id`.
- **`project_close_win_reasons`**: the same with `win_reason_id` → `project_win_reasons`.

- **Trigger** `projects_reopen_clears_close_reasons`: after an update of `state` on `projects`, when the new state is
  `open` and the old one is not, the project's rows of both join tables are deleted. It also covers a reopen by the
  version now deployed.

`projects.loss_reason_id` and `projects_loss_reason_check` are unchanged. The column holds the first
chosen reason in dictionary order; **every read is the join table union the column, for a project in state
`lost`** (win reasons: `completed`; research R-8), so no row is backfilled.

`down()` drops the trigger, its function and the three tables: each lost project keeps its first reason; win reasons are lost.

Rules held by the service: win reasons only on a completed project, loss reasons only on a lost one;
closing deletes what is there and inserts the chosen set; the trigger clears both sets on reopening.

## 6. `project_value_changes` (existing, no migration)

`ProjectValueState` gains optional keys:

| Key | PR | Content |
| --- | --- | --- |
| `organizationRole` | 3 | `{ name, defaultName }` of the role at that moment, or `null` |
| `organizationRoles` | 3 | for a create: the same per Organization id |

The computed amount is never written here (FR-016, FR-022).

## 7. Audit keys

Added to `PROJECTS_AUDIT_KEYS`, codes and ids only: `joinedFrom` (PR-2), `roleId` and
`organizationRoles` as id pairs (PR-3), `lossReasonCodes`, `winReasonCodes` (PR-5), `valueOverridden` (PR-6).
`withinReach` in `history-service.ts` must also drop, for an Organization out of the reader's reach, its
`organizationRoles` entries **and the role names stored beside them** (`organizationRole`, `organizationRoles`). It must run
after the stored values are joined, as it does today.

## 8. Declarations that follow

- Entities `ProjectOrganizationRole`, `ProjectWinReason` (`@GlobalEntity`), `ProjectCloseLossReason`,
  `ProjectCloseWinReason`, `ProjectOrderJoin` (`@RuleScoped`, as `ProjectStageAlertDelivery`) join the `entities` list in `P/index.ts`.
- `merge.participates` → `kept-on-loser`: `projectId` of both close-reason entities, disposition `kept`.
- `PROJECT_ACCESS_READERS`: an entry per new file that reads a rule-scoped table.
- `project-writer-completeness.test.ts`: every new writer of `projects`.

## 9. Setting

`projects.automatic_values`, boolean, default `false`, group `projects`, platform-wide. Declared `hidden: true` in PR-4;
PR-6 removes that, and the manifest reconciler updates the stored row on the next start
(`packages/platform/src/kernel/settings/manifest-reconciler.ts:441-444`).
