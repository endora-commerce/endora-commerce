import type { ScopeRef, ScopedWriteOp, SeoProductMetaOwnValue } from '@endora-commerce/contracts';
import { SCOPE_KEY, boundedAuditCell } from './scoped-values-save.service.js';

/**
 * A product's SEO cells in `catalog`'s Commands — the editor's save (`product.scoped_values.save`)
 * and the products import (`product.scoped_values.import`, spec 216) record them the same way, so
 * this is their one statement. Keyed by the SEO column's `field` (a row of `SEO_PRODUCT_FILE_COLUMNS`
 * on the import path), never by a closed list of five, so a later column passes through.
 */

/** The own values a scope held before the write, by field (`seoProductMetaWritePort.readWithin`). */
export type SeoOwnValues = Readonly<Record<string, SeoProductMetaOwnValue | undefined>>;
/** The SEO writes at one scope, by field. */
export type SeoChanges = Readonly<Record<string, ScopedWriteOp<string>>>;

/**
 * The SEO cells in an audit entry: `seo:<field>@<scope key>` in `cells.before` / `cells.after`
 * (`{ inherited: true }`, `{ empty: true }` or the bounded text), and, when `bodies` is given (the
 * save), the re-applicable body under `changes.seo`.
 */
export function addSeoAudit(
  cells: { before: Record<string, unknown>; after: Record<string, unknown> },
  scope: ScopeRef,
  before: SeoOwnValues,
  changes: SeoChanges,
  bodies?: { before: Record<string, unknown>; after: Record<string, unknown> },
): void {
  const key = SCOPE_KEY(scope);
  const display = (value: unknown) => (value === null ? { empty: true } : typeof value === 'object' ? { inherited: true } : boundedAuditCell(value));
  for (const [field, op] of Object.entries(changes)) {
    const was = before[field];
    const wasBody = !was || 'inherited' in was ? { inherit: true } : typeof was.own === 'string' ? was.own : null;
    const nowBody = op.op === 'set' ? op.value : op.op === 'empty' ? null : { inherit: true };
    cells.before[`seo:${field}@${key}`] = display(wasBody);
    cells.after[`seo:${field}@${key}`] = display(nowBody);
    if (bodies) {
      bodies.before[field] = boundedAuditCell(wasBody);
      bodies.after[field] = boundedAuditCell(nowBody);
    }
  }
}

/**
 * The `changedFields` entries of the SEO fields a write changed: `seo`, which every existing reader
 * keys on, and `seo:<field>` for each field (spec 216, OQ-7 ruled B on 2026-12-23) — so a reader that
 * cares about one SEO value (spec 220's directive handler) need not treat every SEO change as its own,
 * and `search` skips an event naming only these. None for no field.
 */
export function seoChangedFields(fields: Iterable<string>): string[] {
  const named = [...new Set(fields)];
  return named.length === 0 ? [] : ['seo', ...named.map((field) => `seo:${field}`)];
}

/** Whether `op` writes exactly what the scope already holds (FR-006): no write, no audit cell. */
export function writesStoredSeoValue(op: ScopedWriteOp<string>, own: SeoProductMetaOwnValue | undefined): boolean {
  const held = own === undefined || 'inherited' in own ? undefined : own.own;
  if (op.op === 'inherit') return held === undefined;
  if (op.op === 'empty') return typeof held === 'object';
  return held === op.value;
}
