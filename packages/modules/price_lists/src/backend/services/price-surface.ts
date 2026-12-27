import { randomUUID } from 'node:crypto';
import { ForeignKeyConstraintViolationException } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  compareDecimals,
  decimalText,
  displayModeWithholdsAmounts,
  grossUnitPriceHalfUp,
  netRangeOfGrossUnitRange,
  type ListingPriceOrderChunk,
  type ListingPriceOrderQuery,
  type ListingPriceOrderRow,
  type ListingPriceRangePort,
} from '@endora-commerce/contracts';
import { rethrowIfModuleDisabled, SalesChannel } from '@endora-commerce/platform/kernel';
import { PriceDisplayModeOverride } from '../entities/price-display-mode-override.entity.js';
import type { BookLineAnswer, BookPricing, BookPricingViewer, ProfileListingAnswer } from './book-pricing.js';
import { exactGross, netPositionOf, typeRates, type TypeRate } from './gross-order.js';
import { compareDecimal } from './matrix-decimal.js';
import type { PricedProductRef } from './pricing-service.interface.js';
import type { PricingProfile } from './pricing-profile.js';
import {
  emptyPlan,
  mergePlan,
  planMarks,
  productsOfSelections,
  selectingBooks,
  storedSelections,
  targetsForBooks,
  targetsForProducts,
  type ChangeTargets,
  type MarkPlan,
  type ResolvedBookFacts,
  type RowSelection,
  type SurfaceChange,
  type SurfaceProfileRef,
} from './surface-change.js';
import { pgArray } from './sql-array.js';

/**
 * The price surface — feature 160, research R7, `contracts/price-surface.md`.
 *
 * Price sort and the price-range filter read prices precomputed per **pricing
 * profile** (`price_profiles` / `price_profile_prices`): the everyone profile
 * of a channel and currency holds every product it prices; a buyer profile
 * holds only the products whose quantity-1 answer differs from the everyone
 * profile's. The prices are net. Where the shop shows gross ones at several VAT
 * rates, a page reads each product type by itself and merges by the exact gross
 * (issue #3438, `gross-order.ts`). A buyer's page is a **two-stream merge** — the buyer profile's
 * rows, then the everyone profile's rows excluding the products the first
 * stream holds (a scalar probe per row) below the first stream's watermark —
 * so the sort costs two index-ordered streams whatever the number of books.
 *
 * Every row is computed by the batched resolver the cards are priced with
 * (`BookPricing.resolveProfileListing`, the listing resolution of
 * `resolveListing` without the display mode), so the surface and the cards agree
 * by construction; `price-surface-identity.test.ts` holds it.
 *
 * **Freshness — a request never waits on a build** (`contracts/price-surface.md`
 * §3). A pricing write marks, after its commit, what it moved — a (profile,
 * product) mark per product it concerns in each profile it reaches, or a whole
 * profile **stale** when it concerns every product of it (§4's trigger table,
 * {@link PriceSurface.markChanged}) — and asks the `price_lists.surface` worker
 * to refresh. A marked profile keeps serving the surface it had until the
 * worker swaps the refreshed one in: a whole build writes the next generation
 * of rows beside the served one and switches `serving_generation` in the same
 * transaction, and a targeted refresh replaces the marked products' rows of the
 * served generation in one transaction — either way a reader sees the surface
 * before or after, never a mix. Only the **order** may lag a
 * change — by the worker's turnaround, within SC-005's 60 s — never a displayed
 * price: cards are always resolved live. A profile **never built** is
 * registered and its build asked for, and the request is answered at once: a
 * restriction to a bounded set (a category, a search result) is ordered from a
 * live resolution of that set; an unrestricted buyer request is ordered from
 * the everyone surface of its channel and currency, an approximation until its
 * own surface exists; and with no everyone surface either the answer is
 * `unordered`, which the catalogue serves in its default order, cards priced
 * live. Live paths (cart, checkout, product page, quotes, order intake) never
 * read the surface (FR-027).
 */

/**
 * Product rows resolved per statement batch when building a profile. 2 000
 * measured no faster than 500 once the next batch resolves while the previous
 * one is written (issue #416, research R19).
 */
export const BUILD_CHUNK = 500;
/** A stale profile restricted to at most this many products is ordered live. */
const LIVE_ORDER_LIMIT = 5_000;
/** Up to this many products priced in a range are named to the caller's statement by id. */
const NAMED_IN_RANGE = 1_000;
type PricedWithinRange = Parameters<ListingPriceRangePort['productPricedWithinCondition']>[0]['amountRange'];
/** `grossUnitPriceHalfUp` in SQL, over an amount that is never negative; binds the rate as a fraction. */
const grossUnitPriceSql = (amount: string): string =>
  `round(${amount} * (1 + ?::numeric), case when ${amount} = round(${amount}, 2) then 2 else 4 end)`;
/** The generation a profile serves, resolved in the reading statement; binds the profile id. */
const SERVED = `(select "serving_generation" from "price_profiles" where "id" = ?)`;

/** Pairs of builds whose coverage answer this process keeps. */
const COVERAGE_MEMO_LIMIT = 10_000;

/**
 * Passes per worker job: a write that marks a profile during a pass is picked
 * up by the next, so the job runs while writes keep landing (a bulk import),
 * bounded so a job cannot run forever.
 */
const REBUILD_PASSES = 1_000;

/** Above this many products a change concerning a profile rebuilds it whole rather than marking each. */
const PARTIAL_LIMIT = 10_000;

/** Above this many display modes set on categories, a category change marks its subtree (issue #3323). */
const CATEGORY_MODES_READ = 200;

/** Marks (and refreshed rows) written or deleted per statement. */
const MARK_CHUNK = 5_000;

/** A whole build analyses `price_profile_prices` when it wrote at least this many rows… */
const ANALYZE_MIN_ROWS = 1_000;
/** …and at least this share of the rows the statistics know of (or the table has none). */
const ANALYZE_SHARE = 0.2;

/** A served surface: the profile id, the generation readers filter on, and the revision every memo of it is keyed on. */
interface ReadySurface {
  id: string;
  generation: number;
  revision: number;
  /** Every row names its product type, so the surface can be read in gross order (issue #3438). */
  typed: boolean;
}

/** One profile's work as a pass reads it, in one statement (a snapshot: marks committed later wait for the next pass). */
interface DueProfile {
  id: string;
  channelId: string;
  currencyCode: string;
  precedenceVersion: number;
  vector: PricingProfile['vector'];
  state: 'building' | 'ready';
  stale: boolean;
  /** `marked_at` as text — microseconds kept, so "unchanged since the snapshot" is an equality. */
  markedAt: string | null;
  /** The (profile, product) marks the pass read, by id (several per product when several writes marked it). */
  marks: Array<{ id: string; productId: string }>;
}

/**
 * A build that meets a product deleted after it read the catalogue — the
 * insert fails on `price_profile_prices_product_id_foreign` and the build's
 * transaction rolls back — is run again on a fresh read, at most this many
 * times. If its products still vanish, the build throws out of the pass:
 * nothing swapped, every mark kept, and no later profile of the pass built —
 * so no buyer is ever compared with an everyone surface that failed — and the
 * queue's own retry runs the job again (issue #416, review 2 of #424). Each
 * attempt reads the catalogue afresh, so failing all three needs a delete to
 * land inside each attempt's window of one build.
 */
const VANISHED_ATTEMPTS = 3;

/** A build's products kept vanishing under it: the pass ends here, the profile as it was, marks included. */
class ProductsVanished extends Error {}

const PRODUCT_KEY = 'price_profile_prices_product_id_foreign';

/**
 * Whether an error is the product foreign key of `price_profile_prices` — a
 * product deleted after the build read it. MikroORM wraps the driver's error
 * as a `ForeignKeyConstraintViolationException` carrying the driver's fields;
 * the constraint name is read from it, else from what it wraps.
 */
export function isVanishedProduct(err: unknown): boolean {
  if (!(err instanceof ForeignKeyConstraintViolationException) && (err as { code?: unknown } | null)?.code !== '23503') return false;
  const named = (e: unknown): boolean => (e as { constraint?: unknown } | null | undefined)?.constraint === PRODUCT_KEY;
  const e = err as { cause?: unknown; previous?: unknown };
  return named(err) || named(e.cause) || named(e.previous);
}

