import { pluralCategoryOf, type TranslationLanguage } from '@endora-commerce/contracts';
import { fillPlaceholders, ORDERS_PROSE_EN, type ProseParams } from '../orders-prose.js';

/**
 * A long order in the confirmation e-mail (issue #3670). Some mail programs stop showing a message
 * at about 102 KB, inside the table of lines, and the totals and addresses after it are lost. So an
 * order placed on a company account shows its first {@link ORDER_EMAIL_LINES_SHOWN} lines, how many
 * more there are, and a link to the whole order. An order placed on a personal account always
 * shows every line.
 *
 * `order-confirmation-size.test.ts` holds the rendered size.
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

/** The two lookups of `_i18n`, bound to this module's bundle and the order's channel. */
export interface MoreLinesTranslate {
  readonly text: (key: string, language: TranslationLanguage) => Promise<string>;
  readonly plural: (
    key: string,
    count: number,
    language: TranslationLanguage,
    params: ProseParams,
  ) => Promise<string>;
}

/** As the composition answers it for one order: worded on the order's channel, linked to its shop. */
export type OrderMoreLinesReader = (
  order: { readonly id: string; readonly salesChannelId?: string | null },
  leftOut: number,
  language: string,
) => Promise<OrderMoreLines>;

const COUNT_KEY = 'email.moreLines.count';
const LINK_KEY = 'email.moreLines.link';

/** The sentence and the link, in English where the bundle cannot answer. */
export async function resolveOrderMoreLines(
  leftOut: number,
  language: TranslationLanguage,
  translate: MoreLinesTranslate | undefined,
  url: string | null,
): Promise<OrderMoreLines> {
  const english = fillPlaceholders(
    ORDERS_PROSE_EN[pluralCategoryOf(leftOut, 'en') === 'one' ? `${COUNT_KEY}.one` : `${COUNT_KEY}.other`],
    { count: leftOut },
  );
  return {
    text: await answered(COUNT_KEY, english, () => translate?.plural(COUNT_KEY, leftOut, language, { count: leftOut })),
    linkText: await answered(LINK_KEY, ORDERS_PROSE_EN[LINK_KEY], () => translate?.text(LINK_KEY, language)),
    url,
  };
}

async function answered(key: string, english: string, read: () => Promise<string> | undefined): Promise<string> {
  try {
    const text = await read();
    return text && text !== `orders.${key}` ? text : english;
  } catch {
    // The English tier is the answer to an unreachable bundle.
    return english;
  }
}
