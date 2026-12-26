import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import type {
  DisplayMode,
  ListingPrice,
  ListingPriceDetail,
  ListingPriceOrderChunk,
  ListingPriceOrderQuery,
  ListingPriceViewerContext,
  PinnedPriceBookPublishability,
} from '@endora-commerce/contracts';
import { EventBus } from '@endora-commerce/platform/events';
import {
  AmbiguousDecorationError,
  ForeignDecorationError,
  composeModules,
  type ModuleEntry,
} from '@endora-commerce/platform/composition';
import {
  createRootContainer,
  registerValues,
  type KernelContainer,
} from '@endora-commerce/platform/composition';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import type {
  LinePricesInput,
  ListingPricesInput,
  PricingEngineResult,
  PricingLineResult,
  PricingResolutionInput,
  PricingServiceContract,
} from '../../../../packages/modules/price_lists/src/backend/services/pricing-service.interface.js';

/**
 * Decoration — a client customises core without forking (feature 072, US7 /
 * D-28).
 *
 * The subject is `PricingServiceContract`, and it is the subject because it is
 * the one core service that already has a written contract: the interface file
 * feature 057 added so an overlay could replace the pricing engine and keep
 * every consumer type-checking. What changes here is the *mechanism*. Feature
 * 057 replaced the class — file shadowing, resolved by path, wired by a
 * hardcoded `if` in `composition.ts`. Replacement means a client override stops
 * receiving core fixes the moment it is written: whatever core does to
 * `resolveLinePrice` next month happens in a file this deployment no longer
 * runs.
 *
 * Decoration inverts that. The override *wraps* core and delegates, so a core
 * fix flows through the client's own layer unless the client deliberately
 * intercepts that method. The properties worth pinning are therefore about
 * delegation and composition, not about "the override ran".
 */

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

/** A core pricing engine, reduced to the two facts these tests read. */
class CorePricingService implements PricingServiceContract {
  calls = 0;

  async resolveEngine(_input: PricingResolutionInput): Promise<PricingEngineResult> {
    this.calls += 1;
    return {
      base: { listId: 'core', listName: 'Core', bracket: null },
      sale: null,
      displayMode: 'net_only',
      currencyCode: 'PLN',
    } as PricingEngineResult;
  }

  async resolveLinePrice(_input: PricingResolutionInput): Promise<PricingLineResult | null> {
    this.calls += 1;
    return {
      amount: '100.00',
      currency: 'PLN',
      priceListId: 'core',
      isSale: false,
      bracketStartQuantity: 1,
      displayMode: 'net_only',
    } as PricingLineResult;
  }

  async listTierStarts(_productId: string, _currencyCode: string): Promise<number[]> {
    return [1, 10];
  }

  async resolveListingPrices(): Promise<Map<string, ListingPrice>> {
    return new Map();
  }

  async resolveListingPriceDetails(): Promise<Map<string, ListingPriceDetail>> {
    return new Map();
  }

  async resolveLinePrices(input: LinePricesInput): Promise<Map<string, PricingLineResult | null>> {
    const out = new Map<string, PricingLineResult | null>();
    for (const line of input.lines) {
      out.set(
        line.key,
        await this.resolveLinePrice({ product: line.product, context: { ...input.context, quantity: line.quantity } }),
      );
    }
    return out;
  }

  async namedListPrices(): Promise<Map<string, string>> {
    return new Map();
  }

  async namedListPublishability(): Promise<PinnedPriceBookPublishability> {
    return { publishable: true };
  }

  async orderByUnitPrice(): Promise<ListingPriceOrderChunk> {
    return { rows: [], exhausted: true, sourceRowsRead: 0 };
  }

  async pricedProductIds(): Promise<ReadonlySet<string>> {
    return new Set();
  }

  async productIdsPricedWithinSubquery(): Promise<null> {
    return null;
  }

  async pageDisplayMode(): Promise<DisplayMode> {
    return 'net_only';
  }
}

/**
 * A client override, written the way D-28 requires: it wraps an inner
 * implementation of the **contract**, not a subclass of the core class. That
 * distinction is the whole mechanism — `inner` may itself already be another
 * client's decoration.
 */
class TaggingPricingService implements PricingServiceContract {
  constructor(
    private readonly inner: PricingServiceContract,
    private readonly tag = 'acme',
  ) {}

