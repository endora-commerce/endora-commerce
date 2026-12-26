import { polishTaxIdChecksumValid } from '@endora-commerce/contracts';

/**
 * Issue #3292 — synthetic Polish tax ids (NIPs) whose check digit matches, for fixtures that send a
 * new tax id through a path that checks it: registration, the admin create (and related payers'),
 * conversion to a company, a tax id change, and a billing tax id typed at checkout. A row written
 * with `em.create` or SQL is never checked and needs none of this.
 *
 * Ten digits, no `PL` prefix — prepend it where the fixture wants one.
 */

/** Where this process's sequence starts: random, so parallel workers do not walk the same ids. */
let sequence = Math.floor(Math.random() * 1_000_000_000);

/**
 * A NIP no other call in this process returned, whose check digit matches. With `suffix` (up to
 * eight digits, the check digit included) the id ends in it — e.g. `'00000'` for the harness's VAT
 * validator fake, which answers `validated` for an id ending in `00000` and `deferred` for one
 * ending in `99999`. Candidates whose remainder is 10, or whose check digit does not land on the
 * suffix, are skipped.
 */
export function uniqueNip(suffix = ''): string {
  if (!/^\d{0,8}$/.test(suffix)) throw new Error(`uniqueNip: suffix must be up to eight digits, got "${suffix}"`);
  const free = 10 - suffix.length;
  for (let attempt = 0; attempt < 10_000; attempt += 1) {
    sequence = (sequence + 1) % 1_000_000_000;
    const candidate =
      suffix === '' ? withCheckDigit(String(sequence).padStart(9, '0')) : String(sequence % 10 ** free).padStart(free, '0') + suffix;
    if (candidate !== null && polishTaxIdChecksumValid(candidate)) return candidate;
  }
  throw new Error(`uniqueNip: no valid NIP ends in "${suffix}"`);
}

/** The NIP whose first nine digits are `first9`, or `null` when its remainder is 10 (never valid). */
export function withCheckDigit(first9: string): string | null {
  const weights = [6, 5, 7, 2, 3, 4, 5, 6, 7];
  const check = first9.split('').reduce((sum, digit, i) => sum + Number(digit) * weights[i]!, 0) % 11;
  return check === 10 ? null : `${first9}${check}`;
}
