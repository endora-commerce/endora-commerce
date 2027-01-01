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

/**
 * Issue #3729 — the longest multipart boundary RFC 2046 allows. A browser picks its own and
 * shorter (Chrome's and Safari's are 38 characters), so a body counted with this one is never
 * shorter than the one the browser sends.
 */
export const MULTIPART_BOUNDARY_MAX_LENGTH = 70;

const utf8 = new TextEncoder();

/** Every line break as CRLF, as the multipart encoding writes names and text values. */
function crlf(text: string): string {
  return text.replace(/\r\n|\r|\n/g, '\r\n');
}

/**
 * The bytes Next's client sends for a `<form action>` server action whose form holds these text
 * fields (issue #3729).
 *
 * React calls the action with the form's `FormData`, and Next's client encodes the arguments
 * `[formData]` with `encodeReply`. For a `FormData` argument that is not text: React copies every
 * field into a new `FormData` as `_1_<name>` — the hidden `$ACTION_ID_…` field React's server
 * render adds to the form included — appends the root `0` = `["$K1"]`, and `fetch` sends it as
 * `multipart/form-data`: per field, `--<boundary>`, a `Content-Disposition: form-data;
 * name="<name>"` header and a blank line, each line ended by CRLF, then the value and CRLF; and
 * `--<boundary>--` and CRLF to close. Names escape `"`, CR and LF as `%22`, `%0D`, `%0A`, and a
 * line break in a value is sent as CRLF.
 *
 * Text fields only: a form whose file input has a name would send the file as a part of its own,
 * which this does not count. The quick-order import sends the file's contents in a hidden field.
 */
export function formActionBodyBytes(
  fields: Iterable<readonly [string, string]>,
  boundaryLength: number = MULTIPART_BOUNDARY_MAX_LENGTH,
): number {
  // `--<boundary>\r\n` + `Content-Disposition: form-data; name="` + `"\r\n\r\n` + `\r\n` after the value.
  const partOverhead = boundaryLength + 4 + 38 + 5 + 2;
  let bytes = boundaryLength + 6; // `--<boundary>--\r\n`
  const part = (name: string, value: string): number =>
    partOverhead +
    utf8.encode(crlf(name).replace(/"/g, '%22').replace(/\r/g, '%0D').replace(/\n/g, '%0A')).byteLength +
    utf8.encode(crlf(value)).byteLength;
  for (const [name, value] of fields) bytes += part(`_1_${name}`, value);
  return bytes + part('0', '["$K1"]');
}

/**
 * How many bytes `field`'s value may take before the form's body is past
 * {@link SERVER_ACTION_BODY_BUDGET_BYTES}, the other fields as they are (issue #3729). Counted in
 * the bytes the value is sent as: UTF-8, every line break as two.
 */
export function formActionFieldRoom(fields: Iterable<readonly [string, string]>, field: string): number {
  const others = [...fields].map(([name, value]): [string, string] => [name, name === field ? '' : value]);
  return SERVER_ACTION_BODY_BUDGET_BYTES - formActionBodyBytes(others);
}
