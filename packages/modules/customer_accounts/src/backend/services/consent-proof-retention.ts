import { COMMUNICATION_CONSENT_PROOF_RETENTION_YEARS, type CommunicationConsentProofKeeping } from '@endora-commerce/contracts';
import type { ConsentProofAddressCodec } from './consent-proof-address-codec.js';

const HOUR_MS = 3_600_000;

/**
 * For how many full years a proof is kept: the one source of the period, which {@link consentProofDeleteAfter}
 * counts with and the account page and the delete dialog name (issue #3755).
 */
export function consentProofRetentionYears(): number {
  return COMMUNICATION_CONSENT_PROOF_RETENTION_YEARS;
}

/**
 * From when a proof may be deleted: {@link consentProofRetentionYears} full years after the end of the
 * calendar year in which the consent ended or, if later, its last e-mail was sent.
 *
 * The year is read where the calendar is furthest ahead (UTC+14) and its end where it is furthest behind
 * (UTC−12), so the proof is deleted early in no time zone. A consent that ended in the last 14 hours of a year
 * by UTC is therefore kept a year longer.
 */
export function consentProofDeleteAfter(endedAt: Date, lastEmailAt: Date | null): Date {
  const last = Math.max(endedAt.getTime(), lastEmailAt?.getTime() ?? 0);
  const year = new Date(last + 14 * HOUR_MS).getUTCFullYear();
  return new Date(Date.UTC(year + consentProofRetentionYears() + 1, 0, 1, 12));
}

/**
 * What the customer and the operator are told about the proof (issue #3755). The address is kept only under a
 * usable key; one that is set and cannot be used refuses the archive until it is put right, so nothing is
 * claimed for it here.
 */
export function consentProofKeeping(addressCodec: () => ConsentProofAddressCodec | null): CommunicationConsentProofKeeping {
  let addressKept: boolean;
  try {
    addressKept = addressCodec() !== null;
  } catch {
    addressKept = false;
  }
  return { years: consentProofRetentionYears(), addressKept };
}