  async resolveEngine(input: PricingResolutionInput): Promise<PricingEngineResult> {
    return this.inner.resolveEngine(input);
  }

  async resolveLinePrice(input: PricingResolutionInput): Promise<PricingLineResult | null> {
    const base = await this.inner.resolveLinePrice(input);
    return base === null ? null : { ...base, priceListId: `${this.tag}:${base.priceListId}` };
  }

  async listTierStarts(productId: string, currencyCode: string): Promise<number[]> {
    return this.inner.listTierStarts(productId, currencyCode);
  }

  async resolveListingPrices(
    input: ListingPricesInput,
  ): Promise<Map<string, ListingPrice>> {
    return this.inner.resolveListingPrices(input);
  }

  async resolveListingPriceDetails(
    input: ListingPricesInput,
  ): Promise<Map<string, ListingPriceDetail>> {
    return this.inner.resolveListingPriceDetails(input);
  }

  /** The batched line path carries the same adjustment as the single one. */
  async resolveLinePrices(input: LinePricesInput): Promise<Map<string, PricingLineResult | null>> {
    const lines = await this.inner.resolveLinePrices(input);
    return new Map(
      [...lines].map(([key, line]) => [
        key,
        line === null ? null : { ...line, priceListId: `${this.tag}:${line.priceListId}` },
      ]),
    );
  }

  async namedListPrices(input: {
    priceListId: string;
    currencyCode: string;
    productIds: readonly string[];
  }): Promise<Map<string, string>> {
    return this.inner.namedListPrices(input);
  }

  async namedListPublishability(input: {
    priceListId: string;
    currencyCode: string;
    salesChannelId: string;
  }): Promise<PinnedPriceBookPublishability> {
    return this.inner.namedListPublishability(input);
  }

  async orderByUnitPrice(input: ListingPriceOrderQuery): Promise<ListingPriceOrderChunk> {
    return this.inner.orderByUnitPrice(input);
  }

  async pricedProductIds(input: {
    context: ListingPriceViewerContext;
    productIds: readonly string[];
  }): Promise<ReadonlySet<string>> {
    return this.inner.pricedProductIds(input);
  }

  async productIdsPricedWithinSubquery(
    input: Parameters<PricingServiceContract['productIdsPricedWithinSubquery']>[0],
  ): ReturnType<PricingServiceContract['productIdsPricedWithinSubquery']> {
    return this.inner.productIdsPricedWithinSubquery(input);
  }

  async pageDisplayMode(input: { context: ListingPriceViewerContext }): Promise<DisplayMode> {
    return this.inner.pageDisplayMode(input);
  }
}

const INPUT = {} as PricingResolutionInput;

function coreModule(): ModuleEntry {
  return {
    id: 'price_lists',
    version: '1.0.0',
    registerModule: (ctx: ModuleContext) => {
      ctx.di.register({ pricingService: ctx.asClass(CorePricingService).singleton() });
    },
  };
}

/**
 * A client override, and therefore a **deployment's** overlay module: it lives
 * under `backend/src/apps/<deployment>/modules/`, which is what `overlay: true`
 * says here (issue #203). Decorating across owners is the deployment's
 * prerogative alone — a core module wrapping another core module's
 * registration is refused, and `refuses a core module...` below is the proof.
 */
function decoratingModule(id: string, tag: string): ModuleEntry {
  return {
    id,
    version: '1.0.0',
    overlay: true,
    registerModule: (ctx: ModuleContext) => {
      ctx.di.decorate<PricingServiceContract>(
        'pricingService',
        (inner) => new TaggingPricingService(inner, tag),
      );
    },
  };
}

function compose(
  entries: readonly ModuleEntry[],
  extra: { decorationOrder?: Readonly<Record<string, readonly string[]>> } = {},
): { container: KernelContainer; composed: ReturnType<typeof composeModules> } {
  const container = createRootContainer();
  const composed = composeModules(entries, {
    container,
    eventBus: new EventBus(),
    log,
    ...(extra.decorationOrder ? { decorationOrder: extra.decorationOrder } : {}),
  });
  return { container, composed };
}

