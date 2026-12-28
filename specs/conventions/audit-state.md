# Audit state: what a Command may record (D-288, issue #470)

**Open this before writing a Command's audit state** — `capture` / `before` / `after` of a
Command outcome, or `stateBefore` / `stateAfter` of an `auditLog.record` / `recordWithin` call —
**or a record history that reads audit entries back.** One of the bodies `AGENTS.md` routes to;
it is the single home for this rule, so never restate it in `AGENTS.md` or in a tool-specific
pointer file.

Constitution XIII is the principle and is unchanged: every domain write is one Command and one
audit entry, committed together. This document narrows what that entry's before/after state may
hold. It does not change what the bus guarantees.

## The rule

**Owner decision 2026-10-27 (#470, option A).** The platform audit log (`audit_log_entries`) is a
platform-global table — `AuditLogEntry` is `@GlobalEntity()` and has no organization column — read
under one permission (`audit_log:read`) without Organization reach, by the global audit screen, the
`audit_logs read` CLI and any future export. So for a **tenant-scoped record**, meaning one whose
entity is `@OrgScoped`, `@CustomerScoped`, `@TransitivelyScoped` or `@RuleScoped`, its
`stateBefore` / `stateAfter` carry **names and structure, never values**.

This rule governs the state. The entry's columns beside it — the actor ids, `requestId`,
`ipAddress` and `userAgent` — follow §7 (#2502), not lists 1 and 2.

### 1. May be recorded

A closed list. The **shape** decides, not the business meaning:

- the ids of the audited record and of its own child rows; ids of platform-global records (admin
  users, sales channels, warehouses, API keys);
- ids of other records (any module, tenant-scoped or not) — a linked Order, a causing Order, a carry's
  source document: an id is an opaque reference that reveals nothing without reach to that record;
- an Organization id a record holds in a role other than its own anchor, which is an id of another
  record as above: a quote's payer (`payerOrganizationId`), and the Organizations a `@RuleScoped`
  record names (a Project's `organizationId` / `organizationIds`);
- the platform's own document numbers (`number`, `revisionNumber`). A reference another system
  gave the record is not one of them: it is a value, recorded by name in `changedFields`
  (`OrderExternalReference.reference`, #2505);
- code-shaped values: status, kind, mode, source and decision codes from a closed set, plus
  dictionary codes (not their labels);
- booleans, `version`, counts and lengths (`itemCount`, `lineCount`, `descriptionLength`);
- dates and timestamps;
- `changedFields` / `changedCustomFields`: the sorted names of what changed — including
  `extensions.<moduleId>.changedFields`, the names a command hook noted it wrote, which the
  Command Bus merges into the owner's entry and refuses unless each is a field name
  (`specs/176-command-hooks-outbox/` FR-020). A hook's notes force the entry: a Command that
  answers `skipAudit` while a hook noted a write still records one, with `stateBefore: null`
  and `stateAfter: { extensions }` only;
- an opaque id pointing to a row in the module's own value store (`valueChangeId`).

**Which records have a tenant anchor.** Only an `@OrgScoped` or `@CustomerScoped` record has a
single anchor: its own `organizationId` / `customerAccountId`, which §2 excludes. A `@RuleScoped`
record has none; the Organization ids it names are ids of other records under this list. The
ids-of-other-records bullets never reach the audited record's own `organizationId` or
`customerAccountId`: a quote request records neither, even beside its `payerOrganizationId`, and
names a change of either in `changedFields`.

### 2. Must not be recorded

- free text of any length: titles, names, descriptions, notes, reasons, messages, file names,
  event names, tag labels;
- money and quantities: amounts, prices, totals, limits, multipliers, credited sums;
- custom-field values (their keys go in `changedCustomFields`);
- personal data: e-mail, phone, tax id, address lines;
- the **tenant anchor**: `organizationId` / `customerAccountId` of the record being audited — its
  own, whatever other Organization ids it also holds (§1 says which records have one). A move
  between tenants is recorded as `changedFields: ['organizationId']`.

**Anything not in list 1 counts as list 2.** A new field is excluded until somebody classifies it
on purpose.

### 3. A record history that shows values

A history that shows values (before → after) reads them from a store the module owns, never from
the audit row. The store:

- is classified like the record (a child of an `@OrgScoped` record is
  `@TransitivelyScoped` under it), never `@GlobalEntity` — the stores that were classified global
  are classified under their record by #2501. `customer_account_value_changes` is `@CustomerScoped`,
  as every child of an account is: its rows are one person's, so its filter, unlike
  `@TransitivelyScoped`, also keeps them from another member of the same Organization;
- has one row per Command that changed a value;
- is written **in the same Command** — the same transaction, so the bus's "one unit" covers it and a
  rolled-back Command leaves neither the row nor the audit entry;
- is read only after the record has been loaded through the module's scoped access path, and only
  by that record's id. `@TransitivelyScoped` attaches no query filter, so this bullet, not the
  classification, is what keeps another tenant's history out of the reply.

The audit entry names the fields and carries the store row's id as `valueChangeId`. Precedents:
`project_value_changes` (`specs/163-projects-and-tasks/`, T145), `organization_value_changes`
(#1031) and `customer_account_value_changes` (#3627). The last two take what to keep from the
platform's `changedRecordValues` and read through its `readRecordHistory`
(`packages/platform/src/kernel/audit/`).

A value read as "before" is read under the record's row lock, so two edits at once make one chain.
Where a value may be a long text, the store keeps a bounded part of it and says that it is
shortened. **An erasure of the record deletes its store rows in the same Command**: the store holds
what the audit entry may not, so whatever erases or anonymises the record must reach it.

### 4. Undo is not affected

A reversible Command keeps its pre-state in its own operation row (`RevertRecord[]`,
`@endora-commerce/platform/commands`), never in the audit entry. Nothing reverts from
`audit_log_entries.stateBefore`.

### 5. Platform-global records

Catalog, settings, dictionaries and the other platform-global records are outside this rule and
may record values — a non-secret setting's value, a promotion's code. That includes what such a
record says when it is quoted in a tenant record's entry: the quoted text is the global record's,
not a value of the record being audited. A global module that writes **about** a tenant-scoped record follows this rule
for that write. A platform-global record that may be bound to one Organization — an API key, a
webhook, a promotion — is operator configuration and is outside this rule too: the binding does not
make it a tenant-scoped record.

### 6. Test obligation

Every Command that writes a tenant-scoped record has a **sentinel** test:

1. seed every list-2 field with a distinctive sentinel — `'S470-TITLE'`, `'S470-DESC'`,
   `470470.47`, a custom-field value `'S470-CF'`, a fresh Organization id, `s470@example.test`;
2. run the Command through the real `CommandBus` with a recording audit port;
3. hand what was recorded to `expectNoAuditValues(entries, sentinels)` from
   `@endora-commerce/test-kit/audit` — it fails on a sentinel at any depth, under an object key, in
   another case or as a decimal string, and it fails when there is no entry to inspect;
4. assert that `changedFields` / `changedCustomFields` name what changed.

Export the module's allowlist as a `<MODULE>_AUDIT_KEYS` constant beside its snapshot helper, and
assert in a unit test that the snapshot's keys (and the top-level keys of every state the sentinel
tests record) are a subset of it. A module with a value-reading history adds integration tests: the
rollback leaves neither a store row nor an audit row; an in-reach reader is served the values; an
out-of-reach reader gets a 404 indistinguishable from a missing record; custom-field values reach
only a `custom_fields:read` holder. The global `GET /api/v1/admin/audit-log` gets one contract
assertion per module: a row written by the module's update Command carries no sentinel.

### 7. Columns outside the state (owner ruling D-306, 2026-12-14, #2502; extended 2026-12-15, #2574)

`actorAdminUserId`, `impersonatedCustomerAccountId` and `actorCustomerAccountId` are ids and are
recorded. Each has one meaning and is set only from `actorFromContext` (the Command Bus or
`recordAuditFromContext`); a writer never maps its own actor onto them.
`impersonatedCustomerAccountId` is non-null only together with the acting `actorAdminUserId`.

`requestId` is recorded on every entry written in a request. The Command Bus and
`recordAuditFromContext` take it from the request in flight, and `AuditPort.record` /
`recordWithin` default it the same way when the writer names none.

`ipAddress` and `userAgent` are recorded only for a platform-global principal (an admin user,
including while impersonating, or an API key). They are null when the entry is customer-caused:
the actor is a customer; or the actor is the system — a Command run under `withSystemScope` or
`withOrgScope` — inside a request that carries a customer session (rule (b)). An entry with no
actor written in a request that identifies nobody (no session and no API key), or outside any
request, leaves both null unless its object type is one a composed module declares in its
manifest's `keepNetworkDetailsObjectTypes` (`admin_users` declares `admin_user`). A system actor
inside a request that carries an admin session, an impersonation or an unbound API key keeps them.
The Command Bus, `recordAuditFromContext` and the escape-hatch audit writer apply this from the
resolved actor, the request's session and whether the request identifies nobody
(`recordsNetworkDetails`); `recordAuditFromContext` and the escape-hatch audit writer read no
declarations, so they keep no object type. A writer that records
directly decides it itself — the attempt throttle records the address only for a profile that sets
`auditAddress: true`, which the administrator profile does and the customer profile does not.
Network details for such entries are found by joining `requestId` to the request log,
which keeps the remote address under its operational retention. Historical rows stay as they are.

`callerSource` is the code an integration names itself with when it writes through an aggregate
port (`options.source`, shaped by `aggregateCommandSourceSchema`), and it is recorded (issue
#2672). It has one meaning and is set only from `Command.callerSource` (the Command Bus, on every
entry the Command records, including one that holds only hook notes) or from
`RecordAuditInput.callerSource`. `withCallerOptions` never puts the caller's code into
`stateBefore` or `stateAfter`, so a record field named `source` in a state is the record's; the one
action that also keeps it in its states is `product.scoped_values.import`, whose states have always
named the import's `source` beside its cells and hold no product field of that name. The Command Bus
refuses a value that does not match the schema with `422 VALIDATION_FAILED` before the Command
runs, and the audit port's `record` / `recordWithin` refuse it the same way for a writer that
records directly; a child Command does not inherit it. `withCallerOptions` from
`@endora-commerce/platform/commands` sets it from a port's options. Entries recorded before
0.116.0 carry the code as `stateAfter.source` and stay as they are. A record history serves the
code as an entry's `callerSource`, read by the platform's `readCallerSource`: the field, else
`stateAfter.source` of such an entry, except on the actions whose state has a `source` of its own
(an Opportunity's creation, the steps of a merge). A new action that keeps a field named `source`
in its states, on a record with a history, is added there.

### 8. A removal's state (issue #1989)

A removal — a delete, an unlink, a reminder taken off — records the removed record's fields in
`stateBefore`. Its `stateAfter` is either `null` or carries **only notes about the write**, never
a field of the removed record. The notes are a closed list:

- `reason` — a code from a closed set saying why the record went (`tasks.task.delete` records
  `{ reason: 'context_gone' }` when the maintenance sweep removes a Task whose context is gone);
- `extensions` — what command hooks noted they wrote; the Command Bus turns a `null` after-state
  into `{ extensions }` (`specs/176-command-hooks-outbox/` FR-020).

So **`null` is not a removal marker.** A reader tells a removal by the entry's `action`, or by an
after-state that carries no field of the record — never by `stateAfter === null`. A reader that
needs a field of the record (who set a reminder, whom it names) reads it from the side that
carries it, not from whichever side is not `null`. The kit's `recordHistoryChanges` reads an
after-state with no key outside the record's silent fields — `{}` included — as no after-state,
so a removal draws the fields the record had whichever form it recorded.

## Owner rulings (2026-11-10, #470)

- **O-1 — a title is a value.** A record's title (and any name, label or subject of a tenant-scoped
  record) is free text and goes in list 2: it is never recorded in audit state. A history that
  shows it reads it from the module's value store. The global audit screen names a record by its
  number or id.
- **O-2 — the Organization record is covered.** `Organization` is `@GlobalEntity` because it *is*
  the tenant, but its `name`, `taxId`, `blockedReason` and `rejectedReason` are that tenant's values
  and follow this rule: `changedFields: ['taxId']`, never the tax id. The organization page shows them
  from the module's value store (§3, #1031).
- **O-3 — price books follow the rule.** Price-book rows are `@RuleScoped`, so their amounts,
  multipliers and per-currency rows leave the audit state; `price_lists` keeps a price-change
  history of its own, read under the book's rule scope. Delivered in this release, staged.
- **O-4 — historical rows stay as they are (option a).** The rule applies from the release that
  ships it. Values already in `audit_log_entries` are not scrubbed or rewritten; a history serves a
  pre-change entry as it is stored — except an Organization's (#1031), which serves the names of what
  differs: a private person's Organization can become a company's, and the old entry stays. A customer
  account's (#3627) serves names only too: an account can move to another company. When a private
  person's Organization becomes a company's, the Organization's store deletes its rows and the
  account's store keeps them, on purpose: the account is still the same person's record, in the same
  Organization.

## Owner ruling (2026-12-26, #3412)

- **O-5 — the document that replaces a corrective invoice.** Where the operator enters it, the
  entry records its number and date (`replacedByNumber`, `replacedByDate`), and nothing else of it:
  <https://github.com/endora-commerce/endora-commerce/issues/3412#issuecomment-8093979957>.

## Open: not ruled

- **An entry's `objectId` that is a tenant anchor.** `return_case.erase_personal_data` records one
  entry per erased customer account, with `objectType: 'return_case'` and the customer account's id
  as `objectId`. This rule governs `stateBefore` / `stateAfter`; it does not reach `objectType` /
  `objectId`, so whether an entry's object may be a tenant anchor is not ruled.
