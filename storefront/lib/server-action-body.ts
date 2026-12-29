/**
 * PR #3716 review (issue #943) — how large a body a storefront form may send through one server
 * action.
 *
 * Next refuses a server action whose request body is past `serverActions.bodySizeLimit` before the
 * action runs (`next/dist/server/app-render/action-handler.js`): the browser gets a 500 whose
 * message, in a production build, is Next's placeholder, and the backend is never called.
 * `next.config.js` sets no limit, so Next's default applies — 1 MB, which Next counts as
 * 1,048,576 bytes of the raw request body as it arrives. The limit is deliberately not raised: it
 * is one setting for every action, the public ones included.
 *
 * So a form that may grow past it (the quote-request draft, with up to 1,000 lines and a note the
 * buyer may paste anything into) measures what it is about to send and stops short of it.
 */

/** Next's default server-action body limit, in bytes: `1 MB` as Next parses it. */
export const NEXT_SERVER_ACTION_BODY_LIMIT_BYTES = 1024 * 1024;

/**
 * What one server action call may send: 900 KiB (921,600 bytes), 124 KiB under Next's limit.
 *
 * {@link serverActionBodyBytes} is exact for the plain objects a form sends today. The reserve is
 * for what it does not see: a future Next or React that wraps the arguments differently (a
 * multipart body adds boundaries and part headers), or a field added to the payload without
 * revisiting this number. An ordinary 1,000-line draft with a full 2,000-character note is about
 * 93 KB, so the reserve costs a buyer nothing.
 */
export const SERVER_ACTION_BODY_BUDGET_BYTES = 900 * 1024;

/**
 * The bytes Next's client sends for these server action arguments.
 *
 * Next encodes the argument list with React's `encodeReply`, which for plain JSON values is the
 * JSON of the list, sent as a UTF-8 text body. The one difference from `JSON.stringify` is that a
 * string beginning with `$` is escaped with a second `$` (React's reference marker), so each such
 * string costs one byte more.
 */
export function serverActionBodyBytes(args: readonly unknown[]): number {
  let escapes = 0;
  const json = JSON.stringify(args, (_key, value: unknown) => {
    if (typeof value === 'string' && value.startsWith('$')) escapes += 1;
    return value;
  });
  return new TextEncoder().encode(json).byteLength + escapes;
}

/** Whether these server action arguments fit {@link SERVER_ACTION_BODY_BUDGET_BYTES}. */
export function fitsServerActionBody(args: readonly unknown[]): boolean {
  return serverActionBodyBytes(args) <= SERVER_ACTION_BODY_BUDGET_BYTES;
}
