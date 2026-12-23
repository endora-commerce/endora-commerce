import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES } from '@endora-commerce/contracts';
import type {
  ScopeRef,
  ScopedWriteOp,
  SeoProductMetaField,
  SeoProductMetaOwnValue,
  SeoProductMetaWritePort,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { seoMetaValueRefusal } from './seo-meta-value-rules.js';
import {
  SEO_COLUMN_BINDINGS,
  checkSeoCells,
  type SeoColumnBinding,
  type SeoPageExistenceLookup,
} from './seo-file-columns.js';

/**
 * `seoProductMetaWritePort` (feature 174, FR-091; `specs/174-product-editor-scope-switcher/contracts/seo-ports.md`
 * §2, research R9, R21) — product metadata written **on the caller's EntityManager**.
 *
 * No fork, no flush, no audit entry, no event: `catalog`'s save Command (and its duplicate) commits or
 * rolls these rows back with its own, so a product save is one audited transaction whatever it
 * changes. Every statement is `em.execute`, which runs on the caller's open transaction
 * (`check:transaction-context`).
 *
 * **Any scope is writable.** Whether the product is sold in the channel and the channel offers the
 * language is the caller's check (catalog validates every scoped write the same way); a product
 * duplicated in the caller's transaction has memberships no other connection can see yet, so a
 * check here would refuse a write the caller has already allowed. The language is stored as the
 * caller spells it.
 *
 * Row mapping: G = (no channel, no locale); C = (channel, no locale); C×L = (channel, locale).
 * `set` → the value; `empty` → `''`; `inherit` → `NULL`; a row left all `NULL` is deleted.
 */

const FIELDS: readonly SeoProductMetaField[] = ['title', 'description', 'ogTitle', 'ogDescription', 'ogImageUrl'];

/**
 * Spec 216 (FR-063) — the value properties of a `SeoMetaOverride` row this write rule reads: a row
 * whose every one of them is `NULL` holds nothing and is deleted. `product-meta-write.test.ts` holds
 * the list to the entity, so a value property added to the row (spec 220's) cannot be left out of
 * the decision and deleted with a row that still holds it.
 */
export const SEO_PRODUCT_ROW_VALUE_PROPERTIES: readonly string[] = FIELDS;

const COLUMN: Readonly<Record<SeoProductMetaField, string>> = {
  title: 'title',
  description: 'description',
  ogTitle: 'og_title',
  ogDescription: 'og_description',
  ogImageUrl: 'og_image_url',
};

type Row = Record<string, string | null> & { id: string };

/**
 * Throws on a field outside the five this port stores (review of #2959). It is a programming error,
 * never a cell refusal: a column bound in `SEO_COLUMN_BINDINGS` without widening this port would
 * otherwise read as inherited and be dropped on write — reported and audited as written, with
 * nothing stored.
 */
function assertKnownFields(method: 'readWithin' | 'applyWithin', fields: Iterable<string>): void {
  for (const field of fields) {
    if (!(FIELDS as readonly string[]).includes(field)) {
      throw new Error(
        `seoProductMetaWritePort.${method}: unknown SEO field "${field}"; this port stores ${FIELDS.join(', ')}. ` +
          'Widen readWithin / applyWithin (and SEO_PRODUCT_ROW_VALUE_PROPERTIES) before binding a column to it.',
      );
    }
  }
}

function refuse(field: SeoProductMetaField, reason: string): HttpError {
  return new HttpError(422, ERROR_CODES.SCOPED_VALUE_INVALID, `The SEO value of "${field}" is not valid: ${reason}.`, {
    field: `seo.${field}`,
    reason,
  });
}

function address(scope: ScopeRef): { channelId: string | null; locale: string | null } {
  if (scope.level === 'global') return { channelId: null, locale: null };
  if (scope.level === 'channel') return { channelId: scope.channelId, locale: null };
  return { channelId: scope.channelId, locale: scope.languageCode };
}

async function rowAt(em: EntityManager, productId: string, scope: ScopeRef): Promise<Row | null> {
  const { channelId, locale } = address(scope);
  const rows = await em.execute<Row[]>(
    `select id, title, description, og_title, og_description, og_image_url from seo_meta_overrides
      where entity_type = 'product' and entity_id = ?
        and sales_channel_id is not distinct from ?
        and lower(locale) is not distinct from lower(?)`,
    [productId, channelId, locale],
  );
  return rows[0] ?? null;
}

function ownOf(value: string | null | undefined): SeoProductMetaOwnValue {
  if (value === null || value === undefined) return { inherited: true };
  return value === '' ? { own: { empty: true } } : { own: value };
}

function validate(field: SeoProductMetaField, op: ScopedWriteOp<string>, scope: ScopeRef): void {
  const reason = seoMetaValueRefusal(field, op, scope.level !== 'global');
  if (reason !== null) throw refuse(field, reason);
}

/**
 * `checkCells`' collaborators (spec 216, `contracts/ports.md` §11.2 – §11.3): the column bindings and
 * the batched page-existence lookup, both injected so tests pass a reduced table or a test-only
 * binding. Without a lookup, a cell whose check needs stored data fails the call (none of 216's does).
 */
export interface SeoProductMetaWritePortDeps {
  bindings?: ReadonlyMap<string, SeoColumnBinding>;
  lookup?: SeoPageExistenceLookup;
}

const NO_LOOKUP: SeoPageExistenceLookup = async (entityType) => {
  throw new Error(`seoProductMetaWritePort: no page-existence lookup composed (asked for ${entityType})`);
};

export function createSeoProductMetaWritePort(deps: SeoProductMetaWritePortDeps = {}): SeoProductMetaWritePort<EntityManager> {
  const bindings = deps.bindings ?? SEO_COLUMN_BINDINGS;
  const lookup = deps.lookup ?? NO_LOOKUP;
  return {
    /**
     * Spec 216 — each cell through the column's check, the product as the page and the cell's
     * product scope as the scope. No EntityManager: nothing is written, flushed or held open.
     */
    async checkCells({ cells }) {
      return checkSeoCells(
        bindings,
        cells.map((cell) => ({
          field: cell.field,
          page: { entityType: 'product', entityId: cell.productId },
          scope: { kind: 'product', ref: cell.scope },
          op: cell.op,
        })),
        lookup,
      );
    },

    async readWithin(em, { productId, scope, fields }) {
      assertKnownFields('readWithin', fields);
      const row = await rowAt(em, productId, scope);
      const out: Partial<Record<SeoProductMetaField, SeoProductMetaOwnValue>> = {};
      for (const field of fields) out[field] = ownOf(row?.[COLUMN[field]]);
      return out;
    },

    async applyWithin(em, { productId, scope, changes }) {
      assertKnownFields(
        'applyWithin',
        Object.keys(changes).filter((field) => changes[field as SeoProductMetaField] !== undefined),
      );
      const named = FIELDS.filter((field) => changes[field] !== undefined);
      for (const field of named) validate(field, changes[field]!, scope);
      const row = await rowAt(em, productId, scope);
      const before: Record<string, unknown> = {};
      const after: Record<string, unknown> = {};
      const next: Record<string, string | null> = {};
      for (const field of FIELDS) next[field] = row?.[COLUMN[field]] ?? null;
      for (const field of named) {
        const op = changes[field]!;
        before[field] = ownOf(next[field]);
        // `validate` refused every op but these three, so `null` here is `inherit` and nothing else.
        next[field] = op.op === 'set' ? op.value : op.op === 'empty' ? '' : null;
        after[field] = ownOf(next[field]);
      }
      if (named.length === 0) return { before, after };

      const values = FIELDS.map((field) => next[field] ?? null);
      const allInherited = values.every((value) => value === null);
      if (row === null) {
        if (allInherited) return { before, after };
        const { channelId, locale } = address(scope);
        await em.execute(
          `insert into seo_meta_overrides
             (id, entity_type, entity_id, sales_channel_id, locale, title, description, og_title, og_description, og_image_url, created_at, updated_at)
           values (?, 'product', ?, ?, ?, ?, ?, ?, ?, ?, now(), now())`,
          [randomUUID(), productId, channelId, locale, ...values],
        );
      } else if (allInherited) {
        await em.execute(`delete from seo_meta_overrides where id = ?`, [row.id]);
      } else {
        await em.execute(
          `update seo_meta_overrides
              set title = ?, description = ?, og_title = ?, og_description = ?, og_image_url = ?, updated_at = now()
            where id = ?`,
          [...values, row.id],
        );
      }
      return { before, after };
    },
  };
}
