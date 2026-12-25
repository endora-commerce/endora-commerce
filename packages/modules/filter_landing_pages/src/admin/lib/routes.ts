/**
 * Where the landing page screens lead each other: the list keeps its filters and search in its
 * address and hands it to each page it opens as `?returnTo=`; the editor goes back there with what
 * it saved or deleted in the navigation state, which the list says in its inline status.
 */

export const LIST_PATH = '/filter-landing-pages';
export const NEW_PATH = '/filter-landing-pages/new';

export function pagePath(id: string): string {
  return `${LIST_PATH}/${encodeURIComponent(id)}`;
}

/** What the editor tells the list it just did, by the page's code. */
export interface LandingNotice {
  readonly kind: 'saved' | 'deleted';
  readonly code: string;
}

export interface LandingNoticeState {
  readonly filterLandingPageNotice: LandingNotice;
}

/** The notice a navigation carried, or `null` when it carried none of this shape. */
export function landingNoticeFrom(state: unknown): LandingNotice | null {
  if (typeof state !== 'object' || state === null) return null;
  const notice = (state as Partial<LandingNoticeState>).filterLandingPageNotice;
  if (typeof notice !== 'object' || notice === null) return null;
  if ((notice.kind !== 'saved' && notice.kind !== 'deleted') || typeof notice.code !== 'string') return null;
  return { kind: notice.kind, code: notice.code };
}
