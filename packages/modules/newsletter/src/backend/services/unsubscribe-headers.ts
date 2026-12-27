/**
 * The headers a mail program reads its own unsubscribe button from (issue #3175).
 * `List-Unsubscribe-Post` says that a POST to the address ends the subscription
 * at once (RFC 8058); the RFC allows that for an `https` address only.
 */
export function unsubscribeHeaders(url: string): Record<string, string> {
  return {
    'List-Unsubscribe': `<${url}>`,
    ...(/^https:/i.test(url) ? { 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } : {}),
  };
}
