import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { FilterLandingPagesChangedEvent } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import type { LandingImportPlan, PlannedPage } from '../services/landing-page-import-plan.js';
import { IMPORT_BATCH, inBatches } from '../services/landing-page-import-store.js';

/**
 * `filter_landing_page.import` (`specs/218-filter-landing-pages/` FR-042; Constitution XIII): every
 * accepted row of one file, one Command and one audit entry holding the file name, the counts and
 * the ids of the pages it wrote — not each page's values.
 *
 * Imports run one after the other under an advisory lock, and the pages the file names are read
 * `for update`, so a save committed before that read is what the import starts from, and one that
 * comes after it meets a newer `version`. A page created meanwhile at a slug, a filter set or a code
 * the file also gives breaks a unique index: the whole Command rolls back and the caller plans again.
 */

/** The keys the import's audit state may hold (`specs/conventions/audit-state.md` §6). */
export const FILTER_LANDING_PAGE_IMPORT_AUDIT_KEYS = [
  'importId',
  'fileName',
  'created',
  'updated',
  'unchanged',
  'refused',
  'warned',
  'landingPageIds',
] as const;

export interface ImportFilterLandingPagesInput {
  readonly importId: string;
  readonly fileName: string;
  /** Plans the file over the rows this transaction locks. */
  readonly plan: (em: EntityManager) => Promise<LandingImportPlan>;
  /** The rows the finished plan warns of. */
  readonly warned: (plan: LandingImportPlan) => number;
  /** The event bus, which holds what is emitted until the Command commits. */
  readonly emit: (event: FilterLandingPagesChangedEvent) => void;
}

export function countOutcomes(plan: LandingImportPlan): { created: number; updated: number; unchanged: number; refused: number } {
  const counts = { created: 0, updated: 0, unchanged: 0, refused: 0 };
  for (const row of plan.rows) counts[row.outcome] += 1;
  return counts;
}

export function makeImportFilterLandingPagesCommand(input: ImportFilterLandingPagesInput): Command<LandingImportPlan> {
  return {
    action: 'filter_landing_page.import',
    objectType: 'filter_landing_page_import',
    objectId: input.importId,
    run: async ({ em }) => {
      await em.execute(`select pg_advisory_xact_lock(hashtextextended('filter_landing_pages:imports', 0))`);
      const plan = await input.plan(em);
      if (plan.pages.length === 0) return { result: plan, skipAudit: true };
      await writePages(em, plan.pages, new Date());
      for (const batch of inBatches(plan.pages)) input.emit(changedEvent(batch));
      return {
        result: plan,
        before: null,
        after: {
          importId: input.importId,
          fileName: input.fileName,
          ...countOutcomes(plan),
          warned: input.warned(plan),
          landingPageIds: plan.pages.map((page) => page.id),
        },
      };
    },
  };
}

/** One event per batch: an event names at most 1 000 pages (`contracts/sources-and-events.md` §1). */
function changedEvent(pages: readonly PlannedPage[]): FilterLandingPagesChangedEvent {
  return {
    eventId: randomUUID(),
    occurredAt: new Date().toISOString(),
    landingPageIds: pages.map((page) => page.id),
    salesChannelIds: [...new Set(pages.map((page) => page.salesChannelId))],
    categoryIds: [...new Set(pages.map((page) => page.categoryId))],
    cause: 'write',
  };
}

async function writePages(em: EntityManager, pages: readonly PlannedPage[], now: Date): Promise<void> {
  const each = async <T>(items: readonly T[], sql: string, params: readonly unknown[] = []): Promise<void> => {
    for (const batch of inBatches(items, IMPORT_BATCH)) await em.execute(sql, [...params, JSON.stringify(batch)]);
  };
  const versions = pages.flatMap((page) =>
    page.versions.map((version) => ({ ...version, pageId: page.id, channelId: page.salesChannelId, categoryId: page.categoryId })),
  );
  const stored = pages.filter((page) => !page.isNew);

  // Two pages of one file may exchange slugs or filter sets, and a unique index is checked row by
  // row: every value that moves is first set aside under its row's id, which neither grammar allows.
  await each(
    versions.filter((version) => version.slugChanged).map(({ id }) => id),
    `update "filter_landing_page_languages" set "slug" = '~' || "id"::text where "id" in (select x::uuid from jsonb_array_elements_text(?::jsonb) as t(x))`,
  );
  await each(
    stored.filter((page) => page.signatureChanged).map(({ id }) => id),
    `update "filter_landing_pages" set "filter_signature" = '~' || "id"::text where "id" in (select x::uuid from jsonb_array_elements_text(?::jsonb) as t(x))`,
  );

  await each(
    stored,
    `update "filter_landing_pages" p
        set "filters" = x."filters", "filter_signature" = x."filterSignature", "is_active" = x."isActive", "position" = x."position",
            "version" = p."version" + 1, "updated_at" = ?
       from jsonb_to_recordset(?::jsonb) as x("id" uuid, "filters" jsonb, "filterSignature" text, "isActive" boolean, "position" integer)
      where p."id" = x."id"`,
    [now],
  );
  await each(
    pages.filter((page) => page.isNew),
    `insert into "filter_landing_pages"
            ("id", "sales_channel_id", "category_id", "code", "filters", "filter_signature", "is_active", "position", "version", "created_at", "updated_at")
     select x."id", x."salesChannelId", x."categoryId", x."code", x."filters", x."filterSignature", x."isActive", x."position", 1, n."now", n."now"
       from (select ?::timestamptz as "now") n,
            jsonb_to_recordset(?::jsonb) as x("id" uuid, "salesChannelId" uuid, "categoryId" uuid, "code" text, "filters" jsonb,
                                              "filterSignature" text, "isActive" boolean, "position" integer)`,
    [now],
  );

  // The filters and the active flag change what every version lists, those the file leaves out included.
  await each(
    stored.filter((page) => page.touchesEveryVersion).map(({ id }) => id),
    `update "filter_landing_page_languages" set ("content_changed_at", "updated_at") = (select n."now", n."now" from (select ?::timestamptz as "now") n)
      where "filter_landing_page_id" in (select x::uuid from jsonb_array_elements_text(?::jsonb) as t(x))`,
    [now],
  );
  await each(
    versions.filter((version) => !version.isNew),
    `update "filter_landing_page_languages" l
        set "language_code" = x."languageCode", "slug" = x."slug", "title" = x."title", "meta_description" = x."metaDescription", "heading" = x."heading",
            "content_changed_at" = n."now", "updated_at" = n."now"
       from (select ?::timestamptz as "now") n,
            jsonb_to_recordset(?::jsonb) as x("id" uuid, "languageCode" text, "slug" text, "title" text, "metaDescription" text, "heading" text)
      where l."id" = x."id"`,
    [now],
  );
  await each(
    versions.filter((version) => version.isNew),
    `insert into "filter_landing_page_languages"
            ("id", "filter_landing_page_id", "sales_channel_id", "category_id", "language_code", "slug", "title", "meta_description", "heading",
             "content_changed_at", "created_at", "updated_at")
     select x."id", x."pageId", x."channelId", x."categoryId", x."languageCode", x."slug", x."title", x."metaDescription", x."heading", n."now", n."now", n."now"
       from (select ?::timestamptz as "now") n,
            jsonb_to_recordset(?::jsonb) as x("id" uuid, "pageId" uuid, "channelId" uuid, "categoryId" uuid, "languageCode" text, "slug" text,
                                              "title" text, "metaDescription" text, "heading" text)`,
    [now],
  );
}
