import type { VatStatus } from '@endora-commerce/contracts';

/**
 * The key of a VAT status as an operator reads it. A private person is charged
 * VAT but is no VAT payer, so their `vat_payer` has a label of its own.
 */
export function vatStatusLabelKey(vatStatus: VatStatus, isPersonal: boolean | undefined): string {
  return isPersonal && vatStatus === 'vat_payer' ? 'vatStatus.vat_payer_personal' : `vatStatus.${vatStatus}`;
}
