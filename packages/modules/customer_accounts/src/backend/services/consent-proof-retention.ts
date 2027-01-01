import { keptDataDeleteAfter, type CommunicationConsentProofKeeping } from '@endora-commerce/contracts';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import type { ConsentProofAddressCodec } from './consent-proof-address-codec.js';

/**
 * For how many full years a proof is kept: `keptDataRetentionPort.years`, the one source of the period, which
 * the dates are counted with and the account page and the delete dialog name (issues #3755, #3938). It throws
 * when the setting cannot be read: then nothing is archived and the erasure waits for the next run.
 */
export type ConsentProofRetentionYears = () => Promise<number>;

/**
 * From when a proof may be deleted: `years` full years after the end of the calendar year in which the consent
 * ended or, if later, its last e-mail was sent ({@link keptDataDeleteAfter}).
 */
export function consentProofDeleteAfter(endedAt: Date, lastEmailAt: Date | null, years: number): Date {
  return keptDataDeleteAfter(new Date(Math.max(endedAt.getTime(), lastEmailAt?.getTime() ?? 0)), years);
}

/**
 * What the customer and the operator are told about the proof (issue #3755), or `null` while the period cannot
 * be read: then nothing is claimed. The address is kept only under a usable key; one that is set and cannot be
 * used refuses the archive until it is put right, so nothing is claimed for it here either.
 */
export async function consentProofKeeping(
  addressCodec: () => ConsentProofAddressCodec | null,
  retentionYears: ConsentProofRetentionYears,
): Promise<CommunicationConsentProofKeeping | null> {
  let years: number;
  try {
    years = await retentionYears();
  } catch (error) {
    rethrowIfModuleDisabled(error);
    return null;
  }
  let addressKept: boolean;
  try {
    addressKept = addressCodec() !== null;
  } catch {
    addressKept = false;
  }
  return { years, addressKept };
}
