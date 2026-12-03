---
"@endora-commerce/platform": patch
---

`module:status` builds the migration catalogue only for an output that shows it (issue #1939): one
module asked for by id, or `--json`. A plain `module:status`, with or without `--filter`, no longer
calls `OperatorRuntime.migrations` or reads the migrator's executed list.

When the catalogue or the executed list cannot be read, the module table is still printed and the
command still exits 0. The error goes to stderr as `[migrations] <message>`; one module by id shows
`MIGRATIONS  (could not be read: <message>)` under its row, and `--json` leaves `migrations` off
every row. Before, the whole output was replaced by a `[status]` error.
