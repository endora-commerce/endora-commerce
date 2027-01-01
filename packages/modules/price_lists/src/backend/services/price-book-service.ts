import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  bookProductRowsWriteSchema,
  priceBookRowsWriteSchema,
  priceBookSelectionKind,
  type AdminProductVisibilityScope,
  type BasePricesWrite,
  type PriceBook,
  type BookProductRows,
  type PriceBookAudience,
  type PriceBookCreate,
  type PriceBookDuplicate,
  type PriceBookPatchRequest,
  type PriceBookRowBatch,
  type PriceBookRowError,
  type PriceBookRowsDryRun,
  type PriceBookRowsWriteResult,
  isUuidShape,
} from '@endora-commerce/contracts';
import type { CommandActor, CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { SalesChannel, type SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import { PriceList } from '../entities/price-list.entity.js';
import { PriceListAudienceMember } from '../entities/price-list-audience-member.entity.js';
import { PriceListMatrixEntry } from '../entities/price-list-matrix-entry.entity.js';
import { multiplySignedAmount } from './matrix-decimal.js';
import { planBasePriceRows, type PlannedRow, type RuleIssue } from './price-book-rules.js';
import {
  batchNeeds,
  diffRowOf,
  normaliseCategoryPath,
  parseBatchRows,
  planBatch,
  touchedSelections,
  type BatchLookups,
  type StoredRow,
} from './price-book-batch.js';
import type { PriceBookReads } from './price-book-reads.js';
import { narrowsProducts, SYSTEM_PRODUCT_SCOPE, type PriceBookProductVisibility } from './admin-product-visibility.js';
import {
  assertBookTakesModuleRows,
  bookProductRowsOf,
  expressibleByPort,
  planBookProductRows,
  rowValueLines,
  writePathOf,
} from './price-book-row-write.js';
import { baseRowChanges, createdHeaderValues, headerValueChange, recordValueChange } from './price-book-value-changes.js';
import { bookAuditSnapshot, rowCountsAuditState, rowsChanged } from './price-book-audit-state.js';
import { reconcileProductLines, syncProductLines } from './price-book-product-lines.js';
import {
  audienceKindWritable,
  bookVisible,
  bookWritable,
  organizationInScope,
  type PriceBookScope,
} from './price-book-scope.js';
import type { PriceListTargetReads } from './price-list-service.js';
import {
  inOneOnly,
  isLiveStatus,
  marksOf,
  storedSelections,
  type BookTiming,
  type RowSelection,
  type SurfaceBookFacts,
  type SurfaceChange,
} from './surface-change.js';
import { databaseClock } from './database-clock.js';
import { pgArray } from './sql-array.js';

/**
 * The price-book write service — feature 160 (D-287 P1,
 * `specs/160-pricing-model-v2/contracts/admin-price-books-api.md`).
 *
 * **Every write is one Command Bus command** (Principle XIII): one audit row on
 * `objectType: 'price_list'` with the state before and after — names and
 * structure only (`price-book-audit-state.ts`, issue #470) — committed with
 * the write, and the pricing generation bumped **after** commit (P0's seam, so
 * every process drops its cached prices only once the new ones are readable).
 * Every write to a book moves its `version` in the same transaction; a write
 * that names an older version is refused `409 PRICE_BOOK_STALE` and writes
 * nothing (G5).
 *
 * **Channel sets go through `SalesChannelMembershipService`** (Principle XII):
 * the bridge `sales_channel_price_lists` is registered by this module and
 * written only by the membership accessor, inside the command's transaction.
 *
 * **Scope** (FR-034) is the caller's: an admin route passes the request's
 * {@link PriceBookScope}; an internal caller (a worker, a fixture) reaches
 * every book.
 */

export interface PriceBookServiceDeps {
  emFactory: () => EntityManager;
  /** Required for every write; a composition without one gets a refusal, not an unaudited write. */
  commandBus?: CommandBus;
  /**
   * `PricingGeneration` in a composition: bumped after every committed write,
   * with what the write moved on the price surface (`contracts/price-surface.md` §4).
   */
  pricingGeneration: { invalidateAll(change?: SurfaceChange, options?: { marked?: boolean }): void | Promise<void> };
  /** Issue #3366 — writes a change's marks on the price surface in the transaction of the write. */
  markWithin?: (em: EntityManager, change: SurfaceChange) => Promise<void>;
  /** The kernel's membership accessor; every channel-set read and write refuses without it. */
  channelMembership?: Pick<
    SalesChannelMembershipPort,
    'replaceChannelsForEntity' | 'listChannelsForEntity'
  >;
  targetReads: Pick<
    PriceListTargetReads,
    'organizationDetails' | 'customerGroupRead' | 'catalogAttributeRead' | 'catalogProductRead' | 'catalogCategoryRead'
  >;
  /** The admin reads, for the answers of a write (the book, the labelled rows). */
  reads?: PriceBookReads;
  /**
   * Issue #409 — ask for `VACUUM (ANALYZE)` of the row tables after a write
   * that grew them (the `price_lists.table-maintenance` queue). Absent in a
   * composition with no queue; never throws.
   */
  requestTableMaintenance?: () => Promise<unknown>;
  /**
   * Spec 202 (T102, FR-094) — `product_visibility_rules`' scope for the admin row batch,
   * presence-decided by the wiring. Without it a narrowed scope refuses, never widens.
   */
  productVisibility?: PriceBookProductVisibility;
}

/** The platform default currency's base book keeps the id the old `Default` list had. */
export const DEFAULT_BASE_BOOK_ID = '00000000-0000-4000-8000-00000000d51b';

/** Every book: what an internal caller (worker, fixture) acts with. */
export const ALL_BOOKS_SCOPE: PriceBookScope = { all: true, constraint: { kind: 'all' }, inScope: () => true };

export interface PriceBookView {
  id: string;
  name: string;
  type: 'regular' | 'sale';
  status: 'draft' | 'scheduled' | 'active' | 'expired';
  currencyCode: string;
  audience: { kind: PriceBookAudience['kind']; memberIds: string[] };
  priority: number;
  startsAt: string | null;
  endsAt: string | null;
  isSystem: boolean;
}

export interface PriceBookChannelSet {
  channels: Array<{ channelId: string; dormant: boolean }>;
}

export interface PriceBookRowView extends PlannedRow {
  id: string;
}

const validation = (
  issues: readonly RuleIssue[],
  message: string,
  code: (typeof ERROR_CODES)[keyof typeof ERROR_CODES] = ERROR_CODES.VALIDATION_FAILED,
): never => {
  throw new HttpError(
    400,
    code,
    `${message} ${issues.map((i) => i.message).join(' ')}`.trim(),
    issues.map((i) => ({ path: i.path.join('.'), issue: i.message })),
  );
};

const notFound = (): never => {
  throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Price book not found.');
};

const readOnly = (): never => {
  throw new HttpError(403, ERROR_CODES.FORBIDDEN, 'This price book is read-only for you.');
};

const stale = (currentVersion: number): never => {
  throw new HttpError(409, ERROR_CODES.PRICE_BOOK_STALE, 'The price book changed since you opened it. Reload it and apply your changes again.', {
    currentVersion,
  });
};

/** A book's status and dates as they stand under its lock, and the database's clock at that moment. */
type LockedTiming = BookTiming & { now: number };

/** A loaded book's status and dates, as {@link marksOf} reads them. */
function timingOf(book: Pick<PriceList, 'status' | 'startsAt' | 'endsAt'>): BookTiming {
  return { status: book.status, startsAt: book.startsAt ?? null, endsAt: book.endsAt ?? null };
}

/**
 * The status a live book's dates give it at `now`: `expired` once it has
 * ended, `scheduled` before its start, `active` otherwise — what activation
 * decides, and what a patch of the dates re-decides.
 */
function statusForDates(startsAt: Date | null, endsAt: Date | null, now: number): 'active' | 'scheduled' | 'expired' {
  if (endsAt && endsAt.getTime() <= now) return 'expired';
  if (startsAt && startsAt.getTime() > now) return 'scheduled';
  return 'active';
}

export class PriceBookService {
  constructor(private readonly deps: PriceBookServiceDeps) {}

  /** The membership accessor, or a refusal (Principle XII: no hand-rolled bridge access). */
  #membership(): NonNullable<PriceBookServiceDeps['channelMembership']> {
    if (!this.deps.channelMembership) {
      throw new Error(
        "PriceBookService: a price book's channel set is the registered `price-list` bridge, and this " +
          'composition constructed the service without the membership accessor.',
      );
    }
    return this.deps.channelMembership;
  }

  #reads(): PriceBookReads {
    if (!this.deps.reads) throw new Error('PriceBookService: the admin reads were not composed.');
    return this.deps.reads;
  }

  /**
   * Run one audited command, then bump the pricing generation after it
   * committed. What moved (`surface`, evaluated once the write is done and
   * before it commits) is marked on the price surface in the same transaction,
   * so that a committed write has its marks whatever happens to the process.
   */
  async #command<T>(
    action: string,
    objectId: string,
    write: (
      em: EntityManager,
      actor: CommandActor,
    ) => Promise<{ result: T; before: Record<string, unknown> | null; after: Record<string, unknown> | null }>,
    surface: SurfaceChange | (() => SurfaceChange),
    options: { rowsWritten?: boolean } = {},
  ): Promise<T> {
    if (!this.deps.commandBus) {
      throw new Error(
        'PriceBookService: price-book writes run through the Command Bus (Principle XIII), and this ' +
          'composition constructed the service without one.',
      );
    }
    const { markWithin } = this.deps;
    let change: SurfaceChange = { kind: 'all' };
    const result = await this.deps.commandBus.run({
      action,
      objectType: 'price_list',
      objectId,
      run: async ({ em, actor }) => {
        const outcome = await write(em, actor);
        change = typeof surface === 'function' ? surface() : surface;
        await markWithin?.(em, change);
        return outcome;
      },
    });
    await this.deps.pricingGeneration.invalidateAll(change, { marked: markWithin !== undefined });
    // Issue #409 — a write that grew the book's rows asks for the background
    // `VACUUM (ANALYZE)` of the row tables. After the commit, and best effort:
    // the producer never throws, and the write has already landed.
    if (options.rowsWritten) await this.deps.requestTableMaintenance?.();
    return result;
  }

  /** A book's facts for the price surface, with its channel set when known. */
  #facts(
    book: Pick<PriceList, 'id' | 'currency' | 'audienceKind' | 'isSystem' | 'status'>,
    overrides: Partial<SurfaceBookFacts> = {},
  ): SurfaceBookFacts {
    return {
      bookId: book.id,
      currencyCode: book.currency,
      audienceKind: book.audienceKind,
      isSystem: book.isSystem,
      live: book.isSystem || isLiveStatus(book.status),
      ...overrides,
    };
  }

  /**
   * What decides whether a book is in force, read under the row's lock. The status sweep and the
   * other writes of the book take the same lock, so nothing moves it before this write commits
   * (issue #3366: whether to mark is decided from it, and an older read could say *not in force* of
   * a book that another write has just started). `now` is the database's clock once the lock is held.
   */
  async #lockTiming(em: EntityManager, bookId: string): Promise<LockedTiming> {
    const [row] = await em.execute<Array<{ status: string; starts_at: Date | string | null; ends_at: Date | string | null }>>(
      `select "status", "starts_at", "ends_at" from "price_lists" where "id" = ? for update`,
      [bookId],
    );
    const now = (await databaseClock(em)).getTime();
    if (!row) return { now, status: 'draft', startsAt: null, endsAt: null };
    return {
      now,
      status: row.status,
      startsAt: row.starts_at === null ? null : new Date(row.starts_at),
      endsAt: row.ends_at === null ? null : new Date(row.ends_at),
    };
  }

  async #channelIds(bookId: string): Promise<string[]> {
    return (await this.#membership().listChannelsForEntity('price-list', bookId)).map((c) => c.id).sort();
  }

  /**
   * Move a book's version inside a command: conditionally on the version the
   * write was made against, when it names one, so two writes racing past the
   * early check cannot both commit (G5).
   */
  async #bumpVersion(em: EntityManager, bookId: string, expectedVersion: number | null): Promise<number> {
    const rows = (await em
      .getConnection()
      .execute(
        expectedVersion === null
          ? `update "price_lists" set "version" = "version" + 1, "updated_at" = now() where "id" = ? returning "version"`
          : `update "price_lists" set "version" = "version" + 1, "updated_at" = now() where "id" = ? and "version" = ? returning "version"`,
        expectedVersion === null ? [bookId] : [bookId, expectedVersion],
        'all',
        em.getTransactionContext(),
      )) as Array<{ version: number }>;
    if (rows.length === 0) {
      const current = await em.findOne(PriceList, { id: bookId }, { fields: ['version'] });
      stale(current?.version ?? 0);
    }
    return Number(rows[0]!.version);
  }

  // ---- Base prices (FR-009) ---------------------------------------------------

  /**
   * Replace one product's base price — its tiers and its variants' rows — in
   * every currency the write names, as **one** command. A currency's base book
   * is created on first use: the platform default currency's with the id the
   * old `Default` list had, any other with a new one.
   *
   * `keepVariantRows` (FR-049, `priceBookWritePort.replaceProductBaseTiers`)
   * replaces only the product-level rows and leaves the variants' base rows as
   * they are — `write.byCurrency[code].variants` must then be empty. A kept
   * percentage or amount adjustment still needs the product's own base price,
   * so clearing the product's tiers under one is refused, as it is here when
   * the adjustment is part of the write.
   */
  async setBasePrices(
    productId: string,
    write: BasePricesWrite,
    options: { keepVariantRows?: boolean; dryRun?: boolean } = {},
  ): Promise<{ bookIds: Record<string, string> }> {
    const keepVariantRows = options.keepVariantRows === true;
    const currencies = Object.keys(write.byCurrency).sort();
    if (currencies.length === 0) return { bookIds: {} };
    const product = await this.deps.targetReads.catalogProductRead.findById(productId);
    if (!product) {
      throw new HttpError(404, ERROR_CODES.NOT_FOUND, `Product ${productId} not found.`);
    }
    const variantIds = new Set(
      (await this.deps.targetReads.catalogProductRead.listVariantsByProductIds([productId])).map((v) => v.id),
    );
    const planned = new Map<string, PlannedRow[]>();
    const issues: RuleIssue[] = [];
    for (const currencyCode of currencies) {
      if (keepVariantRows && Object.keys(write.byCurrency[currencyCode]!.variants ?? {}).length > 0) {
        issues.push({
          path: ['byCurrency', currencyCode, 'variants'],
          message: 'Variant rows are kept by this write and cannot be named in it.',
        });
      }
      const plan = planBasePriceRows({
        productId,
        currencyCode,
        prices: write.byCurrency[currencyCode]!,
        variantIdsOfProduct: variantIds,
      });
      issues.push(...plan.issues);
      planned.set(currencyCode, plan.rows);
    }
    if (issues.length > 0) validation(issues, 'The base prices were refused.');
    // Feature 180 (FR-021, `contracts/base-prices-dry-run.md`): the pre-check of the product
    // editor's one Save stops here — every rule above ran, nothing is written, no Command runs.
    if (options.dryRun === true) return { bookIds: {} };

    const em = this.deps.emFactory();
    const existing = await em.find(PriceList, { isSystem: true, currency: { $in: currencies } });
    const bookIds: Record<string, string> = {};
    const toCreate: string[] = [];
    for (const code of currencies) {
      const held = existing.find((b) => b.currency.toUpperCase() === code);
      if (held) bookIds[code] = held.id;
      else toCreate.push(code);
    }
    if (toCreate.length > 0) {
      const defaultCurrency = (await em.findOne(SalesChannel, { systemDefault: true }))?.defaultCurrency ?? null;
      const defaultIdTaken = (await em.count(PriceList, { id: DEFAULT_BASE_BOOK_ID })) > 0;
      for (const code of toCreate) {
        bookIds[code] = code === defaultCurrency && !defaultIdTaken ? DEFAULT_BASE_BOOK_ID : randomUUID();
      }
    }

    return this.#command('price_list.base_prices_set', bookIds[currencies[0]!]!, async (txEm, actor) => {
      for (const code of toCreate) {
        const book = txEm.create(PriceList, {
          id: bookIds[code]!,
          name: baseBookName(code),
          currency: code,
          priority: 0,
          type: 'regular',
          status: 'active',
          audienceKind: 'everyone',
          isSystem: true,
          everActivated: true,
        });
        txEm.persist(book);
      }
      await txEm.flush();
      // #470 stage 5 (D-288, O-3): the entry counts the rows per currency; their
      // prices and quantity windows are the base book's history's, below.
      const before: Record<string, unknown> = {};
      const after: Record<string, unknown> = {};
      let moved = false;
      // #470 (D-288, O-3): one history row per base book whose values moved, keyed by currency.
      const valueChangeIds: Record<string, string> = {};
      for (const code of currencies) {
        const bookId = bookIds[code]!;
        const replaced = keepVariantRows ? { priceListId: bookId, productId, variantId: null } : { priceListId: bookId, productId };
        const old = await txEm.find(PriceListMatrixEntry, replaced);
        before[code] = { rowCount: old.length };
        const rows = planned.get(code)!;
        if (keepVariantRows && rows.length === 0) {
          const adjusted = await txEm.count(PriceListMatrixEntry, {
            priceListId: bookId,
            productId,
            variantId: { $ne: null },
            priceType: { $in: ['percent', 'amount'] },
          });
          if (adjusted > 0) {
            // Issue #636 (#86): the stored variant rows refuse it, not the
            // request, so a code of its own; the sentence names the currency,
            // which only a scalar `details` member can fill.
            const issue = "A variant's percentage or amount adjustment needs the product's own base price in this currency.";
            throw new HttpError(400, ERROR_CODES.PRICE_BOOK_BASE_PRICE_REQUIRED, `The base prices were refused. ${issue}`, {
              productId,
              currency: code,
              issues: [{ path: `byCurrency.${code}.product`, issue }],
            });
          }
        }
        // 161 (Checkpoint 6 review): a row the write leaves as it was keeps its
        // id and its values — only rows that differ are deleted or inserted —
        // so a tier nobody edited (a lowest tier from 10, a variant's own
        // quantity tiers) is never rewritten by a change elsewhere.
        const kept = new Set<PriceListMatrixEntry>();
        const inserted: PlannedRow[] = [];
        for (const row of rows) {
          const same = old.find((entry) => !kept.has(entry) && sameBaseRow(entry, row));
          if (same) kept.add(same);
          else inserted.push(row);
        }
        const removed = old.filter((entry) => !kept.has(entry));
        if (removed.length > 0) await txEm.nativeDelete(PriceListMatrixEntry, { id: { $in: removed.map((entry) => entry.id) } });
        for (const row of inserted) txEm.persist(txEm.create(PriceListMatrixEntry, { priceListId: bookId, ...row }));
        await txEm.flush();
        await syncProductLines(txEm, [bookId], [productId]);
        if (!toCreate.includes(code) && (removed.length > 0 || inserted.length > 0)) await this.#bumpVersion(txEm, bookId, null);
        const changes = baseRowChanges(removed.map(plannedOfEntity), inserted);
        const counts = rowCountsAuditState(changes);
        after[code] = { ...counts, rowCount: rows.length };
        if (rowsChanged(counts).length > 0) moved = true;
        const valueChangeId = await recordValueChange(txEm, {
          priceListId: bookId,
          action: 'price_list.base_prices_set',
          actor,
          headerAfter: toCreate.includes(code) ? createdHeaderValues({ name: baseBookName(code), priority: 0, audienceKind: 'everyone', memberIds: [] }) : null,
          lines: rowValueLines(changes),
        });
        if (valueChangeId) valueChangeIds[code] = valueChangeId;
      }
      return {
        result: { bookIds },
        before: { productId, byCurrency: before },
        after: {
          productId,
          byCurrency: after,
          changedFields: moved ? ['rows'] : [],
          createdBaseBooks: toCreate,
          ...(keepVariantRows ? { variantRowsKept: true } : {}),
          ...(Object.keys(valueChangeIds).length > 0 ? { valueChangeIds } : {}),
        },
      };
    }, { kind: 'products', productIds: [productId], currencyCodes: currencies }, { rowsWritten: true });
  }

  /**
   * One product's base price per currency, with each variant's row (`null` =
   * inherits), and whether `scope` may write them (G11 of 161): base books are
   * everyone's prices, which only a caller reaching every book changes.
   */
  async basePrices(productId: string, scope: PriceBookScope = ALL_BOOKS_SCOPE): Promise<{
    productId: string;
    writable: boolean;
    byCurrency: Record<
      string,
      {
        bookId: string;
        product: Array<{ minQuantity: number; maxQuantity: number | null; amount: string }>;
        variants: Record<string, null | { type: 'fixed'; tiers: Array<{ minQuantity: number; maxQuantity: number | null; amount: string }> } | { type: 'percent'; percent: string } | { type: 'amount'; amount: string }>;
      }
    >;
  }> {
    const product = await this.deps.targetReads.catalogProductRead.findById(productId);
    if (!product) throw new HttpError(404, ERROR_CODES.NOT_FOUND, `Product ${productId} not found.`);
    const variants = await this.deps.targetReads.catalogProductRead.listVariantsByProductIds([productId]);
    const em = this.deps.emFactory();
    const books = await em.find(PriceList, { isSystem: true }, { orderBy: { currency: 'asc' } });
    const entries =
      books.length === 0
        ? []
        : await em.find(PriceListMatrixEntry, { priceListId: { $in: books.map((b) => b.id) }, productId }, { orderBy: { minQuantity: 'asc' } });
    const byCurrency: Awaited<ReturnType<PriceBookService['basePrices']>>['byCurrency'] = {};
    for (const book of books) {
      const own = entries.filter((e) => e.priceListId === book.id);
      const variantRows: Record<string, unknown> = {};
      for (const variant of variants) {
        const rows = own.filter((e) => e.variantId === variant.id);
        if (rows.length === 0) variantRows[variant.id] = null;
        else if (rows[0]!.priceType === 'percent') variantRows[variant.id] = { type: 'percent', percent: rows[0]!.percent };
        else if (rows[0]!.priceType === 'amount') variantRows[variant.id] = { type: 'amount', amount: rows[0]!.amount };
        else
          variantRows[variant.id] = {
            type: 'fixed',
            tiers: rows.map((r) => ({ minQuantity: r.minQuantity, maxQuantity: r.maxQuantity ?? null, amount: r.amount! })),
          };
      }
      byCurrency[book.currency.trim().toUpperCase()] = {
        bookId: book.id,
        product: own
          .filter((e) => e.variantId == null)
          .map((e) => ({ minQuantity: e.minQuantity, maxQuantity: e.maxQuantity ?? null, amount: e.amount! })),
        variants: variantRows as never,
      };
    }
    return {
      productId,
      byCurrency,
      writable: bookWritable(scope, { audienceKind: 'everyone', isSystem: true, organizationIds: [] }),
    };
  }

  // ---- Books -----------------------------------------------------------------

  /**
   * Create a price book as a draft (FR-001): one currency, an audience set of
   * one kind whose members exist (FR-002, A4), and a channel set whose every
   * channel offers the currency (FR-003, K2).
   */
  async createBook(input: PriceBookCreate, scope: PriceBookScope = ALL_BOOKS_SCOPE): Promise<PriceBookView> {
    this.#assertAudienceWritable(input.audience, scope);
    const currencyCode = input.currencyCode.toUpperCase();
    await this.#assertAudience(input.audience, scope);
    const em = this.deps.emFactory();
    await this.#assertChannelsOffer(em, currencyCode, input.channelIds);
    const id = randomUUID();
    return this.#command('price_list.create', id, async (txEm, actor) => {
      const view = await this.#insertBook(txEm, id, {
        name: input.name,
        type: input.type,
        currencyCode,
        priority: input.priority,
        startsAt: input.startsAt ?? null,
        endsAt: input.endsAt ?? null,
        audience: input.audience,
        channelIds: input.channelIds,
      });
      const valueChangeId = await recordValueChange(txEm, {
        priceListId: id,
        action: 'price_list.create',
        actor,
        headerAfter: createdHeaderValues({
          name: view.name,
          priority: view.priority,
          audienceKind: view.audience.kind,
          memberIds: view.audience.memberIds,
        }),
      });
      return {
        result: view,
        before: null,
        after: {
          ...bookAuditSnapshot(view),
          channelIds: [...input.channelIds].sort(),
          changedFields: ['audience', 'name', 'priority'],
          valueChangeId,
        },
      };
      // A new book is a draft: it prices nowhere until it is activated.
    }, { kind: 'none' });
  }

  async #insertBook(
    txEm: EntityManager,
    id: string,
    input: {
      name: string;
      type: 'regular' | 'sale';
      currencyCode: string;
      priority: number;
      startsAt: string | null;
      endsAt: string | null;
      audience: PriceBookAudience;
      channelIds: readonly string[];
    },
  ): Promise<PriceBookView> {
    const book = txEm.create(PriceList, {
      id,
      name: input.name,
      currency: input.currencyCode,
      priority: input.priority,
      type: input.type,
      status: 'draft',
      startsAt: input.startsAt ? new Date(input.startsAt) : null,
      endsAt: input.endsAt ? new Date(input.endsAt) : null,
      audienceKind: input.audience.kind,
      isSystem: false,
    });
    txEm.persist(book);
    // No ORM relation orders the inserts, so the header goes first.
    await txEm.flush();
    for (const memberId of input.audience.memberIds) {
      txEm.persist(
        txEm.create(PriceListAudienceMember, {
          priceListId: id,
          organizationId: input.audience.kind === 'organizations' ? memberId : null,
          customerGroupId: input.audience.kind === 'customer_groups' ? memberId : null,
        }),
      );
    }
    await txEm.flush();
    if (input.channelIds.length > 0) {
      await this.#membership().replaceChannelsForEntity('price-list', id, input.channelIds as [string, ...string[]], { em: txEm });
    }
    return viewOf(book, [...input.audience.memberIds]);
  }

  /**
   * Patch a book's header, channel set and members (FR-004) against the
   * version the caller read (G5), as one command. The currency never changes;
   * the audience kind only while the book was never active; a base book takes
   * no patch.
   */
  async patchBook(
    bookId: string,
    patch: PriceBookPatchRequest,
    options: { expectedVersion: number; scope?: PriceBookScope },
  ): Promise<void> {
    const scope = options.scope ?? ALL_BOOKS_SCOPE;
    const em = this.deps.emFactory();
    const { book, members } = await this.#visibleBook(em, bookId, scope);
    if (!bookWritable(scope, scopedOf(book, members))) readOnly();
    if (book.isSystem) {
      throw new HttpError(409, ERROR_CODES.PRICE_BOOK_IMMUTABLE_FIELD, 'A base book takes no header change.');
    }
    if (book.version !== options.expectedVersion) stale(book.version);
    if (patch.audience && patch.audience.kind !== book.audienceKind && book.everActivated) {
      throw new HttpError(
        409,
        ERROR_CODES.PRICE_BOOK_IMMUTABLE_FIELD,
        'The audience kind of a book that has been active cannot change.',
      );
    }
    if (patch.audience) {
      // As create and duplicate ask (review finding 4 of release 0.108.0): a
      // representative keeps a book an organization book of their own.
      this.#assertAudienceWritable(patch.audience, scope);
      await this.#assertAudience(patch.audience, scope);
    }
    if (patch.channelIds) {
      // The bridge holds no empty set (a membership is a binding, not a
      // restriction): a book leaves every channel by being drafted or deleted.
      if (patch.channelIds.length === 0) {
        validation([{ path: ['channelIds'], message: 'A price book keeps at least one sales channel once it has one.' }], 'The channel set was refused.');
      }
      await this.#assertChannelsOffer(em, book.currency, patch.channelIds);
    }
    const startsAt = patch.startsAt !== undefined ? patch.startsAt : book.startsAt?.toISOString() ?? null;
    const endsAt = patch.endsAt !== undefined ? patch.endsAt : book.endsAt?.toISOString() ?? null;
    if (startsAt && endsAt && Date.parse(endsAt) <= Date.parse(startsAt)) {
      validation([{ path: ['endsAt'], message: 'endsAt must be after startsAt.' }], 'The price book was refused.');
    }
    // Review finding 5 of release 0.108.0 — new dates re-decide a live book's
    // status by `activate()`'s rule, so a start moved into the future makes it
    // `scheduled` again (the sweep then starts it, and marks the price surface,
    // at its instant) and an end moved into the past expires it now. A draft
    // stays a draft and an expired book stays expired until it is activated.
    const datesMoved = patch.startsAt !== undefined || patch.endsAt !== undefined;
    let channelsBefore: string[] = [];
    let channelsAfter: string[] = [];
    // What moves a price: the priority, the dates, the audience, the channels — not the name.
    const pricing =
      (patch.priority !== undefined && patch.priority !== book.priority) ||
      patch.startsAt !== undefined ||
      patch.endsAt !== undefined ||
      patch.audience !== undefined ||
      patch.channelIds !== undefined;
    let timing: { before: LockedTiming; after: BookTiming } | null = null;
    const surface = (): SurfaceChange => {
      if (!pricing) return { kind: 'none' };
      const marks = timing
        ? marksOf({
            ...timing,
            pricesMoved:
              (patch.priority !== undefined && patch.priority !== book.priority) ||
              (patch.audience !== undefined && patch.audience.kind !== book.audienceKind),
            channelIds: inOneOnly(channelsBefore, channelsAfter),
            now: timing.before.now,
          })
        : undefined;
      return {
        kind: 'books',
        books: [
          {
            facts: [
              this.#facts(book, { channelIds: channelsBefore }),
              this.#facts(book, {
                channelIds: channelsAfter,
                live: isLiveStatus(timing?.after.status ?? book.status),
                ...(patch.audience ? { audienceKind: patch.audience.kind } : {}),
              }),
            ],
            selections: 'stored',
            ...(marks ? { marks } : {}),
          },
        ],
      };
    };

    await this.#command('price_list.update', bookId, async (txEm, actor) => {
      const timingBefore = await this.#lockTiming(txEm, bookId);
      if (pricing) {
        channelsBefore = await this.#channelIds(bookId);
        channelsAfter = patch.channelIds ? [...new Set(patch.channelIds)].sort() : channelsBefore;
      }
      const row = await txEm.findOneOrFail(PriceList, { id: bookId });
      const nextStatus: PriceList['status'] =
        datesMoved && isLiveStatus(row.status)
          ? statusForDates(startsAt ? new Date(startsAt) : null, endsAt ? new Date(endsAt) : null, timingBefore.now)
          : row.status;
      const header = headerValueChange(
        { name: row.name, priority: row.priority, audienceKind: row.audienceKind, memberIds: members.map(memberIdOf) },
        {
          ...(patch.name !== undefined ? { name: patch.name } : {}),
          ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
          ...(patch.audience ? { audienceKind: patch.audience.kind, memberIds: patch.audience.memberIds } : {}),
        },
      );
      // #470 stage 5 (D-288, O-3): the name, the priority and the audience
      // members are named in `changedFields` and kept in the book's history
      // (`header` above); dates, status and channels are recorded as they are.
      const before: Record<string, unknown> = {};
      const after: Record<string, unknown> = {};
      const changed = new Set<string>();
      if (patch.name !== undefined && patch.name !== row.name) {
        changed.add('name');
        row.name = patch.name;
      }
      if (patch.priority !== undefined && patch.priority !== row.priority) {
        changed.add('priority');
        row.priority = patch.priority;
      }
      const sameInstant = (was: Date | null | undefined, next: string | null) =>
        (was?.getTime() ?? null) === (next === null ? null : Date.parse(next));
      if (patch.startsAt !== undefined) {
        before['startsAt'] = row.startsAt?.toISOString() ?? null;
        after['startsAt'] = patch.startsAt;
        if (!sameInstant(row.startsAt, patch.startsAt)) changed.add('startsAt');
        row.startsAt = patch.startsAt ? new Date(patch.startsAt) : null;
      }
      if (patch.endsAt !== undefined) {
        before['endsAt'] = row.endsAt?.toISOString() ?? null;
        after['endsAt'] = patch.endsAt;
        if (!sameInstant(row.endsAt, patch.endsAt)) changed.add('endsAt');
        row.endsAt = patch.endsAt ? new Date(patch.endsAt) : null;
      }
      if (nextStatus !== row.status) {
        before['status'] = row.status;
        after['status'] = nextStatus;
        changed.add('status');
        row.status = nextStatus;
      }
      if (patch.audience) {
        before['audienceKind'] = row.audienceKind;
        before['memberCount'] = members.length;
        after['audienceKind'] = patch.audience.kind;
        after['memberCount'] = new Set(patch.audience.memberIds).size;
        if (header?.after.audience !== undefined) changed.add('audience');
        row.audienceKind = patch.audience.kind;
        await txEm.nativeDelete(PriceListAudienceMember, { priceListId: bookId });
        for (const memberId of patch.audience.memberIds) {
          txEm.persist(
            txEm.create(PriceListAudienceMember, {
              priceListId: bookId,
              organizationId: patch.audience.kind === 'organizations' ? memberId : null,
              customerGroupId: patch.audience.kind === 'customer_groups' ? memberId : null,
            }),
          );
        }
      }
      await txEm.flush();
      timing = { before: timingBefore, after: timingOf(row) };
      if (patch.channelIds) {
        before['channelIds'] = channelsBefore;
        after['channelIds'] = channelsAfter;
        if (channelsBefore.join(',') !== channelsAfter.join(',')) changed.add('channelIds');
        await this.#membership().replaceChannelsForEntity('price-list', bookId, patch.channelIds as [string, ...string[]], { em: txEm });
      }
      after['changedFields'] = [...changed].sort();
      after['version'] = await this.#bumpVersion(txEm, bookId, options.expectedVersion);
      before['version'] = options.expectedVersion;
      if (header) {
        after['valueChangeId'] = await recordValueChange(txEm, {
          priceListId: bookId,
          action: 'price_list.update',
          actor,
          headerBefore: header.before,
          headerAfter: header.after,
        });
      }
      return { result: undefined, before, after };
    }, surface);
  }

  /**
   * Replace a book's channel set through the membership accessor (FR-003). Every
   * channel must offer the book's currency now; a binding whose channel later
   * stops offering it stays and is **dormant** (FR-011), which
   * {@link channelSet} reports.
   */
  async replaceChannels(bookId: string, channelIds: readonly string[]): Promise<PriceBookChannelSet> {
    const em = this.deps.emFactory();
    const book = await this.#book(em, bookId);
    if (book.isSystem) {
      // Issue #636 (#86): the book's own kind refuses it, so a code of its own.
      throw new HttpError(
        400,
        ERROR_CODES.PRICE_BOOK_BASE_HAS_NO_CHANNELS,
        'The channel set was refused. A base book is channel-independent and has no channel set.',
        { priceBookId: book.id, currency: book.currency },
      );
    }
    if (channelIds.length === 0) {
      validation([{ path: ['channelIds'], message: 'A price book needs at least one sales channel.' }], 'The channel set was refused.');
    }
    await this.#assertChannelsOffer(em, book.currency, channelIds);
    let before: string[] = [];
    let timing: LockedTiming | null = null;
    await this.#command('price_list.channels_replace', bookId, async (txEm) => {
      timing = await this.#lockTiming(txEm, bookId);
      before = await this.#channelIds(bookId);
      await this.#membership().replaceChannelsForEntity('price-list', bookId, channelIds as [string, ...string[]], { em: txEm });
      await this.#bumpVersion(txEm, bookId, null);
      return {
        result: undefined,
        before: { channelIds: before },
        after: { channelIds: [...channelIds].sort(), changedFields: ['channelIds'] },
      };
    }, () => {
      const live = isLiveStatus(timing?.status ?? book.status);
      const marks = timing
        ? marksOf({ before: timing, after: timing, pricesMoved: false, channelIds: inOneOnly(before, channelIds), now: timing.now })
        : undefined;
      return {
        kind: 'books',
        books: [
          {
            facts: [this.#facts(book, { channelIds: before, live }), this.#facts(book, { channelIds: [...channelIds], live })],
            selections: 'stored',
            ...(marks ? { marks } : {}),
          },
        ],
      };
    });
    return this.channelSet(bookId);
  }

  /** A book's channel set, each binding marked dormant while its channel does not offer the currency. */
  async channelSet(bookId: string): Promise<PriceBookChannelSet> {
    const em = this.deps.emFactory();
    const book = await this.#book(em, bookId);
    const channels = await this.#membership().listChannelsForEntity('price-list', bookId);
    return {
      channels: channels
        .map((c) => ({
          channelId: c.id,
          dormant: ![...c.currencies, c.defaultCurrency].map((x) => x.toUpperCase()).includes(book.currency.toUpperCase()),
        }))
        .sort((a, b) => (a.channelId < b.channelId ? -1 : 1)),
    };
  }

  /**
   * Upsert and delete a book's rows as **one** command (FR-035) — the internal
   * form of {@link writeRows}, without a version to check: a fixture or a
   * worker that writes rows owns the book for the moment.
   */
  async replaceRows(bookId: string, batch: PriceBookRowBatch): Promise<{ rows: PriceBookRowView[] }> {
    const plan = await this.writeRows(bookId, { mode: 'merge', upsert: batch.upsert, delete: batch.delete }, { dryRun: false });
    return { rows: (plan as PriceBookRowsWriteResult & { stored: StoredRow[] }).stored };
  }

  /**
   * The admin batch (G5, G6, G7, G10): the body of `PUT …/:id/rows`, written as
   * one command — or, with `dryRun`, planned and answered without writing.
   * A refusal names every failing row; a stale `expectedVersion` writes nothing.
   */
  async writeRows(
    bookId: string,
    rawBody: unknown,
    options: {
      dryRun: boolean;
      expectedVersion?: number | null;
      scope?: PriceBookScope;
      language?: string | null;
      /**
       * Spec 202 (T102, FR-094) — the acting administrator's product visibility; absent for an
       * internal caller (the system's). For a restricted caller a `replace` keeps the rows of
       * hidden products, and no error names one (FR-082). Merge, upsert and `delete` are not
       * narrowed (FR-038).
       */
      productScope?: AdminProductVisibilityScope;
    },
  ): Promise<PriceBookRowsDryRun | (PriceBookRowsWriteResult & { stored: StoredRow[] })> {
    const scope = options.scope ?? ALL_BOOKS_SCOPE;
    const productScope = options.productScope;
    if (productScope && narrowsProducts(productScope) && !this.deps.productVisibility) {
      throw new Error('price_lists: a narrowed admin product scope reached a row batch composed without product visibility.');
    }
    const parsedBody = priceBookRowsWriteSchema.safeParse(rawBody);
    if (!parsedBody.success) {
      throw new HttpError(
        400,
        ERROR_CODES.VALIDATION_FAILED,
        parsedBody.error.issues.map((i) => i.message).join(' '),
        parsedBody.error.issues.map((i) => ({ path: i.path.join('.'), issue: i.message })),
      );
    }
    const body = parsedBody.data;
    const expectedVersion = options.expectedVersion ?? body.expectedVersion ?? null;
    const em = this.deps.emFactory();
    const { book, members } = await this.#visibleBook(em, bookId, scope);
    if (!bookWritable(scope, scopedOf(book, members))) readOnly();
    if (expectedVersion !== null && book.version !== expectedVersion) stale(book.version);
    return this.#planAndWriteRows(em, book, body, {
      action: 'price_list.rows_replace',
      dryRun: options.dryRun,
      expectedVersion,
      ...(productScope && narrowsProducts(productScope) ? { productScope } : {}),
    });
  }

  /**
   * The admin batch after its book was read and authorised: plan it against
   * the stored rows it can affect, answer a dry run, refuse a failing row, or
   * write it as **one** command under `action`. Shared by the admin route
   * ({@link writeRows}) and a module's write of one product's rows
   * ({@link replaceProductRows}, issue #1028), so both obey the same rules and
   * the same write.
   *
   * `errorOf` renames a refused row in the caller's terms; `audit` adds
   * context to both audit states and holds ids only; `skipUnchanged` writes
   * nothing — no audit entry, no version, no bump — when the batch would
   * change nothing.
   */
  async #planAndWriteRows(
    em: EntityManager,
    book: PriceList,
    body: { mode: 'merge' | 'replace'; upsert: readonly unknown[]; delete: readonly string[] },
    options: {
      action: string;
      dryRun: boolean;
      expectedVersion: number | null;
      errorOf?: (error: PriceBookRowError) => PriceBookRowError;
      audit?: Record<string, unknown>;
      skipUnchanged?: boolean;
      /** Stored rows the batch may not replace by natural key (`planBatch`'s `keepIds`). */
      keepIds?: ReadonlySet<string>;
      /** A narrowing admin product scope: the stored rows it hides go to `planBatch` as `hiddenIds`. */
      productScope?: AdminProductVisibilityScope;
    },
  ): Promise<PriceBookRowsDryRun | (PriceBookRowsWriteResult & { stored: StoredRow[] })> {
    const bookId = book.id;
    const { expectedVersion } = options;
    const { parsed, errors: parseErrors } = parseBatchRows(body.upsert);
    const lookups = await this.#lookups(batchNeeds(parsed));
    // G18 of 161 — read what the batch is validated against, not the book: in
    // merge mode the stored rows of the selections it touches and of the ids it
    // names, plus the row count for the cap (non-base books only); in replace
    // mode every row, which the diff lists as removed.
    const { stored, storedRowCount } =
      body.mode === 'replace'
        ? await this.#storedRows(em, bookId).then((rows) => ({ stored: rows, storedRowCount: rows.length }))
        : {
            stored: await this.#touchedRows(em, bookId, touchedSelections(parsed, lookups), [
              ...parsed.flatMap(({ row }) => (row.id ? [row.id] : [])),
              ...body.delete,
            ]),
            storedRowCount: book.isSystem ? 0 : await em.count(PriceListMatrixEntry, { priceListId: bookId }),
          };
    // Spec 202 (T102) — one port call for every stored row the batch is planned against.
    const hiddenIds = options.productScope ? await this.deps.productVisibility!.hiddenRowIds(options.productScope, stored) : null;
    const plan = planBatch({
      isBaseBook: book.isSystem,
      stored,
      storedRowCount,
      mode: body.mode,
      parsed,
      parseErrors,
      deleteIds: body.delete,
      upsertCount: body.upsert.length,
      lookups,
      newId: () => randomUUID(),
      ...(options.keepIds ? { keepIds: options.keepIds } : {}),
      ...(hiddenIds && hiddenIds.size > 0 ? { hiddenIds } : {}),
    });

    // Natural keys of what the answer and the diff name — never of the untouched book.
    const keyOf = await this.#naturalKeys([
      ...plan.resolved.filter((r): r is StoredRow => r !== null),
      ...plan.removed,
      ...plan.changed.map((c) => c.before),
    ]);
    if (options.dryRun) {
      return {
        version: book.version,
        resolved: plan.resolved.map((r) => (r ? diffRowOf(r, keyOf(r), false) : null)),
        diff: {
          added: plan.added.map((r) => diffRowOf(r, keyOf(r), false)),
          changed: plan.changed.map((c) => ({ before: diffRowOf(c.before, keyOf(c.before)), after: diffRowOf(c.after, keyOf(c.after)) })),
          removed: plan.removed.map((r) => diffRowOf(r, keyOf(r))),
          unchangedCount: plan.unchangedCount,
        },
        errors: plan.errors,
      };
    }
    if (plan.errors.length > 0) refuseRows(options.errorOf ? plan.errors.map(options.errorOf) : plan.errors);
    const written = plan.resolved.filter((r): r is StoredRow => r !== null);
    if (options.skipUnchanged && plan.added.length + plan.changed.length + plan.removed.length === 0) {
      return { version: book.version, rows: written.map((r) => diffRowOf(r, keyOf(r))), stored: written };
    }

    const toDelete = [...plan.removed.map((r) => r.id), ...plan.changed.map((c) => c.before.id)];
    const toInsert = [...plan.added, ...plan.changed.map((c) => c.after)];
    // The products whose price the batch can move: those the removed, the
    // replaced and the written rows select (`contracts/price-surface.md` §4).
    const touched: RowSelection[] = [...plan.removed, ...plan.changed.map((c) => c.before), ...toInsert].map((r) => ({
      productId: r.productId ?? null,
      categoryId: r.categoryId ?? null,
      attributeKey: r.attributeKey ?? null,
    }));
    let timing: LockedTiming | null = null;
    const result = await this.#command(options.action, bookId, async (txEm, actor) => {
      if (!book.isSystem) timing = await this.#lockTiming(txEm, bookId);
      if (toDelete.length > 0) await txEm.nativeDelete(PriceListMatrixEntry, { priceListId: bookId, id: { $in: toDelete } });
      for (const row of toInsert) txEm.persist(txEm.create(PriceListMatrixEntry, { priceListId: bookId, ...row }));
      await txEm.flush();
      // 161 G15 — the product lines of the products the batch touched, in the same transaction.
      await syncProductLines(
        txEm,
        [bookId],
        [...plan.removed, ...plan.changed.map((c) => c.before), ...toInsert].flatMap((r) => (r.productId ? [r.productId] : [])),
      );
      const version = await this.#bumpVersion(txEm, bookId, expectedVersion);
      // #470 (D-288, O-3): the book's own history, in this transaction; nothing when no row moved.
      const valueChangeId = await recordValueChange(txEm, { priceListId: bookId, action: options.action, actor, lines: rowValueLines(plan) });
      // Names only (issue #470, D-288, owner ruling O-3): the entry names what
      // changed and points by `valueChangeId` at the book's own price-change
      // history; no price and no quantity reaches `audit_log_entries`.
      const variantIds = [
        ...new Set([...plan.added, ...plan.removed, ...plan.changed.map((c) => c.after)].flatMap((r) => (r.variantId ? [r.variantId] : []))),
      ].sort();
      const counts = rowCountsAuditState(plan);
      return {
        result: { version },
        before: { ...options.audit, version: book.version },
        after: {
          ...options.audit,
          changedFields: rowsChanged(counts),
          ...(variantIds.length > 0 ? { variantIds } : {}),
          ...counts,
          version,
          ...(valueChangeId ? { valueChangeId } : {}),
        },
      };
    }, () => {
      const live = isLiveStatus(timing?.status ?? book.status);
      const marks = timing ? marksOf({ before: timing, after: timing, pricesMoved: true, channelIds: [], now: timing.now }) : undefined;
      return { kind: 'books', books: [{ facts: [this.#facts(book, { live: book.isSystem || live })], selections: touched, ...(marks ? { marks } : {}) }] };
    }, { rowsWritten: true });
    return {
      version: result.version,
      rows: written.map((r) => diffRowOf(r, keyOf(r))),
      stored: written,
    };
  }

  // ---- A module's rows of one product in a non-base book (issue #1028) -------

  /**
   * Replace one product's fixed tiers — and the rows of the variants the write
   * names — in one non-base book, leaving every row the write shape cannot say
   * as it is, as the admin row batch
   * ({@link #planAndWriteRows}) under `price_list.book_rows_set`: one audited
   * command naming the product, the book's version moved, one bump whose
   * surface change names the book and the product. Refused, writing nothing,
   * for a base or an expired book, an unknown book or product, and a tier that
   * breaks the book's rules; a write that would change nothing writes nothing.
   * `priceBookRowWritePort.replaceBookRows`.
   */
  async replaceProductRows(bookId: string, productId: string, rawWrite: unknown): Promise<void> {
    const parsedWrite = bookProductRowsWriteSchema.safeParse(rawWrite);
    if (!parsedWrite.success) {
      validation(
        parsedWrite.error.issues.map((i) => ({ path: i.path.map(String), message: `${i.path.join('.') || 'write'}: ${i.message}` })),
        'The price rows were refused.',
      );
    }
    const write = parsedWrite.data!;
    const em = this.deps.emFactory();
    const book = await this.#book(em, bookId);
    assertBookTakesModuleRows(book, Date.now());
    if (!isUuidShape(productId) || !(await this.deps.targetReads.catalogProductRead.findById(productId))) {
      throw new HttpError(404, ERROR_CODES.NOT_FOUND, `Product ${productId} not found.`);
    }
    const variantIds = new Set(
      (await this.deps.targetReads.catalogProductRead.listVariantsByProductIds([productId])).map((v) => v.id),
    );
    const stored = await this.#productRows(em, bookId, productId);
    const plan = planBookProductRows({ productId, write, stored, variantIdsOfProduct: variantIds });
    if (plan.issues.length > 0) {
      refuseRows(
        plan.issues.map((issue) => ({
          field: issue.path.join('.'),
          code: 'PRICE_BOOK_ROW_TARGET',
          reason: issue.reason ?? 'variant_other_product',
          message: issue.message,
        })),
      );
    }
    await this.#planAndWriteRows(em, book, { mode: 'merge', upsert: plan.upsert, delete: plan.delete }, {
      action: 'price_list.book_rows_set',
      dryRun: false,
      expectedVersion: null,
      errorOf: (error) => writePathOf(plan.paths, error),
      audit: { productId },
      skipUnchanged: true,
      // A row the port cannot say is never overwritten by a tier with its start: the overlap refuses it.
      keepIds: new Set(stored.filter((row) => !expressibleByPort(row)).map((row) => row.id)),
    });
  }

  /**
   * Remove one product's rows that the port can express — its fixed tiers and
   * its variants' fixed tiers or adjustments at every quantity — from one
   * non-base book under `price_list.book_rows_remove`; rows the write shape
   * cannot say (an administrator's product-level or quantity-limited
   * adjustment) stay, as a replace leaves them. A no-op, writing nothing, when
   * there are none. Refused as {@link replaceProductRows} is.
   * `priceBookRowWritePort.removeBookRows`.
   */
  async removeProductRows(bookId: string, productId: string): Promise<void> {
    const em = this.deps.emFactory();
    const book = await this.#book(em, bookId);
    assertBookTakesModuleRows(book, Date.now());
    if (!isUuidShape(productId)) return;
    // Only what the port can say: an administrator's adjustment the write shape cannot express stays.
    const stored = (await this.#productRows(em, bookId, productId)).filter(expressibleByPort);
    if (stored.length === 0) return;
    await this.#planAndWriteRows(em, book, { mode: 'merge', upsert: [], delete: stored.map((r) => r.id) }, {
      action: 'price_list.book_rows_remove',
      dryRun: false,
      expectedVersion: null,
      audit: { productId },
      skipUnchanged: true,
    });
  }

  /**
   * One product's rows in one non-base book, in the port's write shape
   * (`priceBookRowWritePort.bookRows`). A base book is refused as the writes
   * refuse it — its rows are read through `priceBookWritePort.basePrices`; an
   * expired book may still be read.
   */
  async productRows(bookId: string, productId: string): Promise<BookProductRows> {
    const em = this.deps.emFactory();
    const book = await this.#book(em, bookId);
    if (book.isSystem) assertBookTakesModuleRows(book, Date.now());
    const rows = isUuidShape(productId) ? await this.#productRows(em, bookId, productId) : [];
    return bookProductRowsOf(
      { bookId, productId, currencyCode: book.currency.trim().toUpperCase(), version: book.version },
      rows,
    );
  }

  /** Every stored row of a product (its own and its variants') in one book, on the `(price_list_id, product_id)` index. */
  async #productRows(em: EntityManager, bookId: string, productId: string): Promise<StoredRow[]> {
    const entries = await em.find(PriceListMatrixEntry, { priceListId: bookId, productId }, { orderBy: { minQuantity: 'asc' } });
    return entries.map(plannedOfEntity);
  }

  /**
   * Activate a draft (or re-evaluate a scheduled) book: `scheduled` when it
   * starts in the future, `expired` when it already ended, `active` otherwise.
   * Refused `409 PRICE_BOOK_NOT_APPLICABLE` when it would apply to no one or
   * nowhere: a non-system book needs a channel binding that is not dormant, and
   * a non-everyone book a member.
   */
  async activate(bookId: string, scope: PriceBookScope = ALL_BOOKS_SCOPE): Promise<PriceBookView> {
    const em = this.deps.emFactory();
    const { book, members } = await this.#visibleBook(em, bookId, scope);
    if (!bookWritable(scope, scopedOf(book, members))) readOnly();
    if (book.isSystem) return viewOf(book, []);
    const issues: RuleIssue[] = [];
    const { channels } = await this.channelSet(bookId);
    if (!channels.some((c) => !c.dormant)) {
      issues.push({
        path: ['channelIds'],
        message: `The book is bound to no sales channel that offers ${book.currency}; it would apply nowhere.`,
      });
    }
    if (book.audienceKind !== 'everyone' && members.length === 0) {
      issues.push({ path: ['audience', 'memberIds'], message: 'The book has no audience member; it would apply to no one.' });
    }
    if (issues.length > 0) {
      throw new HttpError(
        409,
        ERROR_CODES.PRICE_BOOK_NOT_APPLICABLE,
        `The price book cannot be activated. ${issues.map((i) => i.message).join(' ')}`,
        issues.map((i) => ({ path: i.path.join('.'), issue: i.message })),
      );
    }
    const next = statusForDates(book.startsAt ?? null, book.endsAt ?? null, Date.now());
    const action = next === 'expired' ? 'price_list.expire' : 'price_list.activate';
    let timing: { before: LockedTiming; after: BookTiming } | null = null;
    return this.#command(action, bookId, async (txEm) => {
      const timingBefore = await this.#lockTiming(txEm, bookId);
      const row = await txEm.findOneOrFail(PriceList, { id: bookId });
      const before = { status: row.status, everActivated: row.everActivated };
      // By the dates as they are under the lock, and by the clock the prices go by: the sweep never
      // marks the start of a list that is `active` before it.
      const status = statusForDates(row.startsAt ?? null, row.endsAt ?? null, timingBefore.now);
      row.status = status;
      row.everActivated = true;
      await txEm.flush();
      timing = { before: timingBefore, after: timingOf(row) };
      await this.#bumpVersion(txEm, bookId, null);
      return {
        result: viewOf(row, members.map(memberIdOf)),
        before,
        after: { status, everActivated: true, changedFields: ['everActivated', 'status'] },
      };
    }, () => this.#statusChange(book, timing));
  }

  /** A status change of one book, as the price surface reads it: marked unless it is in the order, or out of it, before and after. */
  #statusChange(book: PriceList, timing: { before: LockedTiming; after: BookTiming } | null): SurfaceChange {
    if (!timing) return { kind: 'all' };
    const marks = marksOf({ ...timing, pricesMoved: false, channelIds: [], now: timing.before.now });
    return {
      kind: 'books',
      books: [
        {
          facts: [timing.before, timing.after].map(({ status }) => this.#facts(book, { live: isLiveStatus(status) })),
          selections: 'stored',
          ...(marks ? { marks } : {}),
        },
      ],
    };
  }

  /** Move a book back to draft: it stops pricing at once; its audience kind stays fixed if it was ever active. */
  async draftify(bookId: string, scope: PriceBookScope = ALL_BOOKS_SCOPE): Promise<void> {
    const em = this.deps.emFactory();
    const { book, members } = await this.#visibleBook(em, bookId, scope);
    if (!bookWritable(scope, scopedOf(book, members))) readOnly();
    if (book.isSystem) {
      throw new HttpError(409, ERROR_CODES.PRICE_BOOK_IMMUTABLE_FIELD, 'A base book is always active.');
    }
    let timing: { before: LockedTiming; after: BookTiming } | null = null;
    await this.#command('price_list.draftify', bookId, async (txEm) => {
      const timingBefore = await this.#lockTiming(txEm, bookId);
      const row = await txEm.findOneOrFail(PriceList, { id: bookId });
      const before = { status: row.status };
      row.status = 'draft';
      await txEm.flush();
      timing = { before: timingBefore, after: timingOf(row) };
      await this.#bumpVersion(txEm, bookId, null);
      return { result: undefined, before, after: { status: 'draft', changedFields: ['status'] } };
    }, () => this.#statusChange(book, timing));
  }

  /** Delete a book with its rows, members and channel set; a base book is refused 403. */
  async deleteBook(bookId: string, scope: PriceBookScope = ALL_BOOKS_SCOPE): Promise<void> {
    const em = this.deps.emFactory();
    const { book, members } = await this.#visibleBook(em, bookId, scope);
    if (book.isSystem) {
      throw new HttpError(403, ERROR_CODES.FORBIDDEN, 'A base book cannot be deleted.');
    }
    if (!bookWritable(scope, scopedOf(book, members))) readOnly();
    const rowCount = await em.count(PriceListMatrixEntry, { priceListId: bookId });
    const channelIds = (await this.#membership().listChannelsForEntity('price-list', bookId)).map((c) => c.id).sort();
    let selections: RowSelection[] = [];
    let timing: LockedTiming | null = null;
    await this.#command('price_list.delete', bookId, async (txEm) => {
      timing = await this.#lockTiming(txEm, bookId);
      // Read before the rows go: what the deleted book priced is what moves.
      selections = await storedSelections(txEm, [bookId]);
      // The channel set goes with the header: `sales_channel_price_lists`
      // cascades on the book's deletion (the bridge refuses an empty set).
      await txEm.nativeDelete(PriceListMatrixEntry, { priceListId: bookId });
      await txEm.nativeDelete(PriceListAudienceMember, { priceListId: bookId });
      await txEm.nativeDelete(PriceList, { id: bookId });
      // #470 stage 5 (D-288, O-3): the book's name, priority and members are not
      // recorded; its price-change history goes with it (`on delete cascade`).
      return {
        result: undefined,
        before: { ...bookAuditSnapshot(viewOf(book, members.map(memberIdOf))), rowCount, channelIds },
        after: null,
      };
    }, () => {
      // Another write may have drafted the book while this one waited for the lock. Its marks reach
      // the rows it left; that the book was in force a moment ago is reason enough to mark them here.
      const wasLive = isLiveStatus(book.status);
      const live = wasLive || isLiveStatus(timing?.status ?? book.status);
      const gone = { status: 'draft', startsAt: null, endsAt: null };
      const marks = timing && wasLive === isLiveStatus(timing.status) ? marksOf({ before: timing, after: gone, pricesMoved: true, channelIds: [], now: timing.now }) : undefined;
      return { kind: 'books', books: [{ facts: [this.#facts(book, { channelIds, live })], selections, retire: true, ...(marks ? { marks } : {}) }] };
    });
  }

  /**
   * Duplicate a book into a draft (FR-036): its own name, channel set, currency
   * and audience; fixed and amount rows × `amountMultiplier`, half-up to four
   * places; percentages verbatim. One command, audited on the copy.
   */
  async duplicate(bookId: string, input: PriceBookDuplicate, scope: PriceBookScope = ALL_BOOKS_SCOPE): Promise<PriceBookView> {
    const em = this.deps.emFactory();
    await this.#visibleBook(em, bookId, scope);
    this.#assertAudienceWritable(input.audience, scope);
    const currencyCode = input.currencyCode.toUpperCase();
    await this.#assertAudience(input.audience, scope);
    await this.#assertChannelsOffer(em, currencyCode, input.channelIds);
    const source = await this.#book(em, bookId);
    const rows = await this.#storedRows(em, bookId);
    const id = randomUUID();
    return this.#command('price_list.duplicate', id, async (txEm, actor) => {
      const view = await this.#insertBook(txEm, id, {
        name: input.name,
        type: source.type === 'sale' ? 'sale' : 'regular',
        currencyCode,
        priority: source.priority,
        startsAt: source.startsAt?.toISOString() ?? null,
        endsAt: source.endsAt?.toISOString() ?? null,
        audience: input.audience,
        channelIds: input.channelIds,
      });
      const copied: PlannedRow[] = [];
      for (const row of rows) {
        const { id: _sourceRowId, ...rest } = row;
        const copy: PlannedRow = {
          ...rest,
          amount: row.priceType === 'percent' || row.amount === null ? row.amount : multiplySignedAmount(row.amount, input.amountMultiplier),
        };
        copied.push(copy);
        txEm.persist(txEm.create(PriceListMatrixEntry, { ...copy, priceListId: id }));
      }
      await txEm.flush();
      await syncProductLines(txEm, [id], 'all');
      // Every copied row is an added line at the copy's own amount; the header carries the multiplier.
      const valueChangeId = await recordValueChange(txEm, {
        priceListId: id,
        action: 'price_list.duplicate',
        actor,
        headerAfter: createdHeaderValues({
          name: view.name,
          priority: view.priority,
          audienceKind: view.audience.kind,
          memberIds: view.audience.memberIds,
          amountMultiplier: input.amountMultiplier,
        }),
        lines: rowValueLines({ added: copied, changed: [], removed: [] }),
      });
      // #470 stage 5 (D-288, O-3): the name, priority, members, multiplier and
      // copied prices are the copy's history's (above); the entry names them.
      return {
        result: view,
        before: null,
        after: {
          ...bookAuditSnapshot(view),
          sourceBookId: bookId,
          rowCount: rows.length,
          channelIds: [...input.channelIds].sort(),
          changedFields: ['amountMultiplier', 'audience', 'name', 'priority', ...(rows.length > 0 ? ['rows'] : [])],
          valueChangeId,
        },
      };
      // The copy is a draft: it prices nowhere until it is activated.
    }, { kind: 'none' }, { rowsWritten: true });
  }

  /**
   * 161 G15 — drop the product lines of `productId` that no row holds any more
   * (a catalogue variant delete cascaded its rows away). The catalogue-event
   * subscriber's work; not a domain write, so no command and no audit row.
   */
  async reconcileProductLines(productId: string): Promise<void> {
    await reconcileProductLines(this.deps.emFactory(), productId);
  }

  /** A visible book, as the admin API answers a caller whose product visibility narrows nothing. */
  async read(bookId: string, scope: PriceBookScope): Promise<PriceBook> {
    return this.#reads().get(bookId, scope, SYSTEM_PRODUCT_SCOPE);
  }

  // ---- Internals ------------------------------------------------------------

  async #book(em: EntityManager, bookId: string): Promise<PriceList> {
    if (!isUuidShape(bookId)) notFound();
    const book = await em.findOne(PriceList, { id: bookId });
    if (!book) notFound();
    return book!;
  }

  /** The book and its members, or the 404 of a missing one when it is out of scope (FR-034). */
  async #visibleBook(em: EntityManager, bookId: string, scope: PriceBookScope): Promise<{ book: PriceList; members: PriceListAudienceMember[] }> {
    if (!isUuidShape(bookId)) notFound();
    const book = await this.#book(em, bookId);
    const members = await em.find(PriceListAudienceMember, { priceListId: bookId });
    if (!bookVisible(scope, scopedOf(book, members))) notFound();
    return { book, members };
  }

  async #storedRows(em: EntityManager, bookId: string): Promise<StoredRow[]> {
    const entries = await em.find(PriceListMatrixEntry, { priceListId: bookId });
    return entries.map(plannedOfEntity);
  }

  /**
   * The stored rows of `selections` and of the rows named by `ids`, in one
   * statement (G18 of 161). Each kind matches through the book's own indexes —
   * `(price_list_id, product_id)`, `(price_list_id, variant_id)` and, for the
   * selections that name no product, `product_id is null` — so the read is the
   * size of what the batch touches, not of the book.
   */
  async #touchedRows(
    em: EntityManager,
    bookId: string,
    selections: ReadonlyArray<Pick<StoredRow, 'variantId' | 'productId' | 'categoryId' | 'attributeKey' | 'attributeValue'>>,
    ids: readonly string[],
  ): Promise<StoredRow[]> {
    const productIds = selections.filter((s) => s.productId !== null && s.variantId === null).map((s) => s.productId!);
    const variantIds = selections.filter((s) => s.variantId !== null).map((s) => s.variantId!);
    const generalKeys = selections
      .filter((s) => s.productId === null && s.variantId === null)
      .map((s) => `${s.categoryId ?? ''}|${s.attributeKey ?? ''}|${s.attributeValue ?? ''}`);
    const uuidIds = ids.filter((id) => isUuidShape(id));
    if (productIds.length + variantIds.length + generalKeys.length + uuidIds.length === 0) return [];
    const rows = (await em.getConnection().execute(
      `select e."id", e."variant_id", e."product_id", e."category_id", e."attribute_key", e."attribute_value",
              e."min_quantity", e."max_quantity", e."price_type", e."amount", e."percent"
         from "price_list_matrix_entries" e
        where e."price_list_id" = ?
          and (e."id" = any(?::uuid[])
               or (e."variant_id" is null and e."product_id" = any(?::uuid[]))
               or e."variant_id" = any(?::uuid[])
               or (e."product_id" is null
                   and coalesce(e."category_id"::text, '') || '|' || coalesce(e."attribute_key", '') || '|' || coalesce(e."attribute_value", '') = any(?::text[])))`,
      [bookId, pgArray(uuidIds), pgArray(productIds), pgArray(variantIds), pgArray(generalKeys)],
      'all',
      em.getTransactionContext(),
    )) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r['id']),
      variantId: (r['variant_id'] as string | null) ?? null,
      productId: (r['product_id'] as string | null) ?? null,
      categoryId: (r['category_id'] as string | null) ?? null,
      attributeKey: (r['attribute_key'] as string | null) ?? null,
      attributeValue: (r['attribute_value'] as string | null) ?? null,
      minQuantity: Number(r['min_quantity']),
      maxQuantity: r['max_quantity'] === null ? null : Number(r['max_quantity']),
      priceType: r['price_type'] === 'percent' ? 'percent' : r['price_type'] === 'amount' ? 'amount' : 'fixed',
      amount: r['amount'] === null ? null : String(r['amount']),
      percent: r['percent'] === null ? null : String(r['percent']),
    }));
  }

  /** The batch's targets, in one read per kind (bounded statements for 5 000 rows). */
  async #lookups(needs: ReturnType<typeof batchNeeds>): Promise<BatchLookups> {
    const reads = this.deps.targetReads;
    const [byId, bySku, variantsBySku, categories, attributes] = await Promise.all([
      needs.productIds.size > 0 ? reads.catalogProductRead.findByIds([...needs.productIds]) : Promise.resolve([]),
      needs.productSkus.size > 0 ? reads.catalogProductRead.findBySkus([...needs.productSkus]) : Promise.resolve([]),
      needs.variantSkus.size > 0 ? reads.catalogProductRead.findVariantsBySkus([...needs.variantSkus]) : Promise.resolve([]),
      needs.categoryIds.size > 0 || needs.categoryPaths.size > 0 ? reads.catalogCategoryRead.listAll() : Promise.resolve([]),
      needs.attributeKeys.size > 0 ? reads.catalogAttributeRead.listAll() : Promise.resolve([]),
    ]);
    // A variant named by id is checked against its product's variants.
    const productIdsOfVariants = new Set<string>(needs.productIds);
    const variants =
      needs.variantIds.size > 0 && productIdsOfVariants.size > 0
        ? await reads.catalogProductRead.listVariantsByProductIds([...productIdsOfVariants])
        : [];
    const liveProducts = byId.filter((p) => p.deletedAt === null);
    const categoryById = new Map(categories.map((c) => [c.id, c]));
    const slugPath = (id: string): string => {
      const parts: string[] = [];
      let current = categoryById.get(id);
      let guard = 0;
      while (current && guard < 64) {
        parts.unshift(current.slug.toLowerCase());
        current = current.parentCategoryId ? categoryById.get(current.parentCategoryId) : undefined;
        guard += 1;
      }
      return parts.join('/');
    };
    const live = categories.filter((c) => c.deletedAt === null);
    return {
      productsById: new Map(liveProducts.map((p) => [p.id, { id: p.id, sku: p.sku }])),
      productsBySku: new Map(bySku.filter((p) => p.deletedAt === null).map((p) => [p.sku, { id: p.id, sku: p.sku }])),
      variantsById: new Map(variants.map((v) => [v.id, { id: v.id, parentProductId: v.parentProductId, sku: v.sku }])),
      variantsBySku: new Map(variantsBySku.map((v) => [v.sku, { id: v.id, parentProductId: v.parentProductId, sku: v.sku }])),
      categoriesById: new Map(live.map((c) => [c.id, { id: c.id }])),
      categoriesByPath: new Map(
        needs.categoryPaths.size > 0 ? live.map((c) => [normaliseCategoryPath(slugPath(c.id)), c.id] as const) : [],
      ),
      attributes: new Map([...needs.attributeKeys].map((key) => [key, attributes.find((a) => a.key === key) ?? null])),
    };
  }

  /** Natural keys of rows, from one labelled read. */
  async #naturalKeys(rows: readonly StoredRow[]): Promise<(row: StoredRow) => ReturnType<typeof diffRowOf>['naturalKey']> {
    if (!this.deps.reads || rows.length === 0) return () => ({});
    const labelled = await this.deps.reads.label(rows, null);
    const byId = new Map(labelled.map((r, i) => [rows[i]!.id, r.naturalKey]));
    return (row) => byId.get(row.id) ?? {};
  }

  /**
   * Whether the caller may give a book this audience (FR-034): a representative
   * only an organization set, and one naming at least one organization — an
   * empty set names none of theirs, so the book would vanish from them on save
   * (`bookVisible`). `403` for a kind they may not write, `400` for the empty set.
   */
  #assertAudienceWritable(audience: PriceBookAudience, scope: PriceBookScope): void {
    if (!audienceKindWritable(scope, audience.kind)) readOnly();
    if (!scope.all && audience.kind === 'organizations' && audience.memberIds.length === 0) {
      validation(
        [{ path: ['audience', 'memberIds'], message: 'Name at least one of your organizations.' }],
        'The audience set was refused.',
        ERROR_CODES.PRICE_BOOK_AUDIENCE_KIND,
      );
    }
  }

  /** FR-002, A4 — every member exists, is of the set's kind and (for a representative) in scope. */
  async #assertAudience(audience: PriceBookAudience, scope: PriceBookScope): Promise<void> {
    if (audience.kind === 'everyone' || audience.memberIds.length === 0) return;
    const ids = audience.memberIds;
    const orgs = new Set((await this.deps.targetReads.organizationDetails.findByIds(ids)).map((o) => o.id));
    const groups = new Set((await this.deps.targetReads.customerGroupRead.findByIds(ids)).map((g) => g.id));
    const issues: RuleIssue[] = [];
    ids.forEach((id, i) => {
      // An organization outside the caller's scope is an unknown one (FR-034).
      const visibleOrg = orgs.has(id) && organizationInScope(scope, id);
      const ofKind = audience.kind === 'organizations' ? visibleOrg : groups.has(id);
      if (ofKind) return;
      const ofOther = audience.kind === 'organizations' ? groups.has(id) : visibleOrg;
      issues.push({
        path: ['audience', 'memberIds', String(i)],
        message: ofOther
          ? 'An audience set is of one kind: organizations and customer groups cannot be mixed.'
          : `Audience member ${id} does not exist.`,
      });
    });
    if (issues.length > 0) validation(issues, 'The audience set was refused.', ERROR_CODES.PRICE_BOOK_AUDIENCE_KIND);
  }

  /** FR-003, K2 — every channel exists and offers the currency, naming the ones that do not. */
  async #assertChannelsOffer(em: EntityManager, currencyCode: string, channelIds: readonly string[]): Promise<void> {
    if (channelIds.length === 0) return;
    const channels = await em.find(SalesChannel, { id: { $in: [...channelIds] } });
    const issues: RuleIssue[] = [];
    channelIds.forEach((id, i) => {
      const channel = channels.find((c) => c.id === id);
      if (!channel) {
        issues.push({ path: ['channelIds', String(i)], message: `Sales channel ${id} does not exist.` });
        return;
      }
      if (![...channel.currencies, channel.defaultCurrency].map((c) => c.toUpperCase()).includes(currencyCode.toUpperCase())) {
        issues.push({
          path: ['channelIds', String(i)],
          message: `Sales channel ${channel.code} does not offer ${currencyCode.toUpperCase()}.`,
        });
      }
    });
    if (issues.length > 0) validation(issues, 'The channel set was refused.', ERROR_CODES.PRICE_BOOK_CHANNEL_CURRENCY);
  }
}

