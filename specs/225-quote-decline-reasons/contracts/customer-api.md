# Customer API

Signed-in customers only. The rules of who sees a quote do not change; a quote out of reach is `404`.

## 1. `GET /api/v1/quote-requests/decline-reasons` — new (PR 1)

`{ data: Array<{ code, name }> }`: active reasons, in list order, names in the response language, else the
default name. Empty = no reason is asked. Without a session: `401`. Nothing about archived rows is said.

## 2. `POST /api/v1/quote-requests/:id/reject-revision` — extended

Body `{ expectedRevisionNumber, reason?, reasonCode? }`. `reason` is the comment, up to 2000.

- `422 RFQ_DECLINE_REASON_REQUIRED`: none named while an active one exists (**from PR 4**).
- `422 RFQ_DECLINE_REASON_UNAVAILABLE`: named, but unknown or archived.

When and by whom it may be sent does not change: also unanswered requests, lapsed offers and quotes being changed.

## 3. `POST /api/v1/quote-requests/:id/request-change` — new (PR 2)

Body `{ expectedRevisionNumber: number, comment: string }`, strict; the comment is trimmed, 1–2000. Answers `200` with the quote.

| Refusal | When |
| --- | --- |
| `400 VALIDATION_FAILED` | empty or too long comment |
| `404` | not visible to the caller |
| `409 RFQ_SUPERSEDED` | as for the other answers |
| `409 RFQ_NO_OFFER_TO_CHANGE` | closed, accepted, or not answered by the seller yet |
| `409 RFQ_CHANGE_ALREADY_REQUESTED` | a change is already requested |
| `409 VERSION_CONFLICT` | the offer was revised since the customer read it |

A lapsed validity date does not refuse it.

## 4. `POST /api/v1/quote-requests/:id/accept-revision` — new refusal (PR 2)

`409 RFQ_BEING_CHANGED`, checked before the other rules of acceptance, for quotes of either origin.

## 5. Quote replies — added fields

List and detail: `beingChanged`; `declineReason: { code, name } | null` and `canceledBy`, only while *Canceled*. Detail:
`changeRequest: { comment, requestedAt } | null`. Events: type `change-requested` with `payload.note`; `canceled` and
`customer-rejected-revision` with `payload.declineReason: { code, name }`. An operator's reason is shown (OQ-2).

## 6. `GET /api/v1/quote-requests` — optional sections (PR 3)

| Request | Answer |
| --- | --- |
| no `section` | exactly today's |
| `?section=current\|closed&page=1&pageSize=25` (at most 100) | that page in today's order; `pagination: { page, pageSize, total }`; `counts: { current, closed }` |

`page` or `pageSize` without `section`: ignored, as today. Unknown section: `400 VALIDATION_FAILED`. Counts and rows use one
visibility condition.
