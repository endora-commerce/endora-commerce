# Implementation Plan: Bulk change of the responsible person

**Branch**: `docs/228-bulk-owner-reassignment` (design); one implementation branch per slice | **Date**: 2026-12-30 |
**Spec**: `specs/228-bulk-owner-reassignment/spec.md`

## Summary

Two actions. The **selection action** changes the responsible person of ticked rows. It lives in the module that owns
the record, one endpoint per module, answered at once. The **hand-over** moves everything A holds to B in a stored
background run, optionally with a last day after which it returns. It is a new switchable module, `record_handovers`,
with a registry into which the five record-owning modules, and any overlay module, push a participant.

Every record is moved by its owner's own audited Command, with the shared operation id in the after-state. A journal
callback writes the run's item in the same transaction, so a crash never separates a move from its record. A report is
computed when it is read, for the person who reads it; no total is stored.

`PM/` = `packages/modules/`, `CON/` = `packages/contracts/src/`.

## Technical Context

**Language/Version**: TypeScript strict, Node >= 22.22.2
**Primary Dependencies**: existing only (Fastify, MikroORM, Zod, BullMQ, ioredis, React 19, admin kit)
**Storage**: PostgreSQL. Three new tables, one column in slice 3, five columns and two triggers in slice 11
(`data-model.md`)
**Testing**: Vitest: tests beside the code, `backend/test/{contract,integration,perf}/`, admin component tests
**Project Type**: monorepo; one new module package, extensions of five, additions to `contracts`, `admin-kit`,
`test-kit`
**Performance Goals**: a selection of 200 records answers under 10 s; a preview over 5 000 held records under 5 s; a
report over 10 000 items under 2 s
**Constraints**: no existence oracle; no stored counts; no transaction over more than one record; module off = absent
**Scale/Scope**: 16 pull requests

## Constitution Check

*Gate before research and after design.*

| Principle | How the design meets it |
| --- | --- |
| **I. Modular (NN)** | Participants never import each other or the hand-over. Types in `contracts`, a registry, `contributes-to` edges. No migration touches another module's table. |
| **II. API-first** | `contracts/admin-api.md` first in `CON/`; a contract test per route. |
| **III. TDD (NN)** | `tasks.md` puts the failing test before the code it proves. |
| **IV. YAGNI / deps** | No runtime dependency. No generic bulk engine. The new module is justified below. |
| **V. TypeScript** | Yes. |
| **VI. Naming (NN)** | Tables `record_handover_*`, actions `record_handover.*` and `organization.sales_rep_replace`, migration tails with the module's segment. |
| **VII. SEO/perf** | No storefront change. Three perf cases. |
| **VIII. English (NN)** | Code and artefacts in English; Polish in `pl.json` and the translated docs pages. |
| **IX. UI reuse** | `ResponsiveTable`, `AdminUserPicker`, `RecordHistory`, `modal-dialog`; the only new kit part is the row selection. |
| **X. Queues** | Row is the truth, job id = run id, lease, repeatable tick, `ctx.worker`, concurrency 2. |
| **XI. Tenancy (NN)** | Runs are `@GlobalEntity` and served only through `visibleTo`. Hidden, deleted and unknown share one answer. `withSystemScopeActingFor` per batch, `access()` per record. |
| **XII. Channel scoping (NN)** | No channel-scoped content. |
| **XIII. Command Bus (NN)** | One Command and one entry per record; ordering and changing a run are Commands; bookkeeping uses `skipAudit`. |
| **XIV. Extensibility** | A record type is added by registering a participant. |
| **XV. Overlay** | An overlay module joins as a packaged one does; no core edit. |
| **XVI. Palette** | One action, gated by `record_handovers:manage`. |
| **XVII. Toggleable (NN)** | `record_handovers.enabled`. A participant whose module is off is not enumerated. Off-state tests in slices 2a to 8, 11 and 12. |

**Verdict: PASS**, with one Complexity Tracking entry.

## Project Structure

```text
specs/228-bulk-owner-reassignment/
├── spec.md, plan.md, research.md (R-1 … R-19), data-model.md, tasks.md
└── contracts/
    ├── admin-api.md         # routes, report, reasons, error codes
    └── ports-and-events.md  # registry, participant, companion, port changes, digest, conformance helper

packages/contracts/src/record-handovers.ts                 # new
packages/contracts/src/{quote-requests,organizations,crm,projects,tasks,errors}.ts
packages/admin-kit/src/components/row-selection/           # new
packages/test-kit/src/record-handover/                     # new
packages/modules/record_handovers/                         # new
├── src/manifest.ts, src/migrations/, src/test-support/
├── src/backend/{index,routes.admin}.ts, entities/, commands/
├── src/backend/services/{registry,preview,run,report,digest,return}-service.ts
├── src/backend/workers/record-handover-worker.ts
├── src/admin/{index,api}.ts, pages/, components/
├── i18n/{en,pl}.json
└── docs/record-handovers.md
packages/modules/{quote_requests,crm,organizations,projects,tasks}/src/backend/
├── handover/participant.ts                                # new in each; crm also companion.ts
└── the Commands, services and routes named in tasks.md
```

