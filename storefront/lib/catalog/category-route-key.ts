/**
 * The category key a `/c/<segment>` route was opened by. The App Router hands a page its dynamic
 * segment percent-encoded (`%C5%9Aruby_M8`), while the readers of `lib/api` take the key itself and
 * encode it for their own address: passed on as received, a key outside ASCII is encoded twice and
 * names no category. Only the encoding is undone; the spelling, its case included, stays the visitor's.
 */
export function categoryRouteKey(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}
