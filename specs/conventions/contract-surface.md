# The contract surface — what an overlay may depend on, and how it may change

**Open this before changing, deprecating or removing anything a module, an overlay or an
integration compiles against** — a published port or one of its methods, a hookable action, its
hook or outbox data, a manifest extension field, an extensible host table — and before adding a new
kind of thing to that list. One of the bodies `AGENTS.md` routes to; it is the single home for these
rules, so never restate them in `AGENTS.md` or in a tool-specific pointer file. The design record,
with the alternatives rejected, is `specs/186-aggregate-ports/` (`contracts/contract-surface.md`,
`contracts/release-intent-contract-surface.md`, research R-11 to R-13); the published guide for a
third party is `docs/docs/architecture/contract-surface.md`.

**The rule (ruling D-293.3, OD-4 of 2026-11-23).** In the `0.x` series a release may still break a
consumer, so the rule is not semantic versioning: **a stable entry is removed or changed
incompatibly only in a release after one that shipped it `@deprecated`**. A frozen entry does not
change at all, and an additive-only entry only grows. The one exception is a ruled break (below).
Which port a write belongs on is a different rule — `module-composition.md` item 2a.

**Why "contract surface" and not "published surface".** `check:release-intent` already uses
*published surface* (`PublishedSurface`, D-162) for the set of **files** a package compiles into its
`dist`, and `backend/test/unit/kernel/published-surface.test.ts` holds the platform barrels. This
document's subject is the **types and identifiers** a consumer compiles against. Do not call it by
the other name: one word with two meanings inside one check is read as the first meaning.

## Tiers

| Tier | May change | How a removal happens |
| --- | --- | --- |
| **frozen** | never, except by a ruling that moves the entry to another tier | not at all; a replacement is a new entry beside it. One derived exception: a port's existence follows its methods, so a port whose every method shipped `@deprecated` in release N may be removed whole in N+1 or later (owner ruling, 2026-12-01); its identity never changes while it exists |
| **stable** | compatibly at any time; incompatibly only in a release **after** one that shipped the entry `@deprecated` | deprecate in release N, remove in N+1 or later |
| **additive-only** | only compatible additions in the kind's direction | never; a breaking successor is a new versioned name (a `.v2` action or event), and the old one is kept |

## Directions

| Direction | A consumer… | Compatible when |
| --- | --- | --- |
| `read` | reads the value | the new type is assignable to the old one (fields may be added; a closed set gains a member only when the base release marked it extensible, below) |
| `write` | supplies the value | the old type is assignable to the new one (accepted values may widen; new fields are optional) |
| `call` | calls the method | the old parameters are assignable to the new ones, and the new return type to the old one |
| `identity` | names the literal | the literal is unchanged |

So a port method may gain an **optional** parameter or narrow what it returns, and may not gain a
required parameter or widen its return.

### Closed sets a consumer reads (owner ruling D-302, 2026-12-02)

A **closed set** is an exported type alias that is a union of string literals, or a `z.infer` of an
exported `z.enum([...])` in the same file. A consumer reading one may switch over it exhaustively, so
under `read` a new member is a break: the switch stops compiling.

**A new member is compatible in a read position only when the release measured against carried the
type marked extensible**, in exactly this form, on the exported alias:

```text
@extensible unknown values: <what a consumer does with a value it does not know>.
```

- **Why the base, and not `HEAD`.** The marker is what tells a consumer to keep a default branch, and
  a consumer had that warning only if a release shipped it. Adding the marker and a member in one
  release is therefore refused by construction, as a deprecation and a removal in one release are.
- **Only read positions are relaxed**: a `read` entry, and a method's return type. A parameter or a
  `write` entry needs no relaxation — a value the consumer *supplies* may already widen — and a
  removed member is a break there as before. A set a consumer must supply in full (a
  `Record<Set, …>`, a handler per member) is not extensible at all: do not mark it.
- **Removing a member is never licensed by the marker**; the direction rules judge it as before.
- **The marker is a contract change of its own.** Adding it is compatible but consumer-facing: its
  changeset names the type and the handling (`release-intent.md`). Removing it is compatible — it
  withdraws a licence and puts nothing on a consumer. Changing the handling while the marker stays is
  refused (`frozen-contract-changed` on `extensible:<Alias>`): a consumer implemented the old
  handling, and the type checker cannot see that its meaning changed. It changes only through a
  deprecation step or a ruled break.
