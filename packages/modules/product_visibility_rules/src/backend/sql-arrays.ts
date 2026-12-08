/**
 * A Postgres array literal for an `= any(?::uuid[])` parameter, so a list of ids is one bound
 * value rather than one placeholder each. The ids are uuids this module read or validated; the
 * literal is never built from operator text.
 */
export function uuidArray(values: readonly string[]): string {
  return `{${values.join(',')}}`;
}