describe('T062 — a client wraps core instead of replacing it', () => {
  it('the consumer resolves the decorated implementation under the core name', async () => {
    const { container } = compose([coreModule(), decoratingModule('acme_pricing', 'acme')]);

    const pricing = container.cradle['pricingService'] as PricingServiceContract;
    const line = await pricing.resolveLinePrice(INPUT);

    // The consumer asked for `pricingService`. It never learns that a client
    // module exists, which is the point: 40-odd call sites stay untouched.
    expect(line?.priceListId).toBe('acme:core');
  });

  it('the batched line path carries the same decoration (D-287 P0)', async () => {
    // The cart, the placement drift check and a quote's reference prices price
    // through `resolveLinePrices`; a decoration of the single call alone would
    // leave the basket priced by core.
    const { container } = compose([coreModule(), decoratingModule('acme_pricing', 'acme')]);
    const pricing = container.cradle['pricingService'] as PricingServiceContract;
    const lines = await pricing.resolveLinePrices({
      lines: [{ key: 'a', product: { id: 'p1', attributeValues: {} }, quantity: 1 }],
      context: { salesChannel: { id: 'ch', defaultCurrency: 'PLN' } },
    });
    expect(lines.get('a')?.priceListId).toBe('acme:core');
  });

  it('core still runs — the override delegates rather than reimplementing', async () => {
    const { container } = compose([coreModule(), decoratingModule('acme_pricing', 'acme')]);

    const pricing = container.cradle['pricingService'] as PricingServiceContract;
    await pricing.resolveLinePrice(INPUT);

    // This is the property replacement cannot have. A core fix to
    // `resolveLinePrice` reaches this deployment because core's method is
    // still the one producing the value the override adjusts.
    const inner = container.cradle['pricingService$undecorated$1'] as CorePricingService;
    expect(inner).toBeInstanceOf(CorePricingService);
    expect(inner.calls).toBe(1);
  });

  it('a method the override does not touch is core, not a copy of core', async () => {
    const { container } = compose([coreModule(), decoratingModule('acme_pricing', 'acme')]);

    const pricing = container.cradle['pricingService'] as PricingServiceContract;
    expect(await pricing.listTierStarts('p1', 'PLN')).toEqual([1, 10]);
  });

  it('preserves the inner registration lifetime, so a singleton stays one instance', async () => {
    const { container } = compose([coreModule(), decoratingModule('acme_pricing', 'acme')]);

    const first = container.cradle['pricingService'] as PricingServiceContract;
    const second = container.cradle['pricingService'] as PricingServiceContract;
    await first.resolveLinePrice(INPUT);
    await second.resolveLinePrice(INPUT);

    // Decoration silently turning a singleton into a per-resolution instance
    // is the kind of change that shows up as a cache that never hits.
    const inner = container.cradle['pricingService$undecorated$1'] as CorePricingService;
    expect(inner.calls).toBe(2);
  });

  it('chains: two decorations compose in registration order, innermost first', async () => {
    const { container } = compose(
      [coreModule(), decoratingModule('acme_pricing', 'acme'), decoratingModule('beta_pricing', 'beta')],
      { decorationOrder: { pricingService: ['acme_pricing', 'beta_pricing'] } },
    );

    const pricing = container.cradle['pricingService'] as PricingServiceContract;
    const line = await pricing.resolveLinePrice(INPUT);

    // beta wraps acme wraps core — the composer's topological order, made
    // explicit by the declaration rather than inferred from package loading.
    expect(line?.priceListId).toBe('beta:acme:core');
  });

  it('decorating a name nothing registers fails, naming the module and the name', () => {
    expect(() => compose([decoratingModule('acme_pricing', 'acme')])).toThrow(
      /acme_pricing[\s\S]*pricingService/,
    );
  });
});

/** `backend/src/apps` — this file lives at `backend/test/integration/kernel/`. */
const APPS_ROOT = join(
  dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url))))),
  'src',
  'apps',
);

