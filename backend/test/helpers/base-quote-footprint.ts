import { expect } from 'vitest';
import type { BackendServerHandle } from './test-server.js';

/**
 * `specs/219-quote-base-document/` — what a quote shows of itself, so a test can prove that a write on
 * another quote left it untouched (T017, reused by T032; contracts/customer-api.md §5).
 *
 * {@link customerReplies} is every reply its customer reads about it: the list, the detail, the
 * notification feed and count, and the bodies of every action refused on it (accept, reject, draft
 * edit, convert to basket). Each refused action must answer an error, so none can write; the values
 * that differ per request (`requestId`, `traceId`) are removed. The detail records the current
 * revision as seen on its first read, so read the replies once before the first comparison.
 *
 * {@link quoteFootprint} adds the rows: the quote's own row with `version` and `updated_at`, its lines,
 * groups, separators, revisions and history events, its notification and delivery records, and every
 * command outbox row naming it. A notification record is compared by id: the delivery worker may
 * close it at any moment, which is not a change of the quote.
 */
export async function customerReplies(
  h: BackendServerHandle,
  quoteId: string,
  customer: Record<string, string>,
): Promise<Record<string, string>> {
  const get = async (url: string) => (await h.app.inject({ method: 'GET', url, cookies: customer })).body;
  const refused = async (reply: Promise<{ statusCode: number; body: string }>) => {
    const res = await reply;
    expect(res.statusCode, res.body).toBeGreaterThanOrEqual(400);
    return res.body;
  };
  const post = (url: string, payload: Record<string, unknown>) => refused(h.app.inject({ method: 'POST', url, cookies: customer, payload }));
  const bodies: Record<string, string> = {
    list: await get('/api/v1/quote-requests'),
    detail: await get(`/api/v1/quote-requests/${quoteId}`),
    notifications: await get('/api/v1/storefront/notifications'),
    unreadCount: await get('/api/v1/storefront/notifications/unread-count'),
    // No revision 99 awaits the customer, so both answers are refused.
    accept: await post(`/api/v1/quote-requests/${quoteId}/accept-revision`, { expectedRevisionNumber: 99 }),
    reject: await post(`/api/v1/quote-requests/${quoteId}/reject-revision`, { expectedRevisionNumber: 99 }),
    // An operator's quote is not the customer's draft, and the version is stale besides.
    edit: await refused(
      h.app.inject({
        method: 'PATCH',
        url: `/api/v1/quote-requests/${quoteId}`,
        cookies: customer,
        headers: { 'if-match': '"999"' },
        payload: { headerNote: 'never stored' },
      }),
    ),
    // Only an approved quote converts; callers keep the quote short of that.
    convert: await post(`/api/v1/quote-requests/${quoteId}/convert-to-order`, {}),
  };
  return Object.fromEntries(
    Object.entries(bodies).map(([key, body]) => [key, body.replace(/"(requestId|traceId)":"[^"]*"/g, '"$1":"-"')]),
  );
}

export async function quoteFootprint(
  h: BackendServerHandle,
  quoteId: string,
  customer: Record<string, string>,
): Promise<Record<string, unknown>> {
  const sql = (statement: string, params: unknown[]) => h.em().fork().getConnection().execute(statement, params);
  return {
    row: await sql(`select * from "quote_requests" where "id" = ?`, [quoteId]),
    lines: await sql(`select * from "quote_request_items" where "quote_request_id" = ? order by "id"`, [quoteId]),
    groups: await sql(`select * from "quote_request_item_groups" where "quote_request_id" = ? order by "id"`, [quoteId]),
    separators: await sql(`select * from "quote_request_separators" where "quote_request_id" = ? order by "id"`, [quoteId]),
    revisions: await sql(`select * from "quote_request_revisions" where "quote_request_id" = ? order by "id"`, [quoteId]),
    events: await sql(`select * from "quote_request_events" where "quote_request_id" = ? order by "id"`, [quoteId]),
    notifications: await sql(`select "id" from "quote_request_notifications" where "quote_request_id" = ? order by "id"`, [quoteId]),
    outbox: await sql(`select "id" from "command_outbox" where "object_id" = ? or "data"::text like ? order by "id"`, [quoteId, `%${quoteId}%`]),
    replies: await customerReplies(h, quoteId, customer),
  };
}
