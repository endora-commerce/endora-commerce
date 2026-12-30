# Ports, events and jobs: 223

## 1. Consumed

| From | What | When its owner is off |
| --- | --- | --- |
| `orders` | `orderReadPort.findByIds`, `findById`; `order.created.v1`, `order.status_changed.v1` | cannot be off |
| `quote_requests` | `quoteRequestReadPort.findByIds`, `amountsOf`; `rfq.modified.v1`, `rfq.approved.v1`, `rfq.canceled.v1`, `rfq.expired.v1`, `rfq.parties_changed.v1` | presence is asked first; computed values from quotes are unavailable |
| `settings` | the setting | cannot be off |
| `organizations` | `organization.merged.v1` | cannot be off |

The existing `degrades-without` entry for `quoteRequestReadPort` in the projects manifest gains one
sentence on computed values in `whenAbsent` and `reason`. No new edge. The quote event names are string
constants of the projects module, since contracts publish none for three of them (research R-2).

**An event payload is a hint, never data**: a subscriber takes the record's id from it and reads
everything else through a port.

## 2. Published, additive

| Contract | Change |
| --- | --- |
| `ProjectRecord.valueAmount`, `valueCurrency` | become the value in effect **for the caller**; unchanged while the setting is off. **A caller in the system scope gets computed amounts** and must not hand them to a person without asking what that person may read; this is said in the port's documentation |
| `ProjectRecord.valueBasis?` | as in admin-api.md §3, while the setting is on |
| `ProjectClosedEvent`, `ProjectCloseHookData` | `lossReasonCodes?`, `winReasonCodes?`; `lossReasonCode` stays the first |
| `ProjectCloseInput` | written by hand (`CT/projects.ts:1388`): `lossReasonId` becomes optional, `lossReasonIds?` and `winReasonIds?` are added. The port keeps `422` for a lost close without a reason |
| `ProjectCommandPort.create` | its schema is the admin body without `extensions` (`PORT_CREATE_SCHEMA`), so it **accepts `roles` and `valueOverride`** with the route's rules and refusals |
| `ProjectCommandPort.setOrganizations` | unchanged; keeps the roles of Organizations that stay |
| `ProjectCommandPort.update` | unchanged; `value` alone never overrides |

`changedFields` in hook data may name `valueOverride`. No event announces a new computed value: nobody
asked for one, and it would carry an amount the receiver may not be allowed to read.

## 3. Commands added

| Action | Audited | Note |
| --- | --- | --- |
| `projects.organization_role.*`, `projects.win_reason.*` | yes | the dictionary's five writes |
| `projects.project.organization_role_set` | yes | one per changed Organization, child of `organizations_set` |
| `projects.project.value_computed` | no (`skipAudit`) | stores a batch of figures |

## 4. Jobs

| Queue | Job | Rules |
| --- | --- | --- |
| `projects-order-join` | scheduler, every 20 s, no data | takes unsettled rows of `project_order_joins` that are due |
| `projects-value-sweep` | scheduler, every 20 s, no data | one pass at a time per process; safe if two processes overlap |

Both consumers are attached with `ctx.worker`, built only where `processRunsWorkers` is true, and closed in
`onClose`. Presence is asked before any read and before any scope, then one `exists` probe. A failure is logged with
the full error, the project or order id and the attempt.

### Outcomes of the order join

| Outcome | Then |
| --- | --- |
| `linked` | settled in the link's own transaction; audited as `link_add` by the system, `joinedFrom: 'quote_request'` |
| `no_source`, `no_project` | settled |
| `already_linked`, `organization_mismatch` | settled, one `info` line |
| `by_hand` | settled by `link_add` or `link_remove` of that order by any other caller; the worker leaves it |
| order not readable yet, project frozen by a merge, any error | tried again after 1, 5, 15 minutes, then hourly |
| still failing after 7 days | settled as `given_up`, one `error` line; linked by hand |

The subscriber's insert, like the raises of `value_revision` by subscribers, is bookkeeping outside the Command Bus, marked `command-coverage-ignore` with that reason.
