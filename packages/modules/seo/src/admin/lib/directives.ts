import {
  parseSeoCanonicalOverride,
  type SeoCanonicalInvalidDetails,
  type SeoEntityType,
  type SeoPageRobotsToken,
} from '@endora-commerce/contracts';

/**
 * `specs/220-page-robots-canonical/` — the pure half of the directive editors (T019): read by
 * `RobotsSelect`, `CanonicalTargetField`, `DirectiveStatusList` and the noindex warning, and by the
 * product tab and the SEO screen that place them.
 */

/** What a canonical cell points to, as the field's kind switch offers it. */
export type CanonicalKind = 'inherit' | 'self' | SeoEntityType | 'path';

export const CANONICAL_KINDS: readonly CanonicalKind[] = ['inherit', 'self', 'product', 'category', 'cms_page', 'path'];

/** The kind of a stored cell. A cell the field cannot read is shown as a path, with its problem. */
export function canonicalKindOf(cell: string | null): CanonicalKind {
  if (cell === null) return 'inherit';
  const parsed = parseSeoCanonicalOverride(cell);
  if (!parsed.ok) return 'path';
  return parsed.value.kind === 'entity' ? parsed.value.entityType : parsed.value.kind;
}

/** The id an identity cell names, else `null`. */
export function canonicalTargetIdOf(cell: string | null): string | null {
  if (cell === null) return null;
  const parsed = parseSeoCanonicalOverride(cell);
  return parsed.ok && parsed.value.kind === 'entity' ? parsed.value.entityId : null;
}

/** The id a picker of `kind` shows as chosen: the stored target only when it is of that kind (220 PR-2). */
export function pickerTargetId(cell: string | null, kind: CanonicalKind): string | null {
  return canonicalKindOf(cell) === kind ? canonicalTargetIdOf(cell) : null;
}

/** A refusal the field can name — a §1 problem, `target_self` or `target_missing`. */
export type CanonicalFieldProblem = SeoCanonicalInvalidDetails['reason'];

/**
 * The problem the field shows before a save: the §1 codec's, or `target_self` for an identity
 * target that is the page itself. `target_missing` is the server's to answer.
 */
export function canonicalFieldProblem(
  cell: string | null,
  page: { readonly entityType: SeoEntityType; readonly entityId: string },
): CanonicalFieldProblem | null {
  if (cell === null) return null;
  const parsed = parseSeoCanonicalOverride(cell);
  if (!parsed.ok) return parsed.problem;
  const value = parsed.value;
  if (value.kind === 'entity' && value.entityType === page.entityType && value.entityId === page.entityId.toLowerCase()) {
    return 'target_self';
  }
  return null;
}

/** A `noindex` page drops out of search, so a canonical page beside it has no effect (FR-004). */
export function noindexCanonicalConflict(robots: SeoPageRobotsToken | null, canonical: string | null): boolean {
  if (robots === null || !robots.startsWith('NOINDEX')) return false;
  return canonical !== null && canonical !== 'self';
}

const ROBOTS_CHOICE_KEYS: Record<SeoPageRobotsToken, string> = {
  'INDEX, FOLLOW': 'directives.robots.choice.indexFollow',
  'NOINDEX, FOLLOW': 'directives.robots.choice.noindexFollow',
  'INDEX, NOFOLLOW': 'directives.robots.choice.indexNofollow',
  'NOINDEX, NOFOLLOW': 'directives.robots.choice.noindexNofollow',
};

/** The bundle key of a robots choice; `null` is *Not set*. */
export function robotsChoiceKey(token: SeoPageRobotsToken | null): string {
  return token === null ? 'directives.robots.choice.inherit' : ROBOTS_CHOICE_KEYS[token];
}

const KNOWN_PROBLEMS: ReadonlySet<string> = new Set<CanonicalFieldProblem>([
  'malformed',
  'unsafe_path',
  'has_query',
  'protected_path',
  'too_long',
  'target_self',
  'target_missing',
]);

/** The bundle key of a refusal; an unknown one is refused without a reason (`@extensible`). */
export function canonicalProblemKey(problem: string): string {
  return KNOWN_PROBLEMS.has(problem) ? `directives.problem.${problem}` : 'directives.problem.unknown';
}

const KNOWN_REASONS: ReadonlySet<string> = new Set([
  'target_missing',
  'target_unavailable',
  'target_self',
  'target_noindex',
  'target_canonicalised',
  'target_redirected',
  'target_language',
]);

/** The bundle key of an inactive reason, or `null` for one this build does not know (`@extensible`). */
export function inactiveReasonKey(reason: string): string | null {
  return KNOWN_REASONS.has(reason) ? `directives.reason.${reason}` : null;
}
