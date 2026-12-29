# Events and ports

## 1. In-process events

| Event | Emitted by | Payload (with `eventId`, `occurredAt`, `organizationId`) |
| --- | --- | --- |
| `rfq.canceled.v1` | as today | gains `reasonCode: string \| null`; `reason` stays the comment |
| `rfq.change_requested.v1` (new, PR 2) | `quote_request.request_change` | `rfqId`, `customerAccountId`, `revisionNumber`, `changeRequestNumber` |
| `rfq.change_answered.v1` (new, PR 2) | `quote_request.end_change_request`, only for a keep-open share | `rfqId`, `changeRequestNumber`, `answeredByQuoteRequestId` |

No payload holds the change comment. None of the three is offered to outbound webhooks. A revision that answers is
announced by `rfq.modified.v1`, as every revision.

## 2. `quoteRequestReadPort` — `QuoteRequestRecord`

Optional on the type, always filled by the module:

| Field | Value |
| --- | --- |
| `declineReason?` | `{ code, defaultName, name } \| null`, while *Canceled* |
| `canceledBy?` | exists; now from the column, for a null from the event by the rule of data-model §5. **Null also for a *Canceled* quote whose closer is not recorded**, where it answered `admin` for an event that names nobody. The type already allows it; its comment is corrected (R-06) |
| `beingChanged?` | boolean |
| `changeRequestNumber?` | number, 0 = never |

The comment of a change request is not on the record.

## 3. `quoteRequestCommandPort.cancel`

Input gains `reasonCode?: string | null`, same pattern. Never refused for lacking one. A named one that is unknown or archived is refused
`422 RFQ_DECLINE_REASON_UNAVAILABLE`.

## 4. Commands

| Action | Object | Audit state |
| --- | --- | --- |
| `quote_request.decline_reason.{create,update,archive,restore,delete}` | `quote_decline_reason` | code, names, archived, position |
| `quote_request.request_change` | `quote_request` | `changeRequestNumber`, `revisionNumber`, `version` |
| `quote_request.end_change_request` (child of the share, run only when the older quote is being changed and the sharer may see it) | `quote_request` | `changeRequestNumber`, `version` |
| `quote_request.cancel`, `quote_request.respond_to_revision` | as today | gain `declineReasonCode`; the second also `hasReason` |

## 5. Notifications

`change_requested`: source `change-requested`; customer e-mail to all, centre and push to all but the actor, admin bell to operators.
E-mail code `quote_request_customer_change_requested`; variables: the shared ones, `actor.name`, `comment`. In
`offer_rejected` and `canceled`, the variable `reason` is the reason's name and the comment.

## 6. CRM (PR 7)

`BUILT_IN_QUOTE_TRIGGERS` gains `change_requested` and `change_answered`. When they are owed: research R-13. Default stage
`being_changed`, open, EN *Being changed*, PL *W trakcie zmian*. Mappings: `change_requested` → `being_changed`,
`change_answered` → `shared`. An installation that was already switched on gets neither. Their outcomes are kept in the new table
`crm_quote_change_outcomes`; `crm_quote_trigger_outcomes` is unchanged.

## 7. Error codes

New, owned by `quote_requests`, with EN and PL sentences:

| Code | Status |
| --- | --- |
| `RFQ_DECLINE_REASON_REQUIRED`, `RFQ_DECLINE_REASON_UNAVAILABLE` | 422 |
| `RFQ_DECLINE_REASON_NOT_FOUND` | 404 |
| `RFQ_DECLINE_REASON_NAME_TAKEN`, `RFQ_DECLINE_REASON_IN_USE` | 409 |
| `RFQ_NO_OFFER_TO_CHANGE`, `RFQ_CHANGE_ALREADY_REQUESTED`, `RFQ_BEING_CHANGED` | 409 |

## 8. Dependency edge (PR 6)

`quote_requests` → `analytics`, `nonBindingDependencies`, `degrades-without`: days are counted in `UTC` while `analytics` is off.
