---
'@endora-commerce/platform': minor
---

`AuditRedactionPort.redact` takes two optional inputs, `subjectPersonalOrganizationId` and `networkDetailsOutsideTargets: 'subject-caused'` (#3585). With them, the IP address and the user agent are erased on every audit row the subject caused, on whatever record the row sits, by one rule: no administrator named as the actor, and the subject as the acting customer, as the impersonated customer, or as the customer actor of a `tenant.escape_hatch` row; or, on a row naming nobody, the subject's account or its personal organization. Rows beyond the named targets are found by equality on the subject's id, and on them only `ip_address` and `user_agent` are rewritten; their state, action, object and time stay byte-identical. This covers `tenant.escape_hatch` rows recorded from 0.102.0 until 0.116.0, rows a customer's own Commands recorded from 0.111.0 until 0.116.0, and rows written before 0.110.0, which name no acting customer. Either input is refused unless `subjectActorAccountId` is the subject; the personal organization must be one of the `organization` target's ids. Without them, `redact` behaves as before. `AuditRedactionResult` is unchanged, and `rowsChanged` counts both selections; the `audit.redacted` row gains `outsideTargets: { rowsInScope, rowsChanged }`. The redaction writes `audit_log_entries` only.

A new core migration adds the partial index `audit_log_entries_customer_network_idx`. It holds a `share` lock on `audit_log_entries` while it builds, so writes to that table wait; stop every API and worker process first. On a large table, build it beforehand under the same name, and the migration takes it over:

```sql
create index concurrently if not exists "audit_log_entries_customer_network_idx" on "audit_log_entries" ((coalesce(
  "actor_customer_account_id"::text, "impersonated_customer_account_id"::text,
  case when "action" = 'tenant.escape_hatch' and "state_after"->'actor'->>'kind' = 'customer' then "state_after"->'actor'->>'id' end)))
where "actor_admin_user_id" is null
  and ("actor_customer_account_id" is not null or "impersonated_customer_account_id" is not null or "action" = 'tenant.escape_hatch')
  and (("ip_address" is not null and "ip_address" <> '[erased]') or ("user_agent" is not null and "user_agent" <> '[erased]'));
```

A concurrent build that fails leaves an invalid index under that name: drop it and build it again.
