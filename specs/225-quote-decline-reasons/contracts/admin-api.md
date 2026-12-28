# Admin API

Zod first, in `packages/contracts/src/quote-requests.ts`. Every route is absent while `quote_requests` is off.
*Read* = `rfqs:read` or `rfqs:handle`. *Manage* = `rfqs:manage_decline_reasons` (new).

## 1. Decline reasons

Base `/api/v1/admin/quote-requests/decline-reasons`, declared before `/:id`.

| Route | Guard | PR | Answers |
| --- | --- | --- | --- |
| `GET ?active=true` | Read or Manage | 1 | 200, in `position` order; all rows without `active` |
| `POST` | Manage | 5 | 201 |
| `PATCH /:id` | Manage | 5 | 200; the code never changes |
| `POST /:id/archive`, `/:id/restore` | Manage | 5 | 200; repeating writes nothing |
| `DELETE /:id` | Manage | 5 | 204 |

```ts
QuoteDeclineReason = {
  id, code, defaultName, name: Record<string, string>,
  label: string,             // name in the response language, else defaultName
  archivedAt: string | null, position: number,
}
body = { defaultName: string /* 1..120 */, name?: Record<language, string /* 1..120 */> }  // strict; PATCH: at least one
```

Refusals: `404 RFQ_DECLINE_REASON_NOT_FOUND`, `409 RFQ_DECLINE_REASON_NAME_TAKEN`, `409 RFQ_DECLINE_REASON_IN_USE`.

## 2. Cancel — extended

`POST /api/v1/admin/quote-requests/:id/cancel`, body `{ reason?: string, reasonCode?: string }`, strict.
`reason` is the comment. `If-Match` as today.

| Case | Answer |
| --- | --- |
| `reasonCode` unknown or archived | `422 RFQ_DECLINE_REASON_UNAVAILABLE` |
| none, an active reason exists, the quote is shared | `422 RFQ_DECLINE_REASON_REQUIRED` (**from PR 8**) |
| none, unshared draft | cancelled |

## 3. Quote replies — added fields

| Field | Where | Value |
| --- | --- | --- |
| `declineReason` | list, detail | `{ code, name } \| null`, only while *Canceled* |
| `canceledBy` | list, detail | `'customer' \| 'admin' \| null`, only while *Canceled* |
| `beingChanged` | list, detail | boolean |
| `changeRequest` | detail | `{ comment, requestedAt, requestedBy: { displayName: string \| null } } \| null`, only while being changed |

`cancellationReason` is unchanged. All are optional in the schema, so older recorded replies still parse.

History (`GET /:id/history`): kind `change_requested` with the comment in `note`. Entries of a decline or cancel
gain `declineReason: { code, name } | null`; `reason` stays the comment.

## 4. List filters — `GET /api/v1/admin/quote-requests` (PR 6)

| Parameter | Value |
| --- | --- |
| `beingChanged` | `true` |
| `closedBy` | `customer` \| `admin` (unshared drafts never match) |
| `declineReason` | a reason's code, archived included; an unknown code matches nothing |
| `withoutDeclineReason` | `true`; with `declineReason`: `400 VALIDATION_FAILED` |
| `closedFrom`, `closedTo` | `YYYY-MM-DD`, both included, in the reporting time zone; reversed: `400` |

They combine with every existing filter by *and*. Saved views store them under the same names; the server keeps view filters as opaque data (`saved-list-views.ts` 54), so only the screen changes. A saved view with an
unknown value ignores it, as today.

## 5. Report — `GET /api/v1/admin/quote-requests/decline-report?from&to` (PR 6)

Guard: Read. Both days are required; a reversed range is `400`.

```ts
{ data: {
    range: { from, to, timeZone },
    rows: Array<{
      reason: { code, name, archived } | null,          // null = no reason given
      customer: { count, share }, admin: { count, share }, total: { count, share },
    }>,                                                 // by total, then list order; the null row last
    totals: { customer: number, admin: number, closerNotRecorded: number, total: number },
} }
```

`share` is a fraction of its column's sum, 0 when the sum is 0. Only reasons with a quote in the period have a row.
`closerNotRecorded` counts quotes closed before the platform recorded who did it; they are in `total` only.

**Links.** Every count opens the list with `scope=all`, `status=Canceled`, `sharing=shared`, `closedFrom`, `closedTo`,
the row's `declineReason` or `withoutDeclineReason=true`, and the column's `closedBy`.
