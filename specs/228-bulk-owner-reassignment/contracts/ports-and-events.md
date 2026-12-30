# Contract: registry, participant, port changes, events

Types are plain TypeScript in `packages/contracts/src/record-handovers.ts` unless another file is named. `EM` is the
caller's MikroORM `EntityManager`: a type parameter, because contracts import no `@mikro-orm`
(`AdminNotificationRecordPort<EM>` is the precedent). A consumer writes `RecordHandoverParticipant<EntityManager>`.

## 1. Registry

```ts
/** Container name: `recordHandoverRegistry`. Owner: `record_handovers`. */
export interface RecordHandoverRegistryPort<EM = unknown> {
  register(participant: RecordHandoverParticipant<EM>): void;
  registerCompanion(companion: RecordHandoverCompanion): void;
}
```

A contribution seam: registered ungated with `ctx.di.register`, filled from a contribution-only `ctx.onBoot`, declared
by the contributor as `contributes-to`. It enumerates only entries whose `ownerModuleId` is effectively present. A
duplicate `recordType`, a foreign `ownerModuleId` and a built-in type registered by another module are refused at boot.

## 2. Participant

```ts
export type HandoverActor =
  | { readonly kind: 'admin'; readonly adminUserId: string }
  | { readonly kind: 'system' };                             // a return

export interface HandoverAssumptions {
  /** Organisations the recipient will represent once the organisation step has run. */
  readonly organizationIds: ReadonlySet<string>;
  /** Per record type, the records the recipient will hold once that type's step has run. */
  readonly records: ReadonlyMap<string, ReadonlySet<string>>;
}

export interface HeldRecord {
  readonly id: string;
  readonly closed: boolean;
  /** The person who must still hold it when it is written; `null`: nobody may (FR-014). */
  readonly heldBy: string | null;
  /**
   * Set by a companion only: the record this one is listed for. The run stores it with the item, and the item is shown
   * or counted only for somebody who may see both.
   */
  readonly because?: { readonly recordType: string; readonly recordId: string };
}

export interface HandoverJournalEntry {
  readonly recordId: string;
  /** Identifiers, dates and booleans only. Handed back to `giveBack` unread. */
  readonly restore: Readonly<Record<string, unknown>>;
}
/** Called by the owner's Command on its own transactional EntityManager, exactly once, only when it writes. */
export type HandoverJournal<EM = unknown> = (em: EM, entry: HandoverJournalEntry) => Promise<void>;

export type HandoverMoveResult =
  | { readonly outcome: 'moved' | 'unchanged' }
  | { readonly outcome: 'skipped'; readonly reason: HandoverReason };

export interface RecordHandoverParticipant<EM = unknown> {
  readonly recordType: string;               // `<module>.<name>` for a type that is not built in
  readonly ownerModuleId: string;
  readonly labelKey: string;                 // in the owner's own bundle
  readonly hasClosedState: boolean;

  /**
   * A statement about this administrator only. Reads no record. `complete` needs the read permission of the type's
   * list, its write permission and the sight of all records; without one of the permissions `not_permitted`.
   */
  access(adminUserId: string): Promise<'complete' | 'needs_all_records' | 'not_permitted'>;
  /** Is this person able to take records of the type at all: active, permission. */
  recipientEligible(adminUserId: string): Promise<boolean>;

  /**
   * What this person holds, by id, at most `limit` after `cursor`. Leaves out what the type never hands over.
   * Closed records are always returned, marked `closed`: the run moves them or counts them as kept (FR-016).
   */
  enumerate(input: {
    readonly adminUserId: string;
    readonly selectedTypes: readonly string[];
    readonly organizationIds?: readonly string[];
    readonly cursor: string | null;
    readonly limit: number;
  }): Promise<{ readonly records: readonly HeldRecord[]; readonly nextCursor: string | null }>;

  /** Which of these cannot go to the recipient, and why. Absent = can go. */
  judge(input: {
    readonly records: readonly HeldRecord[];
    readonly toAdminUserId: string;
    readonly assumed: HandoverAssumptions;
  }): Promise<ReadonlyMap<string, HandoverReason>>;

  /** One record, one Command of the owner, one entry in the record's history. */
  move(input: {
    readonly record: HeldRecord;
    readonly toAdminUserId: string;
    readonly actor: HandoverActor;
    readonly requireOpen: boolean;
    readonly operationId: string;
    readonly journal: HandoverJournal<EM>;
  }): Promise<HandoverMoveResult>;

  /** Which of `ids` this administrator may open now: read permission, reach, the type's own rule. */
  visibleTo(adminUserId: string, ids: readonly string[]): Promise<ReadonlySet<string>>;
  /** Asked only for ids `visibleTo` returned. */
  describe(ids: readonly string[], language: string): Promise<ReadonlyMap<string, { label: string; path: string }>>;
  /** Where a person finds their own records of this type. */
  readonly ownListPath: string;

  /** Substitution. Absent: the type can only be handed over for good. */
  giveBack?(input: {
    readonly recordId: string;
    readonly fromAdminUserId: string;        // B
    readonly toAdminUserId: string;          // A
    readonly movedByOperationId: string;
    readonly restore: Readonly<Record<string, unknown>>;
    readonly operationId: string;
    readonly substitutionId: string;
    /** Called in the transaction when a later action still needs B there (data-model §5). */
    readonly rebaseLater: (em: EM, recipientBefore: unknown) => Promise<void>;
    readonly journal: HandoverJournal<EM>;
  }): Promise<HandoverMoveResult>;
}
```