describe('T064 — two modules decorating one name must declare their order', () => {
  it('fails when two modules decorate the same name with no declared order', () => {
    let thrown: unknown;
    try {
      compose([
        coreModule(),
        decoratingModule('acme_pricing', 'acme'),
        decoratingModule('beta_pricing', 'beta'),
      ]);
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(AmbiguousDecorationError);
    // Both claimants, never just the loser: which one is "wrong" is the
    // operator's call, and it cannot be made from an error naming one of them.
    expect((thrown as Error).message).toContain('acme_pricing');
    expect((thrown as Error).message).toContain('beta_pricing');
    expect((thrown as Error).message).toContain('pricingService');
    // And the remedy it names has to be reachable — FR-034, and this assertion
    // is why the message has now been rewritten twice. It first said "declare
    // it as `decorationOrder['pricingService']` in the composer": a field no
    // composition root passed, sourced from an `endora.config.ts` that exists
    // in no checkout of this repository (D-156.7/D-156.11). D-156.11 replaced
    // that with the only thing an author could then do — merge both wraps into
    // one module. Feature 107's P3 gave the field its supply from the
    // deployment's own declaration, so the message names the field again, and
    // the workaround is withdrawn rather than kept beside it: two remedies for
    // one refusal is an author choosing, and the declaration is the one that
    // keeps the two modules apart.
    expect((thrown as Error).message).not.toContain('endora.config');
    expect((thrown as Error).message).toContain('divergence.ts');
    expect((thrown as Error).message).toContain('decorationOrder');
    // The order it suggests is the one composition would apply, innermost
    // first — an author who pastes it gets a declaration that composes, not one
    // that trades this refusal for the "declared order contradicts" refusal.
    expect((thrown as Error).message).toContain("['acme_pricing', 'beta_pricing']");
    // SC-005 — resolve the mechanism the refusal names, rather than trusting
    // that it reads well. The file is a real per-deployment path in this tree.
    expect(existsSync(join(APPS_ROOT, 'example', 'divergence.ts'))).toBe(true);
  });

  it('one module decorating the same name twice is not ambiguous', () => {
    // Nothing is undetermined: the module wrote both wraps, in the order it
    // wrote them. Requiring a declaration here would be ceremony.
    const { container } = compose([
      coreModule(),
      {
        id: 'acme_pricing',
        version: '1.0.0',
        overlay: true,
        registerModule: (ctx) => {
          ctx.di.decorate<PricingServiceContract>(
            'pricingService',
            (inner) => new TaggingPricingService(inner, 'one'),
          );
          ctx.di.decorate<PricingServiceContract>(
            'pricingService',
            (inner) => new TaggingPricingService(inner, 'two'),
          );
        },
      },
    ]);

    return expect(
      (container.cradle['pricingService'] as PricingServiceContract).resolveLinePrice(INPUT),
    ).resolves.toMatchObject({ priceListId: 'two:one:core' });
  });

  it('fails when the declared order does not list every decorating module', () => {
    expect(() =>
      compose(
        [coreModule(), decoratingModule('acme_pricing', 'acme'), decoratingModule('beta_pricing', 'beta')],
        { decorationOrder: { pricingService: ['acme_pricing'] } },
      ),
    ).toThrow(/beta_pricing/);
  });

  it('fails when composition order contradicts the declared order', () => {
    // A declaration that does not bind is worse than none: it reads as a
    // decision and behaves as a comment.
    expect(() =>
      compose(
        [coreModule(), decoratingModule('acme_pricing', 'acme'), decoratingModule('beta_pricing', 'beta')],
        { decorationOrder: { pricingService: ['beta_pricing', 'acme_pricing'] } },
      ),
    ).toThrow(AmbiguousDecorationError);
  });
});

describe('T065 — the override report', () => {
  it('lists every active decoration, with its target, module and depth', () => {
    const { composed } = compose(
      [coreModule(), decoratingModule('acme_pricing', 'acme'), decoratingModule('beta_pricing', 'beta')],
      { decorationOrder: { pricingService: ['acme_pricing', 'beta_pricing'] } },
    );

    expect(composed.decorations).toEqual([
      { name: 'pricingService', moduleId: 'acme_pricing', owner: 'price_lists', depth: 1 },
      { name: 'pricingService', moduleId: 'beta_pricing', owner: 'price_lists', depth: 2 },
    ]);
  });

  it('is empty for a build with no client overrides, and says so by being empty', () => {
    const { composed } = compose([coreModule()]);
    expect(composed.decorations).toEqual([]);
  });

  it('names the owning module of the decorated registration, not only the decorator', () => {
    // "Who is overriding what" is two questions. A report answering only the
    // first sends the reader back to grep for the second.
    const { composed } = compose([coreModule(), decoratingModule('acme_pricing', 'acme')]);
    expect(composed.decorations[0]?.owner).toBe('price_lists');
  });
});

describe('issue #203 — decoration is the owner\'s, and the deployment\'s', () => {
  it("refuses a core module decorating another core module's registration", () => {
    // The hole this closes. `decorate` checked only that *something* was
    // registered under the name, so any module could wrap any entry in the
    // container — `commandBus` to observe every audited write,
    // `auditLogService` to change what the audit records, a read port to sit
    // between a consumer and its owner with nothing declared anywhere. The
    // owner was already recorded on every decoration record and compared to
    // nothing.
    let thrown: unknown;
    try {
      compose([
        coreModule(),
        {
          id: 'promotions',
          version: '1.0.0',
          registerModule: (ctx) => {
            ctx.di.decorate<PricingServiceContract>(
              'pricingService',
              (inner) => new TaggingPricingService(inner, 'promotions'),
            );
          },
        },
      ]);
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(ForeignDecorationError);
    expect((thrown as Error).message).toContain('promotions');
    expect((thrown as Error).message).toContain('price_lists');
    expect((thrown as Error).message).toContain('pricingService');
  });

  it('leaves the core registration untouched when it refuses', () => {
    const container = createRootContainer();
    expect(() =>
      composeModules(
        [
          coreModule(),
          {
            id: 'promotions',
            version: '1.0.0',
            registerModule: (ctx) => {
              ctx.di.decorate<PricingServiceContract>(
                'pricingService',
                (inner) => new TaggingPricingService(inner, 'promotions'),
              );
            },
          },
        ],
        { container, eventBus: new EventBus(), log },
      ),
    ).toThrow(ForeignDecorationError);

    // A half-wrapped container is worse than a refused one: the inner resolver
    // would already be parked under its private name with nothing pointing at
    // it. Composition aborts here anyway, but the property is the reason the
    // check runs before the first `container.register`.
    expect(container.cradle['pricingService']).toBeInstanceOf(CorePricingService);
  });

  it("still allows a deployment's overlay module to wrap core", () => {
    // Stated separately from the T062 cases above because it is the reason a
    // flat refusal was not an option: overlay decorations are the sanctioned
    // per-deployment customisation seam that feature 072 put in place of file
    // shadowing. Without this case the guard looks correct and quietly breaks
    // every client deployment — a failure nothing else in the suite would
    // catch until one failed to compose.
    const { container } = compose([coreModule(), decoratingModule('acme_pricing', 'acme')]);

    return expect(
      (container.cradle['pricingService'] as PricingServiceContract).resolveLinePrice(INPUT),
    ).resolves.toMatchObject({ priceListId: 'acme:core' });
  });
  it("still allows a deployment's overlay module to wrap a root-supplied name outside the guard seams", () => {
    // 189 T080 (FR-053; D-296, narrowing D-156.4). Since 0.114.0 an overlay may
    // not decorate the four guard seams — `commandBus`, `auditLogService`,
    // `eventBus`, `emFactory` — and composition refuses it with
    // `GuardSeamDecorationError`. The narrowing is those four names and no
    // more: every other name a composition root supplies stays the
    // deployment's to wrap, as D-156.4 has it. `redis` stands for the rest,
    // resolved through a singleton consumer so the wrap is what a module sees.
    const container = createRootContainer();
    registerValues(container, {
      redis: { get: (): string => 'root' },
      commandBus: { run: (): string => 'audited' },
    });

    const composed = composeModules(
      [
        {
          id: 'acme_cache',
          version: '1.0.0',
          overlay: true,
          registerModule: (ctx: ModuleContext) => {
            ctx.di.decorate<{ get: () => string }>('redis', (inner) => ({
              get: () => `acme:${inner.get()}`,
            }));
          },
        },
        {
          id: 'catalog',
          version: '1.0.0',
          registerModule: (ctx: ModuleContext) => {
            ctx.di.register({
              cacheReader: ctx
                .asFunction((cradle) => {
                  const redis = cradle['redis'] as { get: () => string };
                  return { read: (): string => redis.get() };
                })
                .singleton(),
            });
          },
        },
      ],
      { container, eventBus: new EventBus(), log },
    );

    expect((container.cradle['cacheReader'] as { read: () => string }).read()).toBe('acme:root');
    expect(composed.decorations).toEqual([
      { name: 'redis', moduleId: 'acme_cache', owner: undefined, depth: 1 },
    ]);
    // The guard seam beside it is untouched.
    expect((container.cradle['commandBus'] as { run: () => string }).run()).toBe('audited');
  });
});
