import { randomUUID } from 'node:crypto';
import {
  ERROR_CODES,
  SEO_META_CHANGED_EVENT,
  SEO_PAGE_DIRECTIVES_CHANGED_MAX_TARGETS,
  formatSeoCanonicalOverride,
  parseSeoCanonicalOverride,
  type SeoCanonicalOverride,
  type SeoEntityType,
  type SeoMetaChangedEvent,
  type SeoPageDirectivesChangedEvent,
  type SeoPageRobotsToken,
} from '@endora-commerce/contracts';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Command, CommandEvent } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { SeoMetaOverride } from '../entities/seo-meta-override.entity.js';
import type { SeoPageRef } from '../services/seo-file-columns.js';

/**
 * SEO meta overrides as Commands — feature 163 (`specs/163-product-data-scopes/`,
 * analyze C1, research R13, R29; Constitution XIII, FR-080).
 *
 * The overrides were audited by hand (`recordAuditFromContext`), with
 * `stateBefore: null` on an update — so the audit trail could say that a title
 * changed, never what it changed from. They now run on the bus in the shape of
 * `delivery_methods/src/backend/commands/delivery-method.commands.ts`: one audit
 * entry per request, `before` and `after` the full row projection.
 *
 * **Not `reversible`**: a single row has no stored-revert undo surface. The audit
 * row's `before` is what an operator restores from, by re-sending it through the
 * same route (R29).
 *
 * A row is addressed by (entity, channel?, locale?): `locale` only is the language
 * row, `channelId` only the channel row, both the channel × language row.
 */

/** How many pages {@link pagesNaming} asks about in one read. */
const NAMERS_CHUNK = 1000;

/** Where an override row sits. At least one of the two is set. */
export interface SeoMetaOverrideAddress {
  readonly entityType: SeoEntityType;
  readonly entityId: string;
  readonly channelId: string | null;
  readonly locale: string | null;
}

/** The fields an override sets; `undefined` leaves a field as it is, `null` inherits. */
export interface SeoMetaOverrideFields {
  readonly title?: string | null;
  readonly description?: string | null;
  readonly ogTitle?: string | null;
  readonly ogDescription?: string | null;
  readonly ogImageUrl?: string | null;
  /** Feature 220 — the page's robots directive. */
  readonly robots?: SeoPageRobotsToken | null;
  /** Feature 220 — the canonical override, already parsed and checked (`parseSeoCanonicalOverride`). */
  readonly canonical?: SeoCanonicalOverride | null;
}

/**
 * The keys of {@link seoMetaOverrideAuditState} (`audit-state.md` §6). `seo_meta_overrides` is a
 * platform-global table (`@GlobalEntity()`), so §5 lets the state carry the values: operator-entered
 * settings of public pages, nothing secret or personal.
 */
export const SEO_META_OVERRIDE_AUDIT_KEYS = [
  'entityType',
  'entityId',
  'channelId',
  'locale',
  'title',
  'description',
  'ogTitle',
  'ogDescription',
  'ogImageUrl',
  'robots',
  'canonical',
] as const;

/** A row's stored canonical override, or `null` when it inherits. */
export function storedCanonicalOverride(row: SeoMetaOverride): SeoCanonicalOverride | null {
  switch (row.canonicalKind) {
    case 'self':
      return { kind: 'self' };
    case 'entity':
      return row.canonicalEntityType && row.canonicalEntityId
        ? { kind: 'entity', entityType: row.canonicalEntityType, entityId: row.canonicalEntityId }
        : null;
    case 'path':
      return row.canonicalPath ? { kind: 'path', path: row.canonicalPath } : null;
    default:
      return null;
  }
}

/**
 * Spec 216 (`specs/216-seo-metadata-import-export/data-model.md` §8) — a row's whole state, as
 * {@link seoMetaOverrideAuditState} projects it: the address keys and every value key. Typed open,
 * so a value the projection gains later (spec 220's) is part of the state with no type change.
 */
export type SeoMetaOverrideState = Readonly<Record<string, unknown>>;

