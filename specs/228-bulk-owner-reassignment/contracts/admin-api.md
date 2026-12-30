# Contract: admin API

Schemas are Zod, in `packages/contracts/src/`: shared shapes in `record-handovers.ts`, each module's request in that
module's file. All paths are under `/api/v1/admin`. Errors use the platform envelope.

## 1. Selection actions (owned by the record's module)

### 1.1 Shared result

```ts
type ReassignmentOutcome = 'moved' | 'unchanged' | 'skipped';

interface ReassignmentResult {
  operationId: string;
  counts: { moved: number; unchanged: number; skipped: number };
  records: Array<{
    id: string;                       // the id from the request, nothing else about the record
    outcome: ReassignmentOutcome;
    reason?: HandoverReason;          // exactly when skipped
    follows?: true;                   // a paired opportunity: the quote moved, the opportunity will follow
  }>;
}
```

`counts` includes records the actor can no longer see (FR-027). The screen takes names from the rows it already shows.

### 1.2 Endpoints

| Method and path | Permission | Body |
| --- | --- | --- |
| `POST /quote-requests/bulk/assign` | `rfqs:handle` | `{ toAdminUserId, records: [{ id, expectedAdminUserId: uuid \| null }] }` |
| `POST /crm/opportunities/bulk/assign` | `crm:write` | the same |
| `POST /organizations/bulk/sales-reps/replace` | `organizations:assign-sales-rep`, and the unscoped actor of the single route | `{ toAdminUserId, replaceAdminUserIds: uuid[], ids: uuid[] }` |
| `POST /projects/bulk/members/replace` | `projects:write` | the same |
| `POST /tasks/bulk/assignees/replace` | `tasks:write` | the same |

- 1 to 200 records, ids unique. More is `400`.
- `replaceAdminUserIds` may be empty: then only records with nobody get B. B may not be in it (`400`).
- `422` with the module's existing "not eligible" code when B is inactive or lacks the permission of the type. Nothing
  is written.
- `200` otherwise, also when every record is skipped.
- Path segments `bulk` are static and registered before `/:id`.

For a paired opportunity, `crm` checks `rfqs:handle` and calls `QuoteRequestCommandPort.reassign` with the holder the
opportunity showed and `orUnassigned: true`. A quote held by anybody else by then is `no_longer_held`, so a change
made after the confirmation is not overwritten. A missing permission, a quote the actor cannot see and
`quote_requests` being off all answer `follows_quote_not_changeable`. If the selection holds two opportunities of one
quote, the quote is written once.

### 1.3 Present holders

| Method and path | Permission |
| --- | --- |
| `POST /organizations/bulk/sales-reps/holders` | as the action |
| `POST /projects/bulk/members/holders` | as the action |
| `POST /tasks/bulk/assignees/holders` | as the action |

Body `{ ids }`, 1 to 200. Answer `{ data: { holders: [{ adminUserId, name, active, count }], withoutHolder: number } }`,
over the records the actor can see. Ids that were dropped are not mentioned.

## 2. Hand-over (module `record_handovers`)

Permission `record_handovers:manage` unless stated.

| Method and path | Answer |
| --- | --- |
| `GET /record-handovers/types` | The types and what the **actor** may do with each |
| `GET /record-handovers/people?role=from\|to&q=` | `from` includes inactive and removed people, marked |
| `POST /record-handovers/preview` | Counts and obstacles |
| `POST /record-handovers/preview/obstacles` | One type's obstacles, paged |
| `POST /record-handovers` | `202 { data: { id } }` |
| `GET /record-handovers?state=&cursor=` | Runs the reader may open: with the permission all, newest first |
| `GET /record-handovers/:id` | **Any signed-in administrator**; `404` unless the orderer or a permission holder |
| `GET /record-handovers/:id/items?recordType=&outcome=&cursor=` | As above |
| `PATCH /record-handovers/:id/substitution` | `{ lastDay, version }` (slice 12) |
| `POST /record-handovers/:id/substitution/return` | Ends early, or starts a blocked return (slice 12) |

