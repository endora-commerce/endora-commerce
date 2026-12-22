import { createHash, randomUUID } from 'node:crypto';
import { UniqueConstraintViolationException } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  FILTER_LANDING_PAGES_CHANGED_EVENT,
  type ErrorCode,
  type FilterLandingPagesChangedEvent,
} from '@endora-commerce/contracts';
import type { Command, CommandEvent } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { FilterLandingPage } from '../entities/filter-landing-page.entity.js';
import { FilterLandingPageLanguage } from '../entities/filter-landing-page-language.entity.js';
import { planVersions, type PreparedLandingPage, type PreparedLandingPageLanguage } from '../services/landing-page-writer.js';

/**
 * The landing page Commands (`specs/218-filter-landing-pages/contracts/admin-api.md` §3;
 * Constitution XIII): `filter_landing_page.create`, `.update` and `.delete`. One audit entry each,
 * with the page and its versions before and after — the records are platform-global, so their
 * values may be recorded (`specs/conventions/audit-state.md` §5) — except the Page Builder
 * documents, recorded as `{ bytes, sha256 }` (data-model.md §8). An update names what it changed in
 * `changedFields`. Each committed Command announces `filter_landing_pages.changed.v1`; the bus
 * dispatches it after commit and drops it on rollback.
 *
 * The writer's checks run before the Command (`LandingPageWriter`); the Command re-checks only what
 * a concurrent writer can change under it — the version, and the unique indexes at flush.
 */

/** The top-level keys a landing page's audit state may hold (`specs/conventions/audit-state.md` §6). */
export const FILTER_LANDING_PAGE_AUDIT_KEYS = [
  'id',
  'salesChannelId',
  'categoryId',
  'code',
  'filters',
  'filterSignature',
  'isActive',
  'position',
  'version',
  'languages',
  'changedFields',
] as const;

/** The per-version fields an update compares and records; the documents as digests. */
const VERSION_FIELDS = ['slug', 'title', 'metaDescription', 'heading', 'introContent', 'footerContent'] as const;

/** What a stored Page Builder document is recorded as: its size and its hash, never its text. */
export function documentDigest(document: unknown): { bytes: number; sha256: string } | null {
  if (document === null || document === undefined) return null;
  const text = JSON.stringify(document);
  return { bytes: Buffer.byteLength(text, 'utf8'), sha256: createHash('sha256').update(text, 'utf8').digest('hex') };
}

function versionAuditState(version: Pick<FilterLandingPageLanguage, 'languageCode' | (typeof VERSION_FIELDS)[number]>): Record<string, unknown> {
  return {
    languageCode: version.languageCode,
    slug: version.slug,
    title: version.title,
    metaDescription: version.metaDescription ?? null,
    heading: version.heading,
    introContent: documentDigest(version.introContent),
    footerContent: documentDigest(version.footerContent),
  };
}

/** A page's audit projection, its versions in the order given. */
export function landingPageAuditState(page: FilterLandingPage, versions: readonly FilterLandingPageLanguage[]): Record<string, unknown> {
  return {
    id: page.id,
    salesChannelId: page.salesChannelId,
    categoryId: page.categoryId,
    code: page.code,
    filters: page.filters,
    filterSignature: page.filterSignature,
    isActive: page.isActive,
    position: page.position,
    version: page.version,
    languages: versions.map(versionAuditState),
  };
}

export interface LandingPageWriteResult {
  /** The written page (create, update); `null` for delete. */
  readonly page: FilterLandingPage | null;
  readonly versions: FilterLandingPageLanguage[];
}

function refusal(status: number, code: ErrorCode, message: string, details: Record<string, unknown>): HttpError {
  return new HttpError(status, code, message, details);
}

