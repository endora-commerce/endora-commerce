import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  CATEGORY_URL_KEYS_PER_RUN_MAX,
  ERROR_CODES,
  SEO_PRODUCT_FILE_COLUMNS,
  categoryUrlKeySchema,
  isSystemAttributeKey,
  isUuidShape,
  normaliseCategoryUrlKey,
  sameLanguage,
  scopedColumn,
  toScopeChannel,
  type BulkImportReport,
  type BulkImportRowError,
  type BulkImportRowErrorDetail,
  type BulkImportWarning,
  type CatalogAttributeReadPort,
  type CatalogBulkImportPort,
  type CategoryImportRow,
  type CategoryImportUrlKey,
  type CategoryUrlKeyExportRow,
  type CategoryUrlKeyWrite,
  type CategoryUrlKeyWriteOutcome,
  type FieldPath,
  type ProductImportCell,
  type ProductImportRow,
  type ScopedExportValue,
  type ScopedValuesExport,
  type ScopedWriteOp,
  type SeoCellCheckAnswer,
  type SeoColumnFamily,
  type SeoFileColumn,
  type SeoMetaOverrideReadPort,
  type SeoProductCellCheck,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import type { EventBus } from '@endora-commerce/platform/events';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import { rethrowIfModuleDisabled, SalesChannel } from '@endora-commerce/platform/kernel';
import { closesCategoryCycle, lockCategoryTree } from '../commands/category.commands.js';
import { Category } from '../entities/category.entity.js';
import { CategoryUrlKey } from '../entities/category-url-key.entity.js';
import { Product } from '../entities/product.entity.js';
import { ProductChannelScope } from '../entities/product-channel-scope.entity.js';
import { ProductChannelLanguageScope } from '../entities/product-channel-language-scope.entity.js';
import { ProductUrlKey } from '../entities/product-url-key.entity.js';
import { ProductValueOverride } from '../entities/product-value-override.entity.js';
import {
  CATEGORY_URL_KEY_LOCKS_MAX,
  CategoryUrlKeyService,
  categoriesImportInProgress,
  planOrNull,
  type CategoryInit,
} from './category-url-key.service.js';
import {
  newlyLiveCategoryAddresses,
  rulesAtCategoryAddresses,
  writeCovers,
  type NewlyLiveCategoryAddress,
  type RedirectShadowSource,
} from './category-redirect-shadows.js';
import type { KeyRowLike } from './url-key.service.js';
import { uuidArrayLiteral } from './sql-id-arrays.js';
import { withDeferredCategoryRevalidation, type CategoryRevalidator } from './category-revalidation-batch.js';
import {
  firstDuplicateCell,
  planScopedImport,
  runScopedImport,
  seoColumnField,
  type ScopedImportDeps,
  type SeoImportAnswers,
} from './scoped-values-import.js';

/**
 * Bulk import of catalogue rows (feature 075, D-74).
 *
 * `import_export` used to do this itself: it held `Category` and `Product`,
 * assigned to their fields inside its own `em.transactional`, and committed on
 * MikroORM's implicit flush. Three things were wrong with that, and this class
 * is the answer to all three at once.
 *
 * **One Command per run, so the write is audited by construction.**
 * `check:command-coverage` read the old path clean because `em.create` and a
 * field assignment are not in its vocabulary, so a spreadsheet that rewrote the
 * status and visibility of every product in the catalogue left the same trace
 * as a GET. There is no other way to write here: the transaction belongs to the
 * bus.
 *
 * **Validate, then apply, over one in-memory index.** The old path resolved a
 * parent created by an earlier row with `em.findOne(Category, { slug })` and no
 * intervening flush — it worked only because MikroORM's default `FlushMode.AUTO`
 * flushes before a query a pending insert would change. Nothing in the tree said
 * so. Here the index is explicit: a slug enters it when a row introduces it, and
 * a child listed above its parent fails with the same message it always did.
 *
 * **All-or-nothing stays for categories, and it moves inside the transaction
 * rather than being produced by throwing out of one.** A categories run with any
 * rejected row applies nothing and writes no audit entry (`skipAudit`). The
 * transaction is still the backstop for what validation did not anticipate: a
 * unique violation throws, the bus rolls back, and the audit row goes with it.
 *
 * **Products are per product** (feature 174, `contracts/import-profiles-and-csv.md`
 * §2): each row is its own `product.scoped_values.import` Command, refused cells
 * are reported per cell, and one failing row leaves the others applied.
 */

/** What the categories command hands back to the port: the report plus what it created. */
interface CategoryImportOutcome {
  report: BulkImportReport;
  /** Ids of the rows this run created — the ones that need a channel binding. */
  createdIds: string[];
}

/**
 * Feature 214 — a categories file refused while it was being applied (a taken Global key on a new
 * category, found under the writer's locks): thrown out of the Command so the bus rolls back
 * everything the run wrote, and answered as the report it carries. An `HttpError`, so the
 * Command's observed outcome names the refusal rather than an internal error.
 */
class CategoryImportRefusal extends HttpError {
  constructor(readonly report: BulkImportReport) {
    super(422, ERROR_CODES.VALIDATION_FAILED, 'The categories file was not applied.');
  }
}

/** A category's key state as the import compares a row against it: the Global key and the own key rows. */
interface CategoryKeySnapshot {
  slug: string;
  rows: Array<{ salesChannelId: string; languageCode: string | null; key: string }>;
}

/** A key write of a row and the file column it came from: the Global key (`slug`) or a scoped one. */
type RowKeyWrite = CategoryUrlKeyWrite & { column?: string };

/** The key writes of a row that change something — a write equal to the stored key is not sent. */
/**
 * Review of PR #2797 — an upper bound of the key locks the categories file would take one by one in
 * its transaction: each new category's Global key, and per row that may write keys (a rename or key
 * cells) both Global keys, its cells and the stored keys of its category. Rows whose writes turn out
 * to change nothing count too; the bound only decides between per-key locks and the namespace.
 */
async function categoryKeyLockBound(
  em: EntityManager,
  plans: ReadonlyArray<{ row: CategoryImportRow; slug: string; target: Category | null; createdId: string | null }>,
): Promise<number> {
  let bound = new Set(plans.flatMap((plan) => (plan.createdId !== null ? [plan.slug] : []))).size;
  const targets = new Set<string>();
  for (const plan of plans) {
    const cells = plan.row.urlKeys?.length ?? 0;
    const renames = plan.target !== null && plan.slug !== plan.target.slug;
    if (cells === 0 && !renames) continue;
    bound += 2 + cells;
    if (plan.target) targets.add(plan.target.id);
  }
  if (bound > CATEGORY_URL_KEY_LOCKS_MAX || targets.size === 0) return bound;
  const stored = await em.execute<Array<{ n: number }>>(
    `select count(*)::int as "n" from "category_url_keys" where "category_id" = any(?::uuid[])`,
    [uuidArrayLiteral([...targets])],
  );
  return bound + (stored[0]?.n ?? 0);
}

