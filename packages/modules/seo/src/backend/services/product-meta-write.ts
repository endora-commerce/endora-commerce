import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  formatSeoCanonicalOverride,
  levelOf,
  ogImageUrlSchema,
  parseSeoCanonicalOverride,
  SEO_PAGE_ROBOTS_TOKENS,
  type ScopeRef,
  type ScopedValueInvalidDetails,
  type ScopedWriteOp,
  type SeoCanonicalOverride,
  type SeoCanonicalProblem,
  type SeoEntityType,
  type SeoPageRobotsToken,
  type SeoProductDirectiveField,
  type SeoProductMetaField,
  type SeoProductMetaOwnValue,
  type SeoProductMetaWritePort,
  type SeoProductWritableField,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';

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
 * `set` → the value; `empty` → `''`; `inherit` → `NULL`; a row left all `NULL` — the page
 * directives included — is deleted.
 *
 * Spec 220 (`specs/220-page-robots-canonical/contracts/directives-api.md` §3) — the page directives
 * ride the same row: `robots` as its token, `canonical` as the four columns the migration's check
 * holds to exactly one shape. Neither takes an empty override; at Global, where `inherit` is
 * refused, the neutral *Index, follow* and `self` are stored as written and the resolver reads them
 * as no directive. A canonical cell is checked before anything is written: its §1 problem, a target
 * that is the product itself, and an identity target its owner does not have (`targetExists`, the
 * owners' read ports) are each refused as `invalid` on `seo:canonical`, the message naming which.
 */

const META_FIELDS: readonly SeoProductMetaField[] = ['title', 'description', 'ogTitle', 'ogDescription', 'ogImageUrl'];
const DIRECTIVE_FIELDS: readonly SeoProductDirectiveField[] = ['robots', 'canonical'];
const FIELDS: readonly SeoProductWritableField[] = [...META_FIELDS, ...DIRECTIVE_FIELDS];

const MAX_LENGTH: Readonly<Record<SeoProductMetaField, number>> = {
  title: 160,
  description: 400,
  ogTitle: 160,
  ogDescription: 400,
  ogImageUrl: 2048,
};

const ROBOTS: ReadonlySet<string> = new Set(SEO_PAGE_ROBOTS_TOKENS);

/**
 * An `og:image` URL: `http(s)` with no credentials, or a site-relative path (R21). Checked at write
 * time only — by this port and by the legacy PUT (`ogImageUrlSchema`) — so no unsafe value is ever
 * stored; the render path does not re-check it.
 */
export function isSafeOgImageUrl(value: string): boolean {
  return ogImageUrlSchema.safeParse(value).success && !/^https?:\/\/[^/?#]*@/i.test(value);
}

/** The values one product row holds, the canonical override parsed. `null` = no own value. */
export interface SeoProductRowValues {
  title: string | null;
  description: string | null;
  ogTitle: string | null;
  ogDescription: string | null;
  ogImageUrl: string | null;
  robots: SeoPageRobotsToken | null;
  canonical: SeoCanonicalOverride | null;
}

type Row = Record<string, string | null> & { id: string };

/** Who answers whether an identity target exists: the owners' read ports, wired by `seo`'s composition. */
export interface SeoProductMetaWriteDeps {
  targetExists(target: { entityType: SeoEntityType; entityId: string }): Promise<boolean>;
}

function refuse(field: SeoProductMetaField, reason: string): HttpError {
  return new HttpError(422, ERROR_CODES.SCOPED_VALUE_INVALID, `The SEO value of "${field}" is not valid: ${reason}.`, {
    field: `seo.${field}`,
    reason,
  });
}

/**
 * A directive refusal in the save's own shape (`scopedValueInvalidDetailsSchema`), on `seo:<field>`.
 * A canonical refusal also names its specific reason as the envelope's refusal token,
 * `details.code = 'canonical_<reason>'`: the envelope replaces the written message with the code's
 * translated sentence, and the token is what keeps the reason in it (`errors.SCOPED_VALUE_INVALID.<token>`).
 */
function refuseDirective(
  field: SeoProductDirectiveField,
  scope: ScopeRef,
  reason: ScopedValueInvalidDetails['fields'][number]['reason'],
  specific?: SeoCanonicalProblem | 'target_self' | 'target_missing',
): HttpError {
  const details: ScopedValueInvalidDetails & { code?: string } = {
    fields: [{ field: `seo:${field}`, scope, reason }],
    ...(specific !== undefined ? { code: `canonical_${specific}` } : {}),
  };
  return new HttpError(422, ERROR_CODES.SCOPED_VALUE_INVALID, `The ${field} directive is not valid: ${specific ?? reason}.`, details);
}

function address(scope: ScopeRef): { channelId: string | null; locale: string | null } {
  if (scope.level === 'global') return { channelId: null, locale: null };
  if (scope.level === 'channel') return { channelId: scope.channelId, locale: null };
  return { channelId: scope.channelId, locale: scope.languageCode };
}

async function rowAt(em: EntityManager, productId: string, scope: ScopeRef): Promise<Row | null> {
  const { channelId, locale } = address(scope);
  const rows = await em.execute<Row[]>(
    `select id, title, description, og_title, og_description, og_image_url,
            robots, canonical_kind, canonical_entity_type, canonical_entity_id, canonical_path
       from seo_meta_overrides
      where entity_type = 'product' and entity_id = ?
        and sales_channel_id is not distinct from ?
        and lower(locale) is not distinct from lower(?)`,
    [productId, channelId, locale],
  );
  return rows[0] ?? null;
}

/** The stored canonical columns as an override; a shape the migration's check would refuse reads as none. */
function canonicalOf(row: Row): SeoCanonicalOverride | null {
  switch (row['canonical_kind']) {
    case 'self':
      return { kind: 'self' };
    case 'entity': {
      const entityType = row['canonical_entity_type'] as SeoEntityType | null;
      const entityId = row['canonical_entity_id'];
      return entityType && entityId ? { kind: 'entity', entityType, entityId } : null;
    }
    case 'path':
      return row['canonical_path'] ? { kind: 'path', path: row['canonical_path'] } : null;
    default:
      return null;
  }
}

function valuesOf(row: Row | null): SeoProductRowValues | null {
  if (row === null) return null;
  return {
    title: row['title'] ?? null,
    description: row['description'] ?? null,
    ogTitle: row['og_title'] ?? null,
    ogDescription: row['og_description'] ?? null,
    ogImageUrl: row['og_image_url'] ?? null,
    robots: (row['robots'] as SeoPageRobotsToken | null) ?? null,
    canonical: canonicalOf(row),
  };
}

const NO_VALUES: SeoProductRowValues = {
  title: null,
  description: null,
  ogTitle: null,
  ogDescription: null,
  ogImageUrl: null,
  robots: null,
  canonical: null,
};

function ownOf(field: SeoProductWritableField, values: SeoProductRowValues): SeoProductMetaOwnValue {
  if (field === 'canonical') return values.canonical === null ? { inherited: true } : { own: formatSeoCanonicalOverride(values.canonical) };
  const value = values[field];
  if (value === null) return { inherited: true };
  return value === '' ? { own: { empty: true } } : { own: value };
}

function validateMeta(field: SeoProductMetaField, op: ScopedWriteOp<string>, scope: ScopeRef): void {
  if (op.op === 'inherit') {
    if (scope.level === 'global') throw refuse(field, 'inherit_at_global');
    return;
  }
  if (op.op === 'empty') return;
  if (typeof op.value !== 'string' || op.value === '') throw refuse(field, 'invalid');
  if (op.value.length > MAX_LENGTH[field]) throw refuse(field, 'too_long');
  if (field === 'ogImageUrl' && !isSafeOgImageUrl(op.value)) throw refuse(field, 'unsafe_url');
}

/**
 * The pure checks of a directive write — everything but whether an identity target exists. Answers
 * the parsed canonical override when the op sets one.
 */
function validateDirective(
  field: SeoProductDirectiveField,
  op: ScopedWriteOp<string>,
  scope: ScopeRef,
  productId: string,
): SeoCanonicalOverride | null {
  if (op.op === 'inherit') {
    if (levelOf(scope) === 'G') throw refuseDirective(field, scope, 'inherit_at_global');
    return null;
  }
  if (op.op === 'empty') throw refuseDirective(field, scope, 'not_emptyable');
  if (typeof op.value !== 'string') throw refuseDirective(field, scope, 'invalid');
  if (field === 'robots') {
    if (!ROBOTS.has(op.value)) throw refuseDirective(field, scope, 'invalid');
    return null;
  }
  const parsed = parseSeoCanonicalOverride(op.value);
  if (!parsed.ok) throw refuseDirective(field, scope, 'invalid', parsed.problem);
  const value = parsed.value;
  if (value.kind === 'entity' && value.entityType === 'product' && value.entityId === productId.toLowerCase()) {
    throw refuseDirective(field, scope, 'invalid', 'target_self');
  }
  return value;
}

/** What {@link planSeoProductRowWrite} decided: the row's next values, the named fields' own values, and the statement. */
export interface SeoProductRowWritePlan {
  next: SeoProductRowValues;
  before: Partial<Record<SeoProductWritableField, SeoProductMetaOwnValue>>;
  after: Partial<Record<SeoProductWritableField, SeoProductMetaOwnValue>>;
  action: 'none' | 'insert' | 'update' | 'delete';
}

/**
 * Pure — the row after `changes`, which are already validated. A row is deleted only when every
 * column, the directives included, is `NULL`; with no row and nothing to hold, nothing is written.
 */
export function planSeoProductRowWrite(
  current: SeoProductRowValues | null,
  changes: Partial<Record<SeoProductWritableField, ScopedWriteOp<string>>>,
): SeoProductRowWritePlan {
  const next: SeoProductRowValues = { ...(current ?? NO_VALUES) };
  const before: SeoProductRowWritePlan['before'] = {};
  const after: SeoProductRowWritePlan['after'] = {};
  const named = FIELDS.filter((field) => changes[field] !== undefined);
  for (const field of named) {
    const op = changes[field]!;
    before[field] = ownOf(field, next);
    if (field === 'canonical') {
      next.canonical = op.op === 'set' ? (parseSeoCanonicalOverride(op.value) as { ok: true; value: SeoCanonicalOverride }).value : null;
    } else if (field === 'robots') {
      next.robots = op.op === 'set' ? (op.value as SeoPageRobotsToken) : null;
    } else {
      next[field] = op.op === 'set' ? op.value : op.op === 'empty' ? '' : null;
    }
    after[field] = ownOf(field, next);
  }
  if (named.length === 0) return { next, before, after, action: 'none' };
  const allInherited = Object.values(next).every((value) => value === null);
  const action = current === null ? (allInherited ? 'none' : 'insert') : allInherited ? 'delete' : 'update';
  return { next, before, after, action };
}

/** The column values of a row, in the order the statements name them. */
function columnValues(values: SeoProductRowValues): Array<string | null> {
  const canonical = values.canonical;
  return [
    ...META_FIELDS.map((field) => values[field]),
    values.robots,
    canonical?.kind ?? null,
    canonical?.kind === 'entity' ? canonical.entityType : null,
    canonical?.kind === 'entity' ? canonical.entityId : null,
    canonical?.kind === 'path' ? canonical.path : null,
  ];
}

export function createSeoProductMetaWritePort(deps: SeoProductMetaWriteDeps): SeoProductMetaWritePort<EntityManager> {
  return {
    async readWithin(em, { productId, scope, fields }) {
      const values = valuesOf(await rowAt(em, productId, scope)) ?? NO_VALUES;
      const out: Partial<Record<SeoProductWritableField, SeoProductMetaOwnValue>> = {};
      for (const field of fields) out[field] = ownOf(field, values);
      return out;
    },

    async applyWithin(em, { productId, scope, changes }) {
      // Every check before any statement: a refusal writes nothing of this call.
      for (const field of META_FIELDS) if (changes[field] !== undefined) validateMeta(field, changes[field]!, scope);
      for (const field of DIRECTIVE_FIELDS) {
        if (changes[field] === undefined) continue;
        const target = validateDirective(field, changes[field]!, scope, productId);
        if (target?.kind === 'entity' && !(await deps.targetExists({ entityType: target.entityType, entityId: target.entityId }))) {
          throw refuseDirective(field, scope, 'invalid', 'target_missing');
        }
      }
      const row = await rowAt(em, productId, scope);
      const plan = planSeoProductRowWrite(valuesOf(row), changes);
      const values = columnValues(plan.next);
      if (plan.action === 'insert') {
        const { channelId, locale } = address(scope);
        await em.execute(
          `insert into seo_meta_overrides
             (id, entity_type, entity_id, sales_channel_id, locale, title, description, og_title, og_description, og_image_url,
              robots, canonical_kind, canonical_entity_type, canonical_entity_id, canonical_path, created_at, updated_at)
           values (?, 'product', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, now(), now())`,
          [randomUUID(), productId, channelId, locale, ...values],
        );
      } else if (plan.action === 'delete') {
        await em.execute(`delete from seo_meta_overrides where id = ?`, [row!.id]);
      } else if (plan.action === 'update') {
        await em.execute(
          `update seo_meta_overrides
              set title = ?, description = ?, og_title = ?, og_description = ?, og_image_url = ?,
                  robots = ?, canonical_kind = ?, canonical_entity_type = ?, canonical_entity_id = ?, canonical_path = ?,
                  updated_at = now()
            where id = ?`,
          [...values, row!.id],
        );
      }
      return { before: plan.before, after: plan.after };
    },
  };
}
