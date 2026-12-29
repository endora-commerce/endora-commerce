/**
 * The UTF-8 length of a string, counted rather than encoded: this package
 * compiles for the admin, the storefront and the backend alike and declares
 * neither `TextEncoder` nor `Buffer`. A lone surrogate counts three bytes,
 * which is what an encoder writes for it.
 *
 * Internal to the package: `index.ts` does not re-export it.
 */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index);
    if (unit < 0x80) bytes += 1;
    else if (unit < 0x800) bytes += 2;
    else if (unit >= 0xd800 && unit <= 0xdbff && index + 1 < text.length) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}
