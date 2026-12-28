# Customer API

Signed-in customers only. The rules of who sees a quote do not change; a quote out of reach is `404`.

## 1. `GET /api/v1/quote-requests/decline-reasons` — new (PR 1)

`{ data: Array<{ code, name }> }`: active reasons, in list order, names in the response language, else the
default name. Empty = no reason is asked. Without a session: `401`. Nothing about archived rows is said.

## 2. `POST /api/v1/quote-requests/:id/reject-revision` — extended

Body `{ expectedRevisionNumber, reason?, reasonCode? }`. `reason` is the comment, up to 2000; `reasonCode` matches `^[a-z0-9_]{1,64}$`, else `400`.

`404` comes before both refusals below, and so do the quote's own refusals (superseded, status, revision). It has one body for an id that is unknown,
malformed, unshared or of another Organization (FR-065).

- `422 RFQ_DECLINE_REASON_REQUIRED`: none named while an active one exists (**from PR 4**).
- `422 RFQ_DECLINE_REASON_UNAVAILABLE`: named, but unknown or archived.

When and by whom it may be sent does not change: also unanswered requests, lapsed offers and quotes being changed.

## 3. `POST /api/v1/quote-requests/:id/request-change` — new (PR 2)

Body `{ expectedRevisionNumber: number, comment: string }`, strict; the comment is trimmed, 1–2000. Answers `200` with the quote.
Limited to 30 a minute per caller and quote, else `429 RATE_LIMITED`. The table is in order.

| Refusal | When |
| --- | --- |
| `400 VALIDATION_FAILED` | empty or too long comment |
| `404` | not visible to the caller, with the body of an unknown id |
| `409 RFQ_SUPERSEDED` | as for the other answers |
| `409 RFQ_CHANGE_ALREADY_REQUESTED` | a change is already requested and the quote is open |
| `409 RFQ_NO_OFFER_TO_CHANGE` | closed, accepted, or not answered by the seller yet |
| `409 VERSION_CONFLICT` | the offer was revised since the customer read it |

A lapsed validity date does not refuse it.

## 4. `POST /api/v1/quote-requests/:id/accept-revision` — new refusal (PR 2)

`409 RFQ_BEING_CHANGED`, after `404` and `RFQ_SUPERSEDED` and before the other rules of acceptance, for quotes of either origin.

## 5. Quote replies — added fields

List and detail: `beingChanged`; `declineReason: { code, name } | null` and `canceledBy`, only while *Canceled* (`canceledBy: null` then = not recorded). Detail:
`changeRequest: { comment, requestedAt } | null`. Events: type `change-requested` with `payload.note`; `canceled` and
`customer-rejected-revision` with `payload.declineReason: { code, name }`. An operator's reason is shown (OQ-2).

## 6. `GET /api/v1/quote-requests` — optional sections (PR 3)

| Request | Answer |
| --- | --- |
| no `section` | exactly today's |
| `?section=current\|closed` | the quotes of that section, in today's shape and order, plus `counts: { current, closed }` |

No paging, as today. Unknown section: `400 VALIDATION_FAILED`. Counts and rows use one
visibility condition.
