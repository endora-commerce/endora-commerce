import { LIST_UNSUBSCRIBE_ONE_CLICK_BODY, type EmailListUnsubscribe } from '@endora-commerce/contracts';

/**
 * The headers a mail program reads its own unsubscribe button from (issue #3029). `List-Unsubscribe-Post`
 * says that a POST to the address ends the subscription at once (RFC 8058), which the RFC allows for an
 * `https` address only. The address is written as the URL parser serialises it, so nothing in it can end
 * the header; one that is not an absolute `http(s)` address gives no header at all.
 */
export function listUnsubscribeHeaders(listUnsubscribe: EmailListUnsubscribe | undefined): Record<string, string> {
  if (listUnsubscribe === undefined || !URL.canParse(listUnsubscribe.url)) return {};
  const url = new URL(listUnsubscribe.url);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return {};
  return {
    'List-Unsubscribe': `<${url.href}>`,
    ...(url.protocol === 'https:' ? { 'List-Unsubscribe-Post': LIST_UNSUBSCRIBE_ONE_CLICK_BODY } : {}),
  };
}
