---
title: Sales-channel membership governors
description: How a module takes over a sales channel's membership of an entity type through the kernel's membership service — the governor, its write token, skip and refuse, and the channel floor exception.
sidebar_label: Membership governors
---

# Sales-channel membership governors

Which products, payment methods or Organizations belong to a sales channel is stored in the
channel's bridge tables, and every write to them goes through one kernel service,
`SalesChannelMembershipService`, which modules reach as `salesChannelMembershipPort`. Usually
anyone with a reason may write a membership: an administrator on the channel screen, product create
binding a new product to the default channel, an import, a connector.

A **membership governor** lets one module take that decision over for chosen channels. The first
one is the *website rule* of the Product visibility rules module: once a rule is attached to a
storefront channel, an active product is on that channel exactly when it meets the rule, and no
other writer may change that channel's product membership.

The check lives in the membership service, not in each caller, because the service is the only
place every writer passes — including connector packages outside this repository that call the
membership port directly and would not know about a rule.

## The decision for one pair {#the-decision}

Before a mutation adds or removes a `(channel, entity)` pair, the service asks the governors
registered for that entity type whether the channel is governed. A governor answers on the
mutation's own `EntityManager`, inside its transaction, with the label of the rule that governs the
channel, or `null`.

| The channel is… | The caller passed… | The pair is… |
| --- | --- | --- |
| not governed (or its governing module is off) | anything | written as before |
| governed | the governing module's `governorToken` | written, and the caller's `source` is recorded in the membership audit row |
| governed | `onGoverned: 'refuse'` | refused: `409 CHANNEL_MEMBERSHIP_GOVERNED`, the rule named, nothing of the mutation written |
| governed | neither (default `onGoverned: 'skip'`) | skipped; the rest of the mutation proceeds and the result lists the channel in `skippedGovernedChannelIds` |

The default is **skip** so that automatic writers — product create, duplicate, import, connectors —
comply without a change: they keep writing every ungoverned channel. A caller that acts on an
administrator's explicit request passes `onGoverned: 'refuse'`, so the administrator is told why
nothing happened; today these are the channel-side membership routes of `sales_channels` and the
catalog's bulk update.

A governor that **throws** refuses the mutation. It is never read as "not governed".

## Per method {#per-method}

`MembershipMutationOptions` gains three optional fields — `onGoverned`, `governorToken` and
`source` — and `MembershipMutationResult` gains `skippedGovernedChannelIds`, absent when nothing was
skipped. A caller that passes none of them sees no difference on an ungoverned channel.

- `addToChannel`, `removeFromChannel` — one pair, decided as in the table.
- `addManyToChannel`, `removeManyFromChannel` — many entities of one type on one channel, written
  set-based (`specs/202-product-visibility-rules/` R-11: a rule attach moves tens of thousands). The channel is decided once,
  as in the table; per entity the outcome, the audit row and the event are the single call's.
  `removeManyFromChannel` decides the at-least-one-channel floor for every entity before it deletes
  anything, so a refused batch writes nothing. A batch is all or nothing: with an `em` in an open
  transaction it enlists there; without one it opens its own, and its events follow that commit.
  Ids are compared case-insensitively (lower-cased, each counted once). The result is a
  `MembershipBatchResult`: the `changedIds`, the `fallbackAppliedToDefaultIds` and
  `skippedGovernedChannelIds`.
- `replaceChannelsForEntity` — every pair that would change is decided first. Governed pairs the
  caller may not write are **kept as they are** (skipped) or refuse the whole call; the rest of the
  desired set is applied.
- `copyAllChannels` — every pair is decided before any is written, so a refusal leaves the target
  untouched; skipped channels are reported.
- `bindToDefaultIfEmpty` — a governed default channel binds nothing.
- `removeFromChannel` with `fallbackToDefault` — a fallback onto a governed default is **no
  fallback**: the removal of the last channel is refused with `ENTITY_WOULD_HAVE_ZERO_CHANNELS`.
- `isGoverned(entityType, channelId, { em? })` — asks without writing: the rule's label, or `null`.
  Use it before a write that does not go through the mutators; `sales_channels` asks it before a
  channel delete rebinds orphaned products to the default channel, and refuses when the default is
  governed.

### The at-least-one-channel floor {#channel-floor}

The service normally refuses to leave an entity on no channel. For a governed entity type that floor
is waived in exactly two cases, both of which end with the entity on no channel until its rule
admits it:

1. a write with the governing token — a rule removing a product from its only channel;
2. a request that named a governed channel which was skipped — `bindToDefaultIfEmpty` onto a
   governed default, or `replaceChannelsForEntity` whose desired set holds only governed channels
   (a connector creating a product on its governed channel).

Every other path keeps the floor. An entity is never moved to another channel in place of the
governed one.

## Contributing a governor {#contributing}

A module resolves `salesChannelMembershipGovernors` from a **boot hook** and registers once:

