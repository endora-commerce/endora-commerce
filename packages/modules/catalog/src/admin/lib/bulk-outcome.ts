import type { BulkUpdateProductResult } from '@endora-commerce/contracts';

type Translate = (key: string, params?: Record<string, string>) => string;

/**
 * Why a bulk edit did not (wholly) change a product, in the operator's words. A product left off a
 * sales channel (issue #3268) also names each channel, the key and the product that has it.
 */
export function bulkReasonText(result: Pick<BulkUpdateProductResult, 'reason' | 'details'>, t: Translate): string {
  if (!result.reason) return '';
  const reason = t(`productsList.bulkEdit.reason.${result.reason}`);
  const conflicts = (result.details?.urlKeyConflicts ?? []).map(({ channelCode, key, language, productName, former }) => {
    const params = { channel: channelCode, key, language };
    if (productName === undefined) return t('productsList.bulkEdit.urlKeyConflict.hidden', params);
    return t(`productsList.bulkEdit.urlKeyConflict${former ? '.former' : ''}`, { ...params, product: productName });
  });
  return conflicts.length > 0 ? `${reason} (${conflicts.join('; ')})` : reason;
}