/** The name a base book is created with. */
function baseBookName(currencyCode: string): string {
  return `Base prices ${currencyCode}`;
}

/** A refused batch: overlaps alone are a conflict (409); anything else is a bad request (400). */
function refuseRows(errors: readonly PriceBookRowError[]): never {
  const overlapOnly = errors.every((e) => e.code === 'PRICE_BOOK_ROW_OVERLAP');
  const code = overlapOnly
    ? ERROR_CODES.PRICE_BOOK_ROW_OVERLAP
    : errors.some((e) => e.code === 'PRICE_BOOK_ROW_LIMIT') && errors.every((e) => e.code === 'PRICE_BOOK_ROW_LIMIT')
      ? ERROR_CODES.PRICE_BOOK_ROW_LIMIT
      : ERROR_CODES.PRICE_BOOK_ROW_SHAPE;
  throw new HttpError(
    overlapOnly ? 409 : 400,
    code,
    `The price rows were refused: ${errors.length} ${errors.length === 1 ? 'row fails' : 'rows fail'}.`,
    { errors: [...errors] },
  );
}

function scopedOf(book: PriceList, members: readonly PriceListAudienceMember[]) {
  return {
    audienceKind: book.audienceKind,
    isSystem: book.isSystem,
    organizationIds: members.map((m) => m.organizationId).filter((id): id is string => id !== null),
  };
}