function changedKeyWrites(state: CategoryKeySnapshot, slug: string, urlKeys: readonly CategoryImportUrlKey[]): RowKeyWrite[] {
  const out: RowKeyWrite[] = [];
  if (slug !== state.slug) out.push({ channelId: null, languageCode: null, key: slug, column: 'slug' });
  for (const write of urlKeys) {
    const own = state.rows.find(
      (row) =>
        row.salesChannelId === write.channelId &&
        (write.languageCode === null ? row.languageCode === null : row.languageCode !== null && sameLanguage(row.languageCode, write.languageCode)),
    );
    const key = write.key === null ? null : normaliseCategoryUrlKey(write.key);
    if (key === null ? own === undefined : own?.key === key) continue;
    out.push(write);
  }
  return out;
}

/** The file column of a key write: the caller's, else `urlKey@<channel id>[/<language>]` (or `slug`). */
function keyColumnOf(write: RowKeyWrite): string {
  if (write.column) return write.column;
  if (write.channelId === null) return 'slug';
  return write.languageCode === null ? `urlKey@${write.channelId}` : `urlKey@${write.channelId}/${write.languageCode}`;
}

/** How narrow a key write's scope is: Channel × language, then Channel, then the Global key. */
function specificity(write: CategoryUrlKeyWrite): number {
  if (write.channelId === null) return 0;
  return write.languageCode === null ? 1 : 2;
}

/** The field-error code of a key the writer did not write. */
function keyRefusalCode(outcome: Extract<CategoryUrlKeyWriteOutcome, { written: false }>): string {
  if (outcome.issue.kind === 'limit_reached') return 'limit_reached';
  return outcome.channelId === null ? ERROR_CODES.CATEGORY_SLUG_TAKEN : ERROR_CODES.CATEGORY_URL_KEY_TAKEN;
}

/** A key a row of the categories file makes live at an address, and the cell that wrote it. */
interface FileShadowCandidate {
  index: number;
  column: string;
  address: NewlyLiveCategoryAddress;
}

/** The fields besides the URL keys a categories file can change, as one comparable text. */
function announcedFields(category: Category): string {
  const name = Object.entries(category.name).sort(([a], [b]) => (a < b ? -1 : 1));
  return JSON.stringify([name, category.parentCategoryId ?? null, category.sortOrder, category.isActive]);
}

/**
 * Ruling OQ-4a (`contracts/csv-format.md` § *Warnings*) — the report's `url_key_shadows_redirect`
 * warnings: each candidate a rule sits at, unless its cell was not written (a `fieldErrors` entry)
 * or the file was refused. One warning per (row, column, key), naming every rule.
 */
function shadowWarnings(
  report: BulkImportReport,
  candidates: readonly FileShadowCandidate[],
  rules: ReadonlyArray<ReadonlyArray<{ ruleId: string }>>,
): BulkImportWarning[] {
  if (report.imported === 0) return [];
  const refused = new Set((report.fieldErrors ?? []).map((error) => `${error.index}\u0000${error.column}`));
  const byCell = new Map<string, { index: number; column: string; key: string; ruleIds: Set<string> }>();
  candidates.forEach((candidate, position) => {
    const found = rules[position] ?? [];
    if (found.length === 0 || refused.has(`${candidate.index}\u0000${candidate.column}`)) return;
    const id = `${candidate.index}\u0000${candidate.column}\u0000${candidate.address.key}`;
    const entry = byCell.get(id) ?? { index: candidate.index, column: candidate.column, key: candidate.address.key, ruleIds: new Set<string>() };
    for (const rule of found) entry.ruleIds.add(rule.ruleId);
    byCell.set(id, entry);
  });
  return [...byCell.values()]
    .sort((a, b) => a.index - b.index || a.column.localeCompare(b.column) || a.key.localeCompare(b.key))
    .map((entry) => ({ kind: 'url_key_shadows_redirect', index: entry.index, column: entry.column, key: entry.key, ruleIds: [...entry.ruleIds].sort() }));
}

export class CatalogBulkImportService implements CatalogBulkImportPort {
  constructor(
    private readonly commandBus: CommandBus,
    /**
     * Feature 005 / FR-011 — a created category is bound to the system-default
     * sales channel, exactly as `CategoryAdminService.create` binds one.
     *
     * The CSV path never did, so every category ever imported was invisible in
     * every channel (Principle XII). D-74 calls this out as its one deliberate
     * behaviour change: the defect is only fixed here because this is where the
     * write becomes `catalog`'s.
     */
    private readonly salesChannelMembership?: SalesChannelMembershipPort,
    /**
     * Feature 163 (FR-092) — the scoped-status columns: the export reads the scope
     * rows, and an import that changed a product's scoped status announces it
     * (`product.updated.v1` `['scopedStatus']`, after commit). Optional for the
     * compositions that import no scoped status.
     */
    private readonly scoped?: {
      emFactory: () => EntityManager;
      eventBus?: Pick<EventBus, 'emit'>;
      /** Feature 174 (T084) — the scoped import's planner deps (`scoped-values-import.ts`). */
      importDeps?: ScopedImportDeps;
      /**
       * Issue #409 — ask for `VACUUM (ANALYZE)` of `products` / `product_variants`
       * once a products import wrote (the `catalog.table-maintenance` queue).
       * Never throws; absent in a composition with no queue.
       */
      requestTableMaintenance?: () => Promise<unknown>;
      /**
       * Feature 214 — a categories import announces one `category.url_keys.updated.v1` per category
       * whose keys it changed; catalog's subscriber of each posts `catalog:categories`, so the run
       * collects them and posts the tag once (`withDeferredCategoryRevalidation`).
       */
      categoryRevalidator?: CategoryRevalidator;
      /** Spec 217 — called once after a file that wrote is committed. */
      onImported?: () => void;
      /**
       * Spec 216 (`contracts/ports.md` §4; research R-5) — `seo`'s stored product overrides for the
       * products export's SEO columns, behind the presence probe that decides whether the port is
       * resolved at all (`degrades-without`: absent, the export carries no SEO column). `columns` is
       * the column table, `SEO_PRODUCT_FILE_COLUMNS` unless a test injects one. Absent = no SEO column.
       */
      seoRead?: {
        isPresent(): boolean;
        port(): Pick<SeoMetaOverrideReadPort, 'listProductOverrides'>;
        columns?: readonly SeoFileColumn[];
      };
    },
    /**
     * Feature 172 (FR-041) — the attribute read that says which keys are Page
     * Builder content attributes. Optional for the compositions that import no
     * products file.
     */
    private readonly attributes?: Pick<CatalogAttributeReadPort, 'listAll'>,
    /** Feature 214 — the one category URL-key writer (T047). */
    private readonly categoryUrlKeys: CategoryUrlKeyService = new CategoryUrlKeyService(),
    /**
     * Feature 214, ruling OQ-4a — `url_redirects`' rule read: a categories file warns about a key
     * written at a rule's source. Asked only while that module is present; absent, nothing warns.
     */
    private readonly redirectShadows?: RedirectShadowSource,
  ) {}

  /**
   * Feature 172 (FR-041) — the keys of the Page Builder content attributes,
   * sorted. Content is authored on the product content screen only, so the
   * products importer refuses a cell under one of these keys. Unwired, it
   * throws rather than answer "none", which would let such a cell through.
   */
  async contentAttributeKeys(): Promise<string[]> {
    if (!this.attributes) {
      throw new Error('CatalogBulkImportService: the attribute read is not wired.');
    }
    const views = await this.attributes.listAll();
    return views
      .filter((view) => view.valueType === 'page_builder')
      .map((view) => view.key)
      .sort();
  }

