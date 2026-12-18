---
'@endora-commerce/platform': minor
---

Issue #2672, issue #1961 — the code an aggregate-port caller names itself with (`options.source`) is recorded in its own audit-log column instead of the after-state, where it replaced a record field named `source`.

- New `Command.callerSource?: string`. The Command Bus records it as the entry's `callerSource` on every entry the Command writes (including one that holds only hook notes), refuses a value that does not match `aggregateCommandSourceSchema` with `422 VALIDATION_FAILED` before the Command runs, and does not hand it to child Commands. `RecordAuditInput.callerSource` and `AuditLogEntry.callerSource` carry it.
- New migration `Migration20261217T194428CoreAuditCallerSource` adds the nullable `audit_log_entries.caller_source varchar(64)` column. Existing entries are not rewritten.
- `withCallerOptions`, `assertCallerSource` and the `CallerOptions` type are exported from `@endora-commerce/platform/commands`. `withCallerOptions(command, { source, extensions })` returns the Command with `callerSource` and `extensions` set; it no longer wraps `run`, so a removal's `null` after-state stays `null`.
- `AuditLogService.record` and `recordWithin` refuse a `RecordAuditInput.callerSource` that does not match `aggregateCommandSourceSchema` with the same `422 VALIDATION_FAILED`, before anything is created or persisted; `null` and an absent value are recorded as before.
