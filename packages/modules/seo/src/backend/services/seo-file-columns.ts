import {
  formatSeoCanonicalOverride,
  readSeoPageRobotsCell,
  type ScopeRef,
  type ScopedWriteOp,
  type SeoEntityType,
  type SeoProductDirectiveField,
} from '@endora-commerce/contracts';
import type { SeoMetaOverrideState } from '../commands/seo-meta-override.commands.js';
import { readCanonicalCell } from './canonical-cell.js';
import { SEO_META_VALUE_FIELDS, seoMetaValueRefusal } from './seo-meta-value-rules.js';
import { seoLookupChunks } from './seo-page-existence.js';

/**
 * Spec 216 (FR-060 – FR-062; `specs/216-seo-metadata-import-export/contracts/ports.md` §11.2,
 * research R-15) — the functions of the SEO import files' value columns.
 *
 * A file's columns are data, in `@endora-commerce/contracts` (`SEO_PRODUCT_FILE_COLUMNS`, and the
 * sheet's table later). What a column *does* is `seo`'s, here, in a binding keyed by the same
 * `field`: its **check** (one import cell, judged alone) and its **reader** (the stored value an
 * export writes). One runner, {@link checkSeoCells}, checks a batch: it collects the stored data the
 * cells' checks need, looks each page type up **once** (in chunks of at most 1 000 ids), then runs
 * one check per cell. A refusal is a
 * code reported as text; it never refuses another cell.
 *
 * Spec 220's robots directive and canonical override are bindings too; the canonical check declares
 * `needs`.
 */

/** A page an override belongs to. */
export interface SeoPageRef {
  readonly entityType: SeoEntityType;
  readonly entityId: string;
}

/** One cell to check: the row's page, the row's scope, the cell's op. */
export interface SeoCellCheckInput {
  readonly field: string;
  readonly page: SeoPageRef;
  readonly scope: { readonly kind: 'product'; readonly ref: ScopeRef } | { readonly kind: 'language'; readonly language: string };
  readonly op: ScopedWriteOp<string>;
}

export type SeoCellCheckOutcome =
  /** Accepted; `op` is normalised — what is written and what the unchanged compare uses. */
  | { readonly ok: true; readonly op: ScopedWriteOp<string> }
  /** Refused; `code` is the reason, reported as text. */
  | { readonly ok: false; readonly code: string };

/** What a batch looked up. Asking about a page no cell of the batch declared in `needs` throws (a bug). */
export interface SeoBatchFacts {
  pageExists(page: SeoPageRef): boolean;
}

/** One column's check. */
export interface SeoColumnCheck {
  /** Pure. The pages whose existence this cell's check needs. Absent = none (216's five columns). */
  readonly needs?: (cell: SeoCellCheckInput) => readonly SeoPageRef[];
  /** Pure over the batch's facts; one cell; never throws for a bad value. */
  readonly check: (cell: SeoCellCheckInput, facts: SeoBatchFacts) => SeoCellCheckOutcome;
}

export interface SeoColumnBinding {
  readonly field: string;
  readonly check: SeoColumnCheck;
  /** The reader: the stored value a file writes — as stored, never resolved. */
  readonly read: (state: SeoMetaOverrideState) => string | null;
}

/**
 * One stored-data lookup: which of `ids` exist. {@link checkSeoCells} calls it once per page type
 * per batch for each chunk of at most `SEO_PAGE_LOOKUP_CHUNK` (1 000) ids — so once per page type
 * for a batch of up to 1 000 pages — and the lookup itself reads at most 1 000 ids at a time.
 */
export type SeoPageExistenceLookup = (entityType: SeoEntityType, ids: readonly string[]) => Promise<ReadonlySet<string>>;

/** A binding; its reader defaults to `state[field]`, as stored (`null` when absent or not a text). */
export function seoColumnBinding(
  field: string,
  check: SeoColumnCheck,
  read: SeoColumnBinding['read'] = (state) => {
    const value = state[field];
    return typeof value === 'string' ? value : null;
  },
): SeoColumnBinding {
  return Object.freeze({ field, check, read });
}

/** `inherit` only where there is something to inherit from: anywhere but a product's Global scope. */
const isInheritable = (cell: SeoCellCheckInput): boolean => cell.scope.kind === 'language' || cell.scope.ref.level !== 'global';

/**
 * 216's five value columns: the write port's own rules (`seoMetaValueRefusal`), so a file refuses
 * exactly what the editor's save refuses. `inherit` is refused only at a product's Global scope,
 * where there is nothing to inherit from; `empty` is accepted (the sheet refuses `NULL` itself, from
 * its table's `nullCell`, before any check).
 */