  /**
   * The categories file (feature 075, D-74; feature 214, `contracts/csv-format.md`): one Command,
   * all-or-nothing for row errors. A row with `id` is matched by id (ruling OQ-3), any other by its
   * slug after the URL-key normalisation. Every key — a new category's Global key, a rename, the
   * scoped keys — goes through {@link CategoryUrlKeyService} in **integration** mode: a taken scoped
   * key, a taken Global key on a rename and a new key beyond the file's
   * {@link CATEGORY_URL_KEYS_PER_RUN_MAX}th are field errors and the rest applies; a taken Global key
   * on a new category refuses the file. A key write equal to the stored key is not sent, so a file
   * exported and imported unchanged writes no key and announces nothing.
   */
  async importCategories(rows: readonly CategoryImportRow[]): Promise<BulkImportReport> {
    if (rows.length === 0) return { imported: 0, errors: [] };
    // Ruling OQ-4a — before the Command: the rules at the addresses the file makes live, one
    // `rulesAtSources` call per channel for the whole file (nothing asked with url_redirects absent).
    const candidates = await this.#redirectShadowCandidates(rows);
    const rules =
      candidates.length === 0 || this.redirectShadows === undefined
        ? []
        : await rulesAtCategoryAddresses(this.redirectShadows, null, candidates.map((candidate) => candidate.address));
    const revalidator = this.scoped?.categoryRevalidator;
    const apply = () => this.#importCategories(rows);
    let report: BulkImportReport;
    try {
      report = revalidator ? await withDeferredCategoryRevalidation(revalidator, apply) : await apply();
    } catch (error) {
      if (error instanceof CategoryImportRefusal) return error.report;
      throw error;
    }
    if (report.imported > 0) this.scoped?.onImported?.();
    const warnings = shadowWarnings(report, candidates, rules);
    return warnings.length === 0 ? report : { ...report, warnings: [...(report.warnings ?? []), ...warnings] };
  }

  /**
   * Ruling OQ-4a (research R-19) — the redirect-shadow pre-flight of a categories file, read with no
   * lock before its Command: each row's category as the import matches it (by id, else by its
   * normalised slug, else one the file creates), its keys before and after the row, and the
   * addresses that become live with the cell that wrote each. A row the import would refuse is
   * skipped — the file then applies nothing, and warns about nothing. `[]` with `url_redirects`
   * absent: nothing is read.
   */
  async #redirectShadowCandidates(rows: readonly CategoryImportRow[]): Promise<FileShadowCandidate[]> {
    if (this.redirectShadows === undefined || !this.redirectShadows.isPresent() || !this.scoped) return [];
    const em = this.scoped.emFactory();
    const live = await em.execute<Array<{ id: string; slug: string }>>(
      `select "id"::text as "id", "slug" from "categories" where "deleted_at" is null`,
    );
    const slugById = new Map(live.map((category) => [category.id, category.slug]));
    const idBySlug = new Map(live.map((category) => [category.slug, category.id]));
    const channels = await this.categoryUrlKeys.channelList(em);
    const channelMap = new Map(channels.map((channel) => [channel.id, channel]));

    // The stored key rows of the existing categories the file names, read once.
    const named = new Set<string>();
    for (const row of rows) {
      const id = row.id !== undefined ? (slugById.has(row.id) ? row.id : undefined) : idBySlug.get(normaliseCategoryUrlKey(row.slug));
      if (id !== undefined) named.add(id);
    }
    const stored = new Map<string, KeyRowLike[]>();
    if (named.size > 0) {
      const keyRows = await em.execute<Array<{ category_id: string; sales_channel_id: string; language_code: string | null; key: string }>>(
        `select "category_id"::text, "sales_channel_id"::text, "language_code", "key" from "category_url_keys" where "category_id" = any(?::uuid[])`,
        [uuidArrayLiteral([...named])],
      );
      for (const row of keyRows) {
        stored.set(row.category_id, [...(stored.get(row.category_id) ?? []), { salesChannelId: row.sales_channel_id, languageCode: row.language_code, key: row.key }]);
      }
    }