**Structure decision**: a new module (research R-1).

## Pull-request slicing

The spec's thirteen slices, in its order. Three are split, because the code or an open question says so.

| Slice | Content | Needs |
| --- | --- | --- |
| **1** | Row selection and bar in `admin-kit` | – |
| **2a** | Shared result, digest, quotes: bulk assign, history | – |
| **2b** | Opportunities: bulk assign with paired ones, history | 2a |
| **3** | Organisations: indivisible replacement, bulk, history | 2a |
| **4a** | Tasks: bulk replacement, history | 2a |
| **4b** | Projects: bulk replacement, history | 2a, **Q-12** |
| **5** | Module, registry, run, report; quotes and opportunities | 2b |
| **6a** | Organisations and tasks join the run | 3, 4a, 5 |
| **6b** | Projects join the run | 4b, 6a |
| **7** | Extension point proven for other modules, documented | 5 |
| **8** | Hand-over screen, preview, report page, actor's entry | 5 |
| **9** | Selection on the quote and opportunity lists | 1, 2b, and 223, 225, 227, the status-filter fix |
| **10** | Selection on the organisation, project and task lists | 1, 3, 4a, 4b, 227 |
| **11** | Substitution, backend | 6b, **Q-17 to Q-20** |
| **12** | Return for other modules' types, change of the last day, early end | 7, 11 |
| **13** | Substitution on the screen, return report, notifications | 8, 12 |

**Why split.** *Slice 2*: quotes and opportunities are two modules with a one-way dependency, and the quote history
needs work of its own (R-12). *Slice 4*: Q-12 concerns projects only and must not hold up tasks. *Slice 6*: the same.

Each pull request carries its changesets, regenerated artefacts, both languages and documentation. What an operator has to
know after the upgrade is a paragraph in the changeset; the release pull request writes the page from it
(`specs/conventions/release-intent.md`).

## Wiring notes

- The registry is registered with `ctx.di.register`, not `providePort`: it has to accept a push while its owner is off.
- `quote_requests` exposes nothing new to `record_handovers`; the participant is pushed. `crm` gains a
  `refuses-without` use of `quoteRequestCommandPort`.
- Files that read task tables must be listed in `TASK_ACCESS_READERS`, and those reading project tables in
  `PROJECT_ACCESS_READERS`, with a reason. Both have a seam test.
- `opportunity-writer-completeness`, `project-writer-completeness` and `organization-writer-completeness` tests list
  every writer; the new Commands go there.
- `audit-state-sentinels.test.ts:317` pins the exact after-state of a single `quote_request.assign`. It must stay green
  unchanged: a single assignment carries no `operationId`.
- The new package is modelled on `PM/staff_announcements/`, the smallest module with a table, an admin layer, `i18n/`
  and `docs/`. The steps are in T100.

## Threat model

For the security review of slices 2a to 8, 11 and 12.

| Threat | Mitigation | Where it can still fail |
| --- | --- | --- |
| **T-1 Escalation through a run.** It works in tenancy mode `system`, so the organisation filter lets everything through | The actor's id is taken from the row, never from the job. `access()` for the actor is asked before every record and requires a full reach | A permission taken away between the question and the commit of one record. Accepted: the same window as any request |
| **T-2 Giving access.** Making B a representative or a member opens records to B | The existing permission of each type is needed as well as the new one. B's rules are asked under the lock | The upgrade note says what the permission amounts to |
| **T-3 Handing over to oneself** | Allowed. It needs a full view of the type, so it opens nothing new, and every record gets an entry | – |
| **T-4 Oracle in a selection** | One code path for hidden, deleted and unknown; no bulk refusal because of one id | Response time per record. The lookup is the same single read |
| **T-5 Oracle in the preview** | Only types the actor sees completely; the statement about access takes no person as input; the companion needs a full view of both types | A participant of another module whose `access` is wrong. Conformance helper |
| **T-6 Oracle in the report** | Computed for the reader; the fixed sentence is always there; no stored totals, no percentage | A type's `failed` or `stopped` state is shown to every reader. It says the module or a person failed, not which record |
| **T-7 Stored results** | Ids and codes only; `restore` is never served, logged or audited | Database access. Same as the audit log |
| **T-8 Report by guessing the id** | `404` unless orderer or permission holder | – |
| **T-9 Bell entries** | B's count is reduced by `visibleTo(B)`; the replaced person gets counts and B's name, no record | – |
| **T-10 Overlay participants** | The registry refuses foreign owner ids and built-in types; output is validated; reasons outside the set become `could_not_change` | An overlay runs in the process with full rights. It is the operator's code |
| **T-11 Return after the orderer lost the permission** (Q-20) | It writes only items of its own parent, only if B still holds them, only back to the recorded holder, and checks A anew. No request field reaches it | Between order and return, A's role may have been narrowed on purpose. A is checked as of the return, so A gets nothing A may not have |
| **T-12 Paired opportunity** | One reason for no permission and for a hidden quote, without number or id | – |

