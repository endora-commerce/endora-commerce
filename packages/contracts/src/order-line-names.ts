/**
 * Issue #3558 — a line's name where a document or a message has one field for it: the product's
 * name and the variant's label. Cut to `limit`, it loses the end of the product's name and keeps
 * the label, which says what was bought.
 */
export function lineNameWithVariant(name: string, variantLabel: string | null | undefined, limit = Infinity): string {
  if (!variantLabel) return name.slice(0, limit);
  const suffix = name === '' ? variantLabel : ` — ${variantLabel}`;
  return suffix.length >= limit ? suffix.slice(0, limit) : `${name.slice(0, limit - suffix.length)}${suffix}`;
}
