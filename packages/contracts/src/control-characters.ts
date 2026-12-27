/**
 * Whether `text` holds a control character. No code or address of a record does, so a lookup by one
 * is answered as "not found" before the database is asked.
 */
export function hasControlCharacter(text: string): boolean {
  return /[\u0000-\u001f\u007f]/.test(text);
}