### 2.1 Types

```ts
{ recordType: string; label: string;
  access: 'complete' | 'needs_all_records' | 'not_permitted';
  hasClosedState: boolean; canReturn: boolean }
```

The answer takes no person as input, so it cannot depend on what A holds.

### 2.2 Preview

Request `{ fromAdminUserId, toAdminUserId, recordTypes, includeClosed, lastDay? }`.

```ts
{ types: Array<{
    recordType: string;
    willMove: number;
    keptClosed: number | null;            // null when the type has no closed state
    obstacles: { total: number; byReason: Record<HandoverReason, number> };
  }>;
  endsSubstitutions: number;              // FR-044: due to return to somebody, and will not any more
  statements: ['private_and_drafts_not_moved']?  // whenever tasks are among the types
}
```

A type the actor may not hand over is `422 RECORD_HANDOVER_TYPE_NOT_ALLOWED`, in the preview and in the order. The
people must differ (`400`); B must be active (`422 RECORD_HANDOVER_RECIPIENT_INVALID`).

### 2.3 Order

The preview's request plus `requestId`. A repeated `requestId` of the same orderer answers the first run's id. `lastDay`
must be today or later in `record_handovers.time_zone`, and every chosen type must be able to return
(`422 RECORD_HANDOVER_TYPE_CANNOT_RETURN`).

### 2.4 Report

```ts
{ id; kind: 'handover' | 'return'; state; createdAt; finishedAt;
  from: PersonRef; to: PersonRef; orderedBy: PersonRef | null;      // names resolved now
  includeClosed: boolean;
  substitution: { state; lastDay; returnRunId | null; version } | null;
  parentRunId: string | null;
  types: Array<{ recordType; label; state; stopReason | null;
                 counts: { moved; unchanged; skipped; keptClosed; arrived } }>;
  statements: Array<'only_what_you_can_access' | 'private_and_drafts_not_moved'>;
}
```

- `only_what_you_can_access` is always present. The second is present whenever tasks were chosen.
- Counts are those of the reader's visible items (research R-19). A type whose module is off is left out.
- An item is `{ recordType, id, label, path, outcome, reason, follows? }`; label and path come from the participant now.
- An orderer who has lost the permission of a type gets that type with zero counts, because `visibleTo` also asks for
  the read permission.

## 3. Reasons

One set for selections, previews, runs and returns (`HandoverReason`), marked `@extensible`.

| Code | FR-022 wording | Where |
| --- | --- | --- |
| `not_available` | not available | selection |
| `no_longer_held` | not held by the chosen people, or changed in the meantime | all |
| `recipient_no_customer_access` | the new person cannot access this customer | all |
| `recipient_no_record_access` | the new person cannot access this record | all |
| `follows_quote_not_changeable` | the owner follows a quote you cannot change | selection |
| `follows_quote_assignee` | the opportunity follows its quote's assignee | run |
| `private_or_draft` | private or draft | selection |
| `personal_organization` | personal organisation | all |
| `temporarily_locked` | temporarily locked | all |
| `could_not_change` | could not be changed, try again | all |
| `closed_meanwhile` | closed in the meantime | return |

A type that stopped shows its `stopReason` once; its remaining records are `could_not_change` (finding F-1).

## 4. Error codes

| Code | Status |
| --- | --- |
| `RECORD_HANDOVER_NOT_FOUND` | 404, also when the reader may not open it |
| `RECORD_HANDOVER_TYPE_NOT_ALLOWED` | 422 |
| `RECORD_HANDOVER_TYPE_CANNOT_RETURN` | 422 |
| `RECORD_HANDOVER_RECIPIENT_INVALID` | 422 |
| `RECORD_HANDOVER_SUBSTITUTION_STATE` | 409, for example a last day changed after the return began |
| `RECORD_HANDOVER_CHANGED` | 409, stale `version` |
| `RECORD_HANDOVER_PERSON_INACTIVE` | 409, a return started by hand while A is inactive |

Each has an entry in the module's bundles, Polish and English.
