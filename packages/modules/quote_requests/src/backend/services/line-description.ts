/**
 * `specs/208-quote-line-editing/` (FR-001, contract `quote-line-api.md` §1.1)
 * — the representative's description of a line as stored: trimmed, and a
 * blank one is no description. `undefined` (the key absent) stays `undefined`,
 * so a writer can keep the stored value.
 */
export function storedLineDescription(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}