/** The audit projection of a row: its address and its fields, the canonical as its cell (`directives-api.md` §1). */
export function seoMetaOverrideAuditState(row: SeoMetaOverride): Record<string, unknown> {
  const canonical = storedCanonicalOverride(row);
  return {
    entityType: row.entityType,
    entityId: row.entityId,
    channelId: row.salesChannelId ?? null,
    locale: row.locale ?? null,
    title: row.title ?? null,
    description: row.description ?? null,
    ogTitle: row.ogTitle ?? null,
    ogDescription: row.ogDescription ?? null,
    ogImageUrl: row.ogImageUrl ?? null,
    robots: row.robots ?? null,
    canonical: canonical === null ? null : formatSeoCanonicalOverride(canonical),
  };
}

/** The address keys of {@link seoMetaOverrideAuditState}; every other key of a state is a value. */
export const SEO_META_OVERRIDE_ADDRESS_KEYS = ['entityType', 'entityId', 'channelId', 'locale'] as const;

const isAddressKey = (key: string): boolean => (SEO_META_OVERRIDE_ADDRESS_KEYS as readonly string[]).includes(key);

/** Spec 216 — true when every value key is `null`: over the projection, not over a list of columns. */
export function seoMetaOverrideHoldsNothing(state: SeoMetaOverrideState): boolean {
  return Object.entries(state).every(([key, value]) => isAddressKey(key) || value === null || value === undefined);
}

/**
 * Spec 216 — the value keys whose values differ, sorted. A state that is `null` (no row), or that
 * lacks a key the other has, reads as `null` there: an import recorded before a column existed does
 * not differ from a row holding nothing in it.
 */
export function changedSeoMetaKeys(before: SeoMetaOverrideState | null, after: SeoMetaOverrideState | null): string[] {
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  return [...keys].filter((key) => !isAddressKey(key) && (before?.[key] ?? null) !== (after?.[key] ?? null)).sort();
}

/** The canonical cell of a state, which only ever holds what {@link seoMetaOverrideAuditState} or a column's check wrote. */
function storableCanonical(cell: string): SeoCanonicalOverride {
  const parsed = parseSeoCanonicalOverride(cell);
  if (!parsed.ok) throw new Error(`applySeoMetaOverrideState: an SEO override cannot store the canonical "${cell}" (${parsed.problem}).`);
  return parsed.value;
}

/** How each value key of the projection is written back: the inverse of {@link seoMetaOverrideAuditState}. */
const WRITE_VALUE: Readonly<Record<string, (row: SeoMetaOverride, value: string | null) => void>> = {
  title: (row, value) => void (row.title = value),
  description: (row, value) => void (row.description = value),
  ogTitle: (row, value) => void (row.ogTitle = value),
  ogDescription: (row, value) => void (row.ogDescription = value),
  ogImageUrl: (row, value) => void (row.ogImageUrl = value),
  robots: (row, value) => void (row.robots = value as SeoPageRobotsToken | null),
  canonical: (row, value) => applyCanonical(row, value === null ? null : storableCanonical(value)),
};

/**
 * Spec 216 — writes **every** value of `state` onto `row`; a key the state lacks is written `null`.
 * The address is not written. Throws on a value this row cannot hold, which would otherwise be
 * audited as written and stored nowhere.
 */
export function applySeoMetaOverrideState(row: SeoMetaOverride, state: SeoMetaOverrideState): void {
  for (const [key, value] of Object.entries(state)) {
    if (!isAddressKey(key) && value != null && (WRITE_VALUE[key] === undefined || typeof value !== 'string')) {
      throw new Error(`applySeoMetaOverrideState: an SEO override cannot store "${key}". Add it to the projection and its inverse.`);
    }
  }
  for (const [key, write] of Object.entries(WRITE_VALUE)) write(row, (state[key] as string | null | undefined) ?? null);
}

/** Writes the canonical override as exactly one of the shapes the migration's check holds. */
function applyCanonical(row: SeoMetaOverride, canonical: SeoCanonicalOverride | null): void {
  row.canonicalKind = canonical?.kind ?? null;
  row.canonicalEntityType = canonical?.kind === 'entity' ? canonical.entityType : null;
  row.canonicalEntityId = canonical?.kind === 'entity' ? canonical.entityId : null;
  row.canonicalPath = canonical?.kind === 'path' ? canonical.path : null;
}