    const state = new Map<string, { slug: string; rows: KeyRowLike[] }>();
    const out: FileShadowCandidate[] = [];
    for (const [index, row] of rows.entries()) {
      if (row.id !== undefined && !slugById.has(row.id)) continue;
      const slug = normaliseCategoryUrlKey(row.slug);
      const ident = row.id ?? idBySlug.get(slug) ?? `new:${slug}`;
      const existing = !ident.startsWith('new:');
      const before = state.get(ident) ?? (existing ? { slug: slugById.get(ident)!, rows: stored.get(ident) ?? [] } : null);
      // A new category's Global key is the row's slug; a row matched by id renames it.
      const base = before ?? { slug, rows: [] };
      const writes: Array<CategoryUrlKeyWrite & { column: string }> = [
        ...(existing && row.id !== undefined && slug !== base.slug ? [{ channelId: null, languageCode: null, key: slug, column: 'slug' }] : []),
        ...(row.urlKeys ?? []).map((write) => ({ channelId: write.channelId, languageCode: write.languageCode, key: write.key, column: keyColumnOf(write) })),
      ];
      if (!categoryUrlKeySchema.safeParse(slug).success) continue;
      const plan = planOrNull(base, writes, channelMap);
      if (plan === null) continue;
      const after = { slug: plan.slug, rows: plan.rows };
      for (const address of newlyLiveCategoryAddresses(before, after, channels)) {
        // The cell that put the key there: the most specific write of it covering the address, else
        // the Global key's own column (a new category, a rename).
        const covering = plan.writes
          .map((write, position) => ({ write, column: writes[position]!.column }))
          .filter(({ write }) => writeCovers(write, address))
          .sort((a, b) => specificity(b.write) - specificity(a.write));
        out.push({ index, column: covering[0]?.column ?? 'slug', address });
      }
      state.set(ident, after);
    }
    return out;
  }

  async #importCategories(rows: readonly CategoryImportRow[]): Promise<BulkImportReport> {
    const outcome = await this.commandBus.run<CategoryImportOutcome>({
      action: 'catalog.categories.import',
      objectType: 'category',
      // The run, not a row: a bulk command's `objectId` is the operation id.
      objectId: randomUUID(),
      run: async ({ em, actor }) => {
        // Issue #1999 — a row can move an existing category under a parent,
        // so the import takes the tree lock a move takes before it reads the
        // tree, and waits for a move in flight to commit.
        if (rows.some((row) => row.parentSlug !== undefined)) await lockCategoryTree(em, categoriesImportInProgress);
        // Live categories only: a soft-deleted one keeps its slug, which a live category may reuse.
        const existing = await em.find(Category, { deletedAt: null });
        const bySlug = new Map(existing.map((category) => [category.slug, category]));
        const byId = new Map(existing.map((category) => [category.id, category]));
        // Stored slugs are in the key grammar (the 214 upgrade); a row's is compared normalised.
        const slugOf = (raw: string) => normaliseCategoryUrlKey(raw);

        // Pass one — validate every row against the index, adding each row's own
        // slug as it goes, so a parent introduced earlier in the same file
        // resolves and one introduced later does not.
        const errors: BulkImportRowError[] = [];
        const known = new Set(bySlug.keys());
        for (const [index, row] of rows.entries()) {
          if (row.id !== undefined && !(isUuidShape(row.id) && byId.has(row.id))) {
            errors.push({ index, reason: `unknown id: ${row.id}` });
          }
          if (!categoryUrlKeySchema.safeParse(slugOf(row.slug)).success) {
            errors.push({
              index,
              reason: `${ERROR_CODES.VALIDATION_FAILED}: slug "${row.slug}" is not a URL key — lower-case words joined by hyphens, at most 160 characters`,
              code: ERROR_CODES.VALIDATION_FAILED,
            });
          }
          if (row.parentSlug != null && row.parentSlug !== '' && !known.has(slugOf(row.parentSlug))) {
            errors.push({ index, reason: `unknown parent_slug: ${row.parentSlug}` });
          }
          known.add(slugOf(row.slug));
        }
        // Issue #2657 — the parent links the file leaves, applied over the tree
        // read under the lock, must form no cycle: each row whose link closes
        // one is refused as a move would be. Still pass one, so a file with
        // a cycle applies nothing, like a file with any other rejected row.
        for (const index of await rowsClosingACycle(existing, rows)) {
          const row = rows[index]!;
          errors.push({
            index,
            reason: `${ERROR_CODES.CATEGORY_MOVE_CYCLE}: parent_slug ${row.parentSlug} would make ${row.slug} its own ancestor`,
            code: ERROR_CODES.CATEGORY_MOVE_CYCLE,
          });
        }
        errors.sort((a, b) => a.index - b.index);
        if (errors.length > 0) {
          return { result: { report: { imported: 0, errors }, createdIds: [] }, skipAudit: true };
        }

        // Pass two — plan. Each row's category: by id, else by slug — an existing one, or one an
        // earlier row of the file creates (a second row naming it updates it). The slug index the
        // parents resolve through carries the file's renames and its new categories, so a child may
        // name its parent by the slug the file gives it.
        type Planned = { index: number; row: CategoryImportRow; slug: string; target: Category | null; createdId: string | null };
        const plans: Planned[] = [];
        const createdBySlug = new Map<string, string>();
        const parentIdBySlug = new Map([...bySlug].map(([slug, category]) => [slug, category.id]));
        for (const [index, row] of rows.entries()) {
          const slug = slugOf(row.slug);
          const target = row.id !== undefined ? byId.get(row.id)! : (bySlug.get(slug) ?? null);
          if (target) {
            parentIdBySlug.set(slug, target.id);
            plans.push({ index, row, slug, target, createdId: null });
            continue;
          }
          const createdId = createdBySlug.get(slug) ?? randomUUID();
          createdBySlug.set(slug, createdId);
          parentIdBySlug.set(slug, createdId);
          plans.push({ index, row, slug, target: null, createdId });
        }
        const parentIdOf = (row: CategoryImportRow): string | null =>
          row.parentSlug == null || row.parentSlug === '' ? null : (parentIdBySlug.get(slugOf(row.parentSlug)) ?? null);

        // A refusal found only now (under the writer's locks) refuses the file: thrown, so the bus
        // rolls back what the run wrote.
        const refuse = (index: number, reason: string, code?: string): never => {
          throw new CategoryImportRefusal({ imported: 0, errors: [{ index, reason, ...(code !== undefined ? { code } : {}) }] });
        };

        // Review of PR #2797 — the file's key locks are bounded. Past CATEGORY_URL_KEY_LOCKS_MAX
        // (an upper bound, before any category key lock), the file takes the category key namespace
        // exclusively, first, so it never upgrades a shared hold, and the writer locks no key one by
        // one; otherwise the writer takes the namespace shared and each key, as any single write does.
        const namespace =
          (await categoryKeyLockBound(em, plans)) > CATEGORY_URL_KEY_LOCKS_MAX ? await this.categoryUrlKeys.lockNamespace(em) : undefined;

        // Pass three — the new categories with their Global keys, in one writer call (one lock pass,
        // one read, one flush): a taken key is the row error of the first row naming it.
        const firstCreate = new Map<string, Planned>();
        for (const plan of plans) if (plan.createdId !== null && !firstCreate.has(plan.slug)) firstCreate.set(plan.slug, plan);
        const created = new Map<string, Category>();
        try {
          const categories = await this.categoryUrlKeys.createCategories(
            em,
            [...firstCreate.values()].map(({ row, slug, createdId }) => {
              const parentId = parentIdOf(row);
              const init: CategoryInit = {
                id: createdId!,
                ...(parentId !== null ? { parentCategoryId: parentId } : {}),
                sortOrder: row.sortOrder ?? 0,
                name: row.name ?? {},
                ...(row.isActive !== undefined ? { isActive: row.isActive } : {}),
              };
              return { init, slug };
            }),
            { ...(namespace ? { namespace } : {}) },
          );
          for (const category of categories) created.set(category.id, category);
        } catch (error) {
          // A switched-off owner is the run's answer, never this row's (`check:port-catches`).
          rethrowIfModuleDisabled(error);
          if (!(error instanceof HttpError)) throw error;
          rethrowIfFileWide(error);
          const details = error.details as { conflicts?: Array<{ key: string }> } | undefined;
          const at = [...firstCreate.values()].find((plan) => details?.conflicts?.some((conflict) => conflict.key === plan.slug));
          refuse(at?.index ?? [...firstCreate.values()][0]!.index, `${error.code}: ${error.message}`, error.code);
        }

        // The stored key rows of the categories whose rows carry scoped keys, to send only the writes
        // that change something.
        const keyed = plans.flatMap((plan) => (plan.target && plan.row.urlKeys && plan.row.urlKeys.length > 0 ? [plan.target.id] : []));
        const ownKeys = new Map<string, CategoryKeySnapshot['rows']>();
        for (const own of keyed.length === 0 ? [] : await em.find(CategoryUrlKey, { categoryId: { $in: [...new Set(keyed)] } })) {
          ownKeys.set(own.categoryId, [
            ...(ownKeys.get(own.categoryId) ?? []),
            { salesChannelId: own.salesChannelId, languageCode: own.languageCode ?? null, key: own.key },
          ]);
        }

        // Pass four — in file order, each row's key writes through the writer (integration mode),
        // then its other fields.
        const fieldErrors: NonNullable<BulkImportReport['fieldErrors']> = [];
        /** Keys written and skipped, and how many of the written ones were new (the file's limit counts these). */
        const keyCounts = { written: 0, skipped: 0, fresh: 0 };
        /** Category id → whether its Global key changed, for every category whose keys changed. */
        const touched = new Map<string, boolean>();
        /**
         * What each existing category the file names held before it, for the comparison after the rows;
         * `null` once somebody else is found to have changed it meanwhile (issue #3326).
         */
        const heldBefore = new Map<Category, string | null>(plans.flatMap(({ target }) => (target ? [[target, announcedFields(target)] as const] : [])));
        const keyOptions = () => ({
          mode: 'integration' as const,
          limit: Math.max(0, CATEGORY_URL_KEYS_PER_RUN_MAX - keyCounts.fresh),
          ...(namespace ? { namespace } : {}),
        });
        const record = (index: number, writes: readonly RowKeyWrite[], outcomes: readonly CategoryUrlKeyWriteOutcome[]) => {
          outcomes.forEach((outcome, position) => {
            if (outcome.written) {
              keyCounts.written += 1;
              if (outcome.key !== null) keyCounts.fresh += 1;
              return;
            }
            keyCounts.skipped += 1;
            fieldErrors.push({ index, column: keyColumnOf(writes[position]!), code: keyRefusalCode(outcome) });
          });
        };

        for (const plan of plans) {
          const { index, row, slug } = plan;
          const category = plan.target ?? created.get(plan.createdId!)!;
          const state: CategoryKeySnapshot = { slug: category.slug, rows: ownKeys.get(category.id) ?? [] };
          // A created category already holds its slug; a second row naming it by slug cannot rename it.
          const writes = changedKeyWrites(state, plan.target ? slug : category.slug, row.urlKeys ?? []);
          if (writes.length > 0) {
            // Keys first: the writer re-reads the category under its lock, so the row's other fields
            // are assigned after it.
            const held = announcedFields(category);
            let effects;
            try {
              effects = await this.categoryUrlKeys.lockAndCheck(em, category.id, writes, keyOptions());
            } catch (error) {
              rethrowIfModuleDisabled(error);
              if (!(error instanceof HttpError)) throw error;
              rethrowIfFileWide(error);
              return refuse(index, `${error.code}: ${error.message}`, error.code);
            }
            record(index, writes, effects.outcomes);
            // The re-read differs: a save landed after the file was read, so what the file held then
            // no longer tells whether it changes the category. It is announced whatever the rows do.
            if (heldBefore.has(category) && announcedFields(category) !== held) heldBefore.set(category, null);
            if (effects.changed) touched.set(category.id, (touched.get(category.id) ?? false) || effects.slugChanged);
            // A later row naming the category reads its keys as this row left them.
            ownKeys.set(
              category.id,
              effects.after.urlKeys.map((own) => ({ salesChannelId: own.channelId, languageCode: own.languageCode, key: own.key })),
            );
          }
          // The row that created the category set its fields; any other row updates them.
          if (plan.target || plan !== firstCreate.get(slug)) {
            if (row.parentSlug !== undefined) category.parentCategoryId = parentIdOf(row);
            if (row.sortOrder !== undefined) category.sortOrder = row.sortOrder;
            if (row.name !== undefined) category.name = { ...category.name, ...row.name };
            if (row.isActive !== undefined) category.isActive = row.isActive;
          }
        }
        const rowIds = plans.map((plan) => plan.target?.id ?? plan.createdId!);
        const createdIds = [...created.keys()];
        await em.flush();

        // Issue #2428 — bound on this `em`, inside the run, as `category.create`
        // does: the membership writer enlists in the open transaction, so a
        // bind that fails rolls the whole import back and a retry creates and
        // binds again. An existing category the file names is bound too when it
        // is in no channel (a category an earlier, post-commit bind missed);
        // `bindToDefaultIfEmpty` leaves one that has a channel as it is.
        //
        // Issue #2680 (ruling (a)) — a category this run creates under a parent first takes
        // the parent's channels, as `category.create` does. Parents go first, so a child of a
        // category created earlier in the file copies what that parent was just given.
        if (this.salesChannelMembership) {
          const membershipOptions = { em, actorAdminUserId: actor.actorAdminUserId };
          const bound = new Set<string>();
          const bindCreated = async (id: string): Promise<void> => {
            if (bound.has(id)) return;
            bound.add(id);
            const parentId = created.get(id)?.parentCategoryId ?? null;
            if (parentId !== null) {
              if (created.has(parentId)) await bindCreated(parentId);
              await this.salesChannelMembership!.copyMemberships('category', parentId, id, membershipOptions);
            }
            await this.salesChannelMembership!.bindToDefaultIfEmpty('category', id, membershipOptions);
          };
          for (const id of createdIds) await bindCreated(id);
          for (const id of [...new Set(rowIds)]) {
            if (bound.has(id)) continue;
            bound.add(id);
            await this.salesChannelMembership.bindToDefaultIfEmpty('category', id, membershipOptions);
          }
        }

        const payloadOf = (categoryId: string) => ({ eventId: randomUUID(), occurredAt: new Date().toISOString(), categoryId });
        // Issue #3319 — `category.created.v1` once per category the file created, as
        // `category.create` announces it. Later rows on it are part of the creation. Like every
        // event here it is buffered by the bus to the commit.
        for (const categoryId of createdIds) this.scoped?.eventBus?.emit('category.created.v1', payloadOf(categoryId));
        // Feature 214 (`contracts/ports-and-events.md` §5) — once per category whose keys changed;
        // `category.updated.v1` too beside a Global key change.
        for (const [categoryId, slugChanged] of touched) {
          this.scoped?.eventBus?.emit('category.url_keys.updated.v1', payloadOf(categoryId));
          if (slugChanged) this.scoped?.eventBus?.emit('category.updated.v1', payloadOf(categoryId));
        }
        // Issue #3312 — and `category.updated.v1` once per existing category whose name, parent,
        // order or visibility the file changed, as an edit in the admin panel announces it. Compared
        // with what the category held before the first row, so a row that changes nothing is silent;
        // a category somebody else saved during the run is always announced (issue #3326).
        for (const [category, before] of heldBefore) {
          if (touched.get(category.id) === true || announcedFields(category) === before) continue;
          this.scoped?.eventBus?.emit('category.updated.v1', payloadOf(category.id));
        }

        return {
          result: { report: { imported: rows.length, errors: [], ...(fieldErrors.length > 0 ? { fieldErrors } : {}) }, createdIds },
          after: {
            rows: rows.length,
            created: createdIds.length,
            updated: rows.length - createdIds.length,
            ...(keyCounts.written + keyCounts.skipped > 0 ? { urlKeys: { written: keyCounts.written, skipped: keyCounts.skipped } } : {}),
          },
        };
      },
    });

    return outcome.report;
  }

  /** Feature 214 — every live category's own Channel and Channel × language keys (the categories export). */
  async exportCategoryUrlKeys(): Promise<CategoryUrlKeyExportRow[]> {
    if (!this.scoped) throw new Error('CatalogBulkImportService: the categories export needs an entity manager.');
    const rows = await this.scoped.emFactory().execute<
      Array<{ category_id: string; sales_channel_id: string; language_code: string | null; key: string }>
    >(
      `select k."category_id"::text, k."sales_channel_id"::text, k."language_code", k."key"
         from "category_url_keys" k join "categories" c on c."id" = k."category_id"
        where c."deleted_at" is null
        order by k."category_id", k."sales_channel_id", k."language_code" nulls first`,
    );
    return rows.map((row) => ({ categoryId: row.category_id, channelId: row.sales_channel_id, languageCode: row.language_code, key: row.key }));
  }

  /**
   * Feature 174 (T084; `contracts/import-profiles-and-csv.md` §2) — per product: each row applies
   * in its own Command `product.scoped_values.import` (the connector port's planner and writers,
   * `scoped-values-import.ts`), so a failing row leaves the others applied. An unknown SKU, a
   * (field, scope) named twice in a row, or a refusal of the whole product (`404`) is a row error;
   * each refused cell a field error under its column, the row's other cells applying. The
   * legacy `status` column writes the Global status, `visibility` the Global audience's visibility.
   * `imported` counts the rows not every cell of which was refused. A row error's `reason` is
   * `<CODE>: <message>` for a refusal of the whole product, which the admin labels by its code; a
   * field rule's refusal also carries `code` and the rule's `details[]` (D-300.93, `ruleRefusalOf`).
   * `dryRun` plans every row the same way and writes nothing; it asks the field-rule check the
   * Command would run (D-300.95, `CommandBus.checkFieldRules`), so a row a rule refuses gets the
   * same row error, `code` and `details` included, as on the real run.
   *
   * Spec 216 (FR-005, FR-061, FR-062; `contracts/products-csv-seo.md` §2a) — `seo:<field>` cells are
   * written only with `writeSeo`, through `seo`'s write port inside the row's Command; with `seo`
   * absent they are refused `not_supported` and the rest applies. Before any row is planned, every SEO
   * cell of the call is checked **once** (`seoProductMetaWritePort.checkCells`), the same in the dry
   * run and the run: a refused cell is a field error with the check's code as text, the row's other
   * cells applying. `writeSeo` is not on `CatalogBulkImportPort` yet (PR-1 step B adds it), so no
   * caller of the port passes it: until then the products file writes no SEO value.
   */
  async importProducts(rows: readonly ProductImportRow[], options: { dryRun?: boolean; writeSeo?: boolean } = {}): Promise<BulkImportReport> {
    if (rows.length === 0) return { imported: 0, errors: [] };
    const scoped = this.#requireScoped();
    const em = scoped.emFactory();
    // Issue #693 — live rows only: a deleted product may share its SKU with the live one.
    const products = await em.find(
      Product,
      { sku: { $in: [...new Set(rows.map((row) => row.sku))] }, deletedAt: null },
      { fields: ['id', 'sku'] },
    );
    const idBySku = new Map(products.map((product) => [product.sku, product.id]));
    const seoAnswers = await this.#checkSeoCells(rows, idBySku, options.writeSeo === true, scoped.importDeps);

    const errors: BulkImportRowError[] = [];
    const fieldErrors: NonNullable<BulkImportReport['fieldErrors']> = [];
    let imported = 0;
    for (const [index, row] of rows.entries()) {
      const productId = idBySku.get(row.sku);
      // The import creates no product: a flat sheet carries no attribute set, no type and no slug.
      if (productId === undefined) {
        errors.push({ index, reason: `unknown sku: ${row.sku}` });
        continue;
      }
      const cells: ProductImportCell[] = [...(row.cells ?? [])];
      if (row.status !== undefined) cells.push({ scope: { level: 'global' }, field: 'status', op: { op: 'set', value: row.status }, column: 'status' });
      const duplicate = firstDuplicateCell(cells);
      if (duplicate !== null) {
        errors.push({ index, reason: `${columnOf(cells[duplicate]!)}: the same field and scope twice in one row` });
        continue;
      }
      const extras = row.visibility !== undefined ? { visibility: row.visibility } : undefined;
      const seo = seoAnswers === undefined ? undefined : { answers: seoAnswers.get(index) ?? new Map() };
      try {
        const result = options.dryRun
          ? await planScopedImport(this.commandBus, scoped.emFactory(), scoped.importDeps, productId, cells, extras, seo)
          : await runScopedImport(this.commandBus, scoped.importDeps, productId, cells, {
              source: 'import_export',
              path: 'import',
              ...(extras ? { extras } : {}),
              ...(seo ? { seo } : {}),
            });
        // The catalog's refusals and the SEO check's, in the row's cell order.
        const refusals: Array<{ index: number; code: string }> = [...result.refused, ...(result.seoRefused ?? [])].sort((a, b) => a.index - b.index);
        for (const refusal of refusals) {
          fieldErrors.push({ index, column: columnOf(cells[refusal.index]!), code: refusal.code });
        }
        const urlKeyCells = cells.filter((cell) => cell.field === 'urlKey' && !result.refused.some((r) => cells[r.index] === cell));
        let takenUrlKeys = 0;
        result.urlKeys.forEach((outcome, position) => {
          if (outcome.written) return;
          takenUrlKeys += 1;
          fieldErrors.push({ index, column: columnOf(urlKeyCells[position]!), code: ERROR_CODES.URL_KEY_TAKEN });
        });
        // A row counts as imported unless every one of its cells was refused (a field error each):
        // a cell that writes what the scope already holds is not a refusal, so an unchanged
        // re-import still counts its rows (`contracts/import-profiles-and-csv.md` §2.3).
        if (cells.length - refusals.length - takenUrlKeys > 0 || extras !== undefined) imported += 1;
      } catch (error) {
        // Spec 202 T070 — a closed `productRuleGovernancePort` gate (resolved while present) is
        // the run's failure, never one row's error.
        rethrowIfModuleDisabled(error);
        if (!(error instanceof HttpError)) throw error;
        errors.push(
          error.code === ERROR_CODES.FIELD_RULE_VIOLATION
            ? ruleRefusalOf(index, error, cells)
            : { index, reason: `${error.code}: ${error.message}` },
        );
      }
    }
    if (!options.dryRun && imported > 0) {
      this.scoped?.onImported?.();
      await this.scoped?.requestTableMaintenance?.();
    }
    return { imported, errors, ...(fieldErrors.length > 0 ? { fieldErrors } : {}) };
  }

  /**
   * Feature 174 (T084; `contracts/import-profiles-and-csv.md` §3; FR-043, FR-114) — the scoped
   * columns of a products export: `name`, `description`, `status`, `urlKey` and every
   * `attribute:<key>` at C and C×L, one column per (field, scope) at which any product holds an own
   * value there, and each product's own values. Orphans (a channel the product left, a language
   * the channel dropped, a level the attribute's scope set no longer has) are not exported: a
   * re-import of the file must write nothing.
   *
   * Not paged (C2/C3 code review note): the products export is one in-memory file. Its adapter
   * reads every product (`catalogProducts.listAll()`) and needs the whole column set for the
   * header before it writes the first row, so paging this read alone would bound nothing. The
   * export's memory is bounded when the file itself streams, which is a follow-up of its own.
   *
   * Spec 216 (`contracts/ports.md` §4; FR-015 – FR-017, FR-060, FR-064) — and, while `seo` is present,
   * each product's own SEO values from `seoMetaOverrideReadPort` (read in pages of 1 000): Global ones
   * under `globalColumns`, scoped ones under `seoScopedColumns`, both ordered by the column table's
   * position and never in `columns`. Only a value whose key has a table row is exported; orphans are
   * left out by the same membership rule as the catalog values. `columns: 'catalog'` reads no SEO,
   * `columns: 'seo'` answers SEO only.
   */
  async exportScopedValues(options: { columns?: 'all' | 'catalog' | 'seo' } = {}): Promise<ScopedValuesExport> {
    const scoped = this.#requireScoped();
    if (!this.salesChannelMembership) throw new Error('CatalogBulkImportService: the export needs the channel-membership accessor.');
    const want = options.columns ?? 'all';
    const withCatalog = want !== 'seo';
    const seoRead = want !== 'catalog' && this.scoped?.seoRead?.isPresent() ? this.scoped.seoRead : undefined;
    const em = scoped.emFactory();
    const [channels, overrides, channelRows, languageRows, keys, attributes] = await Promise.all([
      em.find(SalesChannel, {}, { orderBy: { code: 'asc' } }),
      withCatalog ? em.find(ProductValueOverride, {}) : [],
      withCatalog ? em.find(ProductChannelScope, {}) : [],
      withCatalog ? em.find(ProductChannelLanguageScope, {}) : [],
      withCatalog ? em.find(ProductUrlKey, {}) : [],
      withCatalog ? scoped.importDeps.listAttributes() : [],
    ]);
    const levelsOf = new Map<string, readonly string[]>([
      ['name', ['G', 'C', 'CL']],
      ['description', ['G', 'C', 'CL']],
      ['status', ['G', 'C', 'CL']],
      ['urlKey', ['G', 'C', 'CL']],
      ['minOrderQuantity', ['G', 'C']],
      ['returnable', ['G', 'C']],
      ...attributes.map((attribute) => [`attribute:${attribute.key}`, attribute.scopeLevels] as const),
    ]);
    const cells: Array<{ productId: string; field: string; channelId: string; languageCode: string | null; value: ScopedExportValue }> = [];
    const own = (v: unknown): ScopedExportValue =>
      v === null || v === undefined
        ? { kind: 'empty' }
        : typeof v === 'string'
          ? { kind: 'text', text: v }
          : { kind: 'value', value: v as number | boolean | string[] };
    for (const row of overrides) {
      const field = isSystemAttributeKey(row.attributeKey) ? row.attributeKey : `attribute:${row.attributeKey}`;
      cells.push({ productId: row.productId, field, channelId: row.channelId, languageCode: row.languageCode ?? null, value: own(row.value?.v) });
    }
    const at = (row: { productId: string; salesChannelId: string }, field: string, value: ScopedExportValue, languageCode: string | null = null) =>
      cells.push({ productId: row.productId, field, channelId: row.salesChannelId, languageCode, value });
    for (const row of channelRows) {
      if (row.status != null) at(row, 'status', { kind: 'text', text: row.status });
      if (row.minOrderQuantityOverridden) at(row, 'minOrderQuantity', own(row.minOrderQuantity ?? null));
      if (row.returnable != null) at(row, 'returnable', { kind: 'value', value: row.returnable });
    }
    for (const row of languageRows) at(row, 'status', { kind: 'text', text: row.status }, row.languageCode);
    for (const row of keys) at(row, 'urlKey', { kind: 'text', text: row.key }, row.languageCode);

    // Spec 216 — the SEO values, by table row: a key the table has no row for is not the file's.
    const seoTable = seoRead ? (seoRead.columns ?? SEO_PRODUCT_FILE_COLUMNS) : [];
    const seoColumnOf = new Map(seoTable.map((column) => [column.field, column]));
    const seoCells: Array<{ productId: string; column: SeoFileColumn; channelId: string | null; languageCode: string | null; value: ScopedExportValue }> = [];
    if (seoRead) {
      const port = seoRead.port();
      let cursor: string | null = null;
      do {
        const page: Awaited<ReturnType<SeoMetaOverrideReadPort['listProductOverrides']>> = await port.listProductOverrides(cursor, 1_000);
        for (const row of page.rows) {
          for (const [key, stored] of Object.entries(row.values)) {
            const column = seoColumnOf.get(key);
            if (!column || !('own' in stored)) continue;
            const value: ScopedExportValue = typeof stored.own === 'string' ? { kind: 'text', text: stored.own } : { kind: 'empty' };
            seoCells.push({ productId: row.productId, column, channelId: row.channelId, languageCode: row.languageCode, value });
          }
        }
        cursor = page.next;
      } while (cursor !== null);
    }

    const productIds = [...new Set([...cells, ...seoCells.filter((cell) => cell.channelId !== null)].map((cell) => cell.productId))];
    const members = new Map<string, Set<string>>();
    for (const channel of channels) {
      members.set(channel.id, new Set(productIds.length === 0 ? [] : await this.salesChannelMembership.filterEntityIdsInChannel(channel.id, 'product', productIds)));
    }
    const channelById = new Map(channels.map((channel) => [channel.id, { code: channel.code, languages: toScopeChannel(channel).languages }]));
    /** The channel's own spelling of a scope's language; `undefined` for an orphan (left, dropped, unknown). */
    const scopeOf = (productId: string, channelId: string, languageCode: string | null) => {
      const channel = channelById.get(channelId);
      if (!channel || !members.get(channelId)?.has(productId)) return undefined;
      const language = languageCode === null ? null : channel.languages.find((code) => sameLanguage(code, languageCode));
      return language === undefined ? undefined : { channel, languageCode: language };
    };
    const values: ScopedValuesExport['values'] = {};
    const used = new Map<string, ScopedValuesExport['columns'][number]>();
    for (const cell of cells) {
      const scope = scopeOf(cell.productId, cell.channelId, cell.languageCode);
      if (!scope) continue;
      const levels = levelsOf.get(cell.field);
      if (!levels || !levels.includes(cell.languageCode === null ? 'C' : 'CL')) continue;
      const column = scopedColumn(cell.field, scope.channel.code, scope.languageCode);
      used.set(column, { field: cell.field as FieldPath, channelId: cell.channelId, channelCode: scope.channel.code, languageCode: scope.languageCode });
      (values[cell.productId] ??= {})[column] = cell.value;
    }
    const languageRank = (channelId: string, languageCode: string | null) =>
      languageCode === null ? -1 : (channelById.get(channelId)?.languages ?? []).indexOf(languageCode);
    const RANK = ['name', 'description', 'status', 'urlKey', 'minOrderQuantity', 'returnable'];
    const fieldRank = (field: string) => (RANK.includes(field) ? RANK.indexOf(field) : RANK.length);
    const columns = [...used.values()].sort(
      (a, b) =>
        fieldRank(a.field) - fieldRank(b.field) ||
        a.field.localeCompare(b.field) ||
        a.channelCode.localeCompare(b.channelCode) ||
        languageRank(a.channelId, a.languageCode) - languageRank(b.channelId, b.languageCode),
    );
    if (!seoRead) return { columns, values };

    const globalUsed = new Map<string, SeoFileColumn>();
    const scopedUsed = new Map<string, { column: SeoFileColumn; entry: NonNullable<ScopedValuesExport['seoScopedColumns']>[number] }>();
    for (const cell of seoCells) {
      if (cell.channelId === null) {
        // Global holds no language: a row with a language and no channel is not a scope of the file.
        if (cell.languageCode !== null) continue;
        globalUsed.set(cell.column.column, cell.column);
        (values[cell.productId] ??= {})[cell.column.column] = cell.value;
        continue;
      }
      const scope = scopeOf(cell.productId, cell.channelId, cell.languageCode);
      if (!scope) continue;
      const key = scopedColumn(cell.column.column, scope.channel.code, scope.languageCode);
      scopedUsed.set(key, {
        column: cell.column,
        entry: { field: cell.column.column as SeoColumnFamily, channelId: cell.channelId, channelCode: scope.channel.code, languageCode: scope.languageCode },
      });
      (values[cell.productId] ??= {})[key] = cell.value;
    }
    const globalColumns = [...globalUsed.values()]
      .sort((a, b) => a.position - b.position)
      .map((column) => ({ field: column.column as SeoColumnFamily }));
    const seoScopedColumns = [...scopedUsed.values()]
      .sort(
        (a, b) =>
          a.column.position - b.column.position ||
          a.entry.channelCode.localeCompare(b.entry.channelCode) ||
          languageRank(a.entry.channelId, a.entry.languageCode) - languageRank(b.entry.channelId, b.entry.languageCode),
      )
      .map(({ entry }) => entry);
    return { columns, values, globalColumns, seoScopedColumns };
  }

  /**
   * Spec 216 (FR-061, FR-062; `contracts/ports.md` §11.3) — the check step of a products call: every
   * SEO cell of every row whose product exists and whose family the column table holds, in **one**
   * `checkCells` call, before any row is planned. Answers by row index, then by the cell's index in
   * the row. `undefined` without `writeSeo` or with `seo` not effectively present: the planner then
   * refuses every SEO cell `not_supported`. A call with no such cell asks nothing.
   */
  async #checkSeoCells(
    rows: readonly ProductImportRow[],
    idBySku: ReadonlyMap<string, string>,
    writeSeo: boolean,
    deps: ScopedImportDeps,
  ): Promise<Map<number, SeoImportAnswers> | undefined> {
    if (!writeSeo || !deps.seo?.isPresent()) return undefined;
    const checks: SeoProductCellCheck[] = [];
    const positions: Array<{ row: number; cell: number }> = [];
    for (const [row, { sku, cells }] of rows.entries()) {
      const productId = idBySku.get(sku);
      if (productId === undefined) continue;
      for (const [index, cell] of (cells ?? []).entries()) {
        const field = seoColumnField(cell.field);
        if (field === null) continue;
        checks.push({ productId, scope: cell.scope, field, op: cell.op as ScopedWriteOp<string> });
        positions.push({ row, cell: index });
      }
    }
    const answers = new Map<number, Map<number, SeoCellCheckAnswer>>();
    if (checks.length === 0) return answers;
    const outcomes = await deps.seo.port().checkCells({ cells: checks });
    positions.forEach(({ row, cell }, position) => {
      let byCell = answers.get(row);
      if (!byCell) answers.set(row, (byCell = new Map()));
      const outcome = outcomes[position];
      if (outcome !== undefined) byCell.set(cell, outcome);
    });
    return answers;
  }

  #requireScoped(): { emFactory: () => EntityManager; importDeps: ScopedImportDeps } {
    if (!this.scoped?.importDeps) throw new Error('CatalogBulkImportService: the scoped import is not wired.');
    return { emFactory: this.scoped.emFactory, importDeps: this.scoped.importDeps };
  }
}