/** Unique indexes of the migration, answered as the refusal the writer would have named. */
const UNIQUE_REFUSALS: ReadonlyArray<readonly [string, ErrorCode, string]> = [
  ['filter_landing_pages_channel_code_unique', ERROR_CODES.FILTER_LANDING_PAGE_CODE_TAKEN, 'Another landing page of this sales channel already has this code.'],
  [
    'filter_landing_pages_channel_category_signature_unique',
    ERROR_CODES.FILTER_LANDING_PAGE_DUPLICATE_FILTERS,
    'Another landing page already has this category and these filter values.',
  ],
  ['filter_landing_page_languages_slug_unique', ERROR_CODES.FILTER_LANDING_PAGE_SLUG_TAKEN, 'Another landing page of this category already uses this address.'],
];

/** Flushes, answering a concurrent save that took a code, a filter set or a slug first as the module's refusal. */
async function flushPages(em: EntityManager): Promise<void> {
  try {
    await em.flush();
  } catch (err) {
    if (err instanceof UniqueConstraintViolationException) {
      const hit = UNIQUE_REFUSALS.find(([constraint]) => String(err.message).includes(constraint));
      if (hit !== undefined) throw refusal(409, hit[1], hit[2], { holderId: null });
    }
    throw err;
  }
}

function changedEvent(pageId: string, salesChannelId: string, categoryId: string): CommandEvent<FilterLandingPagesChangedEvent> {
  return {
    eventName: FILTER_LANDING_PAGES_CHANGED_EVENT,
    payload: {
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      landingPageIds: [pageId],
      salesChannelIds: [salesChannelId],
      categoryIds: [categoryId],
      cause: 'write',
    },
  };
}

async function findPage(em: EntityManager, id: string): Promise<FilterLandingPage> {
  const page = await em.findOne(FilterLandingPage, { id });
  if (page === null) throw refusal(404, ERROR_CODES.FILTER_LANDING_PAGE_NOT_FOUND, 'This landing page does not exist.', { id });
  return page;
}

async function findVersions(em: EntityManager, pageId: string): Promise<FilterLandingPageLanguage[]> {
  return em.find(FilterLandingPageLanguage, { filterLandingPageId: pageId });
}

function assignVersion(row: FilterLandingPageLanguage, version: PreparedLandingPageLanguage): void {
  row.languageCode = version.languageCode;
  row.slug = version.slug;
  row.title = version.title;
  row.metaDescription = version.metaDescription;
  row.heading = version.heading;
  row.introContent = version.introContent;
  row.footerContent = version.footerContent;
}

function createVersion(em: EntityManager, page: FilterLandingPage, version: PreparedLandingPageLanguage, now: Date): FilterLandingPageLanguage {
  const row = em.create(FilterLandingPageLanguage, {
    id: randomUUID(),
    filterLandingPageId: page.id,
    salesChannelId: page.salesChannelId,
    categoryId: page.categoryId,
    languageCode: version.languageCode,
    slug: version.slug,
    title: version.title,
    heading: version.heading,
    contentChangedAt: now,
    createdAt: now,
    updatedAt: now,
  });
  assignVersion(row, version);
  em.persist(row);
  return row;
}

/** Deep equality of two stored values, as their JSON — what the database holds of them. */
function same(left: unknown, right: unknown): boolean {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
}

export interface CreateLandingPageInput {
  readonly id?: string;
  readonly prepared: PreparedLandingPage;
}

export function makeCreateFilterLandingPageCommand(input: CreateLandingPageInput): Command<LandingPageWriteResult> {
  const id = input.id ?? randomUUID();
  const { prepared } = input;
  return {
    action: 'filter_landing_page.create',
    objectType: 'filter_landing_page',
    objectId: id,
    run: async ({ em }) => {
      const now = new Date();
      const page = em.create(FilterLandingPage, {
        id,
        salesChannelId: prepared.salesChannelId,
        categoryId: prepared.categoryId,
        code: prepared.code,
        filters: prepared.filters,
        filterSignature: prepared.filterSignature,
        isActive: prepared.isActive,
        position: prepared.position,
        version: 1,
        createdAt: now,
        updatedAt: now,
      });
      em.persist(page);
      // The version's page is a plain id column, so the unit of work does not order the inserts:
      // the page is written first, its versions after.
      await flushPages(em);
      const versions = prepared.languages.map((version) => createVersion(em, page, version, now));
      await flushPages(em);
      return { result: { page, versions }, before: null, after: landingPageAuditState(page, versions) };
    },
    event: (result) => changedEvent(id, result.page!.salesChannelId, result.page!.categoryId),
  };
}

