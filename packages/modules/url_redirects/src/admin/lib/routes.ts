/**
 * Where the redirect screens lead each other (`specs/213-url-redirects/` T067, designer review
 * S4): the list keeps its filters, search and sort in its address, hands that address to each
 * rule it opens as `?returnTo=`, and the form goes back there with what it saved or deleted in the
 * navigation state, which the list says in its inline status.
 */

export const LIST_PATH = '/url-redirects';

/** What the form tells the list it just did, by the rule's old address. */
export interface RuleNotice {
  readonly kind: 'saved' | 'deleted';
  readonly source: string;
}

export interface RuleNoticeState {
  readonly urlRedirectNotice: RuleNotice;
}

/** The notice a navigation carried, or `null` when it carried none of this shape. */
export function ruleNoticeFrom(state: unknown): RuleNotice | null {
  if (typeof state !== 'object' || state === null) return null;
  const notice = (state as Partial<RuleNoticeState>).urlRedirectNotice;
  if (typeof notice !== 'object' || notice === null) return null;
  if ((notice.kind !== 'saved' && notice.kind !== 'deleted') || typeof notice.source !== 'string') return null;
  return { kind: notice.kind, source: notice.source };
}

/** The list's own query parameters, in the order they are written. */
export const LIST_PARAMS = ['q', 'channelId', 'origin', 'matchType', 'statusCode', 'enabled', 'health', 'languageCode', 'sort'] as const;