/** What the read path finds for a profile: a served surface, a live ordering, or nothing yet. */
type SurfaceAnswer = ReadySurface | 'live' | 'missing';

export interface PriceSurfaceDeps {
  emFactory: () => EntityManager;
  books: BookPricing;
  /** Every product the surface prices (through `catalog`'s product read port). */
  listProducts: () => Promise<PricedProductRef[]>;
  /** The given products, through the same port. */
  productsByIds: (ids: readonly string[]) => Promise<PricedProductRef[]>;
  /**
   * `catalog`'s category reads (Principle I: the marking asks the owner, never
   * its tables): which products a category row selects, which products a
   * category's display mode concerns, the assignments a category row is matched
   * on, and a category's chain up to its root, itself first.
   */
  categories: {
    listProductIdsInCategory(categoryId: string): Promise<readonly string[]>;
    listProductIdsInSubtrees(categoryIds: readonly string[]): Promise<readonly string[]>;
    listAssignmentsForProducts(productIds: readonly string[]): Promise<ReadonlyArray<{ productId: string; categoryId: string }>>;
    ancestorsOf(categoryId: string): Promise<ReadonlyArray<{ id: string }>>;
  };
  /** A book's channel set, through the membership accessor (Principle XII). */
  bookChannels: (bookId: string) => Promise<readonly string[]>;
  /** Ask the worker to rebuild the stale profiles; best effort. */
  requestRebuild?: () => Promise<void>;
}

interface SurfaceRow {
  productId: string;
  amount: string;
  maxAmount: string;
  compareAt: string | null;
  sourceTier: 'base' | 'catalogue' | 'buyer' | 'sale';
  productType: string | null;
}

/**
 * A surface row from a listing resolution — the one mapping of the worker's
 * build and of the read path's live ordering, so the two cannot drift.
 */
function rowOf({ id: productId, type }: PricedProductRef, resolution: ProfileListingAnswer['resolution'] | undefined, maxAmount: string | null): SurfaceRow | null {
  const price = resolution?.price;
  if (!price) return null;
  return {
    productId,
    amount: price.amount,
    maxAmount: maxAmount ?? price.amount,
    compareAt: price.source === 'sale' ? price.compareAt : null,
    sourceTier: price.source,
    productType: type ?? null,
  };
}

/**
 * Whether a live answer takes part in a price order for its viewer: priced, and
 * not withheld by the viewer's display mode (issue #491) — a product shown with
 * no price must not be ranked by the price it is not shown.
 */
function orderable(answer: BookLineAnswer | null): boolean {
  return answer !== null && answer.resolution.price !== null && !displayModeWithholdsAmounts(answer.displayMode);
}

/** Whether the two price a product alike; its type is the product's, not the price's. */
function sameRow(a: Omit<SurfaceRow, 'productType'>, b: Omit<SurfaceRow, 'productType'>): boolean {
  return (
    compareDecimal(a.amount, b.amount) === 0 &&
    compareDecimal(a.maxAmount, b.maxAmount) === 0 &&
    (a.compareAt ?? '') === (b.compareAt ?? '') &&
    a.sourceTier === b.sourceTier
  );
}

export class PriceSurface {
  readonly #coverage = new Map<string, boolean>();

  constructor(private readonly deps: PriceSurfaceDeps) {}

  /** Every profile stale — still served — until rebuilt: what a write that says nothing about itself costs. */
  async markStale(): Promise<void> {
    await this.markChanged({ kind: 'all' });
  }

  /**
   * After a committed pricing write: mark what it moved (`contracts/price-surface.md`
   * §4) and ask the worker for a refresh. Every mark of one change is written
   * in one transaction, so a worker pass sees all of it or none. A marking that
   * fails falls back to marking every profile stale — the surface may then be
   * slow to catch up, but it is never left silently wrong.
   */
  async markChanged(change: SurfaceChange): Promise<void> {
    if (change.kind === 'none') return;
    try {
      await this.#mark(change);
    } catch (err) {
      try {
        await this.#markEvery();
      } catch {
        throw err;
      }
    }
    await this.requestRefresh();
  }

  /** Ask the worker to do what is marked; best effort. */
  async requestRefresh(): Promise<void> {
    await this.deps.requestRebuild?.().catch(() => undefined);
  }

  /**
   * Ask again for marks that wait (issue #3366). The request follows the commit that wrote them, so
   * a process that ends in between, or a queue that refuses it, leaves them with no job.
   */
  async requestPending(): Promise<void> {
    if (await this.hasPendingWork()) await this.requestRefresh();
  }

  /**
   * The marks of a change inside the caller's transaction, so that both are kept or neither is
   * (issue #3366: nothing later repairs a book whose marks were lost, because a change that moves no
   * price marks nothing). The caller asks for the refresh once it has committed.
   */
  async markWithin(em: EntityManager, change: SurfaceChange): Promise<void> {
    if (change.kind === 'none') return;
    const within = (inner: EntityManager) => new PriceSurface({ ...this.deps, emFactory: () => inner });
    try {
      await em.transactional((inner) => within(inner).#mark(change));
    } catch {
      await within(em).#markEvery();
    }
  }

  /**
   * Issue #3323 — the products a change of these categories can put on the surface or take off it. A
   * product is off it while the display mode that wins for it is `none`, and between two of its
   * **own** categories the deeper one wins, then the lower order (`pickCategoryOverride`). So only a
   * product assigned to a category set to `none` and to one set to another mode can change, and only
   * when a changed category is one of the two or above one of them. A moved category is still above
   * everything it took along, so the tree as it is now answers for the old place too.
   *
   * With many display modes set, asking for each chain costs more than it saves: the products of the
   * changed subtrees are marked instead.
   */
  async #productsBetweenDisplayModes(categoryIds: readonly string[]): Promise<Set<string>> {
    const modes = await this.deps
      .emFactory()
      .find(PriceDisplayModeOverride, { scope: 'category' }, { fields: ['targetId', 'mode'], limit: CATEGORY_MODES_READ + 1 });
    const { categories } = this.deps;
    if (modes.length > CATEGORY_MODES_READ) return new Set(await categories.listProductIdsInSubtrees(categoryIds));
    const withheld = modes.filter((m) => displayModeWithholdsAmounts(m.mode)).map((m) => m.targetId);
    const shown = modes.filter((m) => !displayModeWithholdsAmounts(m.mode)).map((m) => m.targetId);
    const out = new Set<string>();
    if (withheld.length === 0 || shown.length === 0) return out;

    const changed = new Set(categoryIds);
    const productsOf = new Map<string, Promise<readonly string[]>>();
    const products = (id: string): Promise<readonly string[]> => {
      const held = productsOf.get(id) ?? categories.listProductIdsInCategory(id);
      productsOf.set(id, held);
      return held;
    };
    for (const [own, others] of [
      [withheld, shown],
      [shown, withheld],
    ] as const) {
      for (const id of own) {
        if (!(await categories.ancestorsOf(id)).some((c) => changed.has(c.id))) continue;
        const inOwn = new Set(await products(id));
        if (inOwn.size === 0) continue;
        for (const other of others) for (const p of await products(other)) if (inOwn.has(p)) out.add(p);
      }
    }
    return out;
  }