export interface UpdateLandingPageInput {
  readonly id: string;
  readonly expectedVersion: number;
  /** The channel and the category in it are the page's own: both are fixed once created. */
  readonly prepared: PreparedLandingPage;
}

export function makeUpdateFilterLandingPageCommand(input: UpdateLandingPageInput): Command<LandingPageWriteResult> {
  const { prepared } = input;
  return {
    action: 'filter_landing_page.update',
    objectType: 'filter_landing_page',
    objectId: input.id,
    run: async ({ em }) => {
      const page = await findPage(em, input.id);
      if (page.version !== input.expectedVersion) {
        throw refusal(409, ERROR_CODES.FILTER_LANDING_PAGE_VERSION_CONFLICT, 'Someone else changed this landing page.', {
          id: page.id,
          version: page.version,
        });
      }
      const existing = await findVersions(em, page.id);
      const before = landingPageAuditState(page, existing);
      const changed = new Set<string>();

      for (const field of ['code', 'filters', 'isActive', 'position'] as const) {
        if (!same(page[field], prepared[field])) changed.add(field);
      }
      // The filters and the active flag change what every version lists or whether it is served.
      const touchesEveryVersion = changed.has('filters') || changed.has('isActive');
      page.code = prepared.code;
      page.filters = prepared.filters;
      page.filterSignature = prepared.filterSignature;
      page.isActive = prepared.isActive;
      page.position = prepared.position;

      const now = new Date();
      const plan = planVersions(existing, prepared.languages);
      const versions: FilterLandingPageLanguage[] = [];
      for (const { id, index } of plan.update) {
        const row = existing.find((version) => version.id === id)!;
        const next = prepared.languages[index]!;
        const fields = VERSION_FIELDS.filter((field) => !same(row[field], next[field]));
        for (const field of fields) changed.add(`languages.${next.languageCode}.${field}`);
        assignVersion(row, next);
        if (fields.length > 0 || touchesEveryVersion) {
          row.contentChangedAt = now;
          row.updatedAt = now;
        }
        versions[index] = row;
      }
      for (const { index } of plan.create) {
        const next = prepared.languages[index]!;
        changed.add(`languages.${next.languageCode}`);
        versions[index] = createVersion(em, page, next, now);
      }
      for (const id of plan.remove) {
        const row = existing.find((version) => version.id === id)!;
        changed.add(`languages.${row.languageCode}`);
        em.remove(row);
      }

      page.version += 1;
      page.updatedAt = now;
      await flushPages(em);
      const after = { ...landingPageAuditState(page, versions), changedFields: [...changed].sort() };
      return { result: { page, versions }, before, after };
    },
    event: (result) => changedEvent(input.id, result.page!.salesChannelId, result.page!.categoryId),
  };
}

export interface DeleteLandingPageInput {
  readonly id: string;
}

export function makeDeleteFilterLandingPageCommand(input: DeleteLandingPageInput): Command<LandingPageWriteResult & { salesChannelId: string; categoryId: string }> {
  return {
    action: 'filter_landing_page.delete',
    objectType: 'filter_landing_page',
    objectId: input.id,
    run: async ({ em }) => {
      const page = await findPage(em, input.id);
      const versions = await findVersions(em, page.id);
      const before = landingPageAuditState(page, versions);
      // Versions first: the unit of work does not know they reference the page.
      for (const version of versions) em.remove(version);
      await flushPages(em);
      em.remove(page);
      await flushPages(em);
      return { result: { page: null, versions: [], salesChannelId: page.salesChannelId, categoryId: page.categoryId }, before, after: null };
    },
    event: (result) => changedEvent(input.id, result.salesChannelId, result.categoryId),
  };
}