/** The directive half of an audit state, for comparing a row before and after a write. */
function directivesOf(state: Record<string, unknown> | null): string {
  return JSON.stringify([state?.['robots'] ?? null, state?.['canonical'] ?? null]);
}

/**
 * Feature 220 (`contracts/directives-api.md` §5) — how a Command announces that a page's directives
 * changed. Called inside the Command's `run`, so the event bus buffers it in the Command's scope and
 * dispatches it on commit only (a rolled-back write announces nothing).
 */
export type AnnounceSeoPageDirectives = (event: SeoPageDirectivesChangedEvent) => void;

/** The change announcements of these pages, each page once, at most {@link SEO_PAGE_DIRECTIVES_CHANGED_MAX_TARGETS} per event. */
export function directiveAnnouncements(
  pages: ReadonlyArray<{ readonly entityType: SeoEntityType; readonly entityId: string }>,
): SeoPageDirectivesChangedEvent[] {
  const targets = [...new Map(pages.map((page) => [`${page.entityType}:${page.entityId}`, { entityType: page.entityType, entityId: page.entityId }])).values()];
  const events: SeoPageDirectivesChangedEvent[] = [];
  for (let i = 0; i < targets.length; i += SEO_PAGE_DIRECTIVES_CHANGED_MAX_TARGETS) {
    events.push({
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      targets: targets.slice(i, i + SEO_PAGE_DIRECTIVES_CHANGED_MAX_TARGETS),
      salesChannelIds: null,
    });
  }
  return events;
}

/**
 * The written page and every page whose **stored** canonical names it by identity (the reverse
 * lookup on `seo_meta_overrides_canonical_target_idx`), each once, in announcements of at most
 * {@link SEO_PAGE_DIRECTIVES_CHANGED_MAX_TARGETS} targets. A page naming it by a path is not found:
 * the path is resolved per channel at evaluation, and its answer follows within the storefront's
 * cache window (ruling OQ-1).
 */
async function announceDirectives(em: EntityManager, address: SeoMetaOverrideAddress, announce: AnnounceSeoPageDirectives): Promise<void> {
  for (const event of directiveAnnouncements([address, ...(await pagesNaming(em, [address]))])) announce(event);
}

/** The pages whose stored canonical names one of `pages` by identity, read at most {@link NAMERS_CHUNK} pages at a time. */
export async function pagesNaming(em: EntityManager, pages: readonly SeoPageRef[]): Promise<SeoPageRef[]> {
  const idsByType = new Map<SeoEntityType, Set<string>>();
  for (const { entityType, entityId } of pages) idsByType.set(entityType, (idsByType.get(entityType) ?? new Set()).add(entityId));
  const namers: SeoPageRef[] = [];
  for (const [entityType, ids] of idsByType) {
    const all = [...ids];
    for (let start = 0; start < all.length; start += NAMERS_CHUNK) {
      namers.push(
        ...(await em.find(
          SeoMetaOverride,
          { canonicalKind: 'entity', canonicalEntityType: entityType, canonicalEntityId: { $in: all.slice(start, start + NAMERS_CHUNK) } },
          { fields: ['entityType', 'entityId'] },
        )),
      );
    }
  }
  return namers;
}

/** The `where` that finds exactly the addressed row — a `null` half matches only `null`. */
export function seoMetaOverrideWhere(address: SeoMetaOverrideAddress): Record<string, unknown> {
  return {
    entityType: address.entityType,
    entityId: address.entityId,
    salesChannelId: address.channelId,
    locale: address.locale,
  };
}

/**
 * Issue #2688 — the announcement of a committed write of a category's or CMS page's row, which
 * drops the storefront's cached read of it (`seoMetaChangedHandler`). A product row is not
 * announced here: it is written inside `catalog`'s save, whose product events drop the product page.
 */
function changedEvent(address: SeoMetaOverrideAddress): CommandEvent<SeoMetaChangedEvent> | undefined {
  if (address.entityType === 'product') return undefined;
  return {
    eventName: SEO_META_CHANGED_EVENT,
    payload: {
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      targets: [{ entityType: address.entityType, entityId: address.entityId }],
    },
  };
}

