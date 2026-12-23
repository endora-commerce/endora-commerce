import {
  parseSeoCanonicalOverride,
  readSeoPageRobotsCell,
  type SeoCanonicalInvalidDetails,
  type SeoCanonicalOverride,
  type SeoEntityType,
  type SeoPageRobotsToken,
} from '@endora-commerce/contracts';

/**
 * `specs/220-page-robots-canonical/contracts/directives-api.md` §1, `import-export-columns.md` — the
 * one check of a directive cell, whoever writes it: the SEO screen, the product save, a file. It
 * answers why a cell is refused; each writer says it in its own shape.
 */

export type SeoPageRef = { readonly entityType: SeoEntityType; readonly entityId: string };
export type CanonicalRefusal = SeoCanonicalInvalidDetails['reason'];
type IdentityTarget = Extract<SeoCanonicalOverride, { kind: 'entity' }>;

/** Pure — a canonical cell of `page`: every refusal but `target_missing`, which its owner answers. */
export function readCanonicalCell(
  page: SeoPageRef,
  cell: string,
): { readonly ok: true; readonly value: SeoCanonicalOverride } | { readonly ok: false; readonly reason: CanonicalRefusal } {
  const parsed = parseSeoCanonicalOverride(cell);
  if (!parsed.ok) return { ok: false, reason: parsed.problem };
  const { value } = parsed;
  if (value.kind === 'entity' && value.entityType === page.entityType && value.entityId === page.entityId.toLowerCase()) {
    return { ok: false, reason: 'target_self' };
  }
  return parsed;
}

/** One filled directive cell of a file; `INHERIT`, `NULL` and the empty cell are the file's grammar. */
export type DirectiveCell =
  | { readonly page: SeoPageRef; readonly field: 'robots'; readonly text: string }
  | { readonly page: SeoPageRef; readonly field: 'canonical'; readonly text: string };

/** Why a file's directive cell is refused, as the import report names it. */
export type DirectiveCellCode = 'invalid_robots' | `canonical_${CanonicalRefusal}`;

export type DirectiveCellResult =
  | { readonly ok: true; readonly field: 'robots'; readonly value: SeoPageRobotsToken }
  | { readonly ok: true; readonly field: 'canonical'; readonly value: SeoCanonicalOverride }
  | { readonly ok: false; readonly code: DirectiveCellCode };

/** Which of these pages exist, in one read per owner. */
export type FindExistingPages = (entityType: SeoEntityType, ids: readonly string[]) => Promise<ReadonlySet<string>>;

/** The most ids one existence read asks for. */
export const DIRECTIVE_TARGETS_BATCH = 1000;

/**
 * The result of each cell, in order. Every identity target is looked up once, however many cells
 * name it, in reads of at most {@link DIRECTIVE_TARGETS_BATCH} ids, so a full sheet costs a bounded
 * number of queries. The dry run and the run call this same function.
 */
export async function checkDirectiveCells(cells: readonly DirectiveCell[], findExisting: FindExistingPages): Promise<DirectiveCellResult[]> {
  const wanted = new Map<SeoEntityType, Set<string>>();
  const results = cells.map((cell): DirectiveCellResult => {
    if (cell.field === 'robots') {
      const token = readSeoPageRobotsCell(cell.text);
      return token === null ? { ok: false, code: 'invalid_robots' } : { ok: true, field: 'robots', value: token };
    }
    const read = readCanonicalCell(cell.page, cell.text);
    if (!read.ok) return { ok: false, code: `canonical_${read.reason}` };
    if (read.value.kind === 'entity') {
      const ids = wanted.get(read.value.entityType) ?? new Set<string>();
      wanted.set(read.value.entityType, ids.add(read.value.entityId));
    }
    return { ok: true, field: 'canonical', value: read.value };
  });

  const existing = new Map<SeoEntityType, Set<string>>();
  for (const [entityType, idSet] of wanted) {
    const ids = [...idSet];
    const found = new Set<string>();
    for (let i = 0; i < ids.length; i += DIRECTIVE_TARGETS_BATCH) {
      for (const id of await findExisting(entityType, ids.slice(i, i + DIRECTIVE_TARGETS_BATCH))) found.add(id);
    }
    existing.set(entityType, found);
  }

  const isMissing = (target: IdentityTarget) => !existing.get(target.entityType)!.has(target.entityId);
  return results.map((result) =>
    result.ok && result.field === 'canonical' && result.value.kind === 'entity' && isMissing(result.value)
      ? { ok: false, code: 'canonical_target_missing' }
      : result,
  );
}
