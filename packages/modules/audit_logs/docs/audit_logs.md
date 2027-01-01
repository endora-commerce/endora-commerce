---
title: Audit log
description: Sensitive-action audit trail
---

# Audit log (`audit_logs`)

Append-only audit trail of every sensitive action, with one exception: erasure
on anonymisation (see *Redaction on anonymisation* below). Each row records who
did what, when, and (during impersonation) on whose behalf.

The actor is one of three. An admin user (`actorAdminUserId`) is shown by name
and e-mail. A customer acting for themselves on the storefront
(`actorCustomerAccountId`), such as an Organization administrator managing
roles, invitations or members, is shown as *Customer: …*. A row with neither is
shown as *system*. During impersonation the row names the real admin user and
keeps the impersonated customer in `impersonatedCustomerAccountId`;
`actorCustomerAccountId` stays empty.

An integration that wrote through a module's server-side port names itself with
a short code, kept in `callerSource` and shown under the actor as *Source: …*
(issue #2672). Other writers record a code there too: `self_service`,
`import_export`, a moderation code, or the id of a command-hook module that
assigned a quote request during a buyer's submission. It says what wrote, not
who acted: the actor is still one of the three. An entry recorded before 0.116.0
keeps such a code in `stateAfter.source` instead.

## Public surface

Gated by the `audit_log:read` permission. The viewer's administrator filter lists
administrators through `admin_users:read` and its customer filter lists customers through
`customers:read`; `audit_log:read` declares both, so the role editor offers to add them. A role
without them opens the viewer with those two filters empty.

| Verb + Path | Purpose |
| --- | --- |
| `GET /api/v1/admin/audit-log` | Query the log. Filters: `filter[actor]`, `filter[customer]`, `filter[action]`, `filter[objectType]`, `filter[objectId]`. Default `limit=100`, capped at 200. Pages by cursor: while more entries exist the answer carries `pagination.cursor`, and `?cursor=` reads the page after it, in `actedAt desc, id desc` order (issue #1555). Each row carries `stateBefore` / `stateAfter` JSON inline so the admin viewer can draw the change field by field, before → after, without a second roundtrip; the stored JSON stays one disclosure away. A row also carries `actorCustomerAccountId` and `actorCustomerLabel`, the customer's audit label: the person as *First Last (e-mail)*, or the e-mail alone when the account has no name. An impersonated customer is named the same way. A row carries `callerSource` too: the code of the integration that wrote through a server-side port, or `null` (issue #2672). |
| `GET /api/v1/admin/audit-log/facets` | What the viewer's *Action* and *Object type* filters offer: the actions the log holds, each with the module whose bundle labels it, and the object types they were recorded for (issue #1555). One index probe per distinct action, never a scan of the table; an action recorded for two object types contributes one of them |
| `GET /api/v1/admin/audit-log/recent-activity` | The dashboard's recent-activity feed (`limit` 1–12) |
| `GET /api/v1/admin/audit-log/recent-activity/visibility` | Which modules' entries reach that feed — gated by `platform.modules.activate` instead |
| `POST /api/v1/admin/audit-log/recent-activity/visibility/:moduleId` | Show or hide one module's entries in the feed (`{ visible }`), under `platform.modules.activate` |

The same log is read from the host with the `audit_logs read` CLI
(`pnpm --filter backend run audit:read -- [--actor] [--action] [--object-type] [--object-id] …`).

## Recording

**What an entry holds.** The log is one platform-wide table read under `audit_log:read`
without Organization reach, so an entry about a tenant's record (an Organization, a customer
account, an address, a credit limit, an impersonation and the like) holds names and
structure, never values: ids, codes, booleans, dates, counts and `changedFields` /
`changedCustomFields`, the sorted names of what changed. Values such as names, e-mails,
tax ids, amounts and reasons stay on the record itself. Entries written before a module
adopted this rule are not rewritten. The rule is `specs/conventions/audit-state.md`.

`AuditPort.record({ ... })` is invoked from every sensitive
mutation: catalog price change, role change, credit-limit adjust, order
status / payment status change "on behalf", impersonation start/end, API
key out-of-scope, and others. Adding a new sensitive mutation is a
two-line change at the call site.

The port is what a module types on and what the kernel publishes
(`packages/platform/src/kernel/ports/audit.ts`); the container name it is
registered under is `auditLogService` and has not changed. The
implementation behind it, `AuditLogService`, is the platform's own and is
reachable only by its relative path — a module that named the class would
be depending on a writer shape uniform write auditing routes around, since
a domain write goes through `CommandBus.run` and the bus writes the row.

## Redaction on anonymisation

When the retention sweep anonymises a deleted customer, the platform also
erases that customer's personal data from the audit history, in place. It is
the only change ever made to an existing row.

**Scope.** Rows about the customer account, its personal Organization, that
Organization's addresses (including the ones the customer deleted earlier), and
its legacy customer addresses. Rows about anything else keep their state,
action, object and time, as the objects themselves do: an order the customer
placed keeps its history, even though the customer wrote it. On them only the
customer's IP address and user agent are erased (see below). The redaction
writes the audit table and nothing else: consents and withdrawal statements
stay in their own stores, under their own retention.

**What is kept.** Every row, its action, its actors, its time, its object, its
request id and its `callerSource`. Inside `stateBefore` and `stateAfter` every key is kept, so the
history still shows *which* fields changed. A value is kept only when it is one
of these:

| Kept | For example |
| --- | --- |
| an id (a key `id` or ending in `Id`/`Ids`) holding a UUID | `organizationId` |
| a timestamp (a key ending in `At`) holding an ISO-8601 date-time | `blockedAt` |
| a short code under a code key (`status`, `kind`, `type`, `source`, `action`, `version`, `statusCode`, or a key the owning module lists) | `status: "blocked"` |
| a list of key names under a key ending in `Keys` | `customFieldKeys` |
| a boolean, or `null` | `isDefault: true` |

Every other value becomes the marker `"[erased]"`. That covers names, e-mails,
addresses and phone numbers, any free text, and **every custom-field value**,
whatever its type. A tax id or an external id is erased too, because it is not
a UUID.

**IP address and user agent.** They are erased on every row the customer caused,
on whatever record the row sits, and on nothing else of a row about another
record. One rule decides, in this order:

1. A row that names an administrator as its actor keeps them: they are the
   administrator's, also while impersonating the customer.
2. A row that names an acting customer erases them when that customer is the
   anonymised one, and keeps them otherwise, also for a colleague of the same
   company on the customer's account.
3. A row that names the customer only as the impersonated customer, with no
   administrator, erases them.
4. A `tenant.escape_hatch` row erases them when its recorded actor is the
   customer.
5. A row that names nobody erases them when it is about the customer account or
   its personal Organization, and keeps them on any other record. On these rows,
   which writers before 0.110.0 left without an actor, the address is erased even
   where it may belong to an integration or an operator.

Rows about another record are found by the customer's id alone, in the shapes of
rules 2 to 4, and only while they still hold an IP address or a user agent.

**The record of it.** Each anonymised customer gets one `audit.redacted` row,
written by the system, about the customer account. It holds counts and ids
only: how many rows were in scope and how many changed, per object type, and,
under `outsideTargets`, how many rows about other records were found and
changed.

**Idempotent and irreversible.** A row that is already erased is not written
again, so a second run changes nothing and writes no second `audit.redacted`
row. A run that stopped half-way is finished by the next one. Nothing keeps
the erased values: they cannot be restored.

**In the viewer.** The admin audit viewer shows an erased value as *Erased*,
and the dashboard's recent activity never prints the marker as a name. The
raw JSON, the `audit_logs read` CLI and any export show the stored `"[erased]"`.

The writer of the table owns this write. It is the platform's
`AuditRedactionPort`, registered as `auditRedactionService` beside
`auditLogService` (`packages/platform/src/kernel/ports/audit-redaction.ts`),
and `customer_accounts`' retention sweep is its one caller.

## Entities

`AuditLogEntry` — `actorAdminUserId`, optional
`impersonatedCustomerAccountId`, optional `actorCustomerAccountId`, `action`, `objectType`, `objectId`,
`stateBefore`, `stateAfter`, `ipAddress`, `userAgent`, `requestId`,
`callerSource`, `actedAt`. For an anonymised customer, a value in `stateBefore`, `stateAfter`,
`ipAddress` or `userAgent` may be the marker `"[erased]"`.

`requestId` is recorded on every entry written in a request. `ipAddress` and
`userAgent` are recorded only when the actor is an admin user (also while
impersonating a customer) or an API key. On an entry a customer caused — the
actor is a customer; or the system wrote it while handling a request made in a
customer's session — they are empty. They are empty too on an entry with no
actor written while handling a request that identifies nobody (no session and no API
key, such as an anonymous registration or e-mail verification), unless its
object type is one a module declares to keep them: `admin_users` declares
`admin_user`, for an administrator's own sign-in. Join `requestId` to the
request log to find such a request's address. Entries written before 0.116.0
are unchanged.

## Extension points

- **External SIEM ship-out** — emit a domain event on each new audit row
  and let an integration drain the stream into Splunk / Elastic / etc.
- **Retention** — no time-based pruning today; retention windows belong to
  whoever runs the platform. The erasure above is per customer, on
  anonymisation, and removes no row.
