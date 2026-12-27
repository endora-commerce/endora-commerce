import { normalizeTaxId } from './organizations.js';

/**
 * Issue #3292 — the one check of a Polish tax id's (NIP's) check digit, shared by the forms and the
 * API. The organizations module's commands and the orders module's placement call it on the server;
 * the storefront and admin forms call it before they submit, so the field says what is wrong before
 * a round trip. The server checks regardless.
 *
 * **Only a new value is checked.** A caller that holds a stored id compares first and skips the check
 * when nothing changed: an organization that already has a wrong id keeps saving its other fields and
 * placing orders. Order snapshots and the invoices copied from them are never checked again.
 *
 * **When an id is Polish.** Its normalised form starts with `PL`, whatever the country says; or it
 * starts with no country prefix and the known country is `PL`. An id with another country's prefix,
 * or no prefix and another country, is left as it is today.
 */

/** The problem `taxIdProblem` names, and the `problem` an API refusal carries in its details. */
export const TAX_ID_CHECKSUM_PROBLEM = 'tax_id_checksum' as const;
export type TaxIdProblem = typeof TAX_ID_CHECKSUM_PROBLEM;

/**
 * The form both checks read: `normalizeTaxId` (spaces, hyphens, case) and dots too, as the registry
 * lookup and the admin form read a tax id (review of #3335), so `PL123.456.32.18` is never valid in
 * one place and "the last digit does not match" in another. The stored form is unchanged.
 */
function checkedForm(value: string): string {
  return normalizeTaxId(value).replace(/\./g, '');
}

const NIP_WEIGHTS = [6, 5, 7, 2, 3, 4, 5, 6, 7] as const;

/** Ten digits whose weighted sum mod 11 equals the tenth; a remainder of 10 is never valid. */
export function polishTaxIdChecksumValid(digits: string): boolean {
  if (!/^\d{10}$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < NIP_WEIGHTS.length; i += 1) sum += Number(digits[i]) * NIP_WEIGHTS[i]!;
  const check = sum % 11;
  return check !== 10 && check === Number(digits[9]);
}

/**
 * What is wrong with `taxId` as a Polish tax id, or `null` when it is fine or not a Polish id at all.
 * Spaces, hyphens, dots, the `PL` prefix and lower case are accepted.
 */
export function taxIdProblem(input: { taxId: string; country?: string | null }): TaxIdProblem | null {
  const normalised = checkedForm(input.taxId);
  const prefix = /^[A-Z]{2}/.exec(normalised)?.[0];
  const polish = prefix !== undefined ? prefix === 'PL' : input.country?.trim().toUpperCase() === 'PL';
  if (!polish) return null;
  const digits = prefix === 'PL' ? normalised.slice(2) : normalised;
  return polishTaxIdChecksumValid(digits) ? null : TAX_ID_CHECKSUM_PROBLEM;
}

/**
 * Whether `submitted` is the `stored` id (coordinator ruling on #3292): spaces, hyphens, dots, case and a
 * `PL` prefix do not count, so a stored `PL1234567890` re-sent as `123-456-78-90` or `123.456.78.90` is unchanged and is
 * not checked. Another country's prefix counts. A missing stored id equals nothing.
 */
export function sameTaxId(stored: string | null | undefined, submitted: string): boolean {
  if (stored === null || stored === undefined || stored === '') return false;
  const comparable = (value: string): string => checkedForm(value).replace(/^PL/, '');
  return comparable(stored) === comparable(submitted);
}