function memberIdOf(m: PriceListAudienceMember): string {
  return (m.organizationId ?? m.customerGroupId)!;
}

function viewOf(book: PriceList, memberIds: string[]): PriceBookView {
  return {
    id: book.id,
    name: book.name,
    type: book.type === 'sale' ? 'sale' : 'regular',
    status: book.status,
    currencyCode: book.currency,
    audience: { kind: book.audienceKind, memberIds },
    priority: book.priority,
    startsAt: book.startsAt ? book.startsAt.toISOString() : null,
    endsAt: book.endsAt ? book.endsAt.toISOString() : null,
    isSystem: book.isSystem,
  };
}

/** A stored row. `?? null`: the ORM hydrates a SQL null as `undefined` (`forceUndefined`). */
function plannedOfEntity(e: PriceListMatrixEntry): StoredRow {
  return {
    id: e.id,
    variantId: e.variantId ?? null,
    productId: e.productId ?? null,
    categoryId: e.categoryId ?? null,
    attributeKey: e.attributeKey ?? null,
    attributeValue: e.attributeValue ?? null,
    minQuantity: e.minQuantity,
    maxQuantity: e.maxQuantity ?? null,
    priceType: e.priceType,
    amount: e.amount ?? null,
    percent: e.percent ?? null,
  };
}

/** A stored base row and a planned one say the same thing: selection, window, kind and value. */
function sameBaseRow(stored: PriceListMatrixEntry, planned: PlannedRow): boolean {
  const value = (v: string | number | null | undefined): number | null => (v === null || v === undefined ? null : Number(v));
  return (
    (stored.variantId ?? null) === (planned.variantId ?? null) &&
    stored.minQuantity === planned.minQuantity &&
    (stored.maxQuantity ?? null) === (planned.maxQuantity ?? null) &&
    stored.priceType === planned.priceType &&
    value(stored.amount) === value(planned.amount) &&
    value(stored.percent) === value(planned.percent)
  );
}

export { priceBookSelectionKind };