/**
 * Issue #2657 — the indexes of the rows whose parent link closes a cycle in the
 * tree the whole file leaves: `existing` with every row's link applied, in
 * order, the way pass two applies them. A slug named by several rows is judged
 * by the last row that sets its parent, since that is the link written; a cycle
 * a later row undoes is no cycle. A parent the file does not know yet is left
 * out (that row is already refused as an unknown parent). Each link is checked
 * with {@link closesCategoryCycle}, the walk a move is refused by.
 */
async function rowsClosingACycle(existing: readonly Category[], rows: readonly CategoryImportRow[]): Promise<number[]> {
  const parentOf = new Map<string, string | null>(existing.map((category) => [category.id, category.parentCategoryId ?? null]));
  // Slug to node, as pass two's `bySlug` resolves it; a row that creates a
  // category gets a key no id can take.
  const nodeOf = new Map<string, string>(existing.map((category) => [category.slug, category.id]));
  const linkedBy = new Map<string, number>();
  for (const [index, row] of rows.entries()) {
    const parentNode = row.parentSlug == null || row.parentSlug === '' ? null : (nodeOf.get(row.parentSlug) ?? null);
    let node = nodeOf.get(row.slug);
    if (node === undefined) {
      node = `new:${row.slug}`;
      nodeOf.set(row.slug, node);
    } else if (row.parentSlug === undefined) {
      continue;
    }
    parentOf.set(node, parentNode);
    linkedBy.set(node, index);
  }

  const closing: number[] = [];
  for (const [node, index] of linkedBy) {
    const parentNode = parentOf.get(node) ?? null;
    if (parentNode !== null && (await closesCategoryCycle(node, parentNode, (id) => parentOf.get(id) ?? null))) {
      closing.push(index);
    }
  }
  return closing.sort((a, b) => a - b);
}

