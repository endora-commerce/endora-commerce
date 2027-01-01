/**
 * The part of a page a visitor was sent to. A plain link names it in the fragment. A return from
 * sign-in names it in `?at=`: the redirect of a server action loses the fragment in the browser.
 */
export function pathAt(path: string, id: string): string {
  return `${path}?at=${encodeURIComponent(id)}`;
}

/** Whether the address in the browser names `id`, either way. */
export function arrivedAt(id: string): boolean {
  return window.location.hash === `#${id}` || new URLSearchParams(window.location.search).get('at') === id;
}
