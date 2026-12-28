/**
 * How organization role names are compared (issue #2733).
 *
 * Dependency-free on purpose: the role Commands, the Organization merge and the
 * backfill migration `20261228T165759_organizations_role_name_canonical` all
 * import it from here.
 */

/** Unicode format characters (`Cf`): zero-width spaces and joiners, the soft hyphen, bidi controls, the BOM. */
const FORMAT_CHARACTERS = /\p{Cf}/gu;
const WHITESPACE_RUN = /\s+/gu;

/**
 * The canonical form of a custom role name — what `organization_roles.name_normalized`
 * stores and what the uniqueness and reserved-name checks compare:
 *
 *  1. NFKC normalisation, so compatibility forms (full-width letters, ligatures,
 *     circled digits) become their plain letters;
 *  2. every invisible format character (`\p{Cf}`) removed;
 *  3. every run of whitespace collapsed to one space, then trimmed;
 *  4. `toLowerCase()`, which is locale-independent in JavaScript.
 *
 * It is a comparison key only: `name` keeps what was typed, trimmed. `ß` and
 * `ss` stay different, and a name mixing scripts is not refused — a Cyrillic
 * look-alike is a different name.
 *
 * **Any change to this function needs a new backfill migration.** The rows a
 * migration wrote keep the old answers, and the partial unique index compares
 * stored values, so a changed function and unchanged rows disagree. The cases in
 * `organization-role-name.test.ts` pin its answers for that reason.
 */
export function canonicalRoleName(name: string): string {
  return name.normalize('NFKC').replace(FORMAT_CHARACTERS, '').replace(WHITESPACE_RUN, ' ').trim().toLowerCase();
}

/**
 * What an Organization merge matches a loser's custom role to a survivor's by:
 * the name trimmed and lower-cased, computed from `name` — the comparison form
 * role names had before issue #2733. A merge does not collapse two roles that
 * only look alike, because they can grant different permissions.
 */
export function mergeRoleNameKey(name: string): string {
  return name.trim().toLowerCase();
}
