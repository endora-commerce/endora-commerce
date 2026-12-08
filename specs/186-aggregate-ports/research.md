# Research: Aggregate ports (186)

Every decision is stated as decision → rationale → alternatives rejected. Measurements are from
`origin/master` `ff7efc3e8` (2026-11-23). D-293 (the owner's OD-2 / OD-3 / OD-4 / OD-10 and the
delivery plan) is in `spec.md` and is not re-opened here.

## R-1 Port name and home; `organizationCommandPort` widened in place

**Decision.** Each aggregate's port is `<aggregate>CommandPort`, declared in the owner's existing
`packages/contracts/src/<module>.ts` file beside its read port, with the `Container name:` marker,
registered by the owner with `ctx.di.providePort`. Names: `organizationCommandPort`,
`customerAccountCommandPort`, `orderCommandPort`, `quoteRequestCommandPort`,
`catalogProductCommandPort` (+ `catalogAttributeCommandPort`), `catalogCategoryCommandPort`,
`opportunityCommandPort`, `projectCommandPort`, `taskCommandPort`. `organizationCommandPort` already
exists (`convertToCompany`, `changeTaxId`, `packages/contracts/src/organizations.ts` line 943) and is
**widened in place**, keeping its name and both methods unchanged.

**Rationale.** `check:port-shape` already holds a published port to the marker and the registration;
the owner file is where every consumer already looks. Widening is additive for callers (a caller of
the two existing methods is untouched). The only implementer of a port is its owner (rung 3: a
deployment cannot provide a claimed name), so an added method breaks no supported role. The paid
modules' test doubles implement other ports (`CatalogProductScopeWritePort`, in full), never
`OrganizationCommandPort` — which is why the catalogue ports are superseded by new ports rather than
widened.

**Rejected.** *A new name (`organizationAggregatePort`) and deprecating `organizationCommandPort`* —
churns the one port that already has the right shape, for a naming symmetry nobody asked for.
*Ports on each module's `./ports` subpath* — D-171 permits it, but every aggregate's read port and
records are in `@endora-commerce/contracts`, and splitting one aggregate's surface across two packages
is the thing this feature removes.

## R-2 Command readiness — what is a Command today, and the conversions it implies

**Decision.** A port operation exists only over a Command. Where the admin path is not a Command, the
feature converts it (FR-003), on both paths, keeping the audit action string. Readiness, measured
(C = Command; H-in = hand audit inside the write's transaction; H-post = hand audit after the commit;
N = no audit; ? = to confirm in T001–T009):

| Aggregate | C | H-in | H-post | N / ? |
| --- | --- | --- | --- | --- |
| Organization | create, update, set_parent, move, delete, set_custom_field_values, convert_to_company, tax_id.change, set_credit_mode | allow_lists_replace, allow_list_patch (`organization-restriction-service.ts`); sales_rep_assign/unassign (`sales-rep-assignment-service.ts`, measured by T001) | approved, rejected, blocked, unblocked (`organization-moderation-service.ts` `transition`, audit after commit); sales channels (T001: the kernel membership writer, see below) | — |
| CustomerAccount | create, change_role, set_preferred_language, remove_member, promote_organization_admin, set_subtree_rollup, custom_fields.update | create standalone, anonymise (`customer-account-lifecycle-ports.ts`); update_profile, email_verified (`customer-account-ports.ts`, measured by T002) | block, unblock, soft-delete, restore, group assign (`customer-account-lifecycle-ports.ts`, `AuditPort.record` after the flush — measured by T002) | — |
| Order | custom_fields.update, external_reference.set | status_transition (`order-transition-service.ts`), payment_status_transition (`order-service.ts`) | place_on_behalf (impersonation only) | comments (`order-comment-service.ts`, N); buyer placement (N) |
| QuoteRequest | send_document | create, create_on_behalf, patch_draft, modify, approve, assign, cancel (`rfq-service.ts`, `rfq-admin-service.ts` `#audit`) | — | admin custom-field values (?) |
| Product | create, update, archive, restore, delete, variant create/update/delete, scoped_values.save, scopes.update | — | — | — |
| Category | create, update, delete; move and set custom-field values (both `update`, T007) | — | — | inventory thresholds (N here; counted in `inventory`'s `low_stock_threshold.update` summary) — converted to `category.inventory_thresholds.set` (R-20.3) |
| Opportunity | all listed (`crm`: 33 `commandBus.run` sites, 0 hand audits) | — | — | — |
| Project | all listed (`projects`: 38 sites, 0 hand audits; confirmed by T006) | — | — | archive/restore: no such operation |
| Task | all listed (`tasks`: 38 sites; the four hand-recorded entries are inside Commands — confirmed by T009) | — | — | create many: C (one `tasks.task.create` per entry, T009) |

**Inventory (T001, Organization, 2026-11-25).** Measured against the table above:
`sales_rep_assign` / `sales_rep_unassign` are **H-in**, not C (`sales-rep-assignment-service.ts`
calls `recordAuditFromContext` on the write's unit of work), so they convert rather than ship as
"port only". The sales-channel `?` resolves to **H-post through the kernel**: the write is
`@endora-commerce/platform`'s `SalesChannelMembershipService.replaceChannelsForEntity`, which commits
its statements, then drops the access cache and records one `sales_channel.membership.changed` entry
per membership through `AuditPort.record` on its own fork — outside any caller's transaction, also
when `organization.create` hands it the Command's `em`. Converting it to
`organization.sales_channels.set` (T028) needs an **owner question**: whether the kernel writer's
per-membership entries stay beside the new one, and the cache drop moving after the commit, both
being changes to `packages/platform` rather than to `organizations`
(`contracts/organization-command-port.md` § *Inventory findings* 1). No operation moves in or out of
FR-020. The other findings (detach, the reject reason, `expectedVersion`, a refusal code) are
interface decisions for T019, listed there.

**Inventory (T002, CustomerAccount, 2026-11-26).** Measured against the table above
(`contracts/customer-account-command-port.md` § *Inventory findings*): block, unblock, soft-delete,
restore and the group assignment are **H-post**, not H-in — the lifecycle service flushes and then
records through `AuditPort.record`, on its own fork; the create-standalone and anonymisation writes
are H-in. The two `?` resolve to **H-in**: `update_profile` and `email_verified` are recorded by hand
on the write's unit of work in `CustomerAccountMemberWriteService`. All seven convert. Two side
effects of the admin routes are not the port's but `customers'`, around the port call — the session
revocation after a block or deletion, and the last-administrator guard before it — so a port call
would skip them; both move into the Commands (R-17.1, R-17.2). No operation moves in or out of
FR-021. The questions the inventory raised are R-17.

**Inventory (T005, Product, 2026-11-26).** Measured against the table above
(`contracts/catalog-product-command-port.md` § *Inventory findings*): every Product, variant and
attribute-definition operation is **C**, as listed — no conversion. The Commands are private factories
of `CatalogAdminService`, shared by route and port at the service method (R-19.4). Two findings change
what the port runs rather than the readiness: the scoped write the contract sketch named
(`product.scoped_values.save`) is the editor's one-scope save, not the connector write the deprecated
`applyScopes` runs (`product.scoped_values.import`), and the port takes the latter (R-19.1); there is
no attribute-values-only Command, so `setCustomFieldValues` runs the `PATCH`'s `product.update` with
the merge applied inside it (R-19.2). One side-effect gap was found and closed: a searchable flip
through the published port queued no reindex (R-19.6). No operation moves in or out of FR-024. No
in-repository module consumes the deprecated ports, so no manifest edge is owed.

**Inventory (T006, Project, 2026-11-26).** Measured against the table above: every operation of
FR-027 is **C** — 38 top-level `commandBus.run` sites and the per-Organization children, no hand
audit anywhere in the module — so nothing converts. No operation moves in or out of FR-027. The
questions the inventory raised (an administrator on two rows, `expectedVersion` over two tokens, the
multi-Command `PATCH` and Organization set, the answer shape) are R-22, and the findings are in
`contracts/project-command-port.md` § *Inventory findings*.
**Inventory (T008, Opportunity, 2026-11-26).** The row stands: every operation of FR-026 is a Command
(`crm`'s 33 `commandBus.run` sites, no hand audit), so nothing converts, and no operation moves in or
out of FR-026. Two facts the row does not show: the Commands are built inline by the service methods
the routes call, not by factories under `commands/` (R-21.1); and `setCustomFieldValues` has no route
of its own — it runs `crm.opportunity.update` as the route's `PATCH` records it for a body of
`customFieldValues` alone. The interface decisions are R-21; the table is
`contracts/opportunity-command-port.md` § *Inventory*.
**Inventory (T003, Order, 2026-11-26).** Measured against the table above
(`contracts/order-command-port.md` § *Inventory findings*): `status_transition` and
`payment_status_transition` are **H-in** as listed; the status entry took its actor from the caller's
`OrderStatusActor`, so as a Command the buyer's own cancellation records `actorCustomerAccountId`
instead of `impersonatedCustomerAccountId` (R-18.2). Comments are **N** for the buyer as well as the
operator; both convert (R-18.4). `custom_fields.update` and `external_reference.set` are C. Placement
(H-post / N) stays out of this change: issue #1887 makes it a Command, and `place` is added then
(R-18.3). One operation moves **out** of the deprecation list, not out of FR-022:
`orderPaymentStatusApplyPort` is the settlement's co-transactional write, not a duplicate of the
operator's `applyPaymentStatus`, and is kept (R-18.1). The questions the inventory raised are R-18.

**Inventory (T009, Task, 2026-11-26).** Measured against the table above
(`contracts/task-command-port.md` § *Inventory findings*): every operation of FR-028 is **C**, and
the `?` resolves to C too — `createMany` runs one `tasks.task.create` per entry. The four
`recordAuditFromContext` sites left in the module each record a *second* object's entry inside a
Command's `run`, on its `em` (a deleted Task's former sub-tasks, the other Task of a relation, the
reminders a cleared due date removes, the Tasks a configuration removal moves), so nothing converts.
The admin `PATCH` is up to seven Commands, each its own transaction, not one. No operation moves in
or out of FR-028. The questions the inventory raised are R-23.
**Inventory (T007, Category, 2026-11-26).** Measured on `origin/master` `d936722d5`. Both `?`
resolve to **C**: the tree editor moves a category with the same `PATCH …/categories/:id` that edits
it, and sets custom-field values on it too, so `move` and `setCustomFieldValues` are `category.update`
(R-20.1, R-20.2). The thresholds are **N** in `catalog` and convert to a Command of their own
(R-20.3). No operation moves in or out of FR-025. Two side-effect gaps, pre-existing on the admin path
and kept for parity, are listed in `contracts/catalog-category-command-port.md` § *Inventory findings*:
`category.create` and `category.delete` emit no event, so the storefront navigation learns of them on its
cache TTL; and the default-channel bind of `create` runs after the commit (R-20.5).

**Inventory (T004, QuoteRequest, 2026-11-26; recorded 2026-12-03).** Measured against the table above
(`contracts/quote-request-command-port.md` § *Operations*). `create_on_behalf`, `modify`, `approve`,
`assign` and `cancel` were **H-in**: hand-audited inside their transaction by `#audit` in
`rfq-admin-service.ts`. #1824 made them Commands (`commands/quote-request-admin-commands.ts`), run by
the admin routes and the port through one runner (`RfqAdminService.runWrite`). `send_document` was
already **C**. The `?` on admin custom-field values resolves to **N**: the admin route carries them on
`PATCH …/:id`, so they ride on `quote_request.modify`, and the port's values-only write is a new
Command, `quote_request.custom_fields.update`. Two cells of the row were the buyer's, not the
operator's. `patch_draft` is the buyer's draft edit, so the port's `update` is `modify` only. The
`#audit` calls of `rfq-service.ts` are all buyer-side and stay out of this feature (T067), and since
#1906 the buyer's `create` and `resubmit` are Commands of their own. `prepare_customer_basket`, an
operator write the port does not offer, keeps its hand audit. No operation moves in or out of FR-023:
the buyer's decisions (`resubmit`, accept or reject a revision, convert to an order) were never on the
port (R-9).

**Rationale.** The issues' definition of done — "each operation is one audited Command … the admin
routes and the port run the same Commands, so command hooks and the audit trail see one write path" —
cannot be met over a hand-audited write: it fires no hooks and writes no outbox row. Principle XIII
already requires new writes to be Commands, and an H-post write can orphan its audit row. Keeping the
action string keeps the record-history readers (`audit-state.md`) and every saved audit filter working.

**Rejected.** *Publish ports over hand-audited writes now, convert later* — the port would promise
hooks it does not fire, and the conversion would then change a published behaviour. *Leave those
operations out* — that is most of Organization moderation, CustomerAccount and QuoteRequest, which is
the very gap the issues were raised for.

## R-3 One Command factory per operation, called by route and port

**Decision.** Each operation has one Command factory in the owner's `src/backend/commands/`
(`make<Op>Command(deps, input)`), as `organizations` already does (`set-parent.command.ts`,
`create-organization.command.ts`). The admin route and the port implementation both call
`commandBus.run(make…Command(…))`. Side effects the route performs today outside its write (notices,
cache invalidation, reindex) move into the Command's event / after-commit path or into the shared
service the Command calls (FR-013).

**Rationale.** Parity by construction rather than by test; the test then proves it. The side-effect
move is the trap: a route that invalidates a cache after `commandBus.run` returns would leave every port
call stale.

**Rejected.** *The port calls the route's service method* — services in several modules are not
Commands (R-2), and a service method is not what the hooks key on.

## R-4 Actor and source

**Decision.** The actor is ambient (`resolveCommandActor`, `packages/platform/src/commands/actor.ts`).
Under `withSystemScope` it is `system`; under `withSystemScopeActingFor` it is that administrator. No
port takes `actorAdminUserId`: the current lifecycle ports that do (`block`, `unblock`, `softDelete`,
`restore`, `setCustomerGroup`) are deprecated by this feature. The options carry `source?: string` — a
code (`^[a-z][a-z0-9_.-]{0,63}$`), recorded as `source` in the Command's `stateAfter` (a code-shaped
value, `audit-state.md` list 1), `null` when absent; a value outside the grammar is refused
`VALIDATION_FAILED` before the Command runs, because a free value cannot be written into audit state.
The issues' "actor kind `automation`" is this pair — **owner ruling D-293.6 (2026-11-23), as
recommended**. Nothing on the Command Bus, the audit entity or the outbox changes: no migration, no
new `CommandActor['kind']`.

**Rationale.** Principle XIII forbids an actor taken from input; `CommandActor['kind']` is
`'admin' | 'customer' | 'system' | 'api_key'` and is published (`@endora-commerce/platform`), read by
outbox rows (`actorKind`) and, after `specs/189-command-middleware/`, by middleware `meta`. A new kind is
a widening every exhaustive `switch` in a consumer must handle — itself a surface change under OD-4.
The source code answers what "automation" is meant to tell an operator: which integration acted.

**Rejected.** *A new `automation` actor kind* — ruled out by D-293.6 for the reason above. *An
`actor_source` column on the audit entry* — a platform migration and a second home for a fact the
Command's state already carries. *A free-text reason* — values are not allowed in audit state of
tenant-scoped records. *Requiring `source` under a system actor* — would refuse every existing worker
Command and is not what was ruled; a call without it records the system actor alone.

**Consequences for the siblings** (dependencies, not edits made here):
`specs/188-policy-points/` and `specs/191-membership-join-requests/` were written against an
`automation` actor kind and must read it as `system` + `source` — `188`'s auto-approval passes
`source: 'organizations.moderation'` to `approve`, `191`'s background moves a code of its own;
`191`'s interim ("record `system` with the scope reason, switch when 186 lands") becomes the final
design, minus the free-text reason. `specs/189-command-middleware/` needs nothing: `meta` carries
`CommandActor`, whose kinds do not change; exposing `source` in `meta` would be an additive choice of
189's.

## R-5 The shared options type

**Decision.** `packages/contracts/src/aggregate-ports.ts` exports:

```ts
export interface AggregateCommandOptions {
  /** Extension input for command-hook modules on the action, keyed by module id (spec 176, issue #1057). */
  readonly extensions?: Readonly<Record<string, unknown>>;
  /** The record version the caller read; a moved-on row is refused 409 VERSION_CONFLICT. */
  readonly expectedVersion?: number;
  /** The calling integration's code, recorded in the audit entry (R-4). */
  readonly source?: string;
}
export type CustomFieldMerge = (current: Record<string, unknown>) => Promise<Record<string, unknown>>;
```

Every operation's last parameter is `options?: AggregateCommandOptions` (or an aggregate-specific
extension of it). `OrganizationCommandPortOptions` becomes an alias of it (additive).
`expectedVersion` is honoured only where the aggregate has a `version` column the admin route checks;
elsewhere the contract says it is ignored.

**Rationale.** One spelling across nine ports; optional *parameters* are fine under D-97.3, which
refuses optional *methods*.

**Rejected.** *Per-port option types* — nine copies that drift.

## R-6 Transactions: a port call is its own Command