```ts
import type {
  ChannelMembershipGovernorRegistryPort,
  GovernorWriteToken,
} from '@endora-commerce/platform/kernel';

let token: GovernorWriteToken | undefined; // kept in the module's closure

ctx.onBoot(() => {
  const registry = ctx.cradle<{
    salesChannelMembershipGovernors: ChannelMembershipGovernorRegistryPort;
  }>().salesChannelMembershipGovernors;
  token = registry.register({
    moduleId: 'my_module',
    entityTypes: ['product'],
    async governs(em, channelId) {
      // One read of your own table, on `em`, inside the caller's transaction. No cache.
      const rule = await findRuleForChannel(em, channelId);
      return rule ? { ruleLabel: rule.name } : null;
    },
  });
});
```

The module's own writes then pass the token:

```ts
await salesChannelMembershipPort.addToChannel(channelId, 'product', productId, {
  em,
  governorToken: token,
  source: `my_rule:${ruleId}`,
});
```

Rules of the contribution point:

- **Boot only, once per module id.** Both composition roots seal the registry after the boot hooks
  run; a later `register` throws, and so does a second governor for the same module.
- **Presence is asked per mutation.** A governor whose module is switched off governs nothing, and
  one switched on governs from its next write — no restart. Register without probing presence.
- **`governs` reads, on the given `em`, and caches nothing**, so an attach or detach is effective on
  the next write in every process. It must not flush or register entities in the caller's manager.
- **`ruleLabel` is user-authored text.** It appears in the refusal's message and in its `rule`
  detail; render it as text only.

## Admission checks {#admission-checks}

A governor decides about a **channel**. The owner of an entity type may also know why one **entity**
cannot join a channel beside those already there: `catalog` refuses a product whose URL key another
product of the channel has. It registers a check from a boot hook, on
`salesChannelMembershipAdmissionChecks`:

```ts
registry.register({
  moduleId: 'my_module',
  entityTypes: ['product'],
  async refusals(em, { channelId, entityIds, actorAdminUserId }) {
    // Answers the entities that cannot join: `{ entityId, entityName?, code, message, details? }`.
    return [];
  },
});
```

- It is asked by every method that adds a pair, on the mutation's `EntityManager` and always in a
  transaction, about the entities that would really join. It gets a whole batch at once: read it with
  one query. Nobody passes it, the governing token included.
- A refused entity is left off and listed in `admissionRefusals`. With `onAdmissionRefused: 'refuse'`
  the whole call is refused with `409`, the check's code and its details. A move to the default channel
  and `replaceChannelsForEntity` are always refused, never skipped.
- `admissionRefusals(entityType, channelId, ids, { em, actorAdminUserId })` asks without writing, for a
  caller that writes the pairs itself; the channel delete does.
- `movedToDefault` is set when the entities would lose their last channel and move to the default one,
  so that the message can say what to do instead of "add it again".
- `changed: false` alone means the entity was a member already. With `admissionRefusals` beside it, the
  entity was refused.
- One call can add an entity to several channels in one transaction (`replaceChannelsForEntity`,
  `copyMemberships`). A check that takes locks then implements `prepare(em, { channelIds, entityIds })`:
  the kernel calls it once before the refusals are asked, and the check takes the locks of every channel
  in its usual order. It only takes locks; refusals still come from `refusals`. Taken channel by channel, two such calls could wait for each other.
- The check runs in the caller's transaction. Take locks for as short a time as you can, and read on
  the `em` you are given: a second connection may not be free while others wait for your lock.
- Leave `entityName` out, and name nothing in `details`, that `actorAdminUserId` may not see.
- As with governors: one check per module, during boot only; a check of a module that is off refuses
  nothing; a check that throws refuses the mutation.

## The write token {#write-token}

Every module can resolve anything in the DI container, so the token cannot live there.
`register` returns it once, and the registry recognises it **by identity** in a private map: a
structurally identical object is not a token, and nothing published constructs one. Keep it in your
module's closure. The container holds only a frozen object with `register` on it; sealing, token
lookup and the governing check stay with the composition and the membership service.

`source` is honoured only on a pair the token governs. On any other write it is ignored, so a
module cannot forge an attribution to a rule.

## Errors {#errors}

`409 CHANNEL_MEMBERSHIP_GOVERNED` is declared by `sales_channels` and translated in its bundle; its
`details` carry `channelId` and `rule`, and the translated sentence names the rule. A governed
default channel during a channel delete or a fallback answers `422 ENTITY_WOULD_HAVE_ZERO_CHANNELS`.

## Where it is {#where-it-is}

- `packages/platform/src/kernel/sales-channels/membership-governors.ts` — the registry, the governor
  and token types.
- `packages/platform/src/kernel/sales-channels/sales-channel-membership.service.ts` — the decision
  in each mutator and the floor exception.
- The types `ChannelMembershipGovernor`, `ChannelMembershipGovernance`,
  `ChannelMembershipGovernorRegistryPort` and `GovernorWriteToken` are exported from
  `@endora-commerce/platform/kernel`; the registry class is not.