## Findings for the spec

None blocks the first slices. Proposed amendments:

- **F-1** (FR-022, first edge case). The fixed set has no reason for "the actor lost access during the run" or "B is no
  longer eligible". *Plan*: the type shows one of these two reasons once, its remaining records say "could not be
  changed, try again". *Amend FR-022*: allow a reason for a whole type.
- **F-2** (FR-029). A quote's history shows **no** assignment today, and those of organisations and tasks show a
  heading without the people. To show bulk changes, single ones become visible as well, past ones included. *Amend
  FR-029*: say that this is intended.
- **F-3** (FR-014 against FR-015 and SC-002). A quote without an assignee moves because A owns its opportunity. An
  actor who sees all quotes but not all opportunities would learn of that opportunity from the quote. *Plan*: such a
  quote is included only if the actor also sees all opportunities; otherwise it stays, and nothing says so. *Amend
  FR-014* with this condition.
- **F-4** (FR-039). There is no single time zone of the deployment. *Plan*: a setting of the new module,
  default `Europe/Warsaw`. *Amend FR-039*: "in the time zone set for hand-overs".
- **F-5** (FR-021 against SC-002). A progress counter would show how many records are hidden from the reader. *Plan*:
  a state per type, no percentage. *Amend FR-021*: progress is the state per record type.
- **F-6** (FR-045 against SC-003). If a waiting type returns later, a second entry would break "at most one".
  *Plan*: the first entry is replaced. *Amend FR-045*: the entry is
  replaced by one with the new totals.
- **F-7** (FR-045). It covers the module of a type, not the hand-over module itself. *Plan*: while that is off nothing
  returns; what is due returns once it is on. *Amend FR-045*, and the activation dialog says so.
- **F-8** (FR-040, Q-17). No date of assignment is stored, so what reached B anew is found by comparing with what B held
  when the run began, for quotes and opportunities only. *Amend FR-040*: name these two types.
- **F-9** (FR-030, US5 scenario 1). One entry has one link. *Plan*: to B's own list of the type with the most
  records. The organisation list has no filter by representative, so there it is the whole list. Types added by
  modules are one sum in the entry, because a stored bell text cannot carry their translated names. *Amend FR-030*:
  one link, to the type with the most records; added types may be summed.
- **F-10** (FR-040, Q-18). A record that was already closed when it moved (*closed records* ticked) does return; only
  one closed afterwards stays. *Amend FR-040*: "closed since it was moved".
- **F-11** (FR-042, FR-044). Two substitutions can bring the same organisation, project or task to B. *Plan*: B leaves
  only when the last of them ends (R-14). *Amend FR-044* with this sentence.

## Open owner decisions

Q-12 before slices 4b, 6b and 10's project part. Q-17 to Q-20 before slice 11. F-2 is visible to users from slice 2a and
should be known to the owner before it ships. Nothing else needs a decision.

## Complexity Tracking

| Addition | Why it is needed | Simpler alternative rejected because |
| --- | --- | --- |
| New module `record_handovers` | It has its own data, permission, worker and screens, and must be switchable apart from every record type | In a record module, the hand-over of the other four would end with it. In the kernel, it could not be switched off (R-1) |

No new runtime dependency.

## Handoff

1. To the product owner for `speckit.analyze`, with the findings above. Not for implementation yet.
2. Then slices 1, 2a and, after 2a, 2b, 3 and 4a can be built side by side: they own disjoint files except
   `CON/record-handovers.ts`, which 2a creates.
3. Security review reads the threat model with slice 5, and again with slice 11.
