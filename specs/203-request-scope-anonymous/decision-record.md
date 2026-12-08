# Tenant scoping for unauthenticated requests — decision record

Owner rulings of 2026-12-07, and the decisions stage A took inside them. The plan they belong to is
[`spec.md`](spec.md).

## D-304 — the unowned-rows option is an option of `withSystemScope`

**Ruling (owner, 2026-12-07; Q1).** A guest flow that needs only the rows no organization or
customer owns — a guest basket, an anonymous comparison, a guest return case, a public form entry,
an availability notification — widens with

```ts
withSystemScope(reason, fn, { rows: 'unowned' });
```

an **option on the existing hatch**, not a new helper. Under it the org filter answers
`{ organizationId: null }` and the customer filter `{ customerAccountId: null }`; the module still
proves the token or the session that names the row. A flow that needs every organization's rows —
an identity lookup in sign-in, the registration uniqueness check, the federated callback, the
invitation token — keeps full `withSystemScope`, around that one lookup and not around the handler.

**Why an option and not a helper.** Principle XI (non-negotiable) allows a single recorded escape
hatch: *no other means of widening scope is permitted*. A `withGuestScope` beside it would be a
second means, with a second greppable token, a second sink and a second place for the CI check that
forbids raw filter manipulation to look. As an option it shares the token, the reason, the sink and
the record, and narrows what the hatch grants rather than adding a way to grant.

**The option is visible in the hatch's record.** The line `withSystemScope` already writes
(`tenant.escape_hatch`) and the persistent record built from it carry the option, so a reader can
tell an unowned-rows widening from a full one.

**Implemented in B, not in A.** The option needs a context the filters answer with the null
predicates — a new arm in `orgFilterCond`, `customerFilterCond` and `orgConstraintFor`, and the
hatch record's new field — and its first caller is a B change. Neither part is behaviour-free and
neither is small enough to ship ahead of a caller, so stage A records the ruling and does not
implement it.

## Spec 181 R-1 is revised (B3)

**Ruling (owner, 2026-12-07).** The guest return routes stop relying on the unrestricted context of
an unauthenticated request and opt in explicitly, through D-304's option where it suffices.
Behaviour is unchanged. Recorded in `specs/181-guest-complaints/research.md` R-1; implemented in B3.

## D-302 handling for the three unions (stage A)

The marker's handling is frozen while the marker stays, so it is chosen for the reader that matters
most: a consumer that decides access from the value.

| Alias | File | Handling |
| --- | --- | --- |
| `TenantScopeMode` | `packages/platform/src/tenancy/tenant-context.ts` | treat it as a scope that reaches no organization |
| `TenantActorKind` | same | treat it as an unidentified caller that holds no permission |
| `CommandActorKind` | `packages/platform/src/commands/command.ts` | treat it as an unidentified caller that holds no permission |

The architect's draft read *"treat as system"*. It is not used: `system` is the most privileged
answer the platform has, and a consumer that maps an unknown value onto it grants the new member
everything — the opposite of what stage C means by it. The handling chosen is what the C member will
in fact be. No member is added and none is deprecated, so no `@deprecated` marker is needed; the
changeset names the three types and the handling, as `release-intent.md` requires for a marker.

`TenantActorKind` and `CommandActorKind` are exported from their files and not added to the
`./tenancy` and `./commands` barrels: a consumer reaches them as `TenantContext['actor']['kind']`
and `CommandActor['kind']`, which is where the marker has to be read from, and a barrel name with no
consumer is refused by `published-surface.test.ts`.

## The "would have refused" line is marked at the request seam (stage A)

The architect's analysis proposed an optional `TenantContext.origin` field set by the mapping. Stage
A marks the context at the request seam instead (`kernel/request-scope-hook.ts`), in a `WeakMap` the
tenancy directory keeps, for three reasons:

- the seam is the one place where the actor, the route pattern and the context are all in hand, so
  the line can name the route without the context carrying it;
- `composeApp` accepts a deployment's own mapping, and an observation that depended on every mapping
  setting a field would be silent for exactly the deployments that wrote one;
- it adds nothing to a published type that stage C would then have to deprecate — the C member
  replaces the mark, and the mark has no reader outside the platform.

A widening opened by `withSystemScope` inside the request is a new context object, unmarked, so it
is never reported: it is already the recorded hatch.

## The harness strict switch (stage A)

`TEST_ANONYMOUS_SCOPE=strict` is read per request by `backend/test/helpers/anonymous-scope.ts`. The
context it answers is `allowed-set` with an empty list, actor `system`, and **no** notices sink:

- an empty allowed set is what every predicate already reads as "nothing" — the org filter, the
  customer filter in both of its arms, the derived-scope helpers and the org write guard — so the
  switch needs no platform code;
- never a null organization: that predicate matches exactly the guest-owned rows;
- no sink, so an unauthenticated caller learns nothing about rows that exist (Principle XI);
- actor `system`, unchanged: the switch exercises the predicates, not the actor checks, which C
  changes in one place with the owner of spec 193.

Any value other than `strict`, `off` or unset is refused: a misspelt switch that ran the default
would report a flow as ready that was never measured.

## Out of scope for this track

**The API key bound to no organization.** Its own later track (ruling of 2026-12-07). Its ceiling:
the actor names the key, it reaches no tenant rows, and field and extension permissions come from
the key's scopes and are never exempt. Stage A measures it only: its requests are reported with
reason `unbound-api-key`.
