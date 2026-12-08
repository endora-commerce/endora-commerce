/**
 * Where a visitor goes after a step that took them away from the page they asked for — the
 * sign-in's `next` (the password, second-step and forced-setup pages, and the federated sign-in
 * hand-off), the guest complaint entry's `from` (`specs/181-guest-complaints/` design review
 * F-22). One rule, so none of them can disagree on what may leave the shop: a path on this
 * shop's own origin is kept, anything else is the fallback.
 *
 * The rule, in order:
 *
 *  1. it is a root-relative path of a sane length;
 *  2. neither the value nor any percent-decoding of its path holds a backslash, a control
 *     character or whitespace — the characters a browser drops, or reads as `/`, when it parses
 *     a URL, so that `/<TAB>/host` and `/\host` arrive as `//host`. The value reaches this
 *     function already decoded once by the framework; decoding it again catches a value encoded
 *     twice. The query and the fragment are checked only as written, because an encoded space
 *     in a search term (`?q=red%20shoes`) does not change where the path points;
 *  3. resolved against a placeholder origin, it is still on that origin — which refuses
 *     `//host`, `https://host`, `javascript:` and every other scheme.
 *
 * The value is returned as given, not as resolved, so a kept path is the same string the
 * visitor came from.
 */

const MAX_LENGTH = 2048;
/** No real origin: a placeholder the value is resolved against, never navigated to. */
const PLACEHOLDER_ORIGIN = 'https://next-path.invalid';
/** A backslash, an ASCII control character, or any Unicode whitespace. */
const REFUSED_CHARACTER = /[\\\u0000-\u001f\u007f\s]/u;
/** How many further decodings a path may need to settle; a deeper nesting is refused. */
const DECODING_ROUNDS = 3;

export function sanitiseNext(input: string | null | undefined, fallback = '/account'): string {
  if (!input || input.length > MAX_LENGTH || !input.startsWith('/')) return fallback;
  if (REFUSED_CHARACTER.test(input)) return fallback;
  if (!pathStaysOnThisOrigin(input)) return fallback;

  let resolved: URL;
  try {
    resolved = new URL(input, PLACEHOLDER_ORIGIN);
  } catch {
    return fallback;
  }
  if (resolved.origin !== PLACEHOLDER_ORIGIN) return fallback;
  return input;
}

/** The path part — before `?` or `#` — decoded until it stops changing, never reading as `//x`. */
function pathStaysOnThisOrigin(input: string): boolean {
  const end = input.search(/[?#]/);
  let path = end === -1 ? input : input.slice(0, end);
  for (let round = 0; round <= DECODING_ROUNDS; round += 1) {
    if (path.startsWith('//') || REFUSED_CHARACTER.test(path)) return false;
    let decoded: string;
    try {
      decoded = decodeURIComponent(path);
    } catch {
      return false;
    }
    if (decoded === path) return true;
    path = decoded;
  }
  return false;
}