- **Explanation goes in the doc text above the tag**, as for `@deprecated`. A tag outside the grammar,
  or on anything other than an exported closed set, is refused (`extensible-marker-unparseable`).

## Kinds

Entries are **derived from the marker that already publishes each kind, never listed**: a list
written here would be a second declaration of the same fact, and the two would drift (D-100).

| Kind | Entries derived from | Tier | Direction |
| --- | --- | --- | --- |
| Port container name | the `Container name:` marker in `packages/contracts/src` and on a module's `./ports` subpath — the population `check:port-shape` derives | frozen | identity |
| Interfaces a container binds | the interfaces whose marker names that container (one registration may implement several: `pricingService` binds six) | additive-only | write |
| Port method | each method of an interface carrying that marker | stable | call |
| Port record and input types | the types a port method's signature reaches | covered by the method's `call` comparison | — |
| Hookable action id | the `HookableActionRef` constants exported from contracts (`action`, `objectType`; `phases`) | frozen (`action`, `objectType`); additive-only (`phases`). The frozen identity is the Command's hook key (`action`, `objectType`), where `action` is its `hookAction` when set, else its audit action (issue #1887); the audit actions behind a hook key are not part of the hookable surface | identity / write |
| Hook data | the first type argument of `HookableActionRef` | additive-only | read |
| Outbox data | the second type argument of `HookableActionRef` | additive-only | read |
| Manifest extension fields | `hookableActions`, `schemaExtensions`, and each field a later feature adds to the manifest declaration schema | stable | write |
| Extensible host table | `CUSTOM_FIELD_HOST_BINDINGS`: `table`, `valueColumn`, `ownerModuleId` | frozen | identity |
| Extensible host primary key | the host entity's primary-key property names | frozen | identity |
| Side-table `extends` declaration | the manifest `extends` field | stable | write |
| Policy-point id | manifest policy-point declarations | frozen | identity |
| Policy input / verdict | the policy point's input schema (read) and verdict schema (write) | additive-only | read / write |
| Command-middleware `meta` / `outcome` | the `commandMiddleware` admit `meta` and observe `outcome` types | additive-only | read |
| Field-set id, admin form id | the `defineFieldSet` / `defineAdminForm` constants in `packages/contracts/src` (`*-form.ts`) | frozen | identity |
| Field key, section key | the members of those constants | stable | identity |
| Field value type and core bounds | the field declaration (`type`, `options`, `bounds`, `required`) | stable | read |
| `accepts` | the field declaration | stable | write |
| Platform input control id and output type | `PLATFORM_INPUT_CONTROLS` | stable | identity |
| Field format id | `FIELD_FORMATS` | additive-only | identity |
| Field-rule violation codes | `FIELD_RULE_CODES` | additive-only | read |
| Slot projection declaration | `fieldSlotHook`'s `projects` on `@endora-commerce/platform/kernel` (`FieldSlotProjections`, `FieldSlotProjection`: `fieldSet`, `mismatchCode`, `entries` of `key`, `from`, `project`, `current`, and `unprojected` of `action`, `reason`, D-300.80) | stable | write |
| Command field input | `Command.fieldInput` on `@endora-commerce/platform/commands` (`CommandFieldInput`: `sent`, `derive`) | stable | call |
| Writer `derivedInput` | the `derivedInput` flag of a `ctx.fieldSets` writer (`FieldSetWriter`) | stable | write |
| Admin zone name | the members of `AdminZoneNameSchema` in `packages/contracts/src` | stable | identity |
| Zone props | the zone's entry in `AdminZonePropsMap` | additive-only | read |
| Record-tab host reserved and default ids | `RECORD_TAB_HOSTS`: each member of a row's `reservedIds`, and its `defaultTab` | stable | identity |
| Record-tab host save session | `RECORD_TAB_HOSTS`: a row's `saveSession`, when it is `true` | stable | identity |
| Record-tab host scope levels | `RECORD_TAB_HOSTS`: each member of a row's `scopeLevels` | stable | identity |

**There is no `@api` tag, and do not add one.** Issue #1820 named the port population "`@api`
ports"; the marker that already makes an interface a published port is `Container name:`, and a
second tag would be a second declaration of one fact.

