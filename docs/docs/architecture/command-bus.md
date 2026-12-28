---
title: Command Bus (uniform write auditing & undo)
---

# Command Bus

Sensitive writes are audited by a **framework-level command path**, not by
hand-placed audit calls. A sensitive
mutation — a create/update/delete of a domain record — runs as a named **Command**
through the `CommandBus`, which is the single, guaranteed writer of its audit entry.
Services in migrated modules never call the audit writer directly.

## What running a Command guarantees

Running `commandBus.run(command)` performs, inside **one** scoped-fork transaction:

1. resolves the actor from the ambient `TenantContext` (fail-closed — no context ⇒
   it throws before any write; the actor is never taken from a request body);
2. captures before-state, performs the write on the transactional `em`, and records
   **exactly one** audit entry co-transactionally;
3. buffers the optional domain event and dispatches it **once on commit**.

So a committed command records one audit row and emits its event once; a rolled-back
command records no audit row and emits no event. The write, the audit entry, and the
event can never disagree.

### Work that has to wait for the commit: `EventBus.afterScope`

The event is held back because `CommandBus.run` wraps its transaction in an `EventBus.run`
scope, and a scope buffers every `emit()` until its function has resolved. A write that
must do something **else** only once it has committed — drop a cache that the commit makes
stale — defers it into the same scope with `eventBus.afterScope(fn)`:

- inside a scope, `fn` is queued on the innermost one. When the scope succeeds, the queued
  functions run in order, each awaited, and only **then** do the buffered events dispatch,
  so a subscriber never sees what `fn` was there to replace;
- if the scope throws, the queue is discarded together with the events;
- outside any scope, `fn` runs and is awaited at once.

A deferred function is isolated the way an event handler is: if it throws, the error is
logged, the remaining deferred functions still run and the buffered events are still
dispatched. The scope does not reject, because the write has already committed. The sales-channel membership writer uses it for the
access-cache drop when a caller passes its transaction's `em` (issue #1926). A plain
`em.transactional(...)` outside a Command has no scope of its own; wrap it in
`eventBus.run(...)` to get the same ordering.

This is not an `afterCommit` handler: those are declared per hookable action, run later
from the outbox, at least once and in no order, which is the right contract for an external
side effect and the wrong one for a drop the very next request depends on.

## Anatomy of a Command

```ts
interface Command<TResult> {
  action: string;         // dot-namespaced, e.g. 'product.update', 'credit_limit.adjust'
  objectType: string;     // e.g. 'product'
  objectId: string;
  capture?(ctx): Promise<AuditState>;                 // optional pre-state
  run(ctx): Promise<{ result: TResult; before?; after?; skipAudit? }>;
  event?(result): CommandEvent | undefined;           // dispatched once on commit
  hookData?(result): unknown;                         // required when the action is hookable
  outboxData?(result): OutboxData;                    // afterCommit data, ids and codes only
  extensions?: Record<string, unknown>;               // caller input for hook modules, by module id
}
```

`skipAudit: true` lets a command that decided **not** to mutate commit without an
audit row (a no-op business outcome), keeping "no write ⇒ no audit" honest.

## Two audit paths

Two mechanisms write an audit entry, and only the first satisfies the coverage guarantee
(see below); both write **one** co-transactional audit entry and derive the actor from the ambient `TenantContext`:

- **`CommandBus.run(command)`** — owns its own scoped-fork transaction. Use it when
  the write can be expressed as a self-contained unit of work (the default, and the
  only path that supports reversibility/undo and buffered domain events).
- **`recordAuditFromContext(auditLog, em, input)`** — the lightweight companion
  (`packages/platform/src/commands/audit-from-context.ts`). It records the audit entry on an
  `em` the caller already owns, committed by the caller's existing `flush()`. Use it
  when a write already runs inside its own transaction or `persist(...).flush()` and
  cannot be wrapped in the bus's transaction without restructuring. The actor is
  best-effort here: with no ambient context (e.g. a worker path that opened none) it
  records null actor ids rather than throwing, so background writes still audit.
  Callers that *must* have an actor use the bus. An anonymous request is not such a
  path: it carries the system context, so a pre-auth write such as a storefront
  self-registration runs as a Command (`organization.register`) with a null actor.

