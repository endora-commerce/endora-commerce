import { COMMUNICATION_CONSENT_PROOF_RETENTION_YEARS } from '@endora-commerce/contracts';

const HOUR_MS = 3_600_000;

/**
 * From when a proof may be deleted: six full years after the end of the calendar year in which the consent
 * ended or, if later, its last e-mail was sent.
 *
 * The year is read where the calendar is furthest ahead (UTC+14) and its end where it is furthest behind
 * (UTC−12), so the proof is deleted early in no time zone. A consent that ended in the last 14 hours of a year
 * by UTC is therefore kept a year longer.
 */
export function consentProofDeleteAfter(endedAt: Date, lastEmailAt: Date | null): Date {
  const last = Math.max(endedAt.getTime(), lastEmailAt?.getTime() ?? 0);
  const year = new Date(last + 14 * HOUR_MS).getUTCFullYear();
  return new Date(Date.UTC(year + COMMUNICATION_CONSENT_PROOF_RETENTION_YEARS + 1, 0, 1, 12));
}