/**
 * `specs/193-admin-form-extensions/` D-300.93 — the row error of a row a field rule refused: the
 * rule's `details[]` (path, code, params), each with the file column of the one cell of the row
 * that maps to its path (the path itself, or the core key a slot was projected onto). Where no cell
 * or several cells map (one field at two scopes), the column is left out rather than guessed. Not a
 * field error: the rule discarded the row's whole Command, so nothing of the row applied.
 */
/**
 * The writer's lock waits that refuse a categories file as a whole, never one row's error (coordinator
 * ruling after PR #2809): a smaller file that waited out the namespace, which a single write answers
 * `CATEGORY_URL_KEYS_IMPORT_IN_PROGRESS`, is refused `CATEGORIES_IMPORT_IN_PROGRESS` like a large
 * file; a row or key lock that ran out, `CATEGORY_URL_KEY_WRITE_CONTENDED`, is thrown as it is. The
 * thrown error rolls back what the run wrote, and the import answers no report.
 */
function rethrowIfFileWide(error: HttpError): void {
  if (error.code === ERROR_CODES.CATEGORY_URL_KEYS_IMPORT_IN_PROGRESS) throw categoriesImportInProgress();
  if (error.code === ERROR_CODES.CATEGORY_URL_KEY_WRITE_CONTENDED) throw error;
}

