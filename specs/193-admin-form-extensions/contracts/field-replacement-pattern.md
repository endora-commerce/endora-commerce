# Contract: the field replacement pattern (FR-073, US5, R-15)

A documented recipe over the mechanisms of this feature. Since issue #2080 (owner ruling D-300.71)
one of them exists for the recipe: the slot projection (`field-slots.md` §4.1). It becomes a section of
`docs/docs/architecture/admin-form-extensions.md` (and its Polish twin); the example overlay
(`backend/src/apps/example/modules/form_extension_fixture/`, plan WP-G) is its worked example and its
test.

## §1 When to use it

A deployment needs one core field to hold a value of a **different type** than core declares (a
structured value where core has free text; a choice from the deployment's own list where core has a
string). Core's type is a contract that migrations, ports, search, exports and other modules rely on;
changing it per deployment forks that contract (XV). The pattern keeps core's field and adds the
deployment's beside it.

## §2 Steps

1. **New field, own storage.** The overlay module declares a slot field of the wanted type on the
   field set, stored in its own side table (`extends` on the host, 187) or its own D2 column (178). If
   the wanted field is something an operator should define (a select with operator-maintained
   options), use a runtime custom field (D0) instead and skip to step 3.
2. **Write path.** Register `fieldSlotHook({ on: <the field set's writers>, schema, write })`.
3. **Take the core field's place.**
   - *Optional core field*: override `hidden: true` on it; anchor the slot `after: <coreKey>` — it
     renders where the core field was (field-slots §5).
   - *Required core field*: `hidden` is refused. Override `readOnly: true` and add a
     `fieldBehaviours` `derive` that fills it from the new field; anchor the slot `before: <coreKey>`.
4. **The projection** (whenever core features read the field: search, exports, documents, other
   modules' ports). Declare it on the step 2 hook, `fieldSlotHook({ …, projects: { fieldSet,
   mismatchCode, entries: [{ key: <coreKey>, from: <slotKey>, project, current }] } })`
   (`field-slots.md` §4.1). The platform then, in the host's own Command:
   - sets the core field to `project(newValue)` when a write carries the slot value, so a slot-only
     write (the only one the form can send for a hidden field) leaves the core field current;
   - holds the derived value to the field's effective rules, against the actor, before anything
     commits, and reports a violation at the slot's path;
   - refuses, with your declared code (`<MODULE>_PROJECTION_MISMATCH`, translated), a write that
     also sets the core field to a different value, and a write of the core field alone that
     disagrees with the stored slot value (read through `current`); a matching value is accepted;
   - names the core key in the one audit entry's `changedFields` when its value changed.

   The writer you project onto must register `derivedInput: true`; ask the owner if it does not
   (`hookable-writers.md` §4 item 6). On a writer of `on` that does not write the core key, a slot
   value with a projection is refused, so it is never stored without its projection. A hand-written
   `beforeCommit` projection check is no longer needed, and two projections onto one core key are
   refused at boot. List every other writer of the core key, outside your `on`, in `unprojected`
   with a reason (§3, D-300.80).
   - *Required core field*: keep the `readOnly` override and the `derive` behaviour of step 3. The
     server derives the same value, so the client's derived value is accepted when it matches and
     refused with your code when your `derive` and your `project` disagree.
5. **Reads.** Consumers that need the new value read it through the host's read port with
   `include: ['extensions.<moduleId>']` (187) or the admin `?extensions=` wire (D-300.1).

## §3 What you give up

- Core features see only the projection.
- An import or integration writing the core field directly, through a writer in your hook's `on`,
  is held to the stored new value by the agreement check (step 4); one sending the new value gets
  the core field derived. A writer of the core field **outside** your `on` (a merge, a
  rule-check-only Command) is not held by the projection: you list it in `projects.unprojected`
  with your reason, composition refuses the projection until every such writer is listed, and the
  divergence report shows each one (D-300.80). After it runs, the core field may disagree with the
  new value until the next write of either.
- The new field is yours to migrate, export and search.

## §4 Off-state

Switching the overlay module off restores the core field (override absent), hides the slot, stops the
hook, the projection and the agreement check, and the core field is written as in bare core; the
side-table rows stay. Switching it back on restores the replacement with its data and rewrites
nothing (D-300.78): a core value written while the module was off may disagree with the stored new
value until the next write of either, and the agreement check holds the next write of the core
field alone.

## §5 When the answer is a core change instead

If **more than one deployment** needs the wider type, or the projection loses information core
features need, the type changes in core: a new field key (or a versioned contract), through
`specs/conventions/contract-surface.md` (deprecation release, or a ruled break — the owner's #1983
ruling favours making a necessary break early while adoption is low) and the upgrade note. The
pattern is a per-deployment bridge, not a substitute for fixing core.
