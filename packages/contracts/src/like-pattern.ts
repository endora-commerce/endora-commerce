/**
 * A search text inside a `LIKE` / `ILIKE` pattern, matched as itself.
 *
 * `%` and `_` are wildcards and `\` is PostgreSQL's default escape character, so each of the
 * three is escaped with `\`. The pattern needs no `ESCAPE` clause, which is what lets it be
 * bound as a parameter, including to MikroORM's `$like` / `$ilike`. The caller adds the
 * wildcards it means: `%${escapeLikePattern(text)}%` for "contains", `${…}%` for "starts with".
 */
export function escapeLikePattern(text: string): string {
  return text.replace(/[\\%_]/g, (character) => `\\${character}`);
}
