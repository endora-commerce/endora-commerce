# Contract: `check:merge-participation` and its runtime twin

One analysis, two hosts (the `check-entity-tenant-classification.ts` precedent). The static check
lands in MR-A, and its obligations are those of `specs/conventions/check-estate.md`.

## 1. Population

Every persisted entity class under the module roots `lib/module-roots.ts` derives and in the
platform's own source (attributed to `core`). Overlay modules are in the population too
(D-297, issue #1984). Installed
packages are not walked by the repository host: the package host (`endora check`) holds a
package's own sources to the rule, and the runtime twin (§4) holds every composed entity,
installed or not, before a merge may start. From these:

- **Organization references:** properties named `organizationId`, `organizationIds`, or ending in
  `OrganizationId` or `OrganizationIds` (for example `payerOrganizationId`,
  `buyingForOrganizationId`, `allowedOrganizationIds`, `counterpartyOrganizationId`,
  `reservingOrganizationId`). The name rule does not reach the host's own `Organization.parentId`;
  the host declares it under `host-structure` (issue #2314).
- **Project references:** properties named `projectId`, or ending in `ProjectId`, in modules other
  than `projects`, plus `projects`' own tables (declared by the host).
- **Side tables:** the primary key of every entity whose table a manifest declares in `extends` on
  `organizations.Organization` or `projects.Project`, whatever the property is called (issue #1984).
- **Polymorphic references:** whatever a participation declares with `polymorphic`. A polymorphic
  column cannot be found by name, so the check verifies that the declared discriminator property
  exists.

## 2. Findings (exit 1)

| Finding | Meaning |
| --- | --- |
| `undeclared-reference` | a population property covered by no participation of its own module and not in the pending ledger |
| `declared-missing-property` | a declaration names an entity or property that does not exist |
| `foreign-declaration` | a module declares a reference on another module's entity |
| `double-coverage` | two declarations cover one property |
| `unmapped-side-table` | a manifest extends a merge host with a table no entity was read for, so its key cannot be judged |
| `stale-pending` | a ledger entry whose property is now declared, or no longer exists |
| `unguarded-reference-write` | FR-046: a non-test file of the module sets a declared, not `kept`, reference outside an ORM flush — `insert into "<table>" (…"<column>"…)`, `update "<table>" set …"<column>"…`, or a `native*` / `insert*` / `upsert*` call on the entity whose data sets the property (a non-literal data argument counts) — and the participation is not `freeze: 'guarded'` or the file asks neither `assertMergeWritable` nor `mergeWriteRefusal`. The merge's own code (`merge/` and `*merge*.ts`) and migrations are exempt. A site that **changes** a declared reference should also call `assertMergeWritable(host, currentIds)` on the value it replaces, read `for update` in the same transaction (#2294, `research-2294.md` D2.8); the check does not find a site that omits it, because it cannot tell which value a site passes and no such site exists (spec Clarifications, Session 2026-12-05) |
| `unknown-host` / `bad-phase` | as composition (`merge-mechanism.md` §1) |

Exit 2 means nothing was read (an empty population, or a missing root). It prints its read-size
line through `backend/scripts/lib/read-size.ts`, for example
`[merge-participation] read: files=… sites=… sources=…`.

## 3. The pending ledger

`backend/scripts/ledgers/merge-participation-pending.ts` is seeded in MR-A from the check's own
`--undeclared` output (every name-derived reference of §A; a polymorphic reference enters the
population only with its declaration, so it is never ledgered), and with §B's when MR-G starts. Each entry carries the module,
entity, property, the MR that removes it and the issue that blocks it. It only shrinks
(`stale-pending`), and it must be empty when MR-E (Organization) and MR-G (Project) are merged.

## 4. Runtime twin (`packages/platform/src/kernel/merge/completeness.ts`)

At boot the twin computes the same uncovered set from MikroORM metadata plus composed declarations.
It does **not** read the ledger. A merge preview lists, in `incomplete`, every effectively present
module with an uncovered reference, and the start refuses with
`409 RECORD_MERGE_PARTICIPATION_INCOMPLETE`, `details.modules` and `details.references`
(`{ module, entity, property }` each). Modules that are off are left out,
because their steps are deferred anyway (R-10).

An entity belongs to the module that registered it with the ORM configuration; its file's package
decides only where the configuration does not say, because an overlay module is not a package
(issue #1984). An entity neither can attribute is reported under `(unknown module)` and refuses the
start whatever is switched on. A second class over a table another entity owns (a projection) is
left to that owner.

An instance has no `check-*` estate. `endora generate` runs the static analysis over its overlay
modules and prints each undeclared reference as a warning, with the declaration to write
(`packages/cli/src/generate/merge-participation.ts`); the run still exits 0.

## 5. Registration

- An entry in `backend/test/unit/scripts/check-inventory.test.ts`.
- A verdict in `packages/cli/src/check/estate.ts`: `package` (a module package can be checked
  alone, since its own entities and declarations are its whole subject).
- Membership of the `quality` and `quality:static` blocks.
- A companion test `backend/test/unit/scripts/check-merge-participation.test.ts` with red proofs for
  every finding and its green twin.
