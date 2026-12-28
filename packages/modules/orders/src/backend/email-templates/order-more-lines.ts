import { pluralCategoryOf, type TranslationLanguage } from '@endora-commerce/contracts';
import {
  fillPlaceholders,
  ORDERS_PROSE_EN,
  ordersProseTable,
  type OrdersTranslate,
  type OrdersTranslatePlural,
} from '../orders-prose.js';

/**
 * A long order in the confirmation e-mail (issue #3670). Some mail programs stop showing a message
 * at about 102 KB, inside the table of lines, and the totals and addresses after it are lost. So an
 * order placed on a company account shows its first {@link ORDER_EMAIL_LINES_SHOWN} lines, how many
 * more there are, and a link to the whole order. An order placed on a personal account always
 * shows every line.
 *
 * `order-more-lines.test.ts` holds the rendered size.
 */
export const ORDER_EMAIL_LINES_SHOWN = 100;

/** What stands under the first lines, in the e-mail's language. */
export interface OrderMoreLines {
  readonly text: string;
  readonly linkText: string;
  /** The order's page in the shop; `null` when its address is not known. */
  readonly url: string | null;
}

/** How many lines the e-mail leaves to the order's page; `0` when it shows them all. */
export function orderLinesLeftOut(lineCount: number, placedByPersonalAccount: boolean | null | undefined): number {
  // `null` — an order placed before this was recorded: not known to be a company's, so in full.
  if (placedByPersonalAccount !== false) return 0;
  return Math.max(0, lineCount - ORDER_EMAIL_LINES_SHOWN);
}

/** The two lookups of this module's bundle; absent, English. */
export interface MoreLinesTranslate {
  readonly translate?: OrdersTranslate | undefined;
  readonly translatePlural?: OrdersTranslatePlural | undefined;
}

const COUNT_KEY = 'email.moreLines.count';
const LINK_KEY = 'email.moreLines.link';

/** The sentence and the link, worded on the order's channel; in English where the bundle cannot answer. */
export async function resolveOrderMoreLines(
  leftOut: number,
  language: TranslationLanguage,
  { translate, translatePlural }: MoreLinesTranslate,
  channel: string | null,
  url: string | null,
): Promise<OrderMoreLines> {
  const params = { count: leftOut };
  let text = fillPlaceholders(
    ORDERS_PROSE_EN[pluralCategoryOf(leftOut, 'en') === 'one' ? `${COUNT_KEY}.one` : `${COUNT_KEY}.other`],
    params,
  );
  try {
    const answer = await translatePlural?.(COUNT_KEY, leftOut, language, params, { channel });
    if (answer && answer !== `orders.${COUNT_KEY}`) text = answer;
  } catch {
    // The English tier is the answer to an unreachable bundle.
  }
  const link = await ordersProseTable(translate, [LINK_KEY], language, { channel });
  return { text, linkText: link[LINK_KEY], url };
}