Many older module writes use a small private `#audit(em, action, objectId, before, after)`
helper that delegates to `recordAuditFromContext`, keeping the audit call one line at
each write site. Since issue #1383 the coverage check no longer counts that as coverage:
each such site is reported as `hand-written-audit`, and the sites that predate the rule are
listed in a ledger until their writes become Commands (see *Coverage check* below). A new
write runs as a Command.
`recordAuditFromContext` stays the primitive only for a row the check accepts under a
`command-coverage-ignore`; which rows those are is stated once, in the header of
`packages/cli/src/rules/command-coverage.ts`.

## What an audit entry holds

The audit log is one platform-wide table, read under one permission (`audit_log:read`)
regardless of which Organizations the reader may see. So for a **tenant-scoped record** (an
`@OrgScoped`, `@CustomerScoped`, `@TransitivelyScoped` or `@RuleScoped` entity) a Command's
before/after state carries **names and structure, never values**: ids, document numbers, status
and other codes, booleans, counts, dates, and `changedFields` / `changedCustomFields` listing what
changed. Titles, descriptions, amounts, custom-field values, personal data and the record's own
Organization or Customer Account id stay out of it. A module whose record history shows values
keeps them in a store of its own, written in the same Command and read only through the record's
scoped access path; the audit entry points at that row by `valueChangeId`. Platform-global
records (catalog, settings, dictionaries) may still record values. The rule and its test
obligation are `specs/conventions/audit-state.md` in the repository (issue #470).

## Command hooks (`beforeCommit`) {#command-hooks-beforecommit}

A module can take part in **another module's write** without forking it, but only in a write
the owning module has opened to hooks. The owner **declares** a Command action hookable: it
publishes a typed reference in `@endora-commerce/contracts` and lists it in its manifest's
`hookableActions`. `organizations` declares several; its module page lists them. Any module — a core
module, a deployment's overlay module or an installed package — then registers a hook:

```ts
import { ORGANIZATION_HOOKABLE_ACTIONS as ORG } from '@endora-commerce/contracts';
import { CommandHookRefusal } from '@endora-commerce/platform/commands';

export function registerModule(ctx: ModuleContext): void {
  ctx.commandHooks([
    {
      id: 'refuse-unserved-country',
      on: ORG.register,
      phase: 'beforeCommit',
      handler: ({ data }) => {
        if (!SERVED.has(data.organization.registeredAddress.country)) {
          throw new CommandHookRefusal(409, ACME_COUNTRY_NOT_SERVED, 'We do not serve this country.');
        }
      },
    },
  ]);
}
```

**When it runs.** Inside the Command's transaction, after the owner's `run` and before the
owner's audit entry: `capture → run → hooks → audit entry → event → commit`. The hook gets the
owner's declared `data` (typed by the ref, reflecting the uncommitted write), the same `em`
and actor, and `ctx.run(child)` to run a Command of its own or another owner's on the same
transaction, with that child's own audit entry.

**Veto.** A hook refuses by throwing an `HttpError` with a code its own module declares and
translates (`CommandHookRefusal` is a readable subclass). The whole Command rolls back — the
owner's row, every child, every entry and the event — and the caller gets that status and
code. Any other throw rolls back too and answers `500`.

**What a hook writes is named in the owner's one entry.** A hook that writes its own tables
calls `ctx.noteAuditChanges(['x_acme_erp_code'])`, and the owner's entry gains
`stateAfter.extensions.<moduleId>.changedFields`. Names only: the bus refuses anything that
is not a field name, so the names-only audit rule holds for hooks too. Notes force the entry: if
the owner answered `skipAudit` but a hook noted a write, one entry is still recorded, with
`stateBefore: null` and `stateAfter: { extensions }`.

**Extension input.** A caller may pass `extensions: { <moduleId>: … }` on the Command. Each
hook sees only its own module's slice as `ctx.extension` and validates it itself. A key no
present hook module on that action claims is refused `422 COMMAND_EXTENSION_UNCLAIMED` before
anything is written, so a misspelt or switched-off module never loses data silently.
`currentCommandHookOrigin()` tells code on the hook's async path which hook is running.

**Off means off.** A hook whose module is switched off — on either presence axis — is skipped
for that Command, decided per call, with no restart. The write behaves as if the module were
not installed.

**Operator commands run no hooks.** A Command Bus an operator command builds for itself, outside
the application — today the schema-extension lifecycle commands — has no hook registry, so its
Commands run no `beforeCommit` hook and enqueue no `afterCommit` delivery. They are still audited.
The same bus runs no [command middleware](#command-middleware) either.

**Composition refuses what cannot be ordered or is not offered.** At boot, after every module
has registered and before any boot hook, the platform refuses: a hook on an action no module
declares; a phase the owner does not offer; one action declared by two modules; a duplicate
hook id within a module; a hook module whose manifest `dependencies` do not reach the owner;
and two hook modules on one action with no dependency path between them. Hooks run in
dependency order (a module after every module it depends on, a module's own hooks in
registration order). When two modules are unrelated, the deployment orders them in its
`divergence.ts`:

```ts
commandHookOrder: { 'organization.register': ['acme_erp', 'acme_crm'] }, // first runs first
```

An entry that contradicts a dependency is refused. Hooks appear in the deployment's divergence
report as `command-hook`, and `GET /api/v1/admin/command-hooks` (behind
`platform.modules.read`) serves the live execution plan.

**Rules for hook authors.** Write only your own module's tables, or run the owner's Command
through `ctx.run` — never another module's table. Make no remote call: the transaction is
open and a slow hook holds the owner's row locks. A hook nesting Commands that reappear in
their own chain, or nesting deeper than eight, is refused `500 COMMAND_HOOK_CYCLE`.

**Rules for owners.** Declare only a Command whose `run` is complete and which is not
reversible (undo restores only what the owner captured). Supply `hookData` — the bus refuses a
hooked Command without it (`500 COMMAND_HOOK_DATA_MISSING`) — and `outboxData` for the
`afterCommit` phase (refused the same way), and hold each declared Command to its ref with `expectHookableCommand`
from `@endora-commerce/test-kit/command-hooks`. The action string, the phases and the data
types are a public contract.

**A namespace belongs to one module.** An action's namespace is the segment before its first dot
(`organization` in `organization.register`). Every hookable action a module declares is in a
namespace that no other module declares hookable actions in: name an overlay's or a package's
actions in a namespace of its own, never in a core module's. The platform reads an action's owner
from its namespace when no manifest names it otherwise, for example for a rule-check-only writer of
a field set that no manifest lists in `ruleCheckActions`. So at boot it refuses two modules that
declare hookable actions in one namespace, with `shared-action-namespace`, naming both modules and
the namespace.

## After the commit: `afterCommit` handlers and the outbox {#aftercommit-outbox}

Work that must happen **after** an owner's write — telling an ERP that an Organization
registered, say — goes in an `afterCommit` handler on the same declared action. It is
registered through the same `ctx.commandHooks` call, and it is never run inside the write:

```ts
import { ORGANIZATION_HOOKABLE_ACTIONS as ORG } from '@endora-commerce/contracts';
import { PermanentOutboxFailure } from '@endora-commerce/platform/commands';

ctx.commandHooks([
  {
    id: 'notify-erp',
    on: ORG.register,
    phase: 'afterCommit',
    handler: async ({ messageId, data, causation }) => {
      const answer = await erp.registered(data.organizationId, { idempotencyKey: messageId });
      if (answer.rejected) throw new PermanentOutboxFailure('acme-erp-rejected', answer.reason);
    },
  },
]);
```

**Written in the owner's transaction.** For each present `afterCommit` handler, the Command
Bus writes one row into the platform's `command_outbox` table on the Command's own `em`,
after the audit entry: `capture → run → hooks → audit entry → event → outbox rows → commit`.
The rows commit with the write or not at all — a rolled-back Command leaves none — and a
handler whose module is switched off gets no row. A Command that wrote nothing leaves none
either: when the owner answered `skipAudit` and no hook noted a write, the `beforeCommit` hooks
have run, but there is nothing to announce. This is the difference from an event
subscriber, which runs best-effort in the request's process after the commit and is lost if
that process dies first.

**Ids and codes only.** A row stores the owner's `outboxData`, which is `audit-state.md`
list 1: ids, codes, booleans, counts, dates and field names. The table is platform-global, so
the bus refuses outbox data with a nested object or a string that is longer than a code or has
whitespace or an `@` in it (an e-mail address is the one personal datum shaped like a code), naming the key and never the value. A handler re-reads anything else through
the owner's ports.

**Delivered at least once.** A worker drains the table: a BullMQ job scheduler ticks every
10 seconds, and a commit that wrote rows also enqueues one deduplicated wake-up, which the bus
does not wait for. If Redis is down at commit, the wake-up is lost and the row is not: the next
tick delivers it. Rows are claimed with `for update skip locked` under a five-minute lease, so
two worker processes never hand one row to two handlers at once. A batch is delivered row by row
under the lease its claim took, and a row whose turn comes after that lease ran out is left for
the next reclaim rather than delivered late. A single handler that by itself runs longer than the
lease can still have its row reclaimed and delivered again while it is running, so a handler can
run twice: dedupe on `messageId`, which is the row's id and is stable across retries.

**In the Organization's context.** Each row is delivered in a scope pinned to the
Organization it concerns (`single-org`, the system as actor), or in the drain's system scope
when it has none. The actor and request id recorded at commit arrive as `causation`, and the
request id is also the delivery scope's, so a Command the handler runs records the request that
caused it. The original actor's reach is never restored.

**Retries, then dead letters.** A failed delivery is retried after `min(30 s · 2^(n-1), 1 h)`,
up to 10 attempts, and the row is then dead. A handler throws `PermanentOutboxFailure(code,
message)` to dead-letter at once. A row stores the failure's code and the error's class, never
its message. A row whose handler module is switched off waits without spending an attempt, and
is delivered after the module is switched back on. A row whose module is present but no longer
registers the handler is dead-lettered `hook-unregistered`. Delivered rows are purged after 7
days, dead rows after 90. `module:uninstall --hard <module>` deletes that module's rows; a soft
uninstall keeps them.

Unlike `beforeCommit` hooks, `afterCommit` handlers on one action are not ordered against each
other — each is its own row, delivered on its own — and need no `commandHookOrder` entry. The
in-process `EventBus` and its subscribers are unchanged; the outbox is a second, durable path
for these handlers only.

## Watching it: the *Command hooks* screen {#command-hooks-screen}

**Platform → Command hooks** in the admin (`/platform/command-hooks`, or ⌘K / CTRL+K
*command hooks*; *outbox* opens the second tab directly) shows both halves. It is the
platform's own screen, not a module's. Either tab's permission opens it, and a tab the
administrator may not read is not shown: someone holding only the outbox permission lands on
the outbox.

- **Execution plan** — behind `platform.modules.read`, from `GET /api/v1/admin/command-hooks`.
  One card per declared action with its owner, its `beforeCommit` hooks as a numbered list in
  the order they run, and its `afterCommit` handlers as an unnumbered list: they carry
  `position: null` in the response, because the outbox promises no order across rows, and the
  list order (module id, then registration order) is only for a stable screen. Each hook says
  whether its module is on; a switched-off one is skipped.
- **Outbox** — behind `platform.command_outbox.read`, from
  `GET /api/v1/admin/command-outbox?status=dead|pending|in_flight&limit=&cursor=` (dead by
  default; keyset-paginated by the row's `sequence`, newest first). A row shows its action,
  object type and id, handler (`module#id`), attempts, last failure, when it was created and —
  for a dead row when it failed, for a waiting one its next attempt — and nothing else: the
  row's `data` is never served, and a failure was stored as a code and a class only.
- **Retry** — behind `platform.command_outbox.manage`, offered on a dead row only.
  `POST /api/v1/admin/command-outbox/:id/retry` runs the Command `command_outbox.retry`, which
  puts the row back to `pending`, due now, with no attempts spent, and audits
  `{ status: 'dead' } → { status: 'pending' }`. An unknown id answers `404`; a row that is not
  dead answers `409 COMMAND_OUTBOX_NOT_DEAD`.

**Translate your failure codes.** The screen shows a failure's code as stored, beside a
sentence when one exists: first in the **handler's** module bundle, then in the platform's,
under `errors.<code>` and then `commandOutbox.failure.<code>`. An `HttpError` code you declare
in `errorCodes` already has its `errors.<CODE>` sentence; give a `PermanentOutboxFailure` code
(`acme-erp-rejected`) a `commandOutbox.failure.<code>` entry in your own `i18n/en.json` and
`pl.json` — the `errors.*` family is the error envelope's and takes SCREAMING_SNAKE codes
only. The platform translates its own three: `hook-unregistered`, `permanent-failure` and
`handler-failed`. A code nobody translates is shown raw.

## Command middleware: `admit` and `observe` {#command-middleware}

A hook takes part in one write an owner declared. **Command middleware** runs on every Command
whose action matches a filter its module declares — `'*'`, a full action or a prefix ending in
`.` — whoever owns it, children included. It has two phases and no third:

```text
admit(root) → transaction: run → hooks → audit entry → event → outbox rows → commit → observe
```

- **`admit`** runs before the Command does anything, before the transaction opens, and again for
  each matching child Command. It receives metadata only and may only pass or throw
  `CommandRefusedError` with a code its module declares. A refused Command writes nothing and
  records no audit entry; an `admit` that throws anything else, or does not answer within its
  budget, refuses with `503 COMMAND_ADMISSION_FAILED` or `503 COMMAND_ADMISSION_TIMEOUT`. An
  installed extension package may not contribute one.
- **`observe`** runs after the run has committed or rolled back, detached from the caller, with
  the outcome as ids, codes and booleans. It cannot change the write, and a throw in it is logged
  and swallowed.

Middleware is declared in the manifest's `commandMiddleware` and registered with
`ctx.commandMiddleware`; composition refuses either without the other. It is skipped while its
module is off, and code running inside it cannot run a Command (`500
COMMAND_MIDDLEWARE_REENTRY`). Which seam to choose, and who may use it, is rung 2c of
[the customisation ladder](./customisation-ladder.md#2c--command-middleware).

**Operator commands run no middleware.** A Command Bus an operator command builds for itself,
outside the application — today the schema-extension lifecycle commands — has no middleware
registry, so its Commands run no `admit` and no `observe`, and no hooks either. They are still
audited. `admit` is a business policy gate for the application's paths: do not rely on it to stop
a maintenance command run by someone with shell and database access.

**A catch-all `admit` never refuses an erasure** (since 0.114.0). A declared erasure — a Command
an owner lists in its field set's `erasures` (`customer_account.anonymized`,
`organization.anonymized`) or, when no field set carries it, in its manifest's `erasureActions`
(`newsletter_subscriber.erase_for_account`, `forms.entries.erase_for_account`,
`return_case.erase_personal_data`, `return_case.guest_data.erase`,
`organization.join_request.erase_texts`) — is a write the platform owes the data subject whatever a deployment's
policy is. An `admit` declared with `'*'`, or with a prefix such as `'customer_account.'`, does
not match it, nor any Command running under it, so a maintenance switch or a rate limit cannot
stop the retention sweep. `observe` still sees it. Only an `admit` that lists the erasure's action
exactly can refuse it, which is how a deployment keeps a hold, such as a legal hold. That rule is
named in the `erasures` of its `kernel.command-middleware` boot entry, and the boot logs a
`kernel.command-middleware.erasure-admission` warning for it. The retention sweep logs each subject
it refuses as `customers.anonymization.admission_refused`, at `error`, with the account id and the
refusal code; the subject stays due and the daily tick retries it. This is different from the
activation Command, which no `admit` can refuse even by naming it.

**An erasure carries its grant** (since 0.114.0). The Command Bus does not trust an action name
alone to say that a Command is an erasure. At composition the kernel mints one frozen **erasure
grant** per declared erasure, for the module that declared it. That module asks for it while it
registers, with `ctx.erasureGrant(action)`, and its erasure Command carries it as
`Command.erasure`. The grant never enters the container. Composition fails with
`ErasureGrantCompositionError` when a module asks for the grant of an action that is not a declared
erasure, or of an erasure another module declared. The bus refuses, with
`500 COMMAND_ERASURE_UNBOUND`, a Command whose action is a declared erasure but that carries no
grant, and a Command that carries a grant that is not the one minted for its own action: another
module's grant, a grant on a Command that is not an erasure, or a copy of the right shape. A root
Command is refused before admission and before its transaction opens, and a child before its own
admission, whether or not any middleware is composed.

```ts
// In the owning module's registerModule:
const anonymization = ctx.erasureGrant('customer_account.anonymized');
// …and in the factory of the erasure Command:
return { action: 'customer_account.anonymized', objectType: 'customer_account', objectId: id,
  erasure: anonymization, run: async ({ em }) => { /* the scrub */ } };
```

Only a bound erasure passes a catch-all or prefix `admit`. The Commands it runs as **children**
inherit that through their lineage and need no grant of their own. That includes the children a
`beforeCommit` hook runs under it. A child whose own action is a declared erasure still needs its
own grant. A Command run outside the erasure, for example by an event subscriber after the commit,
is a new root and is admitted as any other Command.

**A buyer-self-service claim carries its grant** (since 0.114.0). `Command.buyerSelfService` marks
a buyer's own storefront write, and the [field-rule check](./admin-form-extensions.md) skips it.
The bus does not take the claim on trust. At composition the kernel mints one frozen
**buyer-self-service grant** per action a manifest lists in `buyerSelfServiceActions`, for the
module whose manifest lists it. That module asks for it while it registers, with
`ctx.buyerSelfServiceGrant(action)`, and the factory of its storefront Command sets it as
`Command.buyerSelfService`. The grant never enters the container. The actions are the manifests',
known before any module registers, so the ask is judged at the call: composition fails with
`BuyerSelfServiceGrantCompositionError` when a module asks for an action no manifest lists, or one
another module's manifest lists.

The bus refuses a claim on an action no manifest lists with `UndeclaredBuyerSelfServiceActionError`,
as before. It refuses any other claim that is not the grant minted for the Command's own action
with `500 COMMAND_BUYER_SELF_SERVICE_UNBOUND`. That covers a bare `true`, which was the claim before
0.114.0, a copy of the right shape, another module's grant and a grant from another composition. It
refuses at the same points as an unbound erasure: a root before admission and before its
transaction opens, a child before its own admission, whether or not middleware is composed.
`checkFieldRules` binds the claim of its probe the same way, so the dry run and the run agree.

```ts
// In the owning module's registerModule:
const registration = ctx.buyerSelfServiceGrant('organization.register');
// …and in the factory of the storefront Command:
return { action: 'organization.register', objectType: 'organization', objectId: id,
  buyerSelfService: registration, run: async ({ em }) => { /* the registration */ } };
```

The Commands a bound claim runs as **children** inherit it and need no grant of their own. A child
that sets a claim itself needs the grant of its own action. The two grant kinds are separate
types: an erasure grant is never a buyer-self-service grant, even for the same action and module.

**A port call that claims buyer self-service carries the caller's grant** (since 0.114.0). A port
that takes a `buyerSelfService` option from another module, such as
`customerAccountCommandPort.createStandalone` and `create`, does not take the claim on trust
either. The calling module lists the owner's action in its manifest's `buyerSelfServiceCalls`, and
the kernel mints one frozen **caller grant** per entry, sealed in the same step as the owner grants,
before the first module registers. Composition fails with
`BuyerSelfServiceCallGrantCompositionError` for an action no manifest lists in
`buyerSelfServiceActions`, for the caller's own action, and when the owner is not one of the
caller's `dependencies`, `acknowledgedDependencies` or `refuses-without` edges. The caller asks for
its grant with `ctx.buyerSelfServiceCallGrant(action)` and passes it as the option. The owner asks
for `ctx.buyerSelfServiceCallCheck(action)` on one of its own actions and calls the check on the
option before it builds the Command: anything but a caller grant this composition minted for the
action, a bare `true` included, is refused `500 COMMAND_BUYER_SELF_SERVICE_CALL_UNBOUND`, and
nothing is written or audited. Then the owner puts its own grant on the Command. The bus never
accepts a caller grant as `Command.buyerSelfService`.

```ts
// In the calling module's manifest and registerModule:
buyerSelfServiceCalls: ['customer_account.register_standalone'],
const registration = ctx.buyerSelfServiceCallGrant('customer_account.register_standalone');
// …and where it calls the owner's port:
await accounts.createStandalone(input, { buyerSelfService: registration });
```

## Reversibility & undo

A command may capture per-record before/after state so an operator can **undo** it.
The revert state lives in an operation store of the owning module's own, written in
the same Command — never read back from the audit log, and never taken from a client:

- The bulk product edit stores a `RevertRecord[]` on `catalog_bulk_operations`;
  `POST /api/v1/admin/catalog/bulk-operations/:id/undo` restores every product whose
  current state still matches the operation, **refuses any record changed since with a
  conflict report** (never a silent clobber), is idempotent-safe on re-invocation, and
  audits the undo itself.
- The operator form layout (`custom_fields`) stores the revert state of each
  `custom_fields.form_layout.set` and `.reset` in `custom_field_form_layout_operations`;
  `POST /api/v1/admin/custom-fields/forms/operations/:operationId/undo` runs
  `custom_fields.form_layout.undo`, which compares each row by id, version and content,
  re-validates what it would restore, leaves a row changed since alone and reports it as
  a conflict, may be retried for what was left, and answers
  `409 FORM_LAYOUT_OPERATION_ALREADY_REVERTED` once everything is reverted. See
  [Admin form extensions](./admin-form-extensions.md#operator-layer).

There is no generic undo from the audit log. Irreversible edits (e.g. category-bridge
changes) are marked non-reversible and offer no undo.

## Auditable write vs. escape hatch

Not every mutation is an audited domain event. A write is classified as one of:

- **Audited** — an operator- or customer-initiated change to a durable domain record
  (create/update/delete of catalog/orders/pricing/organizations/…), a security event
  (password/role/MFA change, API key), or financial config (tax, promotion). These run
  a Command; a `recordAuditFromContext` site is reported until it is converted.
- **Escape-hatched** — a write that is *not* an audited domain event, marked with a
  `command-coverage-ignore: <reason>` comment inside the method. Recognized categories,
  each documented at the call site:
  - **transient working state** — carts, wishlists/shopping lists, cart coupon state
    (the resulting order/RFQ captures the audited durable record);
  - **telemetry** — analytics ingestion, search-phrase recording, engagement tracking;
  - **auth/session infrastructure** — session lifecycle, `lastLoginAt`/`lastUsedAt`
    bookkeeping (session state is owned by `SessionService`);
  - **delivery/execution & provider sync** — email/newsletter dispatch, webhook
    replay/delivery, Stripe/payment/shipment provider-event ingestion and mirroring
    (the order/payment status *transitions* they drive are audited in the orders flow);
  - **idempotent boot reconcilers/seeds** — settings/actions/CMS-hook/dictionary
    reconcilers and default seeders (system-invariant repairs, not operator writes).

The rule of thumb: audit the durable, operator-attributable state change; escape-hatch
transient, telemetry, infrastructure, and derived/sync writes — always where the
auditable event is captured elsewhere, and always with a one-line reason.

## Coverage check (CI-enforced)

`scripts/check-command-coverage.ts` statically flags, per method **and per route
handler**, in every `.ts` file under a root a module's source can live in — every module
package, the application tree and the overlay tree, derived by `resolveModuleLayout()` — a sensitive mutation
(`persist*`, `nativeUpdate`, `nativeDelete`, `remove*`, `flush`, `create`, `upsert`,
`upsertMany` — the last four only off an EntityManager, since `remove`, `create` and
`upsert` are also ordinary service method names) that is neither audited nor escape-hatched, and the **double-audit** shape (a unit that both runs a Command and
audits by hand). A unit counts as covered when it runs a Command, defines a Command
literal, records audit (`auditLog.record`/`recordWithin`, `recordAuditFromContext`, or a
`.audit` recorder), delegates to such a unit (`this.<runner>()`, a module-level helper, or
a function-valued local such as a route file's `const audit = …`), is itself a helper
invoked by a covered unit (reverse delegation), or carries a `command-coverage-ignore`
comment.

### A hand-written audit row is reported (issue #1383)

A unit that writes an audit row by hand — directly, or by calling a helper that does — is
reported as `hand-written-audit`, whether or not it writes anything else. Counting such a
row as coverage let a write that never went near the Command Bus read clean, and so did a
route that runs a Command through a port and then writes a second row of its own: the
route writes nothing itself, so the row is all there is to see. A hand-audited write is
reported once, as `hand-written-audit` and not also as unaudited; a unit that runs a Command
and records by hand stays a `double-audit`.

Some hand-written rows are legitimate; the categories are stated once, in the header of
`packages/cli/src/rules/command-coverage.ts`. Document such a row with
`command-coverage-ignore: <reason>` where it is written; a caller of a marked helper is not
reported. A second row about the **same** object as the Command's own entry is the duplicate
the rule exists to find.

The sites that predate the rule are listed, one per unit, in `HAND_WRITTEN_AUDIT_TO_DRAIN`
(`backend/scripts/lib/command-coverage-ledger.ts`), each naming the issue it drains under.
The ledger works both ways: a listed site is printed as `[ledgered]` and does not fail the
run, a site it does not list fails, and an entry that no longer describes a site fails too.
Converting a listed write therefore deletes its entry in the same change. `endora check`
over a module package has no ledger and judges every site.

### What it opens

The walk used to match `**/services/<file>.ts` — one level, nothing else, which is **472
of the tree's 1152 module files**. `pim_ergonode/services/import/`,
`product_feeds/services/delivery/` and `services/queues/` were a level too deep;
`workers/`, `queues/`, `jobs/`, `commands/`, every `routes*.ts`, every `backend.ts` boot
hook, every `scripts/` entry point and every `seeds/` reconciler were outside it
altogether — which is to say the check read clean over queue consumers and admin route
handlers, the two places writes actually live. Widening it found ten unaudited
operator-visible writes (nine admin route handlers across seven modules, one federated
sign-in account creation).

Four exclusions remain, each an argument rather than an omission: `migrations/` (DDL with
no request and no actor), `*.test.ts` / `*.d.ts` (not shipped code) and `audit_logs/` (the
audit writer itself — requiring an audit of the audit is circular). `seeds/` and
`scripts/` are **in** scope and carry written escape hatches instead.

Two narrowings paid for the widening. `remove` counts as an ORM mutation only off an
EntityManager — 30 of the first-pass findings were `deps.<x>Service.remove(id)` in a route
handler, a call into an audited service — while the staleness half keeps counting it
everywhere. And a route file is judged **per handler**: read as one unit, a single
`commandBus.run` anywhere in it clears every other handler, which is the masking the
per-method rule exists to prevent, one level up.

The platform-wide rollout is **complete** — all backend modules are migrated (207
registered command actions, ~120 documented escape hatches). CI runs the check with
`--strict` in the `quality` stage, so **any** finding in **any** module — including a
brand-new module — fails the build. Coverage cannot silently regress.

### The escape hatch is swept for staleness

185 methods carry the ignore comment, and nothing used to re-read one: an
ignore written for a write that has since moved — into a Command, or into another
module's audited service — went on exempting a method that no longer needed exempting,
and the next write added there inherited the exemption in silence. A marker on a method
that **no longer writes at all** is now reported as `stale-ignore` and fails the build,
so the hatch is a two-way ratchet like every other ledger in the repository. Four were
found on the first run, all four in payment-gateway services whose local mirroring had
moved into `ReceivePaymentHandler`; their prose stayed as ordinary comments.

The staleness half deliberately looks for writes **more widely** than the flagging half —
it also counts a raw SQL write statement, a queue or Redis write (`removeJobScheduler`,
`obliterate`, `del`, …), an ambiguous `remove` off any receiver, and any write reached
through a call in the same file — so a marker guarding a real write the check cannot
itself see is left alone. Both errors then fall on the safe side: at worst a marker
outlives its write for one more refactor, never the reverse. Widening the scan had to
widen this half first: `product_feeds/workers/taxonomy-refresh-worker.ts`
documents its `queue.removeJobScheduler(…)` as "Redis-only", and a sweep that knew only
ORM and SQL would have demanded the deletion of a correct decision the moment `workers/`
came into scope.

A marker also has to be **on** the unit it exempts: inside the body, or in the doc comment
directly above it. Four command files describe their module's policy in a file header that
quotes the token, and reading a unit's full leading trivia let that header exempt whichever
declaration happened to come first — then, once the sweep landed, report it as a dead
marker nobody had written.

## Converting a write

For a Command: extract the pure write onto the transactional `em` and run it through
`commandBus.run(...)`; delete any prior manual audit call in the same change (avoid the
double-audit shape), and delete the site's `HAND_WRITTEN_AUDIT_TO_DRAIN` entry. There is
no lightweight path for a new write any more: an `#audit(...)` helper delegating to
`recordAuditFromContext` is reported as `hand-written-audit`. For a non-audited write: add
a `command-coverage-ignore: <reason>` comment.

**There is no action to register anywhere.** Previously this paragraph ended with
*"register every new Command action in `backend/src/commands/command-registry.ts`"*, and
that file's own header named two consumers for the list — this check, and operator-facing
undo affordances. Both were wrong from the day it was written: `check-command-coverage.ts`
has never imported it and decides coverage from a `commandBus.run(...)` call in the same
method, and the one undo affordance in the tree reads the `reversible` **column** on
`catalog_bulk_operations`, set per row when the operation captured revert state.
`CommandBus.run` never consulted it and `Command.action` is a plain `string`. So a 258-entry
hand-maintained allow-list read as a gate and gated nothing, which is
worse than no list at all: the next author asking *"is this write covered?"* got a confident
wrong answer from it. It is deleted. **A Command's `action` is whatever string the Command
declares**; what makes the write audited is that it runs through `CommandBus.run`, and the
only thing that checks it is the check described above.