**Decision.** A port call opens its own Command transaction on the owner's EntityManager. A caller
must call it after its own commit, never inside `em.transactional` (precedent: `orderTransitionPort`'s
contract, issue #200, `check:transaction-context`). Code that needs to write atomically with another
module's Command uses a `beforeCommit` command hook on that Command, which writes the hook module's own
tables on the hook's `em`.

**Rationale.** A nested call on another pooled connection commits independently; the caller's rollback
cannot reach it.

**Rejected.** *An `em` parameter on each operation* — hands one module's transaction to another, which
D-169 permits only for install surfaces where no container exists.

## R-7 No permission in the port

**Decision.** Ports check no permission (the existing `OrganizationCommandPort` wording); the contract
says the caller is the gate and the port is never resolved for a customer-facing route.

**Rationale.** A server-side caller has no admin permission set; admin routes keep their
`requireAdmin(...)` gate in front of the same Command.

**Rejected.** *Passing a permission context* — re-introduces an actor parameter (R-4).

## R-8 Custom-field values and records

**Decision.** Every port has `setCustomFieldValues(id, merge, options?)` in the shape of
`organizationCustomFieldWritePort` (`custom-field-writes.md` § *Server-side writes*): the owner loads,
calls `merge(current)`, stores the result, one Command, `changedCustomFields` in the entry; the caller
validates inside `merge` through `CustomFieldValuePort.validateAndMerge`. For Product the bag is
`attribute_values`, the binding's `valueColumn`. `OpportunityRecord`, `ProjectRecord` and `TaskRecord`
gain `customFieldValues: Record<string, unknown>`; the other six records already carry them.
`OrderRecord` gains `payer: OrderPayer | null` (`orderPayerSchema`, `specs/182-related-payers/`).

**Rationale.** One method name makes the derived check of R-14 possible and matches the binding
registry, which already treats Product's attribute values as its custom-field bag. The values live on
the same row, so a record carrying them costs no query.

**Rejected.** *`setAttributeValues` on Product* — a second name for one concept. *An opt-in include* —
that mechanism is `specs/187-side-table-extensions/`'s, for data in other modules' tables.

## R-9 Operations deliberately left out

**Decision.** Not offered, and each contract says so: Order *reorder* (writes a basket — the carts
aggregate) and *clone to quote* (creates a QuoteRequest — `quoteRequestCommandPort.create` is the
server-side path); Order *bulk status* (a caller loops `applyStatus`, which is one Command per order
anyway); QuoteRequest *resubmit*, *accept/reject revision*, *convert to order* (the buyer's own
decisions; no server-side caller acts for the buyer in them); Project *archive/restore* (no such
operation exists); CustomerAccount *set organization*, *detach to personal*, *attach to organization*
(membership, `specs/191-membership-join-requests/`); Organization *invitations*, *roles* and *members*
(their own aggregates or the membership port).

**Rationale.** OD-2 publishes the aggregate's lifecycle; operations that belong to another aggregate,
or to a buyer's own session, would widen the port beyond its aggregate.

**Rejected.** *Copying the issue lists verbatim* — #1823 names `cloneToQuote` and `reorder`, #1828
names `archive` / `restore`; the first two belong elsewhere and the last two do not exist.

## R-10 Narrow-port disposition

**Decision.** A narrow port, or a method of one, is deprecated when every operation it offers has the
same-semantics operation on the aggregate port; its implementation then delegates. Reads move to read
ports. Capability ports with semantics the aggregate port does not have stay. Full table:
`data-model.md` § *Port disposition*.

**Rationale.** OD-4 needs a removal list that is decided once, not per reviewer.

**Rejected.** *Deprecating every capability port* — `catalogBulkImportPort` (report-shaped bulk),
`orderStatusAnnouncePort`, `orderQuoteSourcePort` and `customerAccountRoleCommandPort` (a child-Command
factory for `organizations`' own Commands) answer different questions.

## R-11 The contract surface: kinds, tiers, directions

**Decision.** One classification, by **kind**; entries are derived per kind from the tree, never
listed (D-100). Tiers: **frozen** (no change at all), **stable** (incompatible change only after one
deprecation release), **additive-only** (only compatible additions, in the kind's direction; never a
removal, deprecated or not — a removal is a new versioned name). Directions: **read** (a consumer reads
it: HEAD must be assignable to base), **write** (a consumer writes it: base must be assignable to HEAD),
**call** (a method: base parameters assignable to HEAD parameters, HEAD return assignable to base
return). Full table: `contracts/contract-surface.md`. Kinds owned by sibling specs (policy points,
command middleware, `extends`) are rows those specs fill when they land.

**Rationale.** #1820 item 4 asks for a categorised list; deriving each kind from the marker that
already makes a thing published (`Container name:`, `HookableActionRef`, `CUSTOM_FIELD_HOST_BINDINGS`)
means a new entry is covered by existing, with no list to update.

**Rejected.** *A hand-maintained list of entries* — a derived fact written down. *A per-entry `@surface`
tag* — YAGNI; nothing needs an entry tier different from its kind's.

## R-12 The existing `check:release-intent` is extended with the contract-surface comparison

**Decision.** `check:release-intent` exists — `backend/package.json` `"check:release-intent": "tsx
scripts/check-release-intent.ts"`, run by `quality.yml` (`quality`: default mode; `release-changeset`:
`--since`) and `publish.yml` — so #1820's premise that it does not is out of date (D-293.8) and nothing
is built beside it. Three things are added to it, all specified in
`contracts/release-intent-contract-surface.md`:

1. **The port contract surface** — #1820's "`@api` ports" is the population `check:port-shape`
   already derives from the `Container name:` marker (no `@api` tag is introduced); the private
   `modulePortsPopulation()` of `backend/scripts/check-port-shape.ts` moves to
   `backend/scripts/lib/port-population.ts` so both checks, and both trees of the comparison, use one
   derivation. Then the other 186-owned kinds of `contracts/contract-surface.md`.
2. **The deprecation-release rule** — a stable entry may be removed or fail its direction only if the
   base tag carried a parseable `@deprecated`; a marker new at HEAD must name a version above the base.
3. **The D-293.7 ledger** — R-13.

Where and how:

- **Mode**: inside `--since`, which already reads git and runs in `release-changeset` — a job that
  checks out with `fetch-depth: 0` and so already has the tags. The script's own header gives the rule
  ("this mode needs a git diff, so it runs in `release:changeset` … rather than in `quality`"). The
  default mode, `--print-publish-scope` and `--publish-registry` are unchanged; a new
  `--contract-base <ref>` overrides the base, and alone runs only the comparison (local runs, T104,
  T106).
- **Base**: the nearest `v*` tag reachable from HEAD (`git describe --tags --abbrev=0 --match
  'v[0-9]*'`); unresolvable, an empty population on either side, or a probe that compiled nothing →
  exit 2, inside the analysis.
- **Compatibility**: a generated probe imports base and HEAD declarations under two names and asserts
  per entry, by direction, `[A] extends [B]`, using `Parameters<>` / `ReturnType<>` for methods (method
  syntax is bivariant otherwise); the TypeScript compiler API (already a dependency) type-checks it and
  maps diagnostics back to entries. Both trees resolve against HEAD's `node_modules`, so a dependency's
  own type change (MikroORM 7) is not a finding.
- **Code home**: `backend/scripts/lib/contract-surface.ts` — a pure analysis — beside the script's
  other `lib/` readers; findings join `ReleaseIntentFindingKind` with the `contract-` prefix.
- **Name**: *contract surface*, because `PublishedSurface` in the same script is D-162's file set and
  `backend/test/unit/kernel/published-surface.test.ts` is the platform-barrel test.
- **Estate**: the entry is already `repository-only`; its reason gains one sentence. **Read size**: the
  record runs the default mode, which the comparison does not enter, so nothing is re-recorded.
- **Output**: `[release-intent] contract-base=<tag> entries=<head>/<base> … violations=<n>`, zeros
  printed.

**Rationale.** The owner named the instrument and it already owns the release-time questions and the
one git input (`--since`) in CI; extending it keeps one gate, one exit-code grammar and one job, and
needs no workflow change because the job already has the tags. A compile probe judges compatibility as
a consumer's compiler would, which a text diff cannot (a widened union, an added optional parameter).

**Rejected.** *A new `check:contract-surface` script* — a second gate for a question the owner assigned
to this one, and a second job that would need full history. *Running it in the default mode and giving
`quality` `fetch-depth: 0`* (the first draft's T041) — the script's rule puts git-reading analyses in
`--since`, and a full clone in the widest job costs every pull request for no extra coverage.
*Hosting the analysis in `packages/cli/src/rules/`* (the first draft) — the check is `repository-only`,
so a published package would carry code no instance runs. *API Extractor* — a new dependency and a
`.d.ts` roll-up model that does not know the `Container name:` population. *A committed surface
snapshot* — a generated artefact to keep fresh, the trap `AGENTS.md` lists. *Diffing npm tarballs* —
network in CI. *A textual signature diff* — false positives on formatting, and blind to whether a
change narrows or widens. *An `@api` JSDoc tag* — a second declaration of what `Container name:`
already declares.

## R-13 Sanctioned breaks (owner ruling D-293.7, 2026-11-23)

**Decision.** A deliberate break skips the deprecation release when it is ledgered.
`backend/scripts/ledgers/contract-surface-breaks.ts` holds `SANCTIONED_CONTRACT_BREAKS`, keyed by
contract-surface entry id, each entry `{ base, finding, ruling, upgradeNote, why }`
(`data-model.md`; `contracts/release-intent-contract-surface.md` §5):

- **Live** when `base` equals the run's base: the matching finding (same id **and** kind — one entry
  licenses one kind of break) is printed as `ruled` with its D-number and does not fail.
- **Announced**: the `upgradeNote` anchor resolves to a `{#…}` heading in both
  `docs/docs/upgrading-an-instance.md` and its Polish translation, and each section names the entry's
  symbol and the D-number; otherwise `contract-break-unannounced`.
- **Two-way**: a live entry matching no finding is `stale-contract-break`.
- **Spent** when `base` is older than the run's base: printed, and refused only on a branch the
  existing D-212 classification calls `release` (`spent-contract-break`), so the next release pull
  request removes it.
- `contract-break-malformed` for a bad D-number, base or empty field. The D-number's existence is not
  checked — rulings below the pre-migration floor are in withheld records.

**Rationale.** A security fix may not wait a release; a recorded ruling with an announced upgrade path
beats a disabled check. Binding an entry to its base release gives it a natural end, and charging the
clean-up to the release pull request — the one branch whose author owns the release checklist — keeps
the first pull request after a tag from going red for a change its author did not make, the
derived-ledger trap `AGENTS.md` lists. Requiring the upgrade note to name the symbol and the ruling in
both languages makes the note, not the ledger, the thing an upgrader reads.

**Rejected.** *An environment variable, flag or pull-request label that skips the comparison* —
invisible in the diff, and it would skip every finding, not one. *An entry with no base* — never
expires, and a ledger nobody has to empty accumulates. *Failing spent entries on every branch* —
reds whichever unrelated pull request lands first after the tag. *Emptying the ledger in the release
pull request itself* — that pull request is still compared with the previous tag, so it still needs
the entries. *Licensing every finding on an entry id* — a ruled removal would also license an
unrelated narrowing of the same entry.

## R-14 One instrument for "every extensible host has its port"

**Decision.** Each `CUSTOM_FIELD_HOST_BINDINGS` entry gains `aggregatePort: '<containerName>'`;
`check:port-shape` gains a signal: the named port is published (marker), registered by the binding's
`ownerModuleId`, and declares `setCustomFieldValues`. Until each story lands, its host sits in a
two-way ledger in the check, drained by that story.

**Rationale.** OD-3's "one decision" made literal: adding a host means naming its port in the same row.
Port names cannot be derived mechanically from entity types (`category` → `catalogCategoryCommandPort`).

**Rejected.** *A `Kind:` marker on every port of the nine owners, refusing a second write port* — about
fifty doc blocks for a self-declaration a reviewer judges anyway; the convention plus SC-005 is the
ratchet.

## R-15 Sequencing against MikroORM 7 and the siblings

**Decision.** Contracts (interfaces, options, records, deprecations in JSDoc), conventions, docs and the
release-intent comparison may merge before #1866. Command conversions, port implementations and route
moves land after #1866 merges (entity freeze). Organization lands first and `approve` first within it
(`specs/188-policy-points/` depends on it; `specs/191-membership-join-requests/` on the Organization
port). `specs/187-side-table-extensions/` adds read-port includes host by host; its write side is
command hooks, so no write-port change is owed to it.

**Rationale.** D-293.4; the conversions touch services the codemod and the decorator switch also touch.

**Rejected.** *Implementing before #1866* — every conversion would be rebased through the freeze.

## R-16 US1 (Organization, #1821): rulings on the T001 inventory findings (2026-11-25)

The T001 inventory (`contracts/organization-command-port.md` § *Inventory findings*, PR #1923)
raised eight questions and a delivery split. Each is ruled here. **None needs the owner**: none is a
business call, and none reverses a decision `spec.md` records. Item 5 narrows the wording of FR-008
without changing its intent, and says so. Code references are to `origin/master` `d97b9dd0a`.

### R-16.1 Sales channels: the kernel writer enlists in the caller's transaction; both records are kept

**Finding, confirmed as a defect that exists today.** `SalesChannelMembershipService`
(`packages/platform/src/kernel/sales-channels/sales-channel-membership.service.ts`) accepts
`options.em` and runs its bridge statements on it. Its audit entries still go through
`AuditPort.record`, which forks and commits on its own. Its access-cache drop
(`afterChannelsChanged` → `invalidateAfterWrite`) also runs before the caller has committed, and
that breaks the contract of `SalesChannelAccessCacheInvalidation.invalidateAfterWrite`, which says
"on behalf of a write that has **already committed**". It can be reached today without any of this
feature's code:

- `organization.create` (`commands/create-organization.command.ts`) is hookable. A `beforeCommit`
  veto rolls the create back after the bind, and leaves committed `sales_channel.membership.changed`
  entries for an Organization that does not exist.
- `organization.register` (`commands/register-organization.command.ts`) binds and then runs the
  account child Command. If the child fails, the result is the same.
- Personal-organisation provisioning (`services/personal-organization-service.ts`) and
  `price_lists` (`price-book-service.ts`, three sites) pass `em` too, and leave the same orphaned
  entries on rollback.
- A customer request that lands between the early drop and the commit re-caches the old set,
  which then lasts for the Redis TTL (5 min) and the LRU window (30 s).

Events are not affected on a Command path: `emitMembershipChanged` runs inside the bus's
`EventBus.run` scope, so the events are buffered and dropped on rollback.

**Decision.**

1. **Fix it in `packages/platform`, now, in its own pull request** (it is not a Command conversion,
   so R-15's sequencing does not hold it). When `options.em` is given, the writer *enlists*:
   - each membership entry is recorded with `AuditPort.recordWithin(options.em, …)`, so it commits
     or rolls back with the caller;
   - the access-cache drop is deferred until the enclosing scope has succeeded. `EventBus` gains an
     additive deferral, for example `afterScope(fn)`. Inside a `run` scope it queues `fn`. When the
     scope's function resolves, the queued functions run and are awaited **before** the buffered
     events dispatch, which keeps D-93's "drop before the event". On a throw they are dropped.
     Outside any scope `fn` runs and is awaited immediately. Because the Command Bus wraps
     `transactional` in `events.run`, "scope succeeded" means "committed" for every Command, child
     Commands included.
   - Without `options.em` nothing changes: the writer's own transaction has already committed when
     it audits and drops.
   - The JSDoc of `MembershipMutationOptions.em` is rewritten. It currently says the audit row and
     the drop "follow the statements as they do without it", which is the defect. The
     `sales_channels` doc and `SALES_CHANNEL_AUDIT_ACTIONS`' header (`packages/contracts/src/sales-channels.ts`)
     say `MEMBERSHIP_CHANGED` is co-transactional when the caller passes `em`. The change needs a
     `@endora-commerce/platform` changeset (minor, for the additive `EventBus` member) and tests
     for each of the three facts: an entry is gone on rollback, the drop happens after commit, and
     the drop happens before the event.
2. **`organization.sales_channels.set` keeps the per-membership entries beside its own entry.** The
   Command runs `replaceChannelsForEntity(…, { em: ctx.em, actorAdminUserId: ctx.actor.actorAdminUserId })`
   and records one entry of its own: object type `organization`, `before`/`after`
   `{ salesChannelIds }` (ids, `audit-state.md` list 1). `skipAudit` applies when the writer answers
   `changed: false`. The writer then adds its `sales_channel.membership.changed` entries, one per
   membership, in the same transaction.

**Rationale.** The writer is the platform's single mutator for all of the bridge types, and "every
add and remove is audited" is its invariant. A per-caller opt-out would make that audit optional,
which is what Principle XIII exists to prevent, and would cut the membership trail for one entity
type only. FR-003 asks for audit history to read continuously, and the membership trail is history
that operators already read. The two records answer different readers. The Organization's record
history reads object type `organization`, and the membership trail reads
`sales_channel_membership`. `organization.create` already writes this pair: its `after` carries
`salesChannelIds`, and the writer adds the membership entries. The objection in
`specs/154-sales-channel-access/` R-10, "wrapping a replace in a Command would record the same
change twice under two object types", was written before D-293. FR-002 and FR-003 now require the
operation to be a Command, so command hooks and the port see it. The remaining cost is one extra
entry, at a different granularity, and that is accepted.

**Rejected.**
- *Writing the new Command's entry alone, through an `audit: false` option on the writer*: this
  makes membership auditing opt-out, and leaves the channel-side trail missing Organization changes
  from 0.113.0 onwards.
- *Membership changes as child Commands*: the writer is not a Command, and N child Commands record
  the same N entries at more cost.
- *The caller drops the cache after `commandBus.run` returns*: every caller that passes `em` (create,
  register, provisioning, the new Command, and child runs such as `specs/188-policy-points/`'s) would
  have to remember to do it, and a child run has no "after" of its own.
- *Dropping the cache from a subscriber of `sales_channels.membership_changed`*: the cache's own
  header rejects this, because handler failures are swallowed and an unscoped emit is not awaited.
- *Leaving the defect for T028 to work around*: create and register keep it whatever T028 does.

### R-16.2 `setCustomFieldValues` runs `organization.set_custom_field_values`; `organization.admin_patch` stays off the port

**Decision.** As proposed. Parity for `setCustomFieldValues` (T023) is measured against
`organizationCustomFieldWritePort.setCustomFieldValues`, and parity for `update` is measured against
`organizationWritePort.update`. Both are the deprecated ports that T025 holds to delegation.
`organization.admin_patch` remains the route's own Command, for the combined edit (issue #470
O-2), and is not a port method.

**Rationale.** Convention item 2a.2 binds a method to "the one your admin route **for that
operation** runs". The admin PATCH is a different operation: columns and the custom-field bag in
one write. No admin route sets the bag on its own. FR-012 fixes the method's shape to the existing
merge-callback port, and that port already runs `set_custom_field_values`, which is declared
hookable in `manifest.ts`. A port method for `admin_patch` would give two methods for one column
write.

**Consequence.** A hook author who needs every custom-field change has to register on both
`admin_patch` and `set_custom_field_values`, which is already true today. T033's *Server-side
writes* section states it.

**Rejected.** *Pointing the port at `admin_patch`*: the port's `update` already covers the columns,
and the deprecated custom-field port could no longer delegate to a method with identical entries.

### R-16.3 Detach: `setParent` takes `{ parentId: string | null }`

**Decision.** Widen the input type to `string | null`. `null` detaches to a root and records
`organization.set_parent`, as the route `POST …/:id/parent` already does.

**Rationale.** The port offers the route's operation (2a.2), and the route's operation is "place in
the tree", which includes "at the root". R-9 already keeps `move` inside this method for the same
reason. An integration that mirrors an ERP hierarchy needs to reverse an assignment. The method is
not published yet, so this costs no deprecation.

**Rejected.** *Listing detach under Not offered*: it would leave an ERP no way to undo its own
`setParent`.

### R-16.4 `reject` takes `{ reason: string; notifyCustomerEmail?: boolean }`; `block` takes `{ reason?: string | null }`

**Decision.** The input types are the admin bodies' contract types without `version`, which moves
to `options.expectedVersion`. This is what the contract's "Input types reuse the admin bodies'
contract types" already requires.

- `reject` takes `reason: string`. It is required and is refused `VALIDATION_FAILED` when empty or
  longer than 2000 characters, as the route and the service refuse it.
- `notifyCustomerEmail` is an input member, defaulting to `true`.
- `block` keeps the route's optional, nullable reason.

**Rationale.** FR-013 says the side effects of the route follow the port call. The route lets its
caller choose whether the rejection notice is sent. A port without that choice cannot perform the
route's operation when the choice is `false`. For example, an ERP that sends its own rejection
letter would have the customer e-mailed twice.

**Consequence for T026.** `specs/188-policy-points/` runs `approve` as a **child** Command and
requires "the approval e-mail is sent as today" (188 FR-037). A child has no "after the
`commandBus.run` call" of its own, so the notice cannot stay in the route or port wrapper. It moves
to a module-owned subscriber of `organization.status_changed.v1`, which the bus dispatches once, on
commit, for parent and child runs alike. Sending stays best effort, in a system scope, as in
`notifyCustomer` today. The reject choice travels on that event as an additive payload member,
`notifyCustomer: boolean`.

**Rejected.**
- *Omitting `notifyCustomerEmail`*: the notice would always be sent, and the port would not have
  parity for the route's `false` case.
- *`reason: string | null` on `reject`*: the type would allow a call that the Command always
  refuses.

### R-16.5 An unknown sales channel on `create` is refused with `422 UNKNOWN_SALES_CHANNEL`

**Decision.** As proposed. The port's `create` answers the code that the deprecated
`organizationWritePort.create` answers today. The admin route keeps `VALIDATION_FAILED`. Both
answers come from the one shared guard, `assertSalesChannelsExist`
(`services/organization-write-guards.ts`), with the same status, message and `details` paths. Only
the `code` argument differs, so `create` parity compares everything except the code.

**Rationale.** The guard's header records why the code differs: a server caller can distinguish
the refusal from malformed input without reading `details`. The published JSDoc of
`organizationWritePort` (`packages/contracts/src/organizations.ts`) lists
`422 UNKNOWN_SALES_CHANNEL` as part of its contract. US1 scenario 4 and T025 require the deprecated
port to behave "exactly as before" once it delegates, which is only true if the port keeps this
code. A consumer that moves from the old port to the new one must not see its refusal code change.

**Effect on FR-008.** This narrows FR-008's wording ("the same typed refusals the admin route
answers") for the one refusal where a server-side port already publishes a more specific code. The
intent is unchanged: one guard, one refusal, one status. T019 records this in the method's JSDoc.

**Rejected.**
- *`VALIDATION_FAILED` on the port*: it changes the behaviour of the deprecated port in the release
  that only deprecates it.
- *Changing the admin route to `UNKNOWN_SALES_CHANNEL`*: it changes a published admin API refusal
  that this feature does not need to change.

### R-16.6 `expectedVersion`: optional on the port, and honoured where the route checks it

**Decision.** Accepted, within R-5's rule.
- Where the admin route checks `expectedVersion` (`update`, the four moderation methods,
  `setRestrictions`, `patchRestriction`), the port honours it: a stale version is refused
  `409 VERSION_CONFLICT` with `currentVersion`.
- When it is absent, the Command writes over the version it reads. The row's optimistic lock still
  applies, and `OptimisticLockError` is mapped to `VERSION_CONFLICT` as the moderation service
  does now. The status guard still applies, so approving an Organization that is already active is
  refused whatever the version.
- On every other method the JSDoc says the option is ignored, as R-5 already requires.
- The admin routes keep `version` required in their bodies.

**Rationale.** FR-006 requires the port to *accept* the version "where the admin route offers that
concurrency rule". It does not require callers to send it. A worker that reacts to an event has no
version that it read, and `handleNewlyRegistered` today reads the version only to pass it straight
back. The status guard, not the version, is what makes a repeated moderation call safe.

**Rejected.** *Requiring it on those methods*: it makes every worker read before it writes, for
protection the status guard already gives.

### R-16.7 Sales-rep assignment becomes a Command; this is in US1's scope

**Decision.** Confirmed. `assign` and `unassign` in `services/sales-rep-assignment-service.ts`
become Commands that keep their action strings, `organization.sales_rep_assign` and
`organization.sales_rep_unassign`. An idempotent repeat answers `skipAudit`, which matches today's
"audits nothing". The `recordAuditFromContext` calls are removed in the same change. Both the
routes and the port run the new factories. The D-260 refusal of scoped administrators stays in the
route, because it is the caller's gate (FR-009). T029's route list already names
`routes.sales-reps.ts`.

**Rationale.** FR-003 makes conversion a precondition for any in-scope operation that is not a
Command, and US1 lists sales representatives among those operations. The R-2 row marked "C" was a
measurement error, which T001 corrected. Correcting it does not change the scope.

### R-16.8 The four moderation actions are not declared hookable in US1

**Decision.** `organization.approved`, `.rejected`, `.blocked` and `.unblocked` become Commands
with no `hookData` and no `outboxData`, and are not added to `hookableActions`.

**Rationale.**
- The manifest's own rule (`manifest.ts`, the `hookableActions` comment) is that "a declaration is
  a public contract, so each is added when something needs it".
- `specs/188-policy-points/` needs three things from this feature (188 `plan.md` § *Coordination*,
  `spec.md` § *Assumptions*): `approve` runnable as a child, with a source code recorded, and the
  port running the same Command. 188 needs no hook on moderation.
- Declaring the actions later is additive (`contracts/contract-surface.md`, hookable actions).
- US1 scenario 3 is already met by the six actions that are declared.

**Rejected.** *Declaring them now "for symmetry"*: it publishes four hook-data shapes that nobody
consumes, and every one of them would then be a frozen or stable entry.

### R-16.9 Delivery: US1 is split into three pull requests

**Decision.**

| PR | Content | Closes |
| --- | --- | --- |
| **P0**: platform fix | R-16.1 item 1: the writer enlists when given `em`; `EventBus` deferral; tests; `@endora-commerce/platform` changeset. Independent of the rest, and may start now | its own issue (to be filed as a `bug`) |
| **US1a**: the port | T019 (interface **without** `setSalesChannels`), T020, T021, T022 (restriction Commands only), T023–T025, T026 (**first**, then notify 188), T027, sales-rep conversion (R-16.7), T029–T031, T033 | part of #1821 |
| **US1b**: sales channels | T028 on P0, `setSalesChannels` added to the interface (additive, unreleased), its T022 and T023 cases, the route `PUT …/:id/sales-channels` moved onto the Command, and T032 if it is still owed | #1821 |

**Rationale.**
- `approve` unblocks 188, and it should not wait for a platform fix.
- #1821's definition of done and US1's story both include sales channels, so the issue closes with
  US1b and not before.
- A method cannot be declared without being implemented over a Command (R-2), so `setSalesChannels`
  enters the interface with its Command.
- None of the deprecations in US1a depends on `setSalesChannels`, so US1b can slip a release
  without holding US1a back.

**Rejected.**
- *Closing #1821 with US1a*: it closes the issue with one of its operations still missing.
- *One pull request*: it puts 188's dependency behind the platform fix.
- *Folding P0 into US1b*: it leaves the create and registration defect open until the port work is
  done.

## R-17 US3 (CustomerAccount, #1822): decisions on the T002 inventory findings (2026-11-26)

The T002 inventory (`contracts/customer-account-command-port.md` § *Inventory findings*) raised six
questions R-16 and the Organization precedent do not answer in terms. The implementing session
proposed each; **all six are ruled below (architect, 2026-11-26), each as proposed.** None is a business
call or reverses a recorded decision, so none was escalated to the owner. Code references are to `origin/master` `71035e51d`.

### R-17.1 The session revocation of a block and a deletion moves into the Command, after its commit

**Finding.** `customerAccountLifecycleWritePort.block` and `.softDelete` only write and audit;
`customers`' `CustomerModerationService.block` and `CustomerDeletionService.softDelete` call
`authSessionPort.destroyAllForCustomer` after the port returns.

**Decision.** `customer_account.blocked` and `customer_account.deleted` defer
`authSessionPort.destroyAllForCustomer(id)` to their commit through `EventBus.afterScope` (issue
#1926, R-16.1), handed to the factories as `afterCommit`. `customers` no longer calls it. A
session-store failure after the commit is logged and does not fail the call — `afterScope` isolates a
deferred function as it isolates an event handler — where it used to answer `500` after a committed
block. An idempotent block (already blocked) ends no session, as before.

**Rationale.** FR-013: the route's side effects follow the port call, and US3 scenario "a worker
blocks an account; its sessions end" is the reason the issue names the revocation. An after-commit
path keeps "a block that rolls back ends nobody's session", which a call inside `run` would break, and
works for a child run, which a port-wrapper call after `commandBus.run` would not (R-16.4's argument).

**Rejected.** *The port calls the revocation after `commandBus.run` returns* — a child run has no
"after"; and the route and the port would then each have to remember it. *A subscriber of a new
`customer_account.blocked.v1` event* — a new published event for one in-module consumer, and handler
failures are swallowed with no ordering guarantee against the response.

**Ruling (architect, 2026-11-26): confirmed.** R-16.1's `afterScope` is the sanctioned after-commit
path, and the "block stays, failure logged" outcome is no weaker than today's, where a `500` also
followed a committed block. It is not a session-security regression: a session whose account is not
active binds no customer actor (`packages/modules/auth/src/backend/plugin.ts`, the `account?.active`
check), so a surviving session row is answered `401` by `requireCustomer`. That check is the guarantee;
the revocation is hygiene, and must stay so — do not relax the bind check on the strength of this one.

### R-17.2 The last-administrator guard of a block and a deletion moves into the Command, under the holders' lock

**Finding.** `customers`' `OrganizationDepletionGuard` refuses `409 ORG_OWNER_DEPLETION` before the
port call, over an unlocked count; a port call skips it, and two concurrent blocks of a company's two
administrators can both pass.

**Decision.** `customer_account.blocked` and `customer_account.deleted` run
`refuseDepletingCompanyOrganization` (`commands/customer-account-role-rules.ts`): when the account
holds its Organization's *Administrator* and the Organization is not personal
(`organizationDetailsPort.findById(…).isPersonal`, resolved per call), lock the active holders
(`lockActiveHolders`, the R-29 lock of `change_role` / `remove_member`) and refuse when no other would
remain. Same code and messages as `customers` answered. `customers` drops the guard for block and
delete; it keeps it for `unassign`, the Membership move (191). The order of the route's refusals is
unchanged: the authority check (`403`), then the idempotent shortcut, then the guard.

**Rationale.** FR-008 — the port answers the route's refusals — and the invariant "a company
Organization keeps an administrator" is the aggregate's, as `CANNOT_DEMOTE_LAST_ADMIN` already is in
`change_role`. Moving it under the lock also closes the race.

**Rejected.** *Leave it in `customers`* — the port would block the last administrator, which no admin
path can. *Both places* — two statements of one rule.

**Ruling (architect, 2026-11-26): confirmed.** The invariant is the aggregate's (FR-008, the
`CANNOT_DEMOTE_LAST_ADMIN` precedent), and locking the holders closes a race the route-side guard had.
The Organization is the account's own, read by id, so no cross-tenant read is introduced (Principle XI).

### R-17.3 The restore window stays the caller's

**Decision.** `customers.deletion_retention_days` is `customers`' setting, and `customers` depends on
`customer_accounts`, not the reverse. `restore` refuses only an anonymised account (the owner's own
`409 CUSTOMER_RESTORE_WINDOW_ELAPSED`); the admin route keeps refusing a restore past the window before
the sweep has reached the account. The contract names it among the route's gates.

**Rejected.** *Reading the setting in `customer_accounts`* — a dependency edge the wrong way round.

**Ruling (architect, 2026-11-26): confirmed.** The dependency direction decides it (Principle I), and
R-7 already makes the caller the gate. A server-side caller restoring through the port owns the window
check, as the contract states.

### R-17.4 `setPreferredLanguage`: the caller's `source` is the state's `source`; the buyer's own port is kept

**Findings.** `customer_account.set_preferred_language` already records `source: 'self_service' |
'sign_in'` — the key R-4 records a caller's code under. Its only route is the buyer's own page, which is
customer-facing.

**Decision.**

- The port's `setPreferredLanguage` overwrites, as `self_service` does, and records the caller's
  `source` code, or `null` when it passes none (R-4's "null when absent"). The Command's input source
  widens to `CustomerPreferredLanguageSource | null` internally; the published type is unchanged.
- `customerAccountPreferencePort.setPreferredLanguage` is **not deprecated**, against `data-model.md`'s
  row: it is the buyer's own write (the customer-facing route R-7 keeps the aggregate port away from),
  in the same position as `captureIfUnset`. It now runs `customerAccountCommandPort.setPreferredLanguage`
  with the code `self_service`, so there is one write and its entry is unchanged. `data-model.md`
  § *Port disposition* is amended.

**Rejected.** *Deprecating it and moving the self route onto the aggregate port* — contradicts R-7,
and leaves the buyer's route on a port whose contract says "never for a customer-facing route".
*A new published `CustomerPreferredLanguageSource` member* — a widening for no reader.

**Ruling (architect, 2026-11-26): confirmed.** R-7 decides it: the buyer's own route may not resolve
the aggregate port, so the port it does resolve cannot be deprecated without leaving it nowhere. The
`data-model.md` § *Port disposition* amendment stands.

### R-17.5 The storefront member routes stay on the kept ports; the operator's member panel moves

**Finding.** T052 names `organizations/routes.members.ts`, which is the storefront member area
(`requireCustomer` and the Organization-administrator gate). The operator's member panel is in
`organizations/routes.admin.ts`.

**Decision.** The operator's routes — create, role, roll-up, profile, removal and the
recover-admin-access promotion — call `customerAccountCommandPort`. `routes.members.ts` keeps
`customerAccountRoleCommandPort.changeRole` and `customerRolePort.removeMember`, both kept by the
disposition table, which build the same Commands. The rule applied, for this and R-17.4: a route under
a customer session does not resolve the aggregate port; a server-side flow that has verified its own
gate (a token: e-mail verification, invitation accept) may.

**Rejected.** *Moving the storefront routes too* — R-7.

**Ruling (architect, 2026-11-26): confirmed.** R-7 again; T052's file reference was a slip, and the
rule stated above (customer session → never the aggregate port; a token-verified server-side flow → may)
is adopted as the reading of R-7 for the remaining US stories.

### R-17.6 `withCallerOptions` is copied into `customer_accounts`, not shared

**Decision.** `commands/caller-options.ts` is a copy of `organizations`' twenty lines. A module's
`commands/` is its own (Principle I), and a shared helper is a new name on
`@endora-commerce/platform/commands`, a hotspot this change does not touch; with a third owner the
helper should move there.

**Ruling (architect, 2026-11-26): confirmed.** Principle I and YAGNI; the move to
`@endora-commerce/platform/commands` is owed when a third module needs the helper, not before.

### R-17.7 The smaller choices

**Ruling (architect, 2026-11-26): confirmed, all three.**

- *The deprecated methods ignore `actorAdminUserId` and `audit`.* R-4 and Principle XIII decide it: an
  actor is never taken from input, and the bus stamps the request metadata. The one caller this changes
  is the paid `comarch_xl` module, which passes the nil UUID as `actorAdminUserId` to
  `setCustomerGroup`; its entries used to record a fabricated administrator and now record `system`,
  which is the truth. When it moves onto `customerAccountCommandPort` (inventory finding 10) it passes
  `source: 'comarch_xl'` (R-4) so the entries name the integration again.
- *`expectedVersion` is ignored.* R-5 and R-16.6 decide it: no `version` column, and `expectedUpdatedAt`
  stays the member routes' own gate.
- *Parity without an admin route is measured against the deprecated or buyer ports.* R-16.2's
  precedent (`setCustomFieldValues` against `organizationCustomFieldWritePort`).

## R-21 US9 (Opportunity, #1827): decisions on the T008 inventory findings (2026-11-26)

The T008 inventory (`contracts/opportunity-command-port.md` § *Inventory*) raised the questions
below, which R-16, R-17, R-18 and the precedents do not answer in terms. Each was proposed by the implementing session with the alternative rejected. **All eight are ruled below (architect, 2026-11-26)**: six as proposed, and R-21.5 as proposed plus one test guard. None was escalated to the owner, because every one of them is decided by a rule or a precedent. None is a business call, irreversible, or touches tenant
isolation: every read stays on the scoped EntityManager the route uses. Code references are to
`origin/master` `d936722d5`.

### R-21.1 The port calls the routes' service methods; no factories are extracted

**Finding.** Convention item 2a.2 reads "from the same factory under `src/backend/commands/`". `crm`
has no `commands/` directory: each of the ten operations' Commands is an object literal built by the
service method its route calls (`OpportunityService.create`, `.update`, `.setTags`, `.delete`,
`OpportunityAssignmentService.assign`, `OpportunityTransitionService.apply`,
`OpportunityLinkService.add` / `.remove`, `OpportunityCommentService.add`), and that method also does
what the route does around the write — the validation reads before the Command, the notices, the
value recalculation, a transition's guards, Orders and events.

**Proposed.** The port calls the same service method, which gains a trailing `caller: CallerOptions`
parameter (absent on the route) wrapped around its one Command by `withCallerOptions` — the shape
`orders` (R-18, `OrderTransitionService.apply`) and `organizations` (the moderation service) already
use. One method, one Command, so the hooks, the audit entry and the side effects cannot differ between
the paths. The three methods whose routes answered the detail (`create`, `update`, `setTags`) now
answer the id or nothing; the routes read the detail after the call, as the transition and assignment
routes already did, and the port reads the record.

**Rejected.** *Extracting ten factories into `commands/`*: each would take the service's private
helpers (`#replaceTags`, `#saveReferences`, the tag resolver, the mention bookkeeping) as
dependencies, a refactor of about 1,200 lines that changes neither what the route nor what the port
runs. *Resolving the port from the routes*: the route would go through its own module's gate twice,
and the transition route needs the propagation outcomes the port's outcome does not carry.

**Ruling (architect, 2026-11-26):** Confirmed, on the terms of R-19.4. Item 2a.2 requires one construction site per action, reached by route and port alike. `crm` already runs every one of them on the bus (R-2's row), and the `orders` precedent extracted factories only where it converted. The condition is that each service method builds its one Command and nothing else does, and that the parity tests compare the route's entry with the port's. Moving the routes' detail read after the call is a route-internal change, and the admin responses must stay byte-identical. The existing route contract tests are the guard for that.

### R-21.2 The deprecated transition port's `actor` is not read; the cause follows the ambient actor

**Finding.** `opportunityTransitionPort.applyStatus` takes an `actor` and derives the cause from it
(`admin` → `manual`, else `system`); the bus already records the ambient actor in the audit entry, but
the history row's `actorAdminUserId`, the guard event and the status events read the input `actor`.

**Proposed.** As R-18.2 for Orders: the actor is ambient on every path (R-4); `applyStatus` delegates
to `opportunityCommandPort.transition` and ignores `actor`. `transition` derives the cause from the
ambient actor by the rule the old port used — `manual` under an administrator, `system` under none —
so a worker's transition reads `system` in the history, the guard event and the webhook payload. The
admin route keeps its own `manual`. The one in-repository caller (`backend/test/integration/crm/ports.test.ts`)
passes `{ kind: 'system' }` under an administrator; it now records that administrator, which is the
truth. The commercial modules' checkout has no caller.

**Rejected.** *Reading `actor` on the deprecated path only*: two write paths for one action, the
defect FR-002 removes, and an actor taken from input (Principle XIII). *`cause: 'manual'` for every
port call*: a connector's move would read as an operator's.

**Ruling (architect, 2026-11-26):** Confirmed. R-18.2 is the precedent in terms: an actor is never input (R-4, R-17.7, Principle XIII), and the deprecated port delegates and ignores `actor`. The cause is derived from the ambient actor. That means `withSystemScopeActingFor` reads `manual`, because an administrator is acting, and a bare system scope reads `system`. The commercial modules' checkout has no caller (checked 2026-11-26).

**Correction (2026-12-03, issue #1990):** the ruling first said that the one in-repository test,
`backend/test/integration/crm/ports.test.ts`, "changes its expectation to the administrator it runs
under". That test never checked the actor, so it had no expectation to change. The ambient actor and
the cause it derives are checked by `backend/test/contract/crm/opportunity-command-port.test.ts`
(the administrator recorded on the entry) and
`backend/test/integration/crm/opportunity-command-port.worker.test.ts` (`cause: 'system'` with no
administrator). The decision itself is unchanged.

### R-21.3 `addComment` requires an ambient administrator

**Finding.** A note or message has an author: `crm_opportunity_comments.author_admin_user_id` is not
nullable, the comment is rendered by its author, and only its author edits or deletes a note. Under a
bare `withSystemScope` there is none, and the service refuses `403 FORBIDDEN` ("Only an administrator
can write on an opportunity."). FR-005 asks every operation to be callable from a worker with no
administrator.

**Proposed.** Keep the route's refusal: the method's JSDoc says so, and a worker writes a comment
under `withSystemScopeActingFor(adminUserId, reason)`, which records that administrator as author and
actor. The worker test does exactly that. This narrows FR-005 for one method, as R-16.5 narrowed
FR-008 for one refusal.

**Rejected.** *A nullable author (a "system" note)*: a migration (`data-model.md`: no schema change),
plus a rendering, edit and delete rule for an authorless note — a feature, not a port. *A fabricated
author id*: Principle XIII.

**Ruling (architect, 2026-11-26):** Confirmed; this needs no owner. The comment's author is the aggregate's own invariant: a non-null `author_admin_user_id`, and only the author may edit or delete. Principle XIII forbids fabricating one. `withSystemScopeActingFor` is the sanctioned way for a worker to name the administrator it acts for (item 2a.3). R-16.5 is the precedent for narrowing an FR's wording for one method while keeping its intent. The JSDoc and `contracts/opportunity-command-port.md` must state the narrowing, and so must FR-005's note in `spec.md` if the spec carries per-method notes. The refusal stays the route's `403 FORBIDDEN` (item 2a.5).

### R-21.4 `OpportunityRecord.customFieldValues` is optional on the type

**Proposed.** `customFieldValues?: Record<string, unknown>`, always filled by `crm`'s mapper — R-18.7's
reasoning for `OrderRecord.payer`: a read-direction type, compatible either way for a reader, and a
record a consumer's test double builds before 0.113.0 keeps compiling. `data-model.md`'s row is
amended. (The one in-repository double, `projects`' `linked-records.test.ts`, casts and would compile
either way; the commercial modules' checkout builds none.)

**Rejected.** *Required*, as `data-model.md` wrote it: breaks every hand-built record outside this
repository in the release that only adds the field.

**Ruling (architect, 2026-11-26):** Confirmed. R-18.7 is the precedent in terms. `OpportunityRecord` is read-direction (`contract-surface.md` § Directions), `crm`'s mapper always fills the field, and `data-model.md` is amended to the optional form.

### R-21.5 Any `extensions` key is refused before anything is read

**Finding.** No `crm` action is declared hookable, so the bus refuses every key
(`422 COMMAND_EXTENSION_UNCLAIMED`) — but only when the Command runs. A transition runs its guards and
emits its two `.before` events first, so a call the bus refuses would still have run every guard and
announced a move that never happened.

**Proposed.** The port's `callerOf` refuses any key itself, before anything is read, with the bus's
code and the bus's `details` shape. When a `crm` action is first declared hookable (R-16.8's rule:
when something needs it), this pre-check is removed for that action in the same change.

**Rejected.** *Leaving it to the bus*: a refused transition has already been announced to `.before`
subscribers. *Reading the hook registry from the port*: `claimants()` is the bus's own; exposing it is
a change to `packages/platform/src/commands/`, which this work does not touch.

**Ruling (architect, 2026-11-26):** Confirmed, with one guard added. R-18.8 left `extensions` to the bus because no Order method announces anything before its Command. Here `transition` emits its `.before` events first, so a call the bus will refuse must be refused before that, and refusing it for every method keeps one rule per port, as `source` is (issue #1922). The risk is a stale pre-check that keeps refusing after an action is declared hookable. **Code change (owed in this pull request):** add a unit test beside `opportunity-command-port.ts` that asserts `crm`'s manifest declares no `hookableActions`, and name the pre-check in the assertion's message. Declaring the first hookable action then fails that test and forces the pre-check to be removed in the same change. The message must keep the bus's code and `details` shape byte-identical; that is already tested.

### R-21.6 `withCallerOptions` is copied a fourth time, into `crm`

**Proposed.** R-18.6's bounded exception, once more: `packages/platform/src/commands/` is still held
for spec 189, so `crm` carries a copy identical in behaviour (the body is byte-identical to
`organizations`'; only the header names this port), and #1961 moves it with the other three.

**Rejected.** *Importing another module's copy*: Principle I.

**Ruling (architect, 2026-11-26):** Confirmed under R-18.6's bounded exception. `packages/platform/src/commands/` is still held for spec 189. The copy stays byte-identical in behaviour to `organizations`'. #1961 moves all four copies (`organizations`, `customer_accounts`, `orders`, `crm`) in one change, and #1961's body must list `crm` (and `catalog`, R-19.4).

### R-21.7 The caller's `source` replaces the create entry's origin `source`; the Change history tab drops it elsewhere

**Finding.** `crm.opportunity.create` already records `source` in its `stateAfter` — the Opportunity's
origin (`manual`, `order`, `quote_request`) — the key R-4 records a caller's code under, and the
Change history tab lists every changed key of an entry, `source` under the label *Source*.

**Proposed.**

- Keep R-4 and the shared helper unchanged: a port caller's code is `stateAfter.source`. On the
  create, it replaces the origin, which for a port-made Opportunity is always `manual` and is still in
  the row's `source` column; the tab shows an origin it does not know as *Manual*, which is right.
- The Change history tab (`withoutCallerSource`, `src/admin/lib/history-fields.ts`) drops `source`
  from every entry but the create, where it is not a field of the Opportunity. The platform audit log
  keeps it.

**Rejected.** *Recording the caller's code under another key in `crm`*: breaks the one spelling the
nine ports share and that `aggregate-port-parity.ts` and audit filters read. *Keeping the origin and
dropping the caller's code on the create*: the one entry that says which integration created the
Opportunity would not.

**Ruling (architect, 2026-11-26):** Confirmed. R-17.4 is the precedent in terms: a Command whose state already uses `source` for where the write came from takes the caller's code there, because one spelling across the ports is what `aggregate-port-parity.ts` and saved audit filters read (R-4). The origin is not lost, because the row's `source` column still holds it. One residual is accepted and recorded here. A caller code can collide with an origin code (`order`, `quote_request`), and the create entry would then read as that origin in the Change history tab. Nothing else reads the create entry's `source` as an origin. The contract must tell integrations not to use the three origin codes as their `source`. The tab change affects display only, and the platform audit log keeps the code, so the audit trail (XIII) is intact.

### R-21.8 `transition`'s input is the published port's, not the route's body schema

**Proposed.** `to` is any string — an unknown or malformed code is the `unknown_status` outcome, as
`opportunityTransitionPort` answers it — and `reason` is a string or `null` without the route's
2,000-character limit, which the published port never applied. So the deprecated port's delegation
changes no answer. FR-008 already makes this method's refusals outcomes rather than the route's.

**Rejected.** *Parsing with `TransitionOpportunityRequestSchema`*: a malformed code would become a
`422` where the published port answers `unknown_status`, and a long reason a refusal it never had, in
the release that only deprecates that port.

**Ruling (architect, 2026-11-26):** Confirmed. R-16.5 says a deprecated port's answers do not change. #1963's blocking finding is the same lesson: an unknown or malformed code is the `unknown_status` outcome that FR-008 and item 2a.5 allow for a status change, not a thrown `422`. The unbounded reason is safe to store, because it lands in `crm`'s own `text` column and the value-change table, never in audit state (`audit-state.md` list 1). It already travels on the guard and status events today, so their payloads do not change.
## R-19 US6 (Product, #1825): decisions on the T005 inventory findings (2026-11-26)

The T005 inventory (`contracts/catalog-product-command-port.md` § *Inventory findings*) raised the
questions below, which R-16 to R-18 and the precedents do not answer in terms. Each was proposed by the implementing session with the alternative rejected. **All eight are ruled below (architect, 2026-11-26)**: seven as proposed, and R-19.7 as proposed plus one conversion fix. None was escalated to the owner, because every one of them is decided by a rule or a precedent. None is irreversible, and none touches tenant
isolation or sales-channel scoping: the scoped write keeps the import's channel-membership refusal
(`SCOPE_INVALID`) unchanged. Code references are to `origin/master` `d936722d5`.

### R-19.1 `applyScopedValues` runs `product.scoped_values.import`, not the editor's save

**Finding.** The contract sketch said both "`applyScopedValues` replaces `applyScopes`" and
"`product.scoped_values.save`, `PUT …/scoped-values`". They are two operations: the save is the
operator's atomic write of one scope — every field of it, the completeness gate, the editor's
`version` required — and the import is the connector's write of cells across scopes, per-cell
tolerant, ungated, URL keys never forced, which `applyScopes` and the products import run.

**Proposed.** `applyScopedValues(id, { cells }, options?)` runs `product.scoped_values.import` through
the existing `runScopedImport`, so the deprecated `applyScopes` delegates with identical behaviour.
Parity is measured against the deprecated port (R-16.2's precedent for an operation with no admin
route of its own); US6 scenario 1's "the search and cache refresh … of the admin editor's save" holds
because both Commands announce `product.updated.v1` and bump the editor version. The editor's save is
listed under *Not offered*.

**Rejected.** *The save Command* — `applyScopes` could no longer delegate (one scope per call, a
version a connector does not hold, the completeness gate a connector must not meet, A-6), so the
deprecated port would change behaviour in the release that only deprecates it. *Both methods* — the
save has no server-side caller (R-9's rule).

**Ruling (architect, 2026-11-26):** Confirmed. R-10 and R-16.2 decide it: the port method takes the operation the deprecated port runs, so `applyScopes` can delegate with identical entries, and A-6 (feature 163) keeps a connector's write ungated. The editor's save is the operator's alone (R-9: no server-side caller) and stays under *Not offered*. The channel-membership refusal (`SCOPE_INVALID`) is unchanged, so Principle XII is untouched.

### R-19.2 `setCustomFieldValues` runs `product.update`; a dropped key is removed; the owner validates

**Finding.** Product has no attribute-values-only Command. The admin `PATCH` merges `attributeValues`
over the stored bag, so it cannot remove a key; `CustomFieldMerge` answers the whole bag.
`CustomFieldValuePort.validateAndMerge('product', …)` enforces `required` across every product
attribute definition, while a product's required attributes are those of its attribute set.

**Proposed.** A new mode of the `product.update` factory (`CatalogAdminService.setAttributeValues`):
inside the Command the owner loads the product, calls `merge` with its current bag, and stores the
answer — keys the answer drops are removed. The changed keys meet the `PATCH`'s own rules (attribute
set, the set's required attributes, no price key, no content attribute); the entry is the `PATCH`'s,
`changedFields: ['attributeValues']`; a merge that changes nothing records nothing. `expectedVersion`
is honoured as on `update` (R-19.7). The contract says the owner validates and why
`validateAndMerge` is not the validator.

**Rejected.** *A new action `product.set_attribute_values`* — a second action for one write, which
breaks audit continuity (FR-003) and the record history's single action for attribute edits. *The
`PATCH`'s merge semantics* — the merge callback could not remove a value. *The caller validates
through `validateAndMerge`* (`custom-field-writes.md`'s rule for the other hosts) — it would refuse a
product for a required attribute outside its set, and would skip the attribute-set rule the route
holds.

**Ruling (architect, 2026-11-26):** Confirmed. The action string is the `PATCH`'s (R-2, FR-003: one action per write), and the owner-side validation is the only one that knows a product's required attributes are its set's, which `validateAndMerge` does not. The `custom-field-writes.md` amendment on this branch is the rule's single home for the exception and stands. Removal is safe as built: `assertRequiredAttributesPresent` runs on the whole merged bag, so a merge that drops a required attribute of the product's set is refused and writes nothing. That refusal must have its own test in `catalog-product-command-port.test.ts` if it does not already. The entry keeps the `PATCH`'s shape (`changedFields: ['attributeValues']`), not R-8's `changedCustomFields`, so the product's record history keeps one reader (`audit-state.md`).

### R-19.3 `applyScopedValues` takes the aggregate ports' `source`; the deprecated port keeps its registered-module rule

**Proposed.** The new method validates `source` with `aggregateCommandSourceSchema`, optional; absent,
the entry records `source: null` beside the actor (D-293.6). The deprecated `applyScopes` keeps
feature 174's R21 rule — a module id present in the registry — before it delegates, so its refusals
are unchanged. The cell cap and the duplicate refusal run on both (`assertIntegrationCells`).

**Rejected.** *The registered-module rule on the new method* — one port family with two grammars for
one option, and a refusal of codes such as `erp.sync` that every other aggregate port accepts.
*Requiring `source`* — R-4 rejects it for the system actor.

**Ruling (architect, 2026-11-26):** Confirmed. R-4 sets one `source` grammar for the port family. R-16.5 keeps a deprecated port's published refusals, so `applyScopes` keeps feature 174's R21 registered-module rule before it delegates.

### R-19.4 The Commands stay private factories of `CatalogAdminService`; route and port share the service method

**Proposed.** Each port method calls the service method the route calls (`createProduct`,
`updateProductAudited`, `archiveProduct`, …), which gains a trailing `caller?: CallerOptions` that it
hands to `withCallerOptions` around its own Command. The convention's "from the same factory in
`src/backend/commands/`" (item 2a.2) is met in substance — one factory, one Command, one entry — but
not in file location. `withCallerOptions` is the fourth local copy (R-18.6, refs #1961).

**Rejected.** *Extracting the ten product and variant factories into `commands/`* — they close over
the service's collaborators (slug allocation, the attribute-set guards, the completeness gate, the
category bridge), so the move is a rewrite of a 2 500-line service with no behaviour change, and the
route-side side effects (the default channel binding, `product.archived.v1`, the variant events) live
in the service methods, which the port must reach anyway (FR-013). It can follow on its own.

**Ruling (architect, 2026-11-26):** Confirmed. Convention item 2a.2 is about substance: one construction site per action, reached by both route and port, so hooks and the entry cannot differ. The `orders` precedent (R-18) extracted factories only where it converted a write to a Command. Here every write already is one. The two conditions are that the service method builds its one Command and nothing else does, and that the parity tests prove route and port produce the same entry. Extracting the factories is a later refactor, not owed by #1825. `withCallerOptions` is the fourth copy under R-18.6's bounded exception and is moved by #1961.

### R-19.5 `update` through the port is not completeness-gated

**Proposed.** The port runs the container's `catalogAdminService`, which has no completeness gate;
only the plugin's routes instance has one (feature 163, A-6: imports and connectors are never
gated). A status change through `update` is never refused `SCOPE_INCOMPLETE` and answers no
warnings, as through the deprecated port. Stated in the contract.

**Rejected.** *Composing the gate into the port* — it would start refusing connector writes the
deprecated port accepted, in the release that only deprecates it, against A-6.

**Ruling (architect, 2026-11-26):** Confirmed. Feature 163's A-6 (imports and connectors are never gated) and R-16.5 (a deprecated port's answers do not change in the release that only deprecates it) decide it. This narrows FR-008 for this one gate, as R-16.5 did for one refusal. The method's JSDoc must say the gate is the operator's, so an integration does not read its absence as a defect.

### R-19.6 The reindex of a searchable flip is queued for the port too

**Finding.** `setSearchReindexEnqueuer` was called only on the routes' service instance, so an
`isSearchable` flip through `catalogProductWritePort.updateAttributeByIdOrKey` already queued no
reindex — an FR-013 gap that predates this feature.

**Proposed.** The plugin hands the same enqueuer to the container's instance through a new plugin
option, `shareSearchReindexEnqueuer`, which `index.ts` wires. The requester of the queued operation is
the ambient administrator, else the system placeholder the route already uses.

**Rejected.** *The port resolving the plugin's instance* — it is built in the plugin body and carries
the completeness gate (R-19.5). *Leaving it* — FR-013.

**Ruling (architect, 2026-11-26):** Confirmed. FR-013 and item 2a.2: a side effect of the route follows the port call. Only the requester's identity is derived, from the ambient actor (R-4), never from input. Note that this changes the deprecated `catalogProductWritePort.updateAttributeByIdOrKey` too: a searchable flip through it now queues a reindex. That is the fix. The paid PIM modules were read (2026-11-26) and only seed `isSearchable: false` on create; their updates touch labels, `isFilterable`, `isVisibleOnProductPage` and `isVariantAxis`, so none of them queues a new job. The changeset must name the change.

### R-19.7 `expectedVersion` is the editor version; the deprecated `updateProduct` converts its token

**Proposed.** The product's concurrency rule is the editor version (`products.scope_version`, an
opaque decimal token on the `PATCH`). The port takes it as `options.expectedVersion: number`
(R-5), refuses a value that is not a non-negative safe integer `422 VALIDATION_FAILED`, and passes it
as the token; `update` and `setCustomFieldValues` honour it, every other method ignores it. The
port's input type drops `version` (`CatalogProductUpdateInput`), as R-16.4 dropped it from
Organization's inputs; the deprecated `updateProduct` moves a `version` it is given into
`expectedVersion: Number(version)`.

**Rejected.** *Keeping `version` in the input* — two spellings of one option on one call. *A string
`expectedVersion`* — changes the shared options type for one aggregate. The conversion loses nothing
in practice: the counter would need 2^53 saves of one product.

**Ruling (architect, 2026-11-26):** Confirmed, with one code change. R-5 types `expectedVersion` as a number and R-16.4 drops `version` from the input. Today a malformed token reaches `?::bigint` in `bumpScopeVersion` and answers a `500`, so converting it to a `422` changes no published refusal. But `Number()` also accepts `''`, `' 7 '`, `'0x1F'` and `'1e3'` and maps them to versions silently. **Code change (owed in this pull request):** in `createCatalogProductWritePort.updateProduct` (`catalog-write-ports.ts`), convert with `/^\d+$/.test(version) ? Number(version) : Number.NaN`, so any token that is not decimal digits reaches `versionTokenOf` and is refused `422 VALIDATION_FAILED`. Add a test for `''` and `'0x1F'`. The paid PIM modules and `comarch_xl` pass no `version` to `updateProduct` (read 2026-11-26), so delegation changes none of their answers.

### R-19.8 The deprecated `listAttributes*` keep their own reads

**Proposed.** `catalogProductWritePort.listAttributes` and `.listAttributesByFlag` keep calling the
admin service's reads rather than delegating to `catalogAttributeReadPort`; their deprecation points
at the read port. `listAttributesByFlag` takes `isRequired` and `isMassEditable`, which
`CatalogAttributeReadPort.listByFlag` does not, so delegation would change answers; the changeset
says to filter `listAll()` for those two.

**Rejected.** *Adding the two flags to the read port* — a read-port widening this story does not
need (and a typed-double change across the workspace); it can be added when a consumer asks.

**Ruling (architect, 2026-11-26):** Confirmed. R-10 sends reads to read ports, and R-16.5 forbids a deprecated port's answers from changing. Widening `CatalogAttributeReadPort.listByFlag` waits for a consumer (Principle IV, R-16.8's rule). The paid PIM modules call `listAttributes`, so keeping the admin service's read keeps their answers byte-identical.

## R-22 US7 (Project, #1828): decisions on the T006 inventory findings (2026-11-26)

The T006 inventory (`contracts/project-command-port.md` § *Inventory findings*) raised the questions
below, which R-16, R-17, R-18 and the precedents do not answer in terms. The implementing session had
no channel to the architect, so each was recorded as proposed with the alternative rejected; **all eight
are ruled below (architect, 2026-11-26), each confirmed**, R-22.3 and R-22.5 with a contract text change
owed. None needed the owner. None is irreversible, and none touches tenant isolation: every write still starts from
`ProjectAccess.loadVisible` under the ambient context and locks the Project in its Command. Code
references are to `origin/master` `d936722d5`.

### R-22.1 The port runs the route's service methods, which build the Commands

**Proposed.** `projects` has no `commands/` directory: each Command is built inline in the service
method its route calls (`ProjectService`, `MoveService`, `LinkService`, `ProjectCommentService`), and
that method also does what the route does around the Command — the workflow check, the completion gate
and the stage guards before it; Stage Tasks, mentions, a message's Members and a deleted Project's
Tasks after it. Each such method is split into the write (`createProject`, `updateProject`,
`applyOrganizations`, `applyMembers`, `moveProject`, `closeProject`, `reopenProject`, `link`, `write`,
plus `delete` / `remove` as they were) and the route's wrapper, which only renders the reader-language
answer. The port calls the write; the caller's `source` and `extensions` reach the Command through the
copied `withCallerOptions` (R-18.6), applied inside the service. This is convention item 2a.2's "the
one your admin route runs", reached the way `organizationCommandPort` reaches moderation and
restrictions — through the route's own runner.

**Rejected.** *Moving each Command into a `commands/*.command.ts` factory first* — some 1,500 lines
moved with no behavioural difference, and a conflict with #1950 (open), which edits the same
services and adds its own merge refusal to `lockProject`; through the services, a port call inherits
that refusal without either change knowing of the other. *A port over its own copies of the
Commands* — two write paths, the defect FR-002 removes.

**Ruling (architect, 2026-11-26): confirmed.** R-3 rejected *the port calls the route's service method* because services elsewhere are not Commands; R-2 measured every Project operation as C, so the premise does not hold here, and parity is still by construction: the route's wrapper and the port call one write method, and the wrapper only renders. The fourth `withCallerOptions` copy is behaviourally identical to `organizations'` and falls under R-18.6's bounded exception; #1961 must list `projects` beside the other three before merge. #1950's inheritance holds: every method but `create` (which locks no existing row) reaches `lockProject` (`link-service.ts`, `comment-service.ts`, `move-service.ts`, `project-service.ts`).

### R-22.2 `create` and `addComment` need an administrator behind the call

**Finding.** `projects.created_by_admin_user_id` and `project_comments.author_admin_user_id` are
`not null`: a Project is somebody's, and a comment has an author. The create Command refused a call
with no administrator with a plain `Error` inside its transaction (a 500); the comment service already
refused it `403 FORBIDDEN` before anything was read.

**Proposed.** Both are refused `403 FORBIDDEN` before anything is read when no administrator is behind
the call — the comment route's refusal, now also `createProject`'s first statement. A worker runs them
under `withSystemScopeActingFor(adminUserId, reason)` (the administrator who queued the work), which
the platform already offers; every other method runs under `withSystemScope` with the `system` actor.
The JSDoc says so on both methods and on the port. The investor case of #1828 needs neither.

**Rejected.** *Making the two columns nullable* — a migration and a widening every reader of
`ProjectComment.author` and of the creator would have to handle (`ProjectCommentSchema.author` is not
nullable), to let a write record nobody. *An `actorAdminUserId` input* — R-4: the actor is never input.
*Keeping the 500* — a refusal of the caller's context is not a server fault.

**Ruling (architect, 2026-11-26): confirmed.** R-4 and Principle XIII decide it: the actor is ambient and never input, and a `not null` author column cannot be satisfied by the `system` actor without fabricating an administrator. A `403` before any read is the comment route's existing refusal and is not a server fault. `withSystemScopeActingFor` also applies that administrator's Organization reach to the create, so no tenant widening (Principle XI).

### R-22.3 `expectedVersion` is the token the route checks; the record carries both

**Finding.** A Project has two optimistic-concurrency tokens (issue #449): `version` (its fields, state
and Stage — `PATCH`, `move`, `close`, `reopen` require it) and `configurationVersion` (its sets —
`PUT …/organizations` and `…/members` accept it, optionally). `ProjectRecord` carried neither, so a
caller could not pass back what it read.

**Proposed.** `options.expectedVersion` names the token the operation's route checks: `version` on
`update`, `setCustomFieldValues`, `moveToStage`, `close` and `reopen`; `configurationVersion` on
`setOrganizations` and `setMembers`; ignored by `link`, `unlink`, `addComment` and `delete`, whose
routes check none (R-5). A stale token is the route's **`409 PROJECT_CHANGED`**, not `VERSION_CONFLICT`
(convention item 5: refusals are the route's; R-16.5's precedent for a published code). Absent, it is
the version the method's own `loadVisible` read — the Command writes over that, under the Project's row
lock, and a change that landed in between is still refused rather than overwritten. `ProjectRecord`
gains `version` and `configurationVersion`, required, filled by the owner from the row.

**Rejected.** *Ignoring `expectedVersion` on the two sets and keeping `configurationVersion` as an
input member* — two spellings of "the version I read" on one port. *Requiring it* — R-16.6.
*Answering `VERSION_CONFLICT`* — the admin client already handles `PROJECT_CHANGED`; one refusal, one
code.

**Ruling (architect, 2026-11-26): confirmed, with one contract text change.** Convention item 5, R-16.5 and R-18.8 decide the code: the refusal is the route's published `409 PROJECT_CHANGED`. Absent, the token read by `loadVisible` is held, which is R-16.6's "writes over the version it reads, the row's lock still applies". Owed: `AggregateCommandOptions.expectedVersion`'s JSDoc (`packages/contracts/src/aggregate-ports.ts`) says `409 VERSION_CONFLICT` unconditionally; reword it to "refused `409` with the code the owner's admin route answers — `VERSION_CONFLICT` unless the port's JSDoc names its own". Both tokens stay **required** on `ProjectRecord`: a port's record is reached in the `call` direction, where a wider return is compatible (`contract-surface.md` § Directions), the owner is its only implementer (R-1), and the commercial modules' checkout holds no reference to `ProjectRecord` or `projectReadPort` (read 2026-11-26). R-18.7's optional form does not transfer: under `exactOptionalPropertyTypes` an optional token cannot be passed back as `expectedVersion`, which is its purpose.

**Addendum (#1986): the two sets hold the token they read; their admin routes keep their answer.** As merged in #1974, `setOrganizations` and `setMembers` with no `expectedVersion` passed `undefined` to `lockProjectForConfiguration`, which checks nothing: the Organizations diff, computed from a read outside the Command, was applied under the lock regardless, so a caller who read {X} and asked for {X, Y} after another set {Z} landed {Y, Z}, a set nobody asked for (the Members' archived-Role check reads outside the lock the same way). The port now passes `'read'` (`ConfigurationToken`, `project-service.ts`): the `configuration_version` its own `loadVisible` read, held to the lock, so that change is refused `409 PROJECT_CHANGED` and the stored set stays the other caller's — this ruling's text, now kept. The admin `PUT …/organizations` and `PUT …/members` still pass `undefined` when the body carries no `configurationVersion`, and the admin client sends none on either: refusing there would turn a published `200` into a `409` for a client the route has always accepted, which is a route change this follow-up does not make (#1828 shipped the port saying no admin route changes). They keep "last writer wins on the diff", pinned by a contract test; making the client send its token is the route's own change. `setCustomFieldValues` is unaffected: its `merge` runs on the bag read under the lock, so absent it needs no token. An `update` with an empty patch runs no Command, so — like a `setOrganizations` that changes nothing (R-22.5) — an unclaimed `extensions` key is not refused on it; the bus checks claims per Command against a hook registry the owner cannot read (`./composition` is the root's), and a probe Command would run the action's hooks and enqueue its `afterCommit` rows for a write that changes nothing. Both exceptions are named in `ProjectCommandPort`'s JSDoc.

### R-22.4 `update` is `projects.project.update` only

**Proposed.** The admin `PATCH` runs up to four Commands. The port's `update` takes the four fields of
the first (title, description, value, start date) and runs it alone; the values are
`setCustomFieldValues` (the second); visibility and listed people (`.visibility_set`,
`.viewers_set`) are not offered, as the contract's first draft already listed them as configuration.

**Rejected.** *The whole `PATCH` body* — one method of up to four Commands, of which only two are
hookable: `extensions` would reach some of them and be silently dropped by the others, and a caller
could not tell which write a refusal stopped (the second commits after the first, finding 3).

**Ruling (architect, 2026-11-26): confirmed.** Convention item 2a.2 and R-16.2: one method per Command the route runs for that operation, so a refusal and the `extensions` reach exactly one write. Visibility and viewers stay off the port as configuration (R-9); adding them later is additive (R-16.8's rule).

### R-22.5 `extensions` and `source` on `setOrganizations` go to the children

**Proposed.** `projects.project.organizations_set` is the parent of one `organization_add` /
`organization_remove` per change, records nothing and is not hookable; the children are (#1845). The
caller's options are applied to each child, so the hooks on them get the extension input, and each
child's entry records `source`. A set that changes nothing runs no Command and so checks no key. On
every other method the options reach the one Command it runs, and the bus refuses a key no present hook
module claims — every key on `setMembers`, `link`, `unlink`, `addComment` and `delete`, none of whose
actions is hookable (the R-18.8 rule).

**Rejected.** *The parent* — the bus would refuse every key, since nothing can claim one on an action
that is not hookable. *Declaring `organizations_set` hookable* — R-16.8: a declaration is a public
contract, added when something needs it; the children already name each Organization.

**Ruling (architect, 2026-11-26): confirmed.** R-16.8: the parent is not hookable and nothing can claim a key on it; the children name the Organization and are. One sentence is owed in `ProjectCommandPort`'s JSDoc: a set that changes nothing runs no Command, so an unclaimed `extensions` key is not refused on it.

### R-22.6 The answer is the record read after the write under the Organization rule

**Proposed.** The routes answer `ProjectDetail` (reader-language, with the caller's permissions). The
port answers `ProjectRecord`, read after the write through `ProjectAccess.rowAfterWrite` — the
Organization rule alone, the routes' own after-write read — so a write that took the Project out of the
acting administrator's visibility still answers it. `setOrganizations` answers `null` when the
caller's own change took the Project out of their reach (the route's `{ outOfReach: true }`); under
`withSystemScope` it never does. `link` answers `{ linkId }` and `addComment` `{ commentId }` — the ids
a caller needs for `unlink` and to find its comment; `unlink` and `delete` answer nothing.

**Rejected.** *`ProjectDetail`* — a language parameter and an admin-panel shape on a server-side port.
*`findVisible` after the write* — a Member who removed themselves would be told a committed change
did not happen.

**Ruling (architect, 2026-11-26): confirmed; no Principle XI risk.** Every method first passes `loadVisible`, which answers an invisible Project `404 PROJECT_NOT_FOUND` exactly as a missing one, and `rowAfterWrite` / `inReachAfterWrite` are reached only after a committed write that began there. So `null` from `setOrganizations` reports only the effect of the caller's own permitted write on a Project it could see: it confirms nothing the caller could not already see. `rowAfterWrite` keeps the Organization rule, so a Project another writer has moved out of reach since answers `404`. The condition, binding: neither method may ever serve a first read (its JSDoc says so). Keep it that way.

### R-22.7 `setCustomFieldValues` runs the `PATCH`'s Command, with the merge under the lock

**Proposed.** One factory, `ProjectService.#customFieldsCommand`, builds
`projects.project.custom_fields_update` for the route and the port. The route's merge answers the bag it
validated before the Command, held to the `version` that read carried (unchanged); the port's is the
caller's merge, run on the bag the Command read under the row lock, as `organizationCommandPort`'s is.
A merge that changes nothing writes, bumps and records nothing (spec edge case "same value"), the hooks
still running with an empty `changedCustomFields`. Unlike Organizations (R-16.2), the admin edit and the
port run **one** action, so a hook that must see every change of the values registers once.

**Rejected.** *Recording an entry for a no-op merge*, as `organization.set_custom_field_values` does —
the spec's edge case asks for nothing recorded, and the route never runs the Command for an unchanged
bag.

**Ruling (architect, 2026-11-26): confirmed.** The spec's *Same value* edge case decides it: a write that changes nothing records nothing. `organization.set_custom_field_values` recording an entry for a no-op merge is the outlier. R-16.2 and T025 keep it there for parity with the deprecated `organizationCustomFieldWritePort`, so the inconsistency is accepted for now. Align Organizations to the edge case in the change that removes the deprecated port.

### R-22.8 `addComment` takes the route's body, notes and messages alike

**Proposed.** `CreateProjectCommentBody` (`kind: 'note' | 'message'`), running
`projects.project.note_add` or `.message_add` as the route does; a message tells the Project's other
Members who may see it, after the commit, for both paths.

**Rejected.** *Notes only*, as the contract's first draft's table had it — the route is one operation
for both kinds, and an integration posting into the internal thread would otherwise have no way to.

**Ruling (architect, 2026-11-26): confirmed.** The port offers the route's operation (2a.2), and the route takes both kinds. The entry records the comment id and the body's length, never the body (`audit-state.md` list 1), on both paths. The message notice still passes each recipient's visibility.
## R-18 US4 (Order, #1823): decisions on the T003 inventory findings (2026-11-26)

The T003 inventory (`contracts/order-command-port.md` § *Inventory findings*) raised the questions
below, which R-16, R-17 and the precedents do not answer in terms. The implementing session had no
channel to the architect, so each was recorded as proposed with the alternative rejected; the
architect's ruling (2026-11-26) closes each item. None is a business call, irreversible, or touches tenant isolation. Code
references are to `origin/master` `934991c5b`.

### R-18.1 `orderPaymentStatusApplyPort` is kept, not deprecated

**Finding.** `data-model.md` § *Port disposition* deprecates `orderPaymentStatusApplyPort` in favour of
`orderCommandPort.applyPaymentStatus`. The two are not the same operation: the apply port writes on the
**caller's** `EntityManager`, inside `payments`' settlement transaction, because `payments_order_fk`
holds the payment row and `orders.payment_status` together (D-169); it judges the move for the
`settlement` actor (which admits `failed`); it answers a refused move as a value so the payment row
still commits; and it records no entry of its own (the lifecycle move after the commit does).

**Proposed.** Keep it, as a capability port with semantics the aggregate port does not have
(convention item 2a.9). `applyPaymentStatus` is the operator's change, as the admin route makes it: its
own transaction, the operator's edges, one `order.payment_status_transition` entry. `data-model.md` §
*Port disposition* is amended.

**Rejected.** *Deprecate it and delegate* — a port call opens its own transaction (R-6), so the
settlement would commit the payment row and the order's money axis separately, the failure
`payments_order_fk` exists to prevent. *An `em` parameter on `applyPaymentStatus`* — R-6 rejects it.

**Ruling (architect, 2026-11-26):** Confirmed. R-6 refuses an `em` parameter and `payments_order_fk` (D-169) needs the payment row and the money axis in one transaction, so this is semantics the aggregate port does not have — `module-composition.md` item 2a.9 admits exactly that capability port. Not deprecated; the `data-model.md` amendment stands.

### R-18.2 The status Command records the ambient actor; the deprecated port's `actor.source` becomes `source`

**Proposed.** `order.status_transition` runs on the Command Bus, so its entry names the ambient actor,
for every caller. The deprecated `orderTransitionPort.applyStatus` delegates to
`orderCommandPort.applyStatus(orderId, { to, reason }, { source: actor.source })`: the input `actor` is
no longer the entry's (R-17.7's rule: an actor is never input), and its `source` (`payment`, `shipment`)
is recorded as the entry's `source`. The actor the `order.status.*` events carry is derived from the
ambient context (`ambientOrderStatusActor`), with `source` when it is one the event vocabulary names.
Consequence: a buyer's own cancellation is recorded in `actorCustomerAccountId` (the bus's column for a
customer acting for itself) rather than in `impersonatedCustomerAccountId`; the cancellability predicate
(`domain/status-authorship.ts`, issue #284) counts that column as a named actor. And a hold the
settlement ingress wrote is no longer recognisable by its missing actor alone — an operator recording a
decline through `POST /api/v1/payments/receive` is now the ambient administrator — so the predicate also
reads `stateAfter.source === 'payment'` as the ingress (the fact its header said it lacked). Its answers
are therefore unchanged, and entries written before 0.113.0 read as before.

**Rejected.** *Keep the hand audit for the deprecated port's callers* — two write paths for one
action, the defect FR-002 removes. *Map a customer actor into `impersonatedCustomerAccountId`* — records
an impersonation that did not happen.

**Ruling (architect, 2026-11-26):** Confirmed. An actor is never input (R-4, R-17.7, Principle XIII), and recording the buyer in `impersonatedCustomerAccountId` was a misattribution the bus now corrects; `audit_logs`' viewer and recent-activity feed already render `actorCustomerAccountId` (spec 170), and no other reader of `order.status_transition` entries reads the actor columns. The predicate keeps its answers: an operator's decline through `POST /api/v1/payments/receive` carries `source: 'payment'` and reads as the ingress, so it does not block the buyer's cancel; a shipment move under an ambient administrator now reads `named_actor`, which fails closed and is excluded by the `statusOnFailure` comparison anyway. Owed in this pull request: the header of `domain/status-authorship.ts` still says `source` "is not read here" and that the two ingresses "record identically" — rewrite it to the new rule. `source` is trusted because only in-process port callers set it and no route reads it from a request body (R-7); keep it that way.

### R-18.3 `place` stays out of this change; #1887 owns placement as a Command

**Proposed.** #1823 lists `place` and the payer; #1887 states that placement is not a Command and makes
it one (`order.place`, with hook data), and that #1823's `place` then runs it. A port method may only sit
over a Command (R-2), so `place` is added with #1887 (US11, T097–T101), additively (R-1), and
`orderPlacementPort` is deprecated then. What the payer needs from this change is on the read side:
`OrderRecord.payer` (R-18.7).

**Rejected.** *Publish `place` over the current placement* — the port would promise hooks and an audit
entry the buyer's placement does not write.

**Ruling (architect, 2026-11-26):** Confirmed. R-2: a port method sits over a Command, and placement is not one until #1887; `place` is added additively there (R-1).

### R-18.4 Comments are the `order.comment.add` Command for the operator and the buyer

**Proposed.** One factory, `makeOrderCommentAddCommand`, for `POST /api/v1/admin/orders/:id/comments`,
`orderCommandPort.addComment` and the buyer's `POST /api/v1/orders/:id/comments` (through the module's
own service — a customer session never resolves the port, R-17.5). The entry records `commentId`,
`isCustomerVisible` and `notifyCustomer`; never the body. The notice stays after the commit, in the
service, for route and port alike. Both `command-coverage-ignore` markers go.

**Rejected.** *The operator's comment only* — one entity with two write paths, and an ignore marker
whose reason ("not audited domain state") the other path would contradict. *Recording the body* — free
text in a global audit table (`audit-state.md` list 1).

**Ruling (architect, 2026-11-26):** Confirmed. One entity, one write path (R-3); the body is free text and stays out of audit state (`audit-state.md` list 1). The buyer's path keeps its existing ownership check before the Command runs (Principle XI); the ambient customer is the entry's `actorCustomerAccountId`.

### R-18.5 The buyer's cancellation runs the module-internal outcome helper, not the port

**Proposed.** `CustomerOrderCancellationService` resolved `orderTransitionPort` and so would have moved
to `orderCommandPort`; R-17.5 forbids a customer-session route the aggregate port. It runs
`applyStatusAsOutcome` (`services/order-status-outcome.ts`), the function the port's `applyStatus` runs,
over the same transition engine — the same Command, outcome and follow-ups. `payments`' buyer payment
retry reads terminality from `orderReadPort.isTerminal`, a read port, which a customer route may use.

**Rejected.** *Resolve the port from the buyer's route* — R-7, R-17.5.

**Ruling (architect, 2026-11-26):** Confirmed. R-7 and R-17.5 decide it: a customer session never resolves the aggregate port; running the same module-internal helper keeps one Command and one outcome.

### R-18.6 `withCallerOptions` is copied a second time, into `orders`

**Proposed.** R-17.6 says the helper moves to `@endora-commerce/platform/commands` when a third module
needs it; `orders` is that module (with `organizations` and the unmerged `customer_accounts` copy).
`packages/platform/src/commands/` is held by another session (spec 189, middleware) and may not be
edited from here, so `orders` copies the twenty lines; the move is owed as a follow-up once that
surface is free, and takes all three copies with it. Follow-up: refs #1961.

**Rejected.** *Import `organizations`' copy* — another module's internals (Principle I).

**Ruling (architect, 2026-11-26):** Confirmed as a bounded exception to R-17.6's trigger. `packages/platform/src/commands/` is held for spec 189, so the third copy is accepted; a follow-up issue is filed before merge, labelled for spec 189's surface, and moves all three copies (`organizations`, `customer_accounts`, `orders`) in one change once that surface is free. The copy must stay byte-identical in behaviour to `organizations`' (no local drift).

### R-18.7 `OrderRecord.payer` is optional on the type

**Proposed.** `payer?: OrderPayer | null`, always filled by `orders` from the stored payer (the admin
serialiser's shape), as `payerOrganizationId?` already is on the same record, so a record built by a
consumer's test double before 0.113.0 still compiles. `data-model.md` wrote it required.

**Rejected.** *Required* — every hand-built `OrderRecord` outside this repository stops compiling in the
release that only adds the field; the read direction gains nothing from the `?`'s absence.

**Ruling (architect, 2026-11-26):** Confirmed. `OrderRecord` is a read-direction type: either form is compatible for a reader (`contract-surface.md` § Directions), and the optional form also keeps hand-built doubles compiling; `orders` always fills it. `data-model.md` is amended to the optional form.

### R-18.8 Published refusal codes are kept on the port; `expectedVersion` and `extensions`

**Proposed.** `setExternalReference` answers a malformed value `400 VALIDATION_FAILED`, as the published
`orderExternalReferencePort.set` does (R-16.5's precedent), not the convention's 422;
`setCustomFieldValues` answers an unknown order `404 NOT_FOUND`, as its route does. The other methods'
input refusals are `422 VALIDATION_FAILED`. `expectedVersion` is ignored by every method (no `version`
column, R-5). `extensions` reach the bus, which refuses every key (`422 COMMAND_EXTENSION_UNCLAIMED`)
until an Order action is declared hookable; declaring them is #1887's (placement) or a later need's
(R-16.8's rule).

**Rejected.** *Unifying on 422* — changes a published refusal in the release that only deprecates its
port.

**Ruling (architect, 2026-11-26):** Confirmed. R-16.5 keeps a published refusal code over the convention's; R-5 and R-16.6 ignore `expectedVersion` where the row has no version; R-16.8 leaves hookability to the first need, so the bus's `COMMAND_EXTENSION_UNCLAIMED` is the right answer meanwhile. The port's JSDoc says `expectedVersion` is ignored, so a caller is not misled.

### R-18.9 `isTerminal` is a required method of `OrderReadPort`

**Proposed.** The read moves to `orderReadPort` as the disposition table says, as a required method
(D-97.3 refuses optional ones). The only implementer is the owner (R-1); four in-repository test doubles
gained the method; the commercial modules' checkout holds no full double of the read port.

**Rejected.** *Keep it on the deprecated port only* — a read on a write port is what R-10 removes.

**Ruling (architect, 2026-11-26):** Confirmed; not a contract-surface break. A port method's direction is `call` (`contract-surface.md` § Kinds): adding a method is compatible for every caller, and the only implementer is the owner (R-1). The commercial modules' checkout was read (2026-11-26): paypal, stripe, autopay, tpay, payu, inpost, dhl_parcel only call the port; their doubles (`inpost` `adapter-renderers.test.ts`, `generate-and-poll.test.ts`; `tpay` `notification-payload-projection.test.ts`) are partial objects cast `as unknown as OrderReadPort` or untyped, so none stops compiling. `check:port-shape` refuses the optional form (D-97.3).

## R-23 US10 (Task, #1829): decisions on the T009 inventory findings (2026-11-26)

The T009 inventory (`contracts/task-command-port.md` § *Inventory findings*) raised the questions
below, which R-16 to R-22 and the precedents do not answer in terms. Each was recorded as proposed;
**all eight are ruled below (architect, 2026-11-26)**: R-23.1 changed, the other seven confirmed, three
with a JSDoc sentence owed. None needed the owner. None is irreversible: each is a port's behaviour in an unreleased change.
None touches tenant isolation either, because a Task's reach is its context rule and every write
still starts from `TaskAccess.loadVisible` under the ambient context. The precedents applied without
a new decision are these. The port runs the routes' own service methods, split into the write and the
route's rendering (R-22.1); the actor is ambient (R-4). `withCallerOptions` is a fifth copy (R-18.6,
refs #1961). A no-op records nothing (R-22.7). Code references are to `origin/master` `dfd043bbd`.

### R-23.1 `update` takes the `PATCH` body without its values, and runs the route's Commands in the route's order

**Proposed.** `TaskUpdatePatch` is `UpdateTaskBody` without `customFieldValues`: the fields, the
context, the parent, the priority, the tags, the assignees (replace, or add and remove) and privacy.
`update` runs the route's write, `TaskService.updateTask`, so the same Commands run in the same order:
`privacy_change` to public, `parent_change`, `tasks.task.update`, `priority_change`, `tags_change`,
`assignees_change`, then `privacy_change` to private. Each is its own transaction, as on the route,
and the parent comes first because it is the one refused inside its Command. Values are
`setCustomFieldValues`.

**Rejected.** *`tasks.task.update` alone, as R-22.4 decided for Projects.* Assigning, prioritising,
tagging, nesting and privacy would then be unreachable from server code, and that is the gap #1829
was filed for ("server-side code cannot update a Task"). R-22.4's own reason does not hold here.
That reason was that `extensions` would reach some of the Commands and be dropped by others, but no
Task action is hookable. The bus therefore refuses every key on the first Command, before anything is
written (finding 8). *One parent transaction around the sequence* — it changes what the admin `PATCH`
commits, which is the route's behaviour and out of this feature's scope. *One method per Command
(`setAssignees`, `setPriority`, `setTags`, `setParent`, `setPrivate`)* — five methods #1829 did not
list, each a copy of one branch of the `PATCH`, with the same partial-write property between them as
the route has between its Commands.

**Ruling (architect, 2026-11-26): changed.** `module-composition.md` item 2a.2 ("each method runs
exactly one of your Commands") and 2a.7 / R-6 ("a call is its own Command transaction") decide it, and
the proposal breaks both. The stated reason answers only half of R-22.4's: no hookable action removes
the dropped-`extensions` problem, not the other half — when the third of seven Commands refuses, two
have committed, the caller receives the third's refusal and cannot tell from it which writes landed. A
port is a published contract; the route's partial-write property must not become one. Binding change:
- `update` takes `title`, `description`, the due date and time, `startOn` and `context`, and runs
  `tasks.task.update` alone, with the route's checks for those fields (take-out / put-in, assignees
  seeing a new record, `TASK_PRIVATE_IN_CONTEXT`).
- Five one-Command methods: `setParent(id, { parentTaskId: string | null })`,
  `setPriority(id, { priorityCode: string | null })`, `setTags(id, { tagIds })`,
  `setAssignees(id, { set } | { add, remove })` and `setPrivate(id, { private: boolean })`; each takes
  the shared options last and answers the `TaskRecord` after the write (R-23.5).
- `setPrivate` checks against the row as it stands: only the Creator, no context, assignees within
  `{ Creator }`. A caller making a Task private clears its context and assignees first, in that order.
- Each method runs the same factory as the route, and the pre-checks move into helpers the route's
  `updateTask` and the method both call, so the refusals are the route's (2a.5). The route's sequence
  and per-Command transactions are not changed.
- Owed: `contracts/task-command-port.md`, the `TaskCommandPort` JSDoc, the EN/PL module docs, and one
  parity test per method, each asserting that exactly one audit row is written.
Five methods #1829 did not list are additive (R-16.8's rule) and are what item 2a requires.

**Amendment (2026-12-03, issue #1995 item 1).** "Clear the assignees first, then `setPrivate`" is
the order in which a caller's own calls succeed, not what keeps a private Task unassigned. The
checks before the Command read the Task unlocked, so a `setPrivate(true)` and another caller's
`setAssignees({ add })` could both pass them and both commit. "A private Task has no assignee but its
Creator" is therefore re-checked inside the Commands, under the Task's row lock, which both take
first: `tasks.task.privacy_change` to private refuses when the committed assignees name anybody else,
and `tasks.task.assignees_change` on a private Task refuses a set that does. The refusal is the
pre-check's own, `422 TASK_PRIVATE_ASSIGNEE`, so a caller cannot tell which check made it, and whichever
of two racing writes commits second is refused. The route gets the same guarantee: its `PATCH` runs
the same factories. No database constraint backs it: the rule spans `tasks` and `task_assignees`,
which a `check` cannot express and a trigger pair would duplicate in another place than the Command.

### R-23.2 Seven methods need an administrator behind the call, refused `403 FORBIDDEN` before anything is read

**Proposed.** Five author columns are `not null` (finding 3), and a draft is its Creator's (FR-037).
`create`, `createMany`, `publish`, `relate`, `link`, `addReminder` and `addComment` are therefore
refused `403 FORBIDDEN` before anything is read when no administrator is behind the call. That is
`addComment`'s refusal today, and R-22.2's. A worker runs them under
`withSystemScopeActingFor(adminUserId, reason)`, and `publish` under the draft's Creator: acting for
anybody else is the route's 404. The other seven methods run under `withSystemScope` with the
`system` actor. The deprecated `taskWritePort.createMany` delegates and so answers that `403` where it
used to throw a plain `Error` (a 500) inside its first Command.

**Rejected.** *Nullable author columns* — a migration and a widening of every reader, so that a
write can record nobody (R-22.2). *Keeping the 500* — refusing the caller's context is not a server
fault. *Letting the system publish anybody's draft* — the draft is the Creator's until they publish
it (FR-037). Until then the system would announce, as theirs, something they had not finished.

**Ruling (architect, 2026-11-26): confirmed.** R-22.2 and R-4 / Principle XIII decide it. A
`not null` author cannot be filled by the `system` actor without making up an administrator. The
deprecated `createMany` moving from 500 to 403 is not a contract break: the 500 was an unhandled fault,
not a published refusal. Its one caller, `projects`' Stage Tasks, always runs with an administrator
(`projects/src` opens no system scope), so nothing that worked stops working.
`withSystemScopeActingFor` brings that administrator's reach with it, so XI is not widened.

### R-23.3 A private Task, and another administrator's draft, are read-only to the bare system scope

**Proposed.** `assertMayChange` is unchanged: under `withSystemScope` every write but a delete of
another administrator's private Task answers `403 TASK_PRIVATE_READ_ONLY`, as it does for every
administrator but the Creator (owner ruling Q1 = B). A worker that must change one acts for its
Creator. The system sees private Tasks (the read port is not narrowed for it), and deleting one stays
open to it, as to a `tasks:see_private` holder.

**Rejected.** *Exempting the system actor* — any integration could then rewrite a Task its Creator
marked private, which FR-038 promises nobody but the Creator may change.

**Ruling (architect, 2026-11-26): confirmed; no XI or XIII risk.** "Private" is FR-038's Creator
rule, not a tenant boundary (XI's boundary is the Organization, and every write still starts from
`loadVisible`). The asymmetry is the route's, ruled by the owner (Q1 = B): change is the Creator's
alone, and deletion is open to anyone who may see the Task. The bare system scope sees private Tasks
(R-7: the caller is the gate), so it is in the `tasks:see_private` holder's position, delete
included. A delete runs `tasks.task.delete` through the bus and records the `system` actor and the
caller's `source` (XIII). `deleteInContext` never reaches a private Task, which has no context.
Owed: one sentence in the port's JSDoc naming the asymmetry.

**Amendment (2026-12-03, issue #1995 item 3): a draft is read-only to the bare system scope too.**
The ruling above named private Tasks only, so under `withSystemScope` a draft could be updated,
re-assigned, re-parented, tagged, moved and given custom-field values. Only `publish` (R-23.2) and
`setPrivate` (the Creator's alone) were refused. R-23.2's own reason covers those writes: a draft is
its Creator's until they publish it (FR-037), and publication announces its content, its assignees
included, as theirs. `TaskAccess.assertMayChange` therefore also refuses a draft whose Creator is
not the administrator behind the call, with `403 FORBIDDEN`. That is the code `publish` and
`setPrivate` answer for the same condition, and its remedy is the same: run the call under
`withSystemScopeActingFor(creatorId, reason)`. The private check runs first, so another
administrator's private draft still answers `403 TASK_PRIVATE_READ_ONLY`. Deletion stays open, as
for a private Task: a draft emits no event, `deleted` included, and announces nothing. The
module's own maintenance Commands, `deleteInContext` and the status and priority reassignments do
not pass through `assertMayChange` and are unchanged. For an administrator the new check cannot be
reached, because somebody else's draft is already `404 TASK_NOT_FOUND`, so the admin routes are
unchanged. *Rejected*: keeping the writes open and documenting them (the system could fill a draft
that its Creator's `publish` then announces); content edits open with assignee changes refused (an
arbitrary line, since a status, due date or parent is announced as an assignee is); a new
`TASK_DRAFT_READ_ONLY` (a code no screen can raise, rejected at T078 as `TASK_DRAFT_ONLY_CREATOR`
was); 404 (the system reads drafts). This narrows a method released in `0.113.0`. Types and codes
are unchanged, so it ships as a stated behaviour change (`minor`, upgrade note), following #2146.

### R-23.4 `setStatus` takes `{ to, from? }`; `to` is not validated on the port

**Proposed.** `from` is the route's optimistic check. Absent, it is the status the method's own
`loadVisible` read, and a Task moved since is still refused with the route's
`409 TASK_TRANSITION_CONFLICT`, the R-16.6 rule for "the version I read". `to` and `from` are not
parsed with `taskStatusCodeSchema`. A code the workflow does not hold, malformed or not, reaches the
Command and is the route's `422 TASK_STATUS_UNKNOWN` with `details.statusCode`. A move the
workflow forbids is `409 TASK_TRANSITION_FORBIDDEN`, naming the permitted statuses in English
(`en`), since a port has no reader. `expectedVersion` is ignored by every method: a Task has no
`version` column (R-5).

**Rejected.** *Parsing `to` with the route's schema* — a malformed code would be
`422 VALIDATION_FAILED`, a second answer to "not a status of this workflow". That was the blocking
finding on #1963's status codes. *Requiring `from`* — R-16.6: an integration that just read the
record would have to send back what the port already reads.

**Ruling (architect, 2026-11-26): confirmed.** Item 2a.5 decides it. Refusals are the admin route's
`HttpError`s. An outcome type is the exception, allowed only for a status change whose callers answer a
third party, and only when the method's JSDoc says so. `TaskCommandPort.setStatus` promises no outcome,
and it has no server-side caller: `projects` uses only `createMany` and `deleteInContext`. #1963 does
not carry over. The order port's refusals are values because the payment ingress answers a gateway.
The lesson that does carry over is one answer for "not a status of this workflow", which not parsing
`to` gives. If a caller that answers a third party appears, it is an additive outcome method, not a
change to this one.

### R-23.5 Answers: the record after the write, an id where the caller needs one, nothing otherwise

**Proposed.** `create`, `update`, `setStatus`, `setCustomFieldValues` and `publish` answer the
`TaskRecord` read after the write by its id (`TaskAccess.rowAfterWrite`, never a first read), so a
write that moved the Task out of the caller's sight still answers it.
- `createMany` answers `{ ids }` and `deleteInContext` answers `{ deleted }`, as today.
- `link` answers `{ linkId }`, the id `unlink` takes. Linking a record already linked answers the
  existing link's id and records nothing.
- `addReminder` answers `{ reminderId }` and `addComment` answers `{ commentId }`.
- `relate`, `unrelate`, `unlink` and `delete` answer nothing.
- `relate` and `unrelate` take the other Task's id, as their route does (finding 6).

**Rejected.** *`TaskDetail`* — a reader language and an admin-screen shape on a server-side port
(R-22.6). *Answering the sub-task count from `delete`* — a count of what the caller may see, a
reader's number, which `withSystemScope` would answer for nobody.

**Ruling (architect, 2026-11-26): confirmed.** R-22.6 decides it. The answer is the record read after
the write, not a reader-language shape, and `rowAfterWrite` never serves a first read. Every method
passes `loadVisible` first, so the answer reveals nothing the caller could not already see (no XI
risk). The five methods R-23.1 adds answer the `TaskRecord` too.

### R-23.6 The hand-recorded entries stay inside their Commands, without `source`

**Proposed.** Four entries are recorded by hand on the Command's own transaction: a deleted Task's
former sub-tasks (`parent_change`, `reason: 'parent_deleted'`), the other side of a relation, the
relative reminders a cleared due date removes, and the Tasks a configuration removal moves. They are
kept as they are. Each is a second object's entry in the same transaction, under the same actor. They
do not carry the caller's `source`, which goes on the entry of the Command the method runs.

**Rejected.** *Child Commands for each* — one more action per side effect, with nothing to gain:
no Task action is hookable, and the entries already commit and roll back with their Command.
*Copying `source` onto them* — `withCallerOptions` wraps the Command's own outcome. Reaching the
hand-recorded entries would mean threading the caller's options through `recordAuditFromContext`
call sites shared with configuration writes that have no caller.

**Ruling (architect, 2026-11-26): confirmed; not an XIII gap.** XIII asks that the write run through
`CommandBus.run` so auditing and undo stay uniform. Each entry is written on the Command's own
transaction under the Command's actor and commits or rolls back with it, so that holds. `source` is
R-4's attribution of the Command, and `withCallerOptions` puts it into that Command's `stateAfter`. A
side-effect entry without it is still attributed through its actor and its transaction. Owed: one
sentence in the port's JSDoc saying that `source` is recorded on the entry of the method's Command
only. Carrying it to the second-object entries is platform work (an ambient source that
`recordAuditFromContext` reads) and belongs with #1961, not in this change.

### R-23.7 `createMany` and `deleteInContext` keep the write port's semantics

**Proposed.** Both move onto `taskCommandPort` as they are. `createMany` keeps the context owner's
path: no record-sight check, assignees active only (the #506 ruling for a Stage's holders), source-key
idempotence (R-19), at most `TASK_WRITE_PORT_BATCH_MAX`, and no bell. `deleteInContext` deletes every
Task of the record, whoever may see it. `taskWritePort` delegates to the same service, so the two
names are one implementation.

**Rejected.** *`createMany` as `create` in a loop* — it would add the `tasks:read` and `canSeeAs`
checks that refuse a Stage's holders and fail the whole batch (issue #506's ruling). It would also
lose the source keys a retried Stage entry depends on.

**Ruling (architect, 2026-11-26): confirmed.** `data-model.md` § *Port disposition* already moves
both onto `taskCommandPort` with `taskWritePort` deprecated and delegating (R-10, item 2a.9). The
#506 ruling and R-19's source-key idempotence decide their semantics. They are the one bounded
exception to item 2a.2 and 2a.7: one Command per Task, each its own transaction. They are kept because
a retry after a partial batch creates or deletes only what is missing, which `update` (R-23.1) could
not promise. No XI risk: the context type must belong to a present module, and the only caller is the
context's owner acting on its own record.

### R-23.8 `setCustomFieldValues` runs the `PATCH`'s Command with the merge under the row lock

**Proposed.** One factory, `changeTaskCustomFieldsCommand(id, merge)`, now takes a merge over the bag
it reads under the Task's lock. The route passes the bag it validated before the Command
(unchanged), and the port passes the caller's merge. Before the Command the port asks `loadVisible`
and `assertMayChange`, as the `PATCH` does. A merge that changes nothing writes and records nothing
(R-22.7). The admin edit and the port run one action, `tasks.task.custom_fields_change`, so one hook
registration sees every change. A merge that answers anything but a plain object is refused
`422 VALIDATION_FAILED` with nothing written.

**Rejected.** *A second Command for the port* — two write paths, the defect FR-002 removes.


**Ruling (architect, 2026-11-26): confirmed.** Item 2a.2 (one factory, one action on both paths) and
R-22.7 (a no-op records nothing) decide it. The merge running under the row lock is R-16.2's and
R-22.7's form.

**Bisectability (architect, 2026-11-26).** That commit `c829c9dfd` does not typecheck on its own does
not block. No repository rule asks every commit to build: CI judges the pull request's head, `dco` is
the only per-commit check, and master takes merge commits, so `git bisect --first-parent` steps over
it. Squashing it into `dd7395ddf` is welcome and not required.
## R-20 US8 (Category, #1826): decisions on the T007 inventory findings (2026-11-26)

The T007 inventory (`contracts/catalog-category-command-port.md` § *Inventory findings*) raised the
questions below, which R-16, R-17, R-18 and the precedents do not answer in terms. The implementing
session had no channel to the architect, so each was recorded *proposed* with the alternative
rejected; the architect's ruling now closes each entry. None is a business call or irreversible, and none changes a tenant-isolation
or sales-channel path (R-20.5 names the one sales-channel write the port reaches and leaves it as it
is). Code references are to `origin/master` `d936722d5`.

### R-20.1 `move` is `category.update` with the parent and an optional sort order

**Finding.** There is no move action. The tree editor (`CategoriesTree.tsx`) sends the parent in the
same `PATCH …/categories/:id` that edits the name and slug, and the tree has no drag-reorder that
renumbers siblings.

**Proposed.** `move(id, { parentId: string | null; position?: number }, options?)` runs
`makeUpdateCategoryCommand` with `parentCategoryId` and, when `position` is given, `sortOrder` —
nothing else. `position` is the `sortOrder` integer the tree is ordered by, not an index; absent, the
sort order is left. `null` moves to the root (R-16.3's reasoning). The entry, the cycle guard
(`409 CATEGORY_MOVE_CYCLE`) and `category.updated.v1` — the navigation flush of US8 scenario 1 — are
the admin `PATCH`'s.

**Rejected.** *A new `category.move` action* — FR-003 keeps the action the admin path records, and the
admin path records `category.update`; a second action would split one operation's history, and the
admin route would have to move to it too. *`position` as a sibling index* — the port would renumber
siblings, N writes that no admin operation performs, so there is no route to have parity with.

**Ruling (architect, 2026-11-26):** Confirmed. FR-003 and R-2 decide it: the admin path records `category.update`, so `move` runs that Command and nothing else, with the route's cycle guard and the route's event. `null` moves to the root (R-16.3). A `position` that would renumber siblings has no route to have parity with (R-9).

### R-20.2 `setCustomFieldValues` is `category.update` with the caller's merge

**Finding.** The admin sets a category's custom-field values with the same `PATCH`, validated by
`CustomFieldValuePort.validateAndMerge` inside `category.update`.

**Proposed.** `makeUpdateCategoryCommand` takes the custom-field write as a merge function
(`customFields`). The admin path passes "validate this patch with the administrator's rules"; the port
passes the caller's `CustomFieldMerge`, over a copy of the stored bag, with no validation of its own
(FR-012, `custom-field-writes.md`). Same action, same state, same `category.updated.v1` (search
re-indexes the subtree, the storefront category cache is flushed) as the admin `PATCH` carrying only
`customFieldValues`, which is what parity is measured against.

**Rejected.** *A new `category.set_custom_field_values` action*, as Organization has — Organization's
came from a narrow port that already recorded it (R-16.2); here the admin path for the operation records
`category.update`, and a second action would make a hook author register on two actions for one bag.
*Skipping the event for a values-only write* — the admin `PATCH` emits it, so the port would refresh
less than the route (FR-013). *Adding `changedCustomFields` to `category.update`'s state now* — it
changes the admin entry's shape; left to a follow-up (inventory finding 4).

**Ruling (architect, 2026-11-26):** Confirmed. R-20.2's own reasoning and R-19.2 decide it: the action string is the `PATCH`'s (R-2, FR-003), the merge is the caller's (R-8, `custom-field-writes.md`), and the event follows the route (FR-013). The `custom-field-writes.md` amendment on this branch is the rule's single home and stands. Category is platform-global (`audit-state.md` §5), so the bag on `category.create`'s entry is not a Principle XIII leak. One residue: `category.update`'s entry for a values-only write reads `before` = `after`, which falls short of R-8's `changedCustomFields`. That is the second pre-existing gap and gets its own issue (below), not this pull request.

### R-20.3 Thresholds become `category.inventory_thresholds.set`; `inventory` stops counting them

**Finding.** `CategoryAdminService.setInventoryThresholds` wrote three columns with no audit
(`command-coverage-ignore`), and `inventory`'s `ThresholdAdminService.patch` counted the category half in
its one `low_stock_threshold.update` summary (`perCategoryCount`).

**Proposed.** A Command owned by `catalog`, `category.inventory_thresholds.set`, object type `category`,
`before`/`after` the three columns (`inventoryThresholdHigh` / `Medium` / `Low`; Category is
platform-global, `audit-state.md` §5). A patch that changes nothing answers `skipAudit` and writes
nothing. No event: no product document and no cached storefront read carries them through a tag this
module flushes. The port's patch is parsed with `inventory`'s own triple schema (`thresholdTripleSchema`,
integers or `null`). `inventory` calls `catalogCategoryCommandPort.setInventoryThresholds` and its
summary keeps `global` and `perProductCount`; a patch that touches only categories writes no summary.
The two modules still write in separate transactions, as before.

**Rejected.** *Keeping `perCategoryCount` in the summary* — one change recorded twice, under two object
types (T084: "no double audit"). *Routing thresholds through `category.update`* — a rename-shaped entry
and a subtree re-index for a display band, which the old port's JSDoc refused for the same reason.
*Writing a summary row with no fields for a categories-only patch* — an entry that records nothing.

**Ruling (architect, 2026-11-26):** Confirmed. Principle XIII requires one Command and one entry per domain write, owned by the writer of the columns, and T084's "no double audit" removes the count from `inventory`. Dropping a field from an existing action's state is acceptable. `audit-state.md` governs what an entry may hold, not that its shape is frozen, and no entry already written changes. No reader depends on the field: `perCategoryCount` has no reader in `admin/`, `packages/admin-shell`, `docs/`, the `audit_logs read` CLI or the commercial modules' checkout (read 2026-11-26), and the global audit viewer renders state generically. `audit-state.md` is not part of the contract surface (`contract-surface.md`), so the `minor` changeset that names the removal is the owed notice, and it is present. Values in `category.inventory_thresholds.set` are allowed (§5, Category is `@GlobalEntity()`). One entry per changed category replaces feature 024's single summary for that half. That is the granularity XIII asks for, and `skipAudit` on a no-op bounds it. Residue, pre-existing and **not** introduced here: `inventory`'s own global/per-product half is a bare `em.flush()` followed by `auditLog.record`, not a Command (Principle XIII), so its entry can survive a failed write and vice versa. A follow-up issue is owed for converting `low_stock_threshold.update` into a Command.

### R-20.4 The deprecated `create` / `update` delegate without the port's input parse

**Proposed.** `catalogCategoryWritePort.create` and `.update` run the runner the port and the admin
routes share (`CategoryAdminService`, so the same factory, the same Command, the same entry — held by
the delegation test) but skip the port's admin-schema parse, which the deprecated port never had.
`setInventoryThresholds` delegates to `catalogCategoryCommandPort` (its parse only refuses a non-integer,
which the integer column refused anyway), and `listAll` to `catalogCategoryReadPort.listAll({ liveOnly:
true })`, the same query.

**Rationale.** R-16.5's rule: a deprecated port behaves exactly as before in the release that only
deprecates it. The paid PIM connectors build slugs from source codes and cut them at 160 characters,
which can leave a trailing hyphen the kebab-case pattern refuses; refusing that in 0.113.0 would break an
import that works on 0.112.0.

**Rejected.** *Every method through the port's public methods* — tightens validation on the deprecated
port in the deprecating release.

**Ruling (architect, 2026-11-26):** Confirmed. R-16.5, R-19.5 and R-21.8 decide it: a deprecated port's answers do not change in the release that only deprecates it. The commercial modules' checkout was read on 2026-11-26. `pim_akeneo`, `pim_ergonode`, `pim_unopim`, `pim_pimcore` and `comarch_xl` call `catalogCategoryWritePort.create` / `.update`. `pim_ergonode`'s `createWithFreeSlug` cuts `` `${slug}-${attempt}` `` with `.slice(0, 160)`, which can end in a hyphen, so the admin parse would refuse an import that succeeds today. The new port keeps the admin parse (FR-008). Its `create` / `update` JSDoc must say that a migrating connector's slugs must already satisfy the kebab-case grammar. That adaptation waits for the paid modules' post-0.112.0 pass, not this pull request.

### R-20.5 The default-channel bind of `create` stays after the commit

**Finding.** `CategoryAdminService.create` runs `category.create`, then, after the commit,
`salesChannelMembership.bindToDefaultIfEmpty('category', id)` without `em`, on the kernel writer's own
transaction. The port runs the same runner, so it binds the same way.

**Proposed.** Left as it is. Moving the bind into the Command (the writer enlists when given `em`, since
#1926) would make the create and its channel membership atomic, which is better, but it changes a
sales-channel write path (Principle XII) of the admin create, and this feature's brief stops at that line.
Named here so the architect can rule it into a follow-up.

**Rejected.** *Enlisting the bind in this change* — out of the brief for a Principle XII path.

**Ruling (architect, 2026-11-26):** Confirmed for this pull request; **a follow-up `bug` issue is owed before merge.** The port must have parity with the route (FR-002), and the route binds after the commit today, so changing the route's Principle XII write path is outside #1826. But this placement is a defect, not a design. `bindToDefaultIfEmpty`'s own JSDoc says it is "wired into every owning module's create **transaction** (FR-011)". R-16.1 and #1928 made the writer enlist when it is given `em`, and `organization.create` and `organization.sales_channels.set` already use that. What is at stake: if the bind fails or the process dies after the commit, a category exists in no channel, and the caller sees an error for a create that did commit, so a retry answers `409 CATEGORY_SLUG_TAKEN`. **The issue's change:** move the bind into `makeCreateCategoryCommand`'s `transactional`, call `bindToDefaultIfEmpty('category', created.id, { em })`, and remove the post-commit call from `CategoryAdminService.create`. Route and port both get it through the one factory. Add a test that a vetoed or failing create leaves neither the category nor a membership row nor a `sales_channel.membership.changed` entry. Until then, the port's `create` JSDoc must not call the create atomic.

### R-20.6 One `caller-options.ts` for `catalog`, shared with the Product port

**Proposed.** `catalog/src/backend/commands/caller-options.ts` is the third copy of `organizations`'
helper (R-17.6, R-18.6; #1961 moves them all). The Product port (#1825) lives in the same module and
needs the same helper; the module keeps **one** copy, and whichever of #1825 and #1826 merges second
takes the file already on `master`.

**Ruling (architect, 2026-11-26):** Confirmed under R-18.6's bounded exception and R-19.4. `catalog` holds **one** copy, shared by the Product, Attribute and Category ports. wt-1825's and this branch's files differ only in their header comments (compared 2026-11-26). Whichever of #1825 and #1826 merges second keeps the file on `master` and merges the header to name all three ports. The copy stays byte-identical in behaviour to `organizations`'. #1961 lists `catalog` once (R-21.6).

### R-20.7 The admin category routes run the shared runner, not the port object

**Proposed.** `routes.admin.ts` keeps calling `CategoryAdminService`, which now runs the factories of
`commands/category.commands.ts` — the one write path FR-002 asks for, as the Organization routes run
their factories rather than `organizationCommandPort`. The one consumer in another module,
`inventory`'s threshold admin, moves onto `catalogCategoryCommandPort` (an admin route, so R-7 and
R-17.5 allow it); its manifest already declares `catalog` in `dependencies`.

**Rejected.** *The owner's routes resolving its own port* — a container round trip that adds no gate and
no parity the factories do not already give.

**Ruling (architect, 2026-11-26):** Confirmed, on the terms of R-19.4 and R-21.1. There is one construction site per action (`commands/category.commands.ts`), and the route and the port reach it through `CategoryAdminService`. The parity tests compare the route's entry with the port's. `inventory`'s move onto `catalogCategoryCommandPort` is an admin-route caller (R-7, R-17.5) behind a declared `dependencies` edge, so Principle I holds.

### R-20.8 The two pre-existing gaps the inventory found

**Ruling (architect, 2026-11-26):** Both gaps get an issue. Neither is owed by #1826.
1. `category.create` and `category.delete` emit no event, so the storefront category cache and the
   navigation show a deleted category, or miss a new one, until the 5-minute TTL. File a `bug` issue:
   give both Commands an `event`, as `category.update` has, through the lifecycle pub/sub flush
   pattern. For delete, also re-index the subtree's products, whose documents carry the slug.
2. `category.update`'s entry does not name changed custom fields: a values-only write records
   `before` = `after`. File an issue to add `changedCustomFields` (the sorted keys, `audit-state.md`
   list 1, R-8) to its state on both paths. It is additive, so it is not a breaking change.

## R-24 US2 (the contract-surface comparison, #1820): decisions while building it (2026-12-02)

### R-24.1 A container binding several interfaces

**Decision (architect, 2026-12-02).** One registration may implement several published interfaces
(`pricingService` binds six). `port:<containerName>` stays frozen on the **name**; the interfaces it
binds are a separate additive-only set, `port:<containerName>#interfaces` (gaining one is compatible,
losing one is `additive-contract-narrowed`). A method two bound interfaces both declare is one entry,
and every declaration is compared with its namesake on the other side. `contract-surface.md` gains the
*Interfaces a container binds* row.

**Rejected.** *The interface set as the frozen value* — it would report an aggregate gaining an
interface as a frozen change, which the rule never meant. *Comparing through the first declaration
only* — a different signature in the second would pass unchecked.

### R-24.2 The grammar stays strict

**Decision (architect, 2026-12-02).** The tag is read by a machine; explanation belongs in the doc text
above it. The two tags on surface entries that did not parse on `master` are rewritten in this change:
`CustomerAccountMemberWritePort.attachToOrganization` (`…instead, which provisions…`) and
`InvoicePdfPort.renderMinimal` (the pre-grammar *"since issue #1341"* form), both `since 0.114.0`,
since no release has shipped a parseable marker on either. `contract-surface.md` no longer says the
old-form tags are never on a surface entry.

### R-24.3 The #2067 widenings — D-301

**Ruling (owner, 2026-12-02, D-301).** Measured against `v0.113.0`, the comparison found six
`contract-changed-without-deprecation`: `customFieldInputSurfaceSchema` gained `'organization.account'`
(#2067), so the `customerInput` of the definitions returned by
`CustomFieldDefinitionReadPort.listForEntity` / `listForEntityFresh` / `getById` and
`CustomFieldDefinitionApplyApi.applyCreate` / `applyUpdate` / `applyRenameKey` widened. Under the `read`
direction that is a break — an exhaustive `switch` stops compiling. They are a sanctioned break
(D-293.7) rather than a reason to relax the rule. The owner also ruled the follow-up amendment: a value
added to a closed set in a read position counts as additive only for a type **documented as
extensible**, with a documented handling of an unknown value; `CustomFieldInputSurface` is marked so in
that change, whose rule text the owner reviews before merge.

### R-24.4 Placement and US11 (#1887)

**Ruling (owner, 2026-12-02).** The architect's split (R-18.3 stands): #1887 makes placement the
`order.place` Command and declares it hookable — **one** hookable action `order.place` with an
`origin` field (`storefront` / `on_behalf` / `api_key`) in its hook data, and the three audit actions of
today — and lands first. US11 (T097, T098, T100, T101) then adds `place` additively, deprecates
`OrderPlacementPort.placeOrder` `since 0.114.0` (or the next release, if 0.114.0 is cut first) and
moves `quick_order`. T099 is #1887's.

### R-24.5 The aggregate-port ledger is born drained

**Decision.** T042's two-way ledger was specified with one entry per host, each drained by its
story's last task. Every story (US1, US3–US10) merged before the signal, and all eleven
`CUSTOM_FIELD_HOST_BINDINGS` rows pass it, so `HOSTS_AWAITING_AN_AGGREGATE_PORT` ships empty and the
drain tasks (T032, T053, T062, T069, T075, T081, T086, T091, T096) are closed by T042 rather than by
deleting an entry.


### R-24.6 One hook key over three audit actions — `Command.hookAction`

**Decision (architect, 2026-12-02; delivers the owner ruling of R-24.4).** The Command Bus keyed
hooks, field rules, extension claims, buyer self-service, the cycle check and the outbox row on
`command.action`, which is also the audit action, so one hookable action over three audit actions
could not be built. `Command` gains an optional `hookAction`; `hookKey = hookAction ?? action` is
what those read, while the audit entry, the domain event, middleware admission and `observe` keep
the audit action. The outbox row stores the hook key, which the drain requires. No manifest change:
`order.place` is declared once. The test kit compares a ref with the hook key. 176's definition and
FR-030, and the *Hookable action id* row of `contract-surface.md`, say so. It ships on its own
(platform, test kit, a contracts doc line) before #1887.

**Rejected.** *Three hookable refs* and *one audit action* — each contradicts the ruling. *A parent
Command with a child per origin* — the bus writes the parent's entry when a hook notes fields, so a
placement would carry two entries.

### R-24.7 The extensible-set amendment (D-302)

**Ruling (owner, 2026-12-02, D-302; text drafted by the architect).** A decision separate from D-301, which sanctions the six #2067 widenings. `specs/conventions/contract-surface.md`
§ *Closed sets a consumer reads*: a member added to a closed set in a read position is compatible only
when the **base** release marked the type `@extensible unknown values: <handling>.`; parameters and
`write` entries are never relaxed, a removed member is never licensed, the handling is frozen while the
marker stays (answer (a)), and adding the marker is compatible with a changeset. The gate compiles the
failing read and return-type assertions a second time against a base whose marked sets carry
base ∪ HEAD members (`extended` in its line); a type-level `Widen<T>` was rejected because it cannot
reach a set inside a resolved alias. `CustomFieldInputSurface` is marked (`not a buyer surface`). As
`v0.113.0` does not carry the marker, the six D-301 entries stay in use until the 0.114.0 release pull
request deletes them as spent. `MembershipChangeMode` is marked in a follow-up (answer (b)).

The review of #2152 asked for three things, done in the same change: a relative `--root` is resolved;
a ledger entry licensing a kind (not one change) is said under *Sanctioned breaks*; a new
`@deprecated` naming a release later than the next patch, minor or major is
`deprecation-postdated`.