The five rows from *Extensible host primary key* to *Command-middleware `meta` / `outcome`* belong
to `specs/187-side-table-extensions/`, `specs/188-policy-points/` and
`specs/189-command-middleware/`; the seven rows after them are the form-extension kinds of
`specs/193-admin-form-extensions/` (FR-005, `contracts/form-field-declaration.md` §5), and the last
three are its slot projection (issue #2080, `contracts/field-slots.md` §4.1): a slot module writes
`projects`, the platform calls an owner's `fieldInput`, and the owner writes `derivedInput`. The
five admin zone rows are `specs/197-universal-record-tabs/`'s (OQ-7 = A, owner, 2026-12-04;
research R12; the save session and scope levels by the owner's ruling on issue #2317). A feature
that ships a kind adds its derivation to the comparison in the same merge request; until then its
row is the rule and not yet an instrument.

**The form-extension rows, read.** A field key or section key is renamed through the stable tier's
deprecation release in the shape the declaration already has: the old key stays in the field's
`deprecatedAliases` for one release, during which an override or an anchor naming it is warned, and
is refused after it (FR-071). `accepts` is `write` because a consumer — an override, an operator row —
supplies a kind the field accepts: adding a kind is compatible, removing one is the break, and an
operator row whose kind was removed is ignored and listed as `no-longer-accepted` rather than refused.
The manifest fields `fieldSets`, `adminForms`, `formOverrides` and `inputControls` are covered by the
*Manifest extension fields* row above.

**The admin zone rows, read.** A zone name is `identity` because a contribution names the literal, and
`stable` rather than frozen because a host screen is renamed or retired more often than a port: the
rename is a new member beside the old one, whose own doc comment carries the `@deprecated` tag for one
release. Zone props are `read` — the host supplies them and the contribution reads them — so a host may
add a prop and may not remove or narrow one. A record-tab host's reserved ids and default tab are
`identity`: a contribution relies on the reserved set to choose an id the host will draw, and a link
built against `?tab=<id>` on the default. A reserved id is deprecated in the element's own doc
comment; a host that retires a tab into an alias keeps its id reserved, which is what the declaration
already requires. A host's save session is `identity` because a contributor's layer-2a panel joins
the host's one Save on the strength of `saveSession: true`: `false` and absent are one state, no
session, so the entry exists only for `true` — going from `true` to `false` or absent is the entry
removed, and needs the deprecation release (the tag in the property's own doc comment), while going
to `true` is an addition. Each of a host's scope levels is `identity` because a contribution's
`tab.scopes` names it: a level is removed only after a deprecation release, in the element's own doc
comment, and adding one is compatible. A zone's props, reserved ids, default tab, save session and
scope levels follow the zone: when the zone is removed after its deprecation release they go with
it, unreported.

**The per-action manifest listings, read.** Beside `hookableActions`, a module lists actions it owns in
three more manifest fields the platform reads as composition input: `erasureActions`
(`specs/189-command-middleware/` D-296.13), `ruleCheckActions` (`specs/193-admin-form-extensions/`
`contracts/field-rules.md` §2: who owns an action at the form seal, and an erasure listed there is
refused `erasure-is-writer`) and `buyerSelfServiceActions` (189 D-296.14: which actions get a
buyer-self-service grant). A fourth, `buyerSelfServiceCalls` (189 D-296.15, FR-067), lists the owner
actions a module claims as a buyer's own write through the owner's port, and the composer seals it
against the owners' `buyerSelfServiceActions`. `erasurePorts` (issue #3915) lists ports the same way:
the ones an erasure pass uses, and the methods their owner grants. An overlay or a third-party module writes each in its own manifest, so
removing the field or narrowing its schema breaks that manifest at composition — they are on the
*Manifest extension fields* row and `check:release-intent --since` compares them (issue #2243). The
comparison's list is `OWNED_MANIFEST_FIELDS` in `backend/scripts/lib/contract-surface.ts`; a feature
adding a per-action listing adds it there in the same merge request.

**Not on the list, deliberately**: domain event payloads (`*.v1`), which have their own rule —
adding a field is reviewed, removing one is a new `.vN`; HTTP API shapes, versioned under Principle
II and the OpenAPI document; `@endora-commerce/platform`'s barrels, held by `check:platform-surface`;
admin-kit components, which no server-side overlay reaches.

## Deprecation

A deprecated stable entry carries a `@deprecated` tag in exactly one of two forms:

```text
@deprecated since 0.113.0; use {@link OrganizationCommandPort.create} instead.
@deprecated since 0.113.0; no replacement: <reason>.
```

- **The version is the release the marker ships in**, which is the next release — never the one
  already tagged (`deprecation-backdated`), and never a later one: it is one of the next patch, minor
  or major after the base (`deprecation-postdated`). A marker naming a release that did not carry it
  claims a deprecation period that never happened, or promises one nobody scheduled.
- **Removal in the same release as the deprecation is refused by construction**: the release the
  change is measured against did not carry the marker yet.
- **Removing a marker** (un-deprecating) is compatible.
- **A parameter of a port method** is retired by a marker on the parameter itself, in the same two
  forms (issue #2539). It licenses that parameter alone: a later release may take it out or change its
  type, while every other parameter, the return type and the method are held as before. A marker on
  the method would tell every caller to leave the method. A parameter a caller could leave out stays
  one it can leave out. A method with a rest parameter gets no such licence, and a marker on a
  *property* of a record or input type is not read: that property is retired through a ruled break.
- **On a frozen or additive-only entry** a marker informs the reader and licenses nothing.
- A deprecation is consumer-facing: its changeset names the old call and the new one
  (`release-intent.md`), and the instance overlay build (`specs/190-overlay-full-modules/`) shows
  every use of a deprecated entry as a warning, which is what makes it visible a release ahead.

Older `@deprecated` tags in `packages/contracts/src` written as *"Since issue #nnn"* predate this
grammar. One that is **not** on a surface entry may stay until its own removal; one that is — a
port method, a port, a hookable ref — is refused (`deprecation-unparseable`) and is rewritten in
the grammar, naming the next release (the first parseable marker is the one that counts).

## Sanctioned breaks (ruling D-293.7)

The one exception to the deprecation release. A break that cannot wait a release — a security fix,
a forced dependency change — ships without one when, **in the same merge request**:

1. the owner has ruled it, with a `D-nnn` number;
2. the upgrade notes for the release that carries it (that release's page,
   `docs/docs/upgrading-an-instance/<version>.md`, and its Polish translation) have a section with
   an explicit `{#anchor}` naming the entry's symbol, the D-number and what an instance must do —
   the note replaces the warning the skipped release would have given;
3. the sanctioned-break ledger, `backend/scripts/ledgers/contract-surface-breaks.ts`, has an entry
   keyed by the entry id: the base release it breaks against, the one finding kind it licenses, the
   D-number, the anchor and why it cannot wait.

**Breaking changes while adoption is low (owner ruling D-307, 2026-12-18; in force until
2027-01-31).** The owner's policy of 2026-11-26, numbered D-307: while few deployments consume the
contract surface, a break that would otherwise take a deprecation release is made now, in one step,
as a ruled break — the three items above, citing `D-307`, with a **Breaking** paragraph in the
changeset and the upgrade note. On 2027-01-31 the owner decides whether to extend or change it;
until a ruling extends it, a break after that date needs its own D-number or the deprecation
release. The first use is `specs/214-category-url-keys/` (the import report warnings).

The ledger is two-way like every ledger in the estate: an entry with no announced upgrade note
fails, an entry matching no break fails, and an entry whose base release has shipped is deleted by
the **next release pull request** — not by whichever unrelated pull request happens to be first
after the tag. **There is no other escape** — no flag, no environment variable, no label.

**An entry licenses a finding kind on an id, not one particular change.** Until its base release is
superseded, a further incompatible change of the same kind to the same entry is licensed by the same
entry and goes unreported; a reviewer of a pull request touching a ledgered entry checks that its
upgrade note still describes what the entry now does.

## What enforces it

`check:release-intent --since` (its row in `check-inventory.md`): the surface at `HEAD` against
the nearest `v*` release tag reachable from it (`git describe`) — run in the `release-changeset` job — with the
deprecation-release rule for entries and for the parameters of a port method, the grammar, the extensible-set licence and the sanctioned-break ledger
above, derived for the rows
`specs/186-aggregate-ports/` owns (ports, their interfaces and methods, hookable action ids, their
phases, hook and outbox data, the 186 manifest fields, the extensible host table) and the five admin
zone rows `specs/197-universal-record-tabs/` owns (`zone:<name>`, `zone:<name>#props`,
`zone:<name>#reserved:<id>`, `zone:<name>#defaultTab`, `zone:<name>#saveSession`,
`zone:<name>#scope:<level>`). A sibling
feature's rows are the rule and not yet an instrument until it adds their derivation to
`backend/scripts/lib/contract-surface.ts`. `check:port-shape` holds the `Container name:` marker,
refuses optional methods, and holds every custom-field host to its aggregate port.