function ruleRefusalOf(index: number, error: HttpError, cells: readonly ProductImportCell[]): BulkImportRowError {
  const entries = Array.isArray(error.details) ? (error.details as unknown[]) : [];
  const details: BulkImportRowErrorDetail[] = [];
  for (const entry of entries) {
    if (typeof entry !== 'object' || entry === null) continue;
    const { path, code, params, projectedOnto } = entry as Record<string, unknown>;
    if (typeof path !== 'string' || typeof code !== 'string') continue;
    const columns = new Set(
      cells.filter((cell) => cell.field === path || (typeof projectedOnto === 'string' && cell.field === projectedOnto)).map(columnOf),
    );
    details.push({
      path,
      code,
      ...(typeof params === 'object' && params !== null ? { params: { ...(params as Record<string, unknown>) } } : {}),
      ...(columns.size === 1 ? { column: [...columns][0]! } : {}),
    });
  }
  return { index, reason: `${error.code}: ${error.message}`, code: ERROR_CODES.FIELD_RULE_VIOLATION, details };
}

/** A cell's file column: the caller's, else `<field>@<scope>`. */
function columnOf(cell: ProductImportCell): string {
  if (cell.column) return cell.column;
  if (cell.scope.level === 'global') return cell.field;
  return cell.scope.level === 'channel' ? `${cell.field}@${cell.scope.channelId}` : `${cell.field}@${cell.scope.channelId}/${cell.scope.languageCode}`;
}