const valueBindings = SEO_META_VALUE_FIELDS.map((field) =>
  seoColumnBinding(field, {
    check: (cell) => {
      const code = seoMetaValueRefusal(field, cell.op, isInheritable(cell));
      return code === null ? { ok: true, op: cell.op } : { ok: false, code };
    },
  }),
);

/** The page a canonical cell names by identity, when the cell is otherwise in order. */
function canonicalTargetOf(cell: SeoCellCheckInput): SeoPageRef | null {
  if (cell.op.op !== 'set' || typeof cell.op.value !== 'string') return null;
  const read = readCanonicalCell(cell.page, cell.op.value);
  return read.ok && read.value.kind === 'entity' ? { entityType: read.value.entityType, entityId: read.value.entityId } : null;
}

/**
 * Spec 220 (`contracts/import-export-columns.md`) — a page directive's column: `set` or `inherit`,
 * never empty. An accepted value is normalised to its stored form, so re-importing an exported file
 * changes nothing.
 */
function directiveBinding(field: SeoProductDirectiveField, read: (cell: SeoCellCheckInput, value: string, facts: SeoBatchFacts) => SeoCellCheckOutcome) {
  return seoColumnBinding(field, {
    needs: (cell) => {
      const target = field === 'canonical' ? canonicalTargetOf(cell) : null;
      return target === null ? [] : [target];
    },
    check: (cell, facts) => {
      const { op } = cell;
      if (op.op === 'inherit') return isInheritable(cell) ? { ok: true, op } : { ok: false, code: 'inherit_at_global' };
      if (op.op === 'empty') return { ok: false, code: 'not_emptyable' };
      if (op.op !== 'set' || typeof op.value !== 'string') return { ok: false, code: 'invalid' };
      return read(cell, op.value, facts);
    },
  });
}

const directiveBindings = [
  directiveBinding('robots', (_cell, value) => {
    const token = readSeoPageRobotsCell(value);
    return token === null ? { ok: false, code: 'invalid_robots' } : { ok: true, op: { op: 'set', value: token } };
  }),
  directiveBinding('canonical', (cell, value, facts) => {
    const read = readCanonicalCell(cell.page, value);
    if (!read.ok) return { ok: false, code: `canonical_${read.reason}` };
    const target = canonicalTargetOf(cell);
    if (target !== null && !facts.pageExists(target)) return { ok: false, code: 'canonical_target_missing' };
    return { ok: true, op: { op: 'set', value: formatSeoCanonicalOverride(read.value) } };
  }),
];

/** Every SEO value column's binding, by `field`. */
export const SEO_COLUMN_BINDINGS: ReadonlyMap<string, SeoColumnBinding> = new Map([...valueBindings, ...directiveBindings].map((binding) => [binding.field, binding]));

const pageKey = (page: SeoPageRef): string => `${page.entityType}\u0000${page.entityId}`;

/**
 * Checks a batch of cells: collects every cell's `needs`, calls `lookup` once per page type that any
 * cell needs, per chunk of at most 1 000 ids (not at all when none does), then one `check` per cell. Answers in input order. A field
 * with no binding answers `not_supported`.
 */
export async function checkSeoCells(
  bindings: ReadonlyMap<string, SeoColumnBinding>,
  cells: readonly SeoCellCheckInput[],
  lookup: SeoPageExistenceLookup,
): Promise<SeoCellCheckOutcome[]> {
  const declared = new Set<string>();
  const idsByType = new Map<SeoEntityType, Set<string>>();
  for (const cell of cells) {
    for (const page of bindings.get(cell.field)?.check.needs?.(cell) ?? []) {
      declared.add(pageKey(page));
      let ids = idsByType.get(page.entityType);
      if (!ids) idsByType.set(page.entityType, (ids = new Set()));
      ids.add(page.entityId);
    }
  }
  const existing = new Set<string>();
  for (const [entityType, ids] of idsByType) {
    // At most 1 000 ids per call (`SEO_PAGE_LOOKUP_CHUNK`): a batch's pages never make one unbounded read.
    for (const chunk of seoLookupChunks([...ids])) {
      for (const id of await lookup(entityType, chunk)) existing.add(pageKey({ entityType, entityId: id }));
    }
  }
  const facts: SeoBatchFacts = {
    pageExists(page) {
      const key = pageKey(page);
      if (!declared.has(key)) {
        throw new Error(`checkSeoCells: ${page.entityType} ${page.entityId} was asked about but no cell declared it in needs (undeclared)`);
      }
      return existing.has(key);
    },
  };
  return cells.map((cell) => {
    const binding = bindings.get(cell.field);
    return binding ? binding.check.check(cell, facts) : { ok: false, code: 'not_supported' };
  });
}
