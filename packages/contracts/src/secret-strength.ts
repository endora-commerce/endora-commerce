/**
 * Whether a value is usable as a key a process signs or encrypts with.
 *
 * One rule for every tree that holds such a key: the backend's production boot
 * refuses a weak one (`@endora-commerce/platform`'s `assertStrongSecret`), and
 * the storefront refuses to seal anything under one.
 *
 * Two things make a value unusable, and neither is about entropy, which a
 * string cannot show:
 *
 * - **a placeholder** — anything starting with `change-me`, case-insensitive,
 *   after trimming. Every example env file this repository has shipped carries
 *   such lines, and a copied file is a key everybody who read the example has;
 * - **fewer than {@link MIN_SECRET_BYTES} bytes**, measured as the value's UTF-8
 *   length. `openssl rand -hex 32` gives 64 characters and
 *   `openssl rand -base64 32` gives 44, so both commands the examples name pass.
 */
export const MIN_SECRET_BYTES = 32;

/** Why a value is unusable as a key, or `null` when it is usable. */
export type WeakSecretReason = 'unset' | 'placeholder' | 'too-short';

export function weakSecretReason(value: string | undefined): WeakSecretReason | null {
  if (value === undefined || value.trim() === '') return 'unset';
  if (/^change-me/i.test(value.trim())) return 'placeholder';
  if (utf8Length(value) < MIN_SECRET_BYTES) return 'too-short';
  return null;
}

/** The UTF-8 length of `value`; this package compiles with neither the DOM nor Node.js types. */
function utf8Length(value: string): number {
  let bytes = 0;
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}
