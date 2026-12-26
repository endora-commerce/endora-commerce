import { createHash } from 'node:crypto';

/**
 * Review of #3335 — the one source of the Polish tax ids the instance acceptance registers with.
 * Since issue #3292 a new Polish tax id whose last digit does not follow from the other nine is
 * refused, so a probe that stamped digits onto `PL` would be refused before it measured anything.
 *
 * Deterministic per seed, so a probe can name the id it registered when it reads the rows back;
 * nine digits from the seed's hash, then the check digit. A remainder of 10 has no check digit, so
 * the ninth digit moves on until one exists.
 */
export function acceptancePolishTaxId(seed: string): string {
  const hash = BigInt(`0x${createHash('sha256').update(seed).digest('hex')}`);
  let nine = Number(hash % 1_000_000_000n);
  for (;;) {
    const digits = String(nine).padStart(9, '0');
    const check = [6, 5, 7, 2, 3, 4, 5, 6, 7].reduce((sum, weight, i) => sum + weight * Number(digits[i]), 0) % 11;
    if (check !== 10) return `PL${digits}${check}`;
    nine = (nine + 1) % 1_000_000_000;
  }
}