### Rules

1. **The owner's own Command does the write**, with every check a single change does today, asked of B only.
2. **Lock, then ask.** Whether `heldBy` still holds the record, whether it is open, and whether it already is as asked
   are decided under the row lock. `unchanged` and `skipped` write nothing.
3. **Refusals become reasons; faults throw.** `ModuleDisabledError` always propagates. The run turns any other throw
   into `could_not_change`, logs it in full, and goes on. Ten faults in a row end the type as `failed`.
4. **No bell entry.** Every other effect, the event included, is kept.
5. **`enumerate` never returns** a private task, a draft, a personal organisation or a merged or deleted record.
6. **`visibleTo` is the only gate** for what a reader or B's bell learns. When unsure, leave the id out. For an item
   with `because`, both records have to pass it; if the type of `because` is not present, the item is left out.
7. **`restore` holds no name, title or money.**

### Built-in types

`organization`, `quote_request`, `crm_opportunity`, `project`, `task`, in this order
(`RECORD_HANDOVER_BUILTIN_ORDER`).

## 3. Companion

```ts
export interface RecordHandoverCompanion {
  readonly recordType: string;               // the type it adds to
  readonly ownerModuleId: string;
  readonly companionType: string;            // the type of `because` and of followers; its `visibleTo` applies
  /**
   * Whether this administrator sees every record of `companionType`. `false` turns the `complete` of `recordType` into
   * `needs_all_records`. `true` while no record leads another (quote-led mode off). Reads no record; a throw is `false`.
   */
  seesAll(adminUserId: string): Promise<boolean>;
  /** Records of `recordType` that nobody holds and that go with a record this person holds, named in `because`. */
  candidates(input: { adminUserId: string; cursor: string | null; limit: number }):
    Promise<{ records: readonly HeldRecord[]; nextCursor: string | null }>;
  /** This person's records of `companionType` that stay, because the record they follow is somebody else's. */
  staying(input: { adminUserId: string; cursor: string | null; limit: number }):
    Promise<{ ids: readonly string[]; nextCursor: string | null }>;
  /** Which moved records have a follower the reader may see, for "will follow its quote". */
  followersOf(ids: readonly string[], readerAdminUserId: string): Promise<ReadonlyMap<string, readonly string[]>>;
}
```

`seesAll` is asked wherever `access` is, before every record of a run included, so switching quote-led mode on during a
run stops the type (research R-5).

Only `crm` registers one, for `quote_request`. It is published but documented as internal to built-in types.

## 4. Changes to published contracts (all additive)

| Contract | Change | Slice |
| --- | --- | --- |
| `QuoteRequestCommandPort` | `reassign(id, { toAdminUserId, operationId, expectedAdminUserId, orUnassigned?, requireOpen?, journal? }, options?)` → `HandoverMoveResult`; `orUnassigned` also accepts a quote nobody holds | 2a |
| `SalesRepAssignmentRow` | `orderedAt: Date` | 3 |
| `SalesRepAssignmentPort` | `reachableOrganizationIds(adminUserId, organizationIds, { assumeRepresents? })` | 5 |
| `TaskContextDescriptor` | `canSeeAs(adminUserId, id, assumed?)`; optional `seesAll?(adminUserId)` | 6a |
| `ERROR_CODES` | `contracts/admin-api.md` §4 | 3, 5, 11a, 12 |

New exports: the types above, `HandoverReason`, `ReassignmentResult`, `RECORD_HANDOVER_BUILTIN_ORDER` and
`planReassignmentDigest`.

```ts
/** Pure. At most one entry for the recipient and one per replaced person (FR-030). */
export function planReassignmentDigest(input: {
  actorAdminUserId: string | null;
  recipient: { adminUserId: string; active: boolean };
  replaced: readonly { adminUserId: string; active: boolean }[];
  moved: readonly { recordType: string; recordId: string; replacedAdminUserIds: readonly string[] }[];
  visibleToRecipient: ReadonlySet<string>;     // `${recordType}:${recordId}`; with `because`, only if both are visible
}): readonly { adminUserId: string; role: 'recipient' | 'replaced'; counts: ReadonlyMap<string, number> }[];
```

## 5. Events

No new domain event. Existing ones are sent as for a single change: `rfq.assigned.v1`, the CRM assignment event,
`tasks.task.assignees_changed.v1`. Organisation and project member changes send none today. Bell entries use
`adminNotificationRecordPort` (`degrades-without`): with it off, nobody is told and the run is unaffected.

## 6. Conformance helper

`@endora-commerce/test-kit`, `packages/test-kit/src/record-handover/expect-handover-participant.ts`:

```ts
await expectHandoverParticipant({ participant, seed, people });
```

It checks what a participant can get wrong on its own:

- everything `enumerate` returns and `judge` does not name moves; what `judge` names is skipped with that reason;
- `access` is the same with and without records, and never `complete` without the read or the write permission;
- a second `move` of the same record writes nothing;
- the journal is called once, in the Command's transaction: a throw in it leaves the record unmoved;
- a hidden, a deleted and an unknown id are equal under `visibleTo`;
- one audit entry per moved record, with `operationId` and no values (`expectNoAuditValues`);
- with `giveBack`: after move and return the holders equal the first state; a record another person took stays.