export interface UpsertSeoMetaOverrideInput {
  readonly address: SeoMetaOverrideAddress;
  readonly fields: SeoMetaOverrideFields;
  /**
   * The id of the row at this address when the caller looked, or `null` for a
   * creation. It fixes the action's object id, so a row that appeared in between
   * is refused rather than duplicated.
   */
  readonly existingId: string | null;
  /** Feature 220 — where a directive change is announced; absent, it is not. */
  readonly announce?: AnnounceSeoPageDirectives;
}

export function makeUpsertSeoMetaOverrideCommand(input: UpsertSeoMetaOverrideInput): Command<SeoMetaOverride> {
  const id = input.existingId ?? randomUUID();
  const { fields } = input;
  return {
    action: 'seo_meta_override.upsert',
    objectType: 'seo_meta_override',
    objectId: id,
    run: async ({ em }) => {
      let row = await em.findOne(SeoMetaOverride, seoMetaOverrideWhere(input.address));
      if (row !== null && row.id !== input.existingId) {
        throw new HttpError(
          409,
          ERROR_CODES.VERSION_CONFLICT,
          'This SEO override was created by someone else. Reload and try again.',
        );
      }
      if (row === null && input.existingId !== null) {
        throw new HttpError(
          409,
          ERROR_CODES.VERSION_CONFLICT,
          'This SEO override was removed by someone else. Reload and try again.',
        );
      }
      const before = row === null ? null : seoMetaOverrideAuditState(row);
      if (row === null) {
        row = em.create(SeoMetaOverride, {
          id,
          entityType: input.address.entityType,
          entityId: input.address.entityId,
          salesChannelId: input.address.channelId,
          locale: input.address.locale,
        });
        em.persist(row);
      }
      if (fields.title !== undefined) row.title = fields.title;
      if (fields.description !== undefined) row.description = fields.description;
      if (fields.ogTitle !== undefined) row.ogTitle = fields.ogTitle;
      if (fields.ogDescription !== undefined) row.ogDescription = fields.ogDescription;
      if (fields.ogImageUrl !== undefined) row.ogImageUrl = fields.ogImageUrl;
      if (fields.robots !== undefined) row.robots = fields.robots;
      if (fields.canonical !== undefined) applyCanonical(row, fields.canonical);
      await em.flush();
      const after = seoMetaOverrideAuditState(row);
      if (input.announce !== undefined && directivesOf(before) !== directivesOf(after)) {
        await announceDirectives(em, input.address, input.announce);
      }
      return { result: row, before, after };
    },
    event: () => changedEvent(input.address),
  };
}

export interface DeleteSeoMetaOverrideInput {
  readonly address: SeoMetaOverrideAddress;
  /** The id of the row at this address when the caller looked; `null` = nothing there. */
  readonly existingId: string | null;
  /** Feature 220 — where a directive change is announced; absent, it is not. */
  readonly announce?: AnnounceSeoPageDirectives;
}

/**
 * Removes the addressed row. Nothing at the address is a no-op answered `204`
 * with no audit entry (`skipAudit`) — "use inherited" on a scope that already
 * inherits changes nothing.
 */
export function makeDeleteSeoMetaOverrideCommand(input: DeleteSeoMetaOverrideInput): Command<{ deleted: boolean }> {
  return {
    action: 'seo_meta_override.delete',
    objectType: 'seo_meta_override',
    objectId: input.existingId ?? randomUUID(),
    run: async ({ em }) => {
      const row = await em.findOne(SeoMetaOverride, seoMetaOverrideWhere(input.address));
      if (row === null) return { result: { deleted: false }, skipAudit: true };
      const before = seoMetaOverrideAuditState(row);
      em.remove(row);
      await em.flush();
      if (input.announce !== undefined && directivesOf(before) !== directivesOf(null)) {
        await announceDirectives(em, input.address, input.announce);
      }
      return { result: { deleted: true }, before, after: null };
    },
    // Nothing deleted, nothing changed for the storefront either.
    event: ({ deleted }) => (deleted ? changedEvent(input.address) : undefined),
  };
}
