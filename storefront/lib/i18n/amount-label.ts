import type { MessageKey } from './messages';

/**
 * A label of an amount that says whether it is net or gross, in the words the
 * cart uses beside its prices: "Unit price net", "Razem brutto" (issue #3222).
 * Composed, so a shop's own text of the label still says it.
 */
export function amountLabel(t: (key: MessageKey) => string, label: MessageKey, side: 'net' | 'gross'): string {
  return `${t(label)} ${t(side === 'net' ? 'commerce.common.net' : 'commerce.common.gross')}`;
}