  async #markEvery(where = 'true', params: unknown[] = []): Promise<void> {
    await this.deps
      .emFactory()
      .execute(`update "price_profiles" set "stale" = true, "marked_at" = clock_timestamp() where ${where}`, params);
  }

  async #mark(change: Exclude<SurfaceChange, { kind: 'none' }>): Promise<void> {
    switch (change.kind) {
      case 'all':
        await this.#markEvery();
        return;
      case 'channels': {
        const ids = new Set(change.channelIds ?? []);
        if (change.channelCodes && change.channelCodes.length > 0) {
          const channels = await this.deps
            .emFactory()
            .find(SalesChannel, { code: { $in: [...change.channelCodes] } }, { fields: ['id'] });
          for (const c of channels) ids.add(c.id);
        }
        if (ids.size === 0) return;
        await this.#markEvery(`"sales_channel_id" = any(?::uuid[])`, [pgArray([...ids])]);
        return;
      }
      case 'books': {
        let plan = emptyPlan();
        // Read once per change (review finding 9 of release 0.108.0): every
        // profile — again only after a retire has dropped some — and each
        // book's current channel set.
        let profiles: SurfaceProfileRef[] | null = null;
        const channelsOf = new Map<string, Promise<readonly string[]>>();
        const currentChannels = (bookId: string): Promise<readonly string[]> => {
          let held = channelsOf.get(bookId);
          if (!held) {
            held = this.deps.bookChannels(bookId);
            channelsOf.set(bookId, held);
          }
          return held;
        };
        for (const book of change.books) {
          if (book.retire) {
            await this.#retire(book.facts.map((f) => f.bookId));
            profiles = null;
          }
          const { marks } = book;
          if (marks === 'none') continue;
          profiles ??= await this.#profileRefs();
          if (profiles.length === 0) break;
          const facts: ResolvedBookFacts[] = [];
          for (const f of book.facts) {
            facts.push({ ...f, channelIds: f.channelIds ?? (f.live && !f.isSystem ? await currentChannels(f.bookId) : []) });
          }
          const targets = targetsForBooks(facts, marks ? profiles.filter((p) => marks.channelIds.includes(p.channelId)) : profiles);
          if (targets.own.length === 0 && targets.shared.length === 0) continue;
          const selections =
            book.selections === 'stored'
              ? await storedSelections(this.deps.emFactory(), [...new Set(book.facts.map((f) => f.bookId))])
              : book.selections;
          plan = mergePlan(plan, await this.#plan(targets, await this.#productsOf(selections)));
        }
        await this.#write(plan);
        return;
      }
      case 'products': {
        const profiles = await this.#profileRefs();
        await this.#write(await this.#plan(targetsForProducts(profiles, change.currencyCodes), new Set(change.productIds)));
        return;
      }
      case 'categories':
      case 'category_tree': {
        const products =
          change.kind === 'categories'
            ? new Set(await this.deps.categories.listProductIdsInSubtrees(change.categoryIds))
            : await this.#productsBetweenDisplayModes(change.categoryIds);
        if (products.size === 0) return;
        const profiles = await this.#profileRefs();
        await this.#write(await this.#plan(targetsForProducts(profiles), products));
        return;
      }
      case 'attributes': {
        // The books that price on the attribute, and the products their rows on it select.
        const rows = await this.deps.emFactory().execute<
          Array<{ id: string; currency_code: string; audience_kind: ResolvedBookFacts['audienceKind']; is_system: boolean; status: string; product_id: string | null; category_id: string | null; attribute_key: string }>
        >(
          `select distinct l."id", l."currency_code", l."audience_kind", l."is_system", l."status",
                  e."product_id", e."category_id", e."attribute_key"
             from "price_list_matrix_entries" e join "price_lists" l on l."id" = e."price_list_id"
            where e."attribute_key" = any(?::text[])`,
          [pgArray(change.attributeKeys)],
        );
        const books = new Map<string, { facts: { bookId: string; currencyCode: string; audienceKind: ResolvedBookFacts['audienceKind']; isSystem: boolean; live: boolean }; selections: RowSelection[] }>();
        for (const r of rows) {
          const held = books.get(r.id) ?? {
            facts: { bookId: r.id, currencyCode: r.currency_code, audienceKind: r.audience_kind, isSystem: r.is_system, live: r.is_system || r.status === 'active' || r.status === 'scheduled' },
            selections: [],
          };
          held.selections.push({ productId: r.product_id, categoryId: r.category_id, attributeKey: r.attribute_key });
          books.set(r.id, held);
        }
        if (books.size === 0) return;
        await this.#mark({ kind: 'books', books: [...books.values()].map((b) => ({ facts: [b.facts], selections: b.selections })) });
        return;
      }
    }
  }

  /** Every profile, as the marking reads it — one statement. */
  async #profileRefs(): Promise<SurfaceProfileRef[]> {
    const rows = await this.deps.emFactory().execute<
      Array<{ id: string; sales_channel_id: string; currency_code: string; book_vector: PricingProfile['vector'] }>
    >(`select "id", "sales_channel_id", "currency_code", "book_vector" from "price_profiles"`);
    return rows.map((r) => ({
      id: r.id,
      channelId: r.sales_channel_id,
      currencyCode: r.currency_code.trim().toUpperCase(),
      bookIds: r.book_vector.map((v) => v.bookId),
    }));
  }

  /** A deleted book's buyer profiles can never be asked for again: drop them (rows and marks cascade). */
  async #retire(bookIds: readonly string[]): Promise<void> {
    for (const bookId of new Set(bookIds)) {
      await this.deps
        .emFactory()
        .execute(`delete from "price_profiles" where "book_vector" @> ?::jsonb`, [JSON.stringify([{ bookId }])]);
    }
  }

  async #productsOf(selections: readonly RowSelection[]): Promise<Set<string> | 'all'> {
    return productsOfSelections(selections, (categoryId) => this.deps.categories.listProductIdsInCategory(categoryId));
  }

  /** {@link planMarks} with its two reads: the books that may select each product, and the rows the buyer surfaces hold. */
  async #plan(targets: ChangeTargets, products: Set<string> | 'all'): Promise<MarkPlan> {
    const buyers = targets.shared.filter((p) => p.bookIds.length > 0);
    const partial = products !== 'all' && products.size > 0 && products.size <= PARTIAL_LIMIT;
    const ids = partial ? [...products] : [];
    const em = this.deps.emFactory();
    const selecting =
      partial && buyers.length > 0
        ? await selectingBooks(em, [...new Set(buyers.flatMap((p) => p.bookIds))], ids, (productIds) =>
            this.deps.categories.listAssignmentsForProducts(productIds),
          )
        : { byProduct: new Map(), any: new Set<string>() };
    const held = new Map<string, Set<string>>();
    if (partial && buyers.length > 0) {
      const rows = await em.execute<Array<{ profile_id: string; product_id: string }>>(
        `select pp."profile_id", pp."product_id"
           from "price_profile_prices" pp
           join "price_profiles" f on f."id" = pp."profile_id" and pp."generation" = f."serving_generation"
          where pp."profile_id" = any(?::uuid[]) and pp."product_id" = any(?::uuid[])`,
        [pgArray(buyers.map((p) => p.id)), pgArray(ids)],
      );
      for (const r of rows) {
        const set = held.get(r.profile_id);
        if (set) set.add(r.product_id);
        else held.set(r.profile_id, new Set([r.product_id]));
      }
    }
    return planMarks({ targets, products, selecting, held, partialLimit: PARTIAL_LIMIT });
  }

  /** Write a plan's marks in one transaction (a pass reads all of them or none). */
  async #write(plan: MarkPlan): Promise<void> {
    if (plan.full.size === 0 && plan.products.size === 0) return;
    const profileIds: string[] = [];
    const productIds: string[] = [];
    for (const [profileId, products] of plan.products) {
      for (const productId of products) {
        profileIds.push(profileId);
        productIds.push(productId);
      }
    }
    await this.deps.emFactory().transactional(async (em) => {
      if (plan.full.size > 0) {
        await em.execute(`update "price_profiles" set "stale" = true, "marked_at" = clock_timestamp() where "id" = any(?::uuid[])`, [
          pgArray([...plan.full]),
        ]);
      }
      for (let start = 0; start < profileIds.length; start += MARK_CHUNK) {
        await em.execute(
          `insert into "price_profile_stale_products" ("profile_id", "product_id")
           select m."profile_id", m."product_id"
             from unnest(?::uuid[], ?::uuid[]) as m("profile_id", "product_id")
            where exists (select 1 from "price_profiles" f where f."id" = m."profile_id")`,
          [pgArray(profileIds.slice(start, start + MARK_CHUNK)), pgArray(productIds.slice(start, start + MARK_CHUNK))],
        );
      }
    });
  }

  /**
   * The worker's job (`contracts/price-surface.md` §4). Each pass reads its work
   * in one statement — every never-built and every stale profile, every
   * (profile, product) mark — and does it: a never-built or stale profile is
   * built whole from its stored vector, a marked one has just the marked
   * products re-resolved. The everyone profiles go first (never-built before
   * marked), then the buyer profiles (never-built before marked), because a
   * buyer surface is stored as its difference from the everyone surface and
   * must be compared with the everyone surface this pass leaves. A pass clears
   * only the marks it read (by id), so a write that marks a profile
   * during a pass is done by the next; passes repeat while a pass leaves work.
   * Answers how many profiles were built or refreshed.
   */
  async rebuildStale(): Promise<number> {
    let done = 0;
    for (let n = 0; n < REBUILD_PASSES; n += 1) {
      const due = await this.#due();
      if (due.length === 0) break;
      for (const item of due) {
        const profile = await this.deps.books.profileFromVector({
          channelId: item.channelId,
          currencyCode: item.currencyCode,
          precedenceVersion: item.precedenceVersion,
          vector: item.vector,
        });
        const everyone = item.vector.length === 0 ? null : await this.#everyoneOf(profile);
        // A failure — products that kept vanishing included — ends the pass:
        // a buyer must not be built against an everyone surface that failed.
        if (item.state === 'building' || item.stale) await this.#build(profile, everyone, item);
        else await this.#refresh(item, profile, everyone);
        done += 1;
      }
    }
    return done;
  }

  /**
   * Whether a pass would find work now — the read {@link rebuildStale} loops
   * on, so the two cannot disagree. The worker asks it once a job completes
   * (issue #427): a mark committed after the job's final empty read had its
   * enqueue deduplicated against the still-active job, and only this check
   * asks for the job that does it.
   */
  async hasPendingWork(): Promise<boolean> {
    return (await this.#due()).length > 0;
  }

  async #due(): Promise<DueProfile[]> {
    const rows = await this.deps.emFactory().execute<
      Array<{
        id: string;
        sales_channel_id: string;
        currency_code: string;
        precedence_version: number;
        book_vector: PricingProfile['vector'];
        state: 'building' | 'ready';
        stale: boolean;
        marked_at: string | null;
        marks: Array<[string | number, string]> | null;
      }>
    >(
      `select f."id", f."sales_channel_id", f."currency_code", f."precedence_version", f."book_vector",
              f."state", f."stale", f."marked_at"::text as "marked_at",
              (select json_agg(json_build_array(m."id"::text, m."product_id"))
                 from "price_profile_stale_products" m where m."profile_id" = f."id") as "marks"
         from "price_profiles" f
        where f."state" = 'building' or f."stale"
           or exists (select 1 from "price_profile_stale_products" m where m."profile_id" = f."id")
        order by (jsonb_array_length(f."book_vector") > 0) asc, (f."state" = 'building') desc,
                 jsonb_array_length(f."book_vector") asc`,
    );
    return rows.map((r) => ({
      id: r.id,
      channelId: r.sales_channel_id,
      currencyCode: r.currency_code.trim(),
      precedenceVersion: Number(r.precedence_version),
      vector: r.book_vector,
      state: r.state,
      stale: r.stale,
      markedAt: r.marked_at,
      marks: (r.marks ?? []).map(([id, productId]) => ({ id: String(id), productId })),
    }));
  }

  /** {@link ListingPriceOrderPort.orderByUnitPrice} for one viewer. */
  async orderByUnitPrice(query: ListingPriceOrderQuery, viewer: BookPricingViewer): Promise<ListingPriceOrderChunk> {
    const empty: ListingPriceOrderChunk = { rows: [], exhausted: true, sourceRowsRead: 0 };
    if (query.limit <= 0) return { rows: [], exhausted: false, sourceRowsRead: 0 };
    if (query.restrictToProductIds !== undefined && query.restrictToProductIds.length === 0) return empty;
    const profiles = await this.deps.books.profilesFor(viewer);
    if (!profiles) return empty;
    const { buyer, everyone } = profiles;
    const currency = buyer.currencyCode;

    const everyoneReady = await this.#served(everyone, query);
    const buyerReady = buyer === everyone ? null : await this.#served(buyer, query);
    if (everyoneReady === 'live' || buyerReady === 'live') return this.#orderLive(query, viewer, currency);
    // Nothing built for the channel and currency yet: no order to give. The
    // catalogue serves its default order, cards priced live, while the worker builds.
    if (everyoneReady === 'missing') return { rows: [], exhausted: false, sourceRowsRead: 0, unordered: true };
    // The buyer's own surface is not built yet: the everyone order stands in.
    const buyerServed = buyerReady === 'missing' ? null : buyerReady;
    // A buyer surface that holds every product the everyone surface holds leaves
    // the everyone stream nothing to contribute — and an anti-join that can only
    // exclude would scan the everyone surface to find that out (an organization
    // with an all-products percentage, sorted against its discount).
    const covered = buyerServed !== null && (await this.#buyerCoversEveryone(buyerServed, everyoneReady));
    // A walk that began by gross and met a surface without stored types would go on by net and could
    // repeat products once; nothing takes the types from a built surface today.
    const rates = everyoneReady.typed && buyerServed?.typed !== false ? grossRatesOf(query) : null;
    return this.#twoStreams(query, rates, everyoneReady, buyerServed, currency, covered);
  }

  /**
   * {@link ListingPriceRangePort.productPricedWithinCondition} for one viewer. A
   * buyer's own row wins over the everyone row of the same product.
   *
   * Few matching products are named one by one, which lets the caller's statement
   * start from them. More are gathered once and looked up in memory. Both forms
   * leave Postgres nothing to estimate: placed as a plain `in (select …)`, a low
   * estimate compared every product with every matching price (55 s for one count
   * over 50 000 products), and a price read per product hid the cost of the
   * caller's other joins with the same result.
   */
  async pricedWithinCondition(
    range: PricedWithinRange,
    viewer: BookPricingViewer,
  ): Promise<{ sql: (productId: string) => string; params: string[] } | null> {
    const profiles = await this.deps.books.profilesFor(viewer);
    if (!profiles) return { sql: () => 'false', params: [] };
    const { buyer, everyone } = profiles;
    const everyoneReady = await this.#stored(everyone);
    const buyerReady = buyer === everyone ? null : await this.#stored(buyer);
    // Nothing stands in for a buyer's missing prices: the everyone price would
    // leave out products their own price puts in the range.
    if (everyoneReady === null || (buyer !== everyone && buyerReady === null)) return null;
    const ids = [everyoneReady.id, ...(buyerReady === null ? [] : [buyerReady.id])];
    const rows = this.#pricedWithinRows(range, everyoneReady.id, buyerReady?.id ?? null, await this.#withheldSince(ids));
    const first = (await this.deps.emFactory().getConnection().execute(`${rows.sql} limit ?`, [...rows.params, NAMED_IN_RANGE + 1])) as Array<{ product_id: string }>;
    if (first.length <= NAMED_IN_RANGE) {
      return { sql: (productId) => `${productId} = any(?::uuid[])`, params: [pgArray(first.map((r) => r.product_id))] };
    }
    // `unnest(array(…))` keeps the lookup in memory whatever its size, and the `case` keeps it from
    // being turned into a join. A build that swaps in before the caller's statement is read whole.
    return {
      sql: (productId) => `case when ${productId} in (select unnest(array(${rows.sql}))) then true else false end`,
      params: rows.params,
    };
  }

  /**
   * The products withheld from every viewer (their display mode is `none`, issue
   * #491) that the profiles may still store a price of, because they wait for the
   * worker. A count or a facet reads no live price, so this keeps a price hidden a
   * moment ago out of them. One statement while nothing waits.
   */
  async #withheldSince(profileIds: readonly string[]): Promise<string[]> {
    const em = this.deps.emFactory();
    const waiting = await em.execute<Array<{ id: string; stale: boolean }>>(
      `select p."id", p."stale" from "price_profiles" p where p."id" = any(?::uuid[])
          and (p."stale" or exists (select 1 from "price_profile_stale_products" m where m."profile_id" = p."id"))`,
      [pgArray(profileIds)],
    );
    if (waiting.length === 0) return [];
    const overrides = await em.find(PriceDisplayModeOverride, { scope: { $in: ['product', 'category'] }, mode: 'none' }, { fields: ['scope', 'targetId'] });
    const ids = new Set<string>();
    for (const o of overrides) {
      if (o.scope === 'product') ids.add(o.targetId);
      else for (const id of await this.deps.categories.listProductIdsInCategory(o.targetId)) ids.add(id);
    }
    if (ids.size === 0) return [];
    let candidates = [...ids];
    if (!waiting.some((p) => p.stale)) {
      const marked = await em.execute<Array<{ product_id: string }>>(
        `select distinct "product_id" from "price_profile_stale_products" where "profile_id" = any(?::uuid[]) and "product_id" = any(?::uuid[])`,
        [pgArray(waiting.map((p) => p.id)), pgArray(candidates)],
      );
      candidates = marked.map((m) => m.product_id);
    }
    return this.deps.books.withheldAmong(candidates);
  }

  /** The products priced in the range: the buyer's own rows, and the everyone rows of the other products. */
  #pricedWithinRows(
    range: PricedWithinRange,
    everyoneId: string,
    buyerId: string | null,
    withheld: readonly string[],
  ): { sql: string; params: string[] } {
    const params: string[] = [];
    const net = range.grossAtRate === undefined ? range : netRangeOfGrossUnitRange(range, range.grossAtRate);
    const rowsOf = (alias: string, id: string): string => {
      params.push(id, id, net.min ?? '-Infinity', net.max ?? 'Infinity');
      let priced =
        `select ${alias}."product_id" from "price_profile_prices" ${alias} where ${alias}."profile_id" = ?` +
        ` and ${alias}."generation" = ${SERVED} and ${alias}."amount" between ?::numeric and ?::numeric`;
      if (range.grossAtRate !== undefined) {
        params.push(decimalText(range.grossAtRate), range.min ?? '-Infinity', range.max ?? 'Infinity');
        priced += ` and ${grossUnitPriceSql(`${alias}."amount"`)} between ?::numeric and ?::numeric`;
      }
      if (withheld.length === 0) return priced;
      params.push(pgArray(withheld));
      return `${priced} and (${alias}."product_id" in (select unnest(?::uuid[]))) is not true`;
    };
    if (buyerId === null) return { sql: rowsOf('e', everyoneId), params };
    // The buyer's products are gathered once too: a buyer profile holds only those whose answer differs.
    const sql =
      `${rowsOf('b', buyerId)} union all ${rowsOf('e', everyoneId)}` +
      ` and (e."product_id" in (select unnest(array(select x."product_id" from "price_profile_prices" x` +
      ` where x."profile_id" = ? and x."generation" = ${SERVED})))) is not true`;
    params.push(buyerId, buyerId);
    return { sql, params };
  }

  /**
   * {@link ListingPriceOrderPort.pricedProductIds}: membership, from a live
   * resolution of the set. A product the viewer's display mode withholds
   * (`none`, issue #491) is not priced for them: it belongs to the unpriced
   * tail, as the surface leaves it out of the order.
   */
  async pricedProductIds(productIds: readonly string[], viewer: BookPricingViewer): Promise<ReadonlySet<string>> {
    const out = new Set<string>();
    if (productIds.length === 0) return out;
    const products = await this.deps.productsByIds([...new Set(productIds)]);
    const listed = await this.deps.books.resolveListing(products, viewer);
    for (const [productId, answer] of listed) if (orderable(answer.answer)) out.add(productId);
    return out;
  }

  // ---- Internals --------------------------------------------------------------

  /**
   * The surface served for the profile — stale or not, a served surface is
   * served — or, for a profile never built, `'live'` when the request is
   * restricted to a bounded set and `'missing'` otherwise. A never-built profile
   * is registered and its build asked for; the request never builds.
   */
  async #served(profile: PricingProfile, query: ListingPriceOrderQuery): Promise<SurfaceAnswer> {
    const held = await this.#stored(profile);
    if (held !== null) return held;
    if (query.restrictToProductIds !== undefined && query.restrictToProductIds.length <= LIVE_ORDER_LIMIT) return 'live';
    return 'missing';
  }

  /** The profile's served surface; `null` for one never built, which is registered and its build asked for. */
  async #stored(profile: PricingProfile): Promise<ReadySurface | null> {
    const held = await this.#profileRow(profile);
    if (held && held.state === 'ready') return held;
    await this.#ensureRow(profile);
    await this.deps.requestRebuild?.().catch(() => undefined);
    return null;
  }

  async #profileRow(profile: PricingProfile): Promise<(ReadySurface & { state: string }) | null> {
    const [row] = await this.deps
      .emFactory()
      .execute<Array<{ id: string; state: string; serving_generation: number; revision: number; product_types_stored: boolean }>>(
        `select "id", "state", "serving_generation", "revision", "product_types_stored" from "price_profiles"
          where "sales_channel_id" = ? and "currency_code" = ? and "precedence_version" = ? and "key_hash" = ?`,
        [profile.channelId, profile.currencyCode, profile.precedenceVersion, profile.key],
      );
    if (!row) return null;
    return {
      id: row.id,
      state: row.state,
      generation: Number(row.serving_generation),
      revision: Number(row.revision),
      typed: row.product_types_stored,
    };
  }

  /**
   * Whether every product of the everyone surface has a row on the buyer's —
   * answered once per pair of builds and memoised in this process (a build or a
   * targeted refresh moves the revision, so a stale answer is never read; the
   * page statement checks the pair).
   *
   * Each surface's product ids are read by themselves — one index range each —
   * and compared here. Any statement matching one surface's rows against the
   * other's is at the planner's mercy: on a table analysed while empty, as a
   * fresh install's and the bench's are, `not exists` was planned as a
   * nested-loop anti join filtering every buyer row per everyone row (428 s for
   * an all-products buyer on the SC-005 fixture), and a scalar `limit 1` probe
   * was served from the ordering index, a range scan of the buyer surface per
   * probe (47 s) — `price-surface-plans.test.ts`.
   */
  async #buyerCoversEveryone(buyer: ReadySurface, everyone: ReadySurface): Promise<boolean> {
    const key = `${buyer.id}@${buyer.revision}|${everyone.id}@${everyone.revision}`;
    const held = this.#coverage.get(key);
    if (held !== undefined) return held;
    const em = this.deps.emFactory();
    const idsOf = async (surface: ReadySurface): Promise<string[]> =>
      (
        await em.execute<Array<{ coverage: string }>>(
          `select "product_id" as "coverage" from "price_profile_prices" where "profile_id" = ? and "generation" = ?`,
          [surface.id, surface.generation],
        )
      ).map((r) => r.coverage);
    const buyerIds = await idsOf(buyer);
    const everyoneIds = await idsOf(everyone);
    let covered = buyerIds.length >= everyoneIds.length;
    if (covered) {
      const held = new Set(buyerIds);
      covered = everyoneIds.every((id) => held.has(id));
    }
    if (this.#coverage.size >= COVERAGE_MEMO_LIMIT) this.#coverage.clear();
    this.#coverage.set(key, covered);
    return covered;
  }

  async #ensureRow(profile: PricingProfile): Promise<string> {
    await this.deps.emFactory().execute(
      `insert into "price_profiles"
         ("id", "sales_channel_id", "currency_code", "precedence_version", "key_hash", "book_vector", "state")
       values (?, ?, ?, ?, ?, ?::jsonb, 'building')
       on conflict ("sales_channel_id", "currency_code", "precedence_version", "key_hash") do nothing`,
      [randomUUID(), profile.channelId, profile.currencyCode, profile.precedenceVersion, profile.key, JSON.stringify(profile.vector)],
    );
    return (await this.#profileRow(profile))!.id;
  }

  async #everyoneOf(profile: PricingProfile): Promise<PricingProfile> {
    return this.deps.books.profileFromVector({
      channelId: profile.channelId,
      currencyCode: profile.currencyCode,
      precedenceVersion: profile.precedenceVersion,
      vector: [],
    });
  }

  /** The everyone surface a buyer profile is stored against — built first when it has none. */
  async #everyoneServed(everyone: PricingProfile): Promise<ReadySurface> {
    const held = await this.#profileRow(everyone);
    if (held && held.state === 'ready') return held;
    const id = await this.#build(everyone, null);
    return (await this.#profileRow(everyone)) ?? { id, generation: 0, revision: 0, typed: false };
  }

  /**
   * The products a buyer profile can price differently from the everyone
   * profile: those the rows of its own (buyer) books select — every other
   * product resolves over the same books as the everyone profile and answers
   * what it answers, so it has no row. `'all'` when a row may select anything.
   */
  async #buyerCandidates(profile: PricingProfile): Promise<Set<string> | 'all'> {
    const own = profile.books.filter((b) => b.audience.kind !== 'everyone').map((b) => b.id);
    if (own.length === 0) return new Set();
    return this.#productsOf(await storedSelections(this.deps.emFactory(), own));
  }

  /**
   * The surface rows of `products` for the profile, in chunks: each resolved by
   * the batched resolver the cards use (`resolveProfileListing`, the listing
   * resolution without the display mode the surface does not store), and — for
   * a buyer profile — only those that differ from the everyone surface's served
   * row (sparse), read beside the resolution. A product everyone can buy and
   * this profile cannot is not representable as a row, and cannot happen (a
   * buyer row always has the catalogue price to fall back to).
   *
   * The next chunk is resolved while the previous one is written (issue #416):
   * the resolution reads on connections of its own, the write runs on the
   * caller's, so the two overlap. Writes stay one at a time and in order. A
   * failure of either — in any chunk — is this call's failure, and a failed
   * write fails it at once, not after the chunk resolving beside it: the
   * caller's transaction is aborted by then, and rolls back, so a
   * half-written generation is never swapped in (§3). A read left behind by a
   * failure goes to `leftovers`, which the caller settles before it tries
   * again, so two attempts never hold the pool at once.
   */
  async #rowsOf(
    profile: PricingProfile,
    products: readonly PricedProductRef[],
    everyone: ReadySurface | null,
    write: (rows: SurfaceRow[]) => Promise<void>,
    /** Reads still in flight when this call failed: the caller settles them before another attempt. */
    leftovers: Array<Promise<unknown>>,
  ): Promise<void> {
    let writing: Promise<void> = Promise.resolve();
    let reading: Promise<unknown> | null = null;
    let abort!: (err: unknown) => void;
    const aborted = new Promise<never>((_, reject) => {
      abort = reject;
    });
    aborted.catch(() => undefined);
    try {
      for (let start = 0; start < products.length; start += BUILD_CHUNK) {
        const chunk = products.slice(start, start + BUILD_CHUNK);
        const reads = Promise.all([
          this.deps.books.resolveProfileListing(chunk, profile),
          everyone ? this.#servedRows(everyone, chunk) : null,
        ]);
        reads.catch(() => undefined);
        reading = reads;
        const [listed, base] = await Promise.race([reads, aborted]);
        reading = null;
        let rows = chunk
          .map((p) => {
            const answer = listed.get(p.id);
            return rowOf(p, answer?.resolution, answer?.maxAmount ?? null);
          })
          .filter((r): r is SurfaceRow => r !== null);
        if (base) {
          rows = rows.filter((r) => {
            const held = base.get(r.productId);
            return !held || !sameRow(held, r);
          });
        }
        await writing;
        if (rows.length > 0) {
          writing = write(rows).catch((err: unknown) => {
            abort(err);
            throw err;
          });
          // Handled now, awaited later: a write failing while the next chunk
          // resolves is not an unhandled rejection, and is still this call's.
          writing.catch(() => undefined);
        } else {
          writing = Promise.resolve();
        }
      }
      await writing;
    } catch (err) {
      if (reading) leftovers.push(reading);
      await writing.catch(() => undefined);
      throw err;
    }
  }

  /**
   * The everyone surface's served rows of `chunk`: one statement on a
   * connection of its own, never the build's — the everyone rows were committed
   * by an earlier build or refresh, and the build's connection is busy writing.
   */
  async #servedRows(everyone: ReadySurface, chunk: readonly PricedProductRef[]): Promise<Map<string, Omit<SurfaceRow, 'productType'>>> {
    const rows = await this.deps.emFactory().execute<
      Array<{ product_id: string; amount: string; max_amount: string; compare_at: string | null; source_tier: SurfaceRow['sourceTier'] }>
    >(
      `select "product_id", "amount", "max_amount", "compare_at", "source_tier"
         from "price_profile_prices"
        where "profile_id" = ? and "generation" = (select "serving_generation" from "price_profiles" where "id" = ?)
          and "product_id" = any(?::uuid[])`,
      [everyone.id, everyone.id, pgArray(chunk.map((p) => p.id))],
    );
    return new Map(
      rows.map((r) => [
        r.product_id,
        {
          productId: r.product_id,
          amount: String(r.amount),
          maxAmount: String(r.max_amount),
          compareAt: r.compare_at === null ? null : String(r.compare_at),
          sourceTier: r.source_tier,
        } satisfies Omit<SurfaceRow, 'productType'>,
      ]),
    );
  }

  async #insertRows(em: EntityManager, id: string, generation: number, rows: readonly SurfaceRow[]): Promise<void> {
    await em.execute(
      `insert into "price_profile_prices" ("profile_id", "generation", "product_id", "amount", "max_amount", "compare_at", "source_tier", "product_type")
       select ?, ?, * from unnest(?::uuid[], ?::numeric[], ?::numeric[], ?::numeric[], ?::varchar[], ?::varchar[])`,
      [
        id,
        generation,
        pgArray(rows.map((r) => r.productId)),
        pgArray(rows.map((r) => r.amount)),
        pgArray(rows.map((r) => r.maxAmount)),
        pgArray(rows.map((r) => r.compareAt)),
        pgArray(rows.map((r) => r.sourceTier)),
        pgArray(rows.map((r) => r.productType)),
      ],
    );
  }

  /** Delete the marks a pass read — by id: a mark a write added since is another row, and stays. */
  async #clearMarks(em: EntityManager, marks: DueProfile['marks']): Promise<void> {
    for (let start = 0; start < marks.length; start += MARK_CHUNK) {
      await em.execute(`delete from "price_profile_stale_products" where "id" = any(?::bigint[])`, [
        pgArray(marks.slice(start, start + MARK_CHUNK).map((m) => m.id)),
      ]);
    }
  }

  /**
   * Build a profile's next generation in one transaction, serialised per profile
   * by an advisory lock, and swap it in: the everyone profile with every priced
   * product, a buyer profile with the products whose answer differs from the
   * everyone profile's served rows (built first when it has none) — resolving
   * only the products its own books can select. Readers keep the served
   * generation until the commit; the old rows go in the same transaction.
   * `stale` is cleared only when no write marked the profile after the pass
   * read it (`due`), and the marks the pass read go with the build. Called by
   * the worker, never by a request. Answers the id.
   */
  async #build(profile: PricingProfile, everyone: PricingProfile | null, due?: DueProfile): Promise<string> {
    const everyoneServed = everyone ? await this.#everyoneServed(everyone) : null;
    const id = await this.#ensureRow(profile);
    for (let attempt = 1; ; attempt += 1) {
      try {
        await this.#buildOnce(id, profile, everyone !== null, everyoneServed, due);
        return id;
      } catch (err) {
        // A presence answer from a port the pass reaches is never a vanished product.
        rethrowIfModuleDisabled(err);
        if (!isVanishedProduct(err)) throw err;
        if (attempt >= VANISHED_ATTEMPTS) throw new ProductsVanished(`price surface: products vanished under the build of ${id}`);
      }
    }
  }

  /**
   * One attempt at {@link #build}: the catalogue as it is now — read at the
   * start of this attempt, never shared with another build, so a product
   * deleted or changed earlier in the pass is seen as it is — then the
   * transaction. The cutoff of a build no pass asked for is read before the
   * catalogue: a whole mark landing after that read is not one this build has
   * seen, and keeps the profile stale.
   */
  async #buildOnce(
    id: string,
    profile: PricingProfile,
    isBuyer: boolean,
    everyoneServed: ReadySurface | null,
    due: DueProfile | undefined,
  ): Promise<void> {
    let cutoff = due ? due.markedAt : null;
    if (!due) {
      const [row] = await this.deps
        .emFactory()
        .execute<Array<{ marked_at: string | null }>>(`select "marked_at"::text as "marked_at" from "price_profiles" where "id" = ?`, [id]);
      cutoff = row?.marked_at ?? null;
    }
    const candidates = isBuyer ? await this.#buyerCandidates(profile) : 'all';
    const products =
      candidates === 'all' ? await this.deps.listProducts() : candidates.size === 0 ? [] : await this.deps.productsByIds([...candidates]);
    const leftovers: Array<Promise<unknown>> = [];
    try {
      await this.#buildTransaction(id, profile, products, everyoneServed, due, cutoff, leftovers);
    } finally {
      // After the rollback, before anything else: the reads a failure left running.
      await Promise.allSettled(leftovers);
    }
  }

  async #buildTransaction(
    id: string,
    profile: PricingProfile,
    products: readonly PricedProductRef[],
    everyoneServed: ReadySurface | null,
    due: DueProfile | undefined,
    cutoff: string | null,
    leftovers: Array<Promise<unknown>>,
  ): Promise<void> {
    await this.deps.emFactory().transactional(async (em) => {
      await em.execute(`select pg_advisory_xact_lock(hashtext(?))`, [`price_lists.surface:${id}`]);
      const [current] = await em.execute<Array<{ state: string; stale: boolean; serving_generation: number; marked_at: string | null }>>(
        `select "state", "stale", "serving_generation", "marked_at"::text as "marked_at" from "price_profiles" where "id" = ?`,
        [id],
      );
      // Another worker built it while this one waited for the lock.
      if (current?.state === 'ready' && !current.stale) return;
      const next = Number(current?.serving_generation ?? 0) + 1;
      await em.execute(`delete from "price_profile_prices" where "profile_id" = ? and "generation" = ?`, [id, next]);
      let written = 0;
      let typed = true;
      await this.#rowsOf(
        profile,
        products,
        everyoneServed,
        async (rows) => {
          written += rows.length;
          typed &&= rows.every((r) => r.productType !== null);
          await this.#insertRows(em, id, next, rows);
        },
        leftovers,
      );
      await this.#analyzeIfStale(em, written);
      // The swap: readers move to the new generation at commit. A whole mark
      // made after the pass read the profile (or, for a build the pass did not
      // ask for, after this build read the catalogue) keeps it stale.
      await em.execute(
        `update "price_profiles"
            set "state" = 'ready', "serving_generation" = ?, "built_at" = now(), "revision" = "revision" + 1,
                "product_types_stored" = ?,
                "stale" = "stale" and "marked_at" is distinct from ?::timestamptz
          where "id" = ?`,
        [next, typed, cutoff, id],
      );
      await em.execute(`delete from "price_profile_prices" where "profile_id" = ? and "generation" <> ?`, [id, next]);
      if (due) await this.#clearMarks(em, due.marks);
    });
  }

  /**
   * Statistics that arrive with the rows they describe. A build that wrote a
   * large share of `price_profile_prices` — or wrote into a table with no
   * statistics at all (never analysed, or analysed while empty) — analyses it
   * inside its own transaction, before the swap commits: `ANALYZE` counts the
   * transaction's own rows, and its statistics become visible with them. The
   * page statements probe the surface row by row, and with statistics that say
   * "empty" the planner served those probes from the ordering index, a range
   * scan per probe. Steady-state builds write a small share and skip it.
   */
  async #analyzeIfStale(em: EntityManager, written: number): Promise<void> {
    if (written === 0) return;
    const [row] = await em.execute<Array<{ reltuples: number }>>(
      `select "reltuples"::float8 as "reltuples" from "pg_class" where "oid" = '"price_profile_prices"'::regclass`,
    );
    const known = Number(row?.reltuples ?? -1);
    if (known > 0 && (written < ANALYZE_MIN_ROWS || written < known * ANALYZE_SHARE)) return;
    await em.execute(`analyze "price_profile_prices"`);
  }

  /**
   * A targeted refresh (`contracts/price-surface.md` §4): re-resolve the marked
   * products of a served profile and replace their rows of the served
   * generation, in one transaction under the profile's lock — a reader's
   * statement sees the surface before or after the refresh, never a mix — and
   * move the revision. Clears the marks the pass read, if no write moved them.
   */
  async #refresh(due: DueProfile, profile: PricingProfile, everyone: PricingProfile | null): Promise<void> {
    if (due.marks.length === 0) return;
    const everyoneServed = everyone ? await this.#everyoneServed(everyone) : null;
    const ids = [...new Set(due.marks.map((m) => m.productId))];
    for (let attempt = 1; ; attempt += 1) {
      try {
        await this.#refreshOnce(due, profile, ids, everyoneServed);
        return;
      } catch (err) {
        // A presence answer from a port the pass reaches is never a vanished product.
        rethrowIfModuleDisabled(err);
        if (!isVanishedProduct(err)) throw err;
        if (attempt >= VANISHED_ATTEMPTS) throw new ProductsVanished(`price surface: products vanished under the refresh of ${due.id}`);
      }
    }
  }

  /** One attempt at {@link #refresh}: the marked products as they are now, then the transaction. */
  async #refreshOnce(due: DueProfile, profile: PricingProfile, ids: readonly string[], everyoneServed: ReadySurface | null): Promise<void> {
    const products = await this.deps.productsByIds(ids);
    const leftovers: Array<Promise<unknown>> = [];
    try {
      await this.#refreshTransaction(due, profile, ids, products, everyoneServed, leftovers);
    } finally {
      await Promise.allSettled(leftovers);
    }
  }

  async #refreshTransaction(
    due: DueProfile,
    profile: PricingProfile,
    ids: readonly string[],
    products: readonly PricedProductRef[],
    everyoneServed: ReadySurface | null,
    leftovers: Array<Promise<unknown>>,
  ): Promise<void> {
    await this.deps.emFactory().transactional(async (em) => {
      await em.execute(`select pg_advisory_xact_lock(hashtext(?))`, [`price_lists.surface:${due.id}`]);
      const [current] = await em.execute<Array<{ state: string; serving_generation: number }>>(
        `select "state", "serving_generation" from "price_profiles" where "id" = ?`,
        [due.id],
      );
      // Gone, or waiting for a whole build that will cover the marks.
      if (!current || current.state !== 'ready') return;
      const generation = Number(current.serving_generation);
      const rows: SurfaceRow[] = [];
      await this.#rowsOf(
        profile,
        products,
        everyoneServed,
        async (chunk) => {
          rows.push(...chunk);
        },
        leftovers,
      );
      for (let start = 0; start < ids.length; start += MARK_CHUNK) {
        await em.execute(
          `delete from "price_profile_prices" where "profile_id" = ? and "generation" = ? and "product_id" = any(?::uuid[])`,
          [due.id, generation, pgArray(ids.slice(start, start + MARK_CHUNK))],
        );
      }
      for (let start = 0; start < rows.length; start += MARK_CHUNK) {
        await this.#insertRows(em, due.id, generation, rows.slice(start, start + MARK_CHUNK));
      }
      await em.execute(
        `update "price_profiles" set "revision" = "revision" + 1, "product_types_stored" = "product_types_stored" and ? where "id" = ?`,
        [rows.every((r) => r.productType !== null), due.id],
      );
      await this.#clearMarks(em, due.marks);
    });
  }

  /**
   * The two-stream merge over served surfaces (`contracts/price-surface.md` §2).
   *
   * Every read of surface rows names its generation by a sub-select in the same
   * statement, and the buyer stream, its watermark and the everyone stream are
   * one statement: one snapshot, so a swap committing under the request — which
   * drops the generation it replaces — leaves the request one whole build or the
   * other, never an empty or a mixed page (§3).
   */
  async #twoStreams(
    query: ListingPriceOrderQuery,
    /** The rates of a gross order; `null` for the net one, which is one read of all types. */
    rates: readonly TypeRate[] | null,
    everyone: ReadySurface,
    buyer: ReadySurface | null,
    currency: string,
    /** The buyer surface holds every everyone product: the everyone stream is skipped. */
    buyerCoversEveryone = false,
  ): Promise<ListingPriceOrderChunk> {
    const em = this.deps.emFactory();
    const desc = query.direction === 'desc';
    const dir = desc ? 'desc' : 'asc';
    const beyond = desc ? '<' : '>';
    const params: unknown[] = [];
    /** One surface's rows in net order: all of them, or one product type's with its gross. */
    const read = (alias: string, surface: ReadySurface, at: TypeRate | null, more: () => string): string => {
      if (at) params.push(at.rate);
      params.push(surface.id, surface.id);
      let where = '';
      const and = (condition: string, ...values: unknown[]): void => {
        where += ` and ${condition}`;
        params.push(...values);
      };
      if (at) and(`${alias}."product_type" = ?`, at.type);
      if (query.after) {
        const position = at ? netPositionOf(query.after.gross!, at.rate) : { net: query.after.amount, exact: true };
        if (position.exact) {
          and(`(${alias}."amount", ${alias}."product_id") ${beyond} (?::numeric, ?::uuid)`, position.net, query.after.productId);
        } else {
          and(`${alias}."amount" ${desc ? '<=' : '>'} ?::numeric`, position.net);
        }
      }
      const shown = at ? query.gross?.range : undefined;
      const net = shown ? netRangeOfGrossUnitRange(shown, at!.rate) : at ? undefined : query.amountRange;
      if (net?.min !== undefined) and(`${alias}."amount" >= ?::numeric`, net.min);
      if (net?.max !== undefined) and(`${alias}."amount" <= ?::numeric`, net.max);
      if (shown) {
        // The net bounds leave out all but a few edge rows. As a bare comparison Postgres expects one
        // row in 200 to pass, and reads and sorts the whole range instead of walking the index.
        and(
          `case when ${grossUnitPriceSql(`${alias}."amount"`)} between ?::numeric and ?::numeric then true else false end`,
          at!.rate,
          shown.min ?? '-Infinity',
          shown.max ?? 'Infinity',
        );
      }
      if (query.restrictToProductIds !== undefined) and(`${alias}."product_id" = any(?::uuid[])`, pgArray(query.restrictToProductIds));
      where += more();
      params.push(query.limit);
      const gross = at ? `, ${alias}."amount" * (1 + ?::numeric) as "gross"` : '';
      return `select ${alias}."product_id", ${alias}."amount", ${alias}."source_tier"${gross} from "price_profile_prices" ${alias}
                where ${alias}."profile_id" = ? and ${alias}."generation" = ${SERVED}${where}
                order by ${alias}."amount" ${dir}, ${alias}."product_id" ${dir} limit ?`;
    };
    /** The first `limit` rows of a surface in the page's order. */
    const stream = (alias: string, surface: ReadySurface, more: (at: TypeRate | null) => string = () => ''): string => {
      if (rates === null) return read(alias, surface, null, () => more(null));
      const types = rates.map((at) => `(${read(alias, surface, at, () => more(at))})`).join(' union all ');
      params.push(query.limit);
      return `select u.* from (${types}) u order by u."gross" ${dir}, u."product_id" ${dir} limit ?`;
    };
    const revision = `(select "revision" from "price_profiles" where "id" = ?)`;
    const position = rates === null ? 'amount' : 'gross';
    const columns = `"product_id", "amount", "source_tier"${rates === null ? '' : ', "gross"'}`;
    type Hit = { s: 'b' | 'e' | 'x'; product_id: string; amount: string; source_tier: string; gross?: string };

    let sql = '';
    if (buyer) sql = `with "lead" as materialized (${stream('b', buyer)}) select 'b' as "s", ${columns} from "lead"`;
    if (buyer && buyerCoversEveryone) {
      // The everyone stream has nothing to add — for the pair of builds the
      // coverage was answered for, which this statement checks in its own
      // snapshot. After a swap it answers `x`, and the page is read again with
      // both streams.
      const sameBuilds = `${revision} = ? and ${revision} = ?`;
      sql += ` where ${sameBuilds} union all select 'x', null, null, null${rates === null ? '' : ', null'} where not (${sameBuilds})`;
      params.push(buyer.id, buyer.revision, everyone.id, everyone.revision);
      params.push(buyer.id, buyer.revision, everyone.id, everyone.revision);
    } else {
      const rest = stream('e', everyone, (at) => {
        if (!buyer) return '';
        // The watermark: once the buyer stream filled its window, nothing of the
        // everyone stream beyond its last price can reach the page. A gross one is
        // brought to the type's net, rounded outwards to a net price's four places.
        params.push(query.limit);
        let last = `(select case when count(*) >= ? then ${desc ? 'min' : 'max'}("${position}") end from "lead")`;
        if (at) {
          params.push(at.rate);
          last = `${desc ? 'floor' : 'ceil'}(${last} / (1 + ?::numeric) * 10000) / 10000`;
        }
        // `is not true`, not `is null`: Postgres expects one row in 200 to pass a null test it knows
        // nothing about, and the cost it then sees made it compile the statement (JIT, 60–120 ms a page).
        params.push(buyer.id, buyer.id);
        return ` and e."amount" ${desc ? '>=' : '<='} coalesce(${last}, '${desc ? '-' : ''}Infinity'::numeric)
                 and (select true from "price_profile_prices" x
                       where x."profile_id" = ? and x."generation" = ${SERVED}
                         and x."product_id" = e."product_id" limit 1) is not true`;
      });
      sql = `${buyer ? `${sql} union all ` : ''}(select 'e' as "s", ${columns} from (${rest}) r)`;
    }
    const hits = await em.execute<Hit[]>(sql, params);
    if (hits.some((hit) => hit.s === 'x')) return this.#twoStreams(query, rates, everyone, buyer, currency, false);

    const lead = hits.filter((hit) => hit.s === 'b');
    const rest = hits.filter((hit) => hit.s === 'e');
    const watermark = buyer !== null && lead.length >= query.limit;
    const rows = hits
      .map((h): ListingPriceOrderRow => ({
        productId: h.product_id,
        amount: String(h.amount),
        currency,
        // The surface keeps no book per row; the profile that answered stands in.
        priceListId: h.s === 'b' ? buyer!.id : everyone.id,
        isSale: h.source_tier === 'sale',
        ...(rates === null ? {} : { gross: String(h.gross) }),
      }))
      .sort(inOrder(query.direction));
    const exhausted = !watermark && lead.length < query.limit && rest.length < query.limit && rows.length <= query.limit;
    return { rows: rows.slice(0, query.limit), exhausted, sourceRowsRead: hits.length };
  }

  /** The profile-miss path: a bounded restricted set, ordered from a live resolution. */
  async #orderLive(query: ListingPriceOrderQuery, viewer: BookPricingViewer, currency: string): Promise<ListingPriceOrderChunk> {
    const ids = [...new Set(query.restrictToProductIds ?? [])];
    const products = await this.deps.productsByIds(ids);
    const listed = await this.deps.books.resolveListing(products, viewer);
    const rates = products.every((p) => p.type !== undefined) ? grossRatesOf(query) : null;
    const rateOf = new Map(rates?.map((r) => [r.type, r.rate]));
    const range = rates === null ? query.amountRange : query.gross?.range;
    const after = query.after === null ? null : { ...query.after, amount: normal(query.after.amount) };
    const compare = inOrder(query.direction);
    const rows: ListingPriceOrderRow[] = [];
    for (const p of products) {
      const answer = listed.get(p.id);
      // Issue #491 — a product the viewer's display mode withholds takes no
      // part in the order, as the built surface leaves it out.
      if (!orderable(answer?.answer ?? null)) continue;
      const row = rowOf(p, answer?.answer?.resolution, answer?.maxAmount ?? null);
      if (row === null) continue;
      const { productId, amount } = row;
      const rate = rates === null ? null : (rateOf.get(p.type!) ?? '0');
      const shown = rate === null ? amount : grossUnitPriceHalfUp(amount, rate, 'fraction');
      if (range?.min !== undefined && compareDecimal(shown, normal(range.min)) < 0) continue;
      if (range?.max !== undefined && compareDecimal(shown, normal(range.max)) > 0) continue;
      const position = { productId, amount, ...(rate === null ? {} : { gross: exactGross(amount, rate) }) };
      if (after !== null && compare(position, after) <= 0) continue;
      rows.push({ ...position, currency, priceListId: '', isSale: row.sourceTier === 'sale' });
    }
    rows.sort(compare);
    return { rows: rows.slice(0, query.limit), exhausted: rows.length <= query.limit, sourceRowsRead: rows.length };
  }
}

/** The rates to order by; `null` for a net order, and for a walk that began in one. */
function grossRatesOf({ gross, after }: ListingPriceOrderQuery): TypeRate[] | null {
  return gross === undefined || (after !== null && after.gross === undefined) ? null : typeRates(gross.rates);
}

/** The order of a page: by the gross where the rows carry one, else by the net price, then by product. */
function inOrder(direction: ListingPriceOrderQuery['direction']) {
  type Position = Pick<ListingPriceOrderRow, 'productId' | 'amount' | 'gross'>;
  const sign = direction === 'desc' ? -1 : 1;
  return (a: Position, b: Position): number => {
    const byPrice =
      a.gross !== undefined && b.gross !== undefined ? compareDecimals(a.gross, b.gross) : compareDecimal(a.amount, b.amount);
    return sign * (byPrice || (a.productId < b.productId ? -1 : a.productId > b.productId ? 1 : 0));
  };
}

/** A decimal bound as `compareDecimal` reads it (non-negative, ≤ 4 dp). */
function normal(value: string): string {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n.toFixed(4) : '0.0000';
}
