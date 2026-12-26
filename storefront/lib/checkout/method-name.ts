import { pickMethodName } from '@endora-commerce/contracts';

/**
 * The label of a delivery or payment method in the page language (issue #1324).
 *
 * A method's `name` is a `lang → label` record (`packages/contracts`'
 * `paymentMethodNameSchema`). The listing endpoints return the whole record, so
 * the language is picked here, from the locale the page renders in, by the rule
 * the order keeps its names by (`pickMethodName`).
 *
 * Checkout and `/preferences` both use this, so a buyer sees one name for one
 * method across the two pages and on the order.
 */
export function methodName(name: Readonly<Record<string, string>>, locale: string): string {
  return pickMethodName(name, locale);
}
