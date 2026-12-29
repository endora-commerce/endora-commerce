import { cache } from 'react';
import { getShopInfo } from '../api/shop';
import { format } from '../i18n/format';
import { tForLocale, type MessageKey } from '../i18n/messages';
import { getServerContext } from '../server-context';
import { REFERENCE_BRAND_NAME } from '../theme/reference-brand';

/**
 * The browser title of the pages the storefront words itself (issue #3797): the page's own name, then
 * the shop's, `Cart · Acme Tools`, as the not-found page has always written it.
 *
 * A product, a category, a filter landing page, a CMS page and a blog post are titled by the operator,
 * and that title is also a search result's, so nothing is added to it here.
 */
const SEPARATOR = ' · ';

/**
 * The shop's name for a title: `shop.name`, once per render. Without one:
 *
 * - on a store closed to anonymous visitors, the sales channel's name: such a store refuses its
 *   contact details to a visitor, and its sign-in page needs a name too;
 * - else what the operator wrote for `chrome.layout.title`, the text that named the shop here before
 *   this setting was read;
 * - else the reference brand, as the header shows.
 *
 * It never throws: a title must not cost the page.
 */
export const shopTitleName = cache(async (): Promise<string> => {
  let context: Awaited<ReturnType<typeof getServerContext>>;
  try {
    context = await getServerContext();
  } catch {
    return REFERENCE_BRAND_NAME;
  }
  const { ctx, locale, anonymousAccess, salesChannelName } = context;
  const configured = await getShopInfo(ctx).then((shop) => shop.name?.trim() ?? '', () => '');
  if (configured !== '') return configured;
  const channel = anonymousAccess === false ? (salesChannelName?.trim() ?? '') : '';
  return format(tForLocale(locale)('chrome.layout.title'), { shop: channel !== '' ? channel : REFERENCE_BRAND_NAME });
});

/**
 * The root layout's title, which the home page shows, and a page that has none: the shop's name, or
 * what the operator wrote for it in *Translations*.
 */
export async function layoutTitle(): Promise<string> {
  const shop = await shopTitleName();
  return format(tForLocale((await getServerContext()).locale)('chrome.layout.title'), { shop });
}

/** `name · shop`, for a page whose name is not one message. */
export async function titledWithShop(name: string): Promise<string> {
  return `${name}${SEPARATOR}${await shopTitleName()}`;
}

/**
 * The title of a page named by one message, in the page's language. `values` fill its placeholders: a
 * document's number, never a person's name, an address or an e-mail, which would stay in the browser's
 * history on a shared computer.
 */
export async function pageTitle(key: MessageKey, values: Readonly<Record<string, string>> = {}): Promise<string> {
  const { locale } = await getServerContext();
  return titledWithShop(format(tForLocale(locale)(key), values));
}

/**
 * The title of a record's page: the one `read` finds, with the record's number, else the general one.
 * `read` asks what the page itself asks, with the same arguments, so Next answers both with one
 * request. A record that is missing, refused or cannot be read is the page's to explain, not the title's.
 */
export async function recordTitle(
  read: () => Promise<readonly [MessageKey, Readonly<Record<string, string>>] | null>,
  otherwise: MessageKey,
): Promise<string> {
  const found = await read().catch(() => null);
  return found === null ? pageTitle(otherwise) : pageTitle(found[0], found[1]);
}
