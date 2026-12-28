/**
 * A bank account number a customer types for a refund by transfer (issue #905): an IBAN of any
 * country, judged by its checksum, or a Polish number of 26 digits, which is an IBAN without its
 * country code. Shared by the storefront's form, the admin form and the server, so all three
 * refuse the same values.
 */

/** Longer than any IBAN with its spaces; what a request may carry before the number is judged. */
export const BANK_ACCOUNT_NUMBER_INPUT_MAX = 64;

const IBAN = /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/;
const POLISH_NUMBER = /^\d{26}$/;
const POLISH_IBAN_LENGTH = 28;

/** The number as an IBAN without spaces, or `null` when it is not a valid one. */
export function normalizeBankAccountNumber(input: string): string | null {
  const compact = input.replace(/[\s-]/g, '').toUpperCase();
  const iban = POLISH_NUMBER.test(compact) ? `PL${compact}` : compact;
  if (!IBAN.test(iban)) return null;
  if (iban.startsWith('PL') && iban.length !== POLISH_IBAN_LENGTH) return null;
  return remainderOf97(iban) === 1 ? iban : null;
}

/** What anybody but the person making the transfer sees: the country and the last four characters. */
export function maskBankAccountNumber(iban: string): string {
  return `${iban.slice(0, 2)} •••• ${iban.slice(-4)}`;
}

/** ISO 7064 mod 97-10, digit by digit: the whole number is longer than a safe integer. */
function remainderOf97(iban: string): number {
  let remainder = 0;
  for (const char of iban.slice(4) + iban.slice(0, 4)) {
    for (const digit of String(parseInt(char, 36))) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder;
}
