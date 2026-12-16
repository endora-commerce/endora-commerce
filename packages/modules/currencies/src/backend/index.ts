import type { EntityManager } from '@mikro-orm/postgresql';
import {
  CURRENCY_CHANGED_EVENT,
  type CurrencyAdminPort,
  type CurrencyReadPort,
  type CurrencySeedPort,
  type DictionaryReferenceRegistryPort,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import {
  lazyPort,
  type ModuleContext,
  type RequireAdminFactory,
} from '@endora-commerce/platform/kernel';
import { CurrencyService } from './services/currency-service.js';
import { CurrencyReadService, createCurrencyAdminPort } from './services/currency-ports.js';
import { CurrencyReferenceRegistry } from './services/currency-reference-registry.js';
import { CurrencySeedService } from './services/currency-seed-service.js';
import { Currency } from './entities/currency.entity.js';
import { registerCurrencyRoutes } from './routes.js';

/**
 * `currencies` — one service, where there were two (feature 072, wave 1).
 *
 * The module used to own no routes: `dictionaries` served
 * `/api/v1/admin/dictionary/currencies/*` and `languages` served
 * `/api/v1/admin/currencies/*`. Both write the same table, and **each built its
 * own `CurrencyService` with different constructor arguments** — `dictionaries`
 * passed the dictionary invalidator, `languages` passed `undefined`.
 *
 * That is not a tidiness problem. `CurrencyService.setDefault` and `.remove`
 * call the invalidator, so the same delete performed through the second surface
 * left `DictionaryValidator`'s cache holding a code whose row was gone — and
 * the validator's job is to *accept or reject* codes, so the failure is a stale
 * **accept**: the next write referencing that currency passes validation and
 * lands a dangling reference. `test/integration/currencies/one-currency-service.test.ts`
 * pins it.
 *
 * One registration removes the class of bug rather than this instance of it.
 * The invalidator is read from the cradle at call time, because `dictionaries`
 * builds it inside its own factory and is not converted yet; resolving it
 * lazily is also what a port would do, so nothing here has to change again when
 * `dictionaries` converts.
 */

export interface CurrenciesCradle {
  readonly emFactory: () => EntityManager;
  readonly requireAdmin: RequireAdminFactory;
  readonly commandBus: CommandBus;
  readonly eventBus: { emit: (event: string, payload: unknown) => void };
  readonly currencyService: CurrencyService;
  readonly currencyReferenceRegistry: DictionaryReferenceRegistryPort;
}

export function registerModule(ctx: ModuleContext): void {
  ctx.di.register({
    currencyService: ctx
      .asFunction(({ emFactory, commandBus }: CurrenciesCradle) => {
        // Announce, do not call. Whoever caches currency data subscribes and
        // drops its own; this module does not learn who they are, which is
        // what keeps the dependency graph acyclic and the module detachable
        // (Constitution I).
        const announce = async (): Promise<void> => {
          ctx.cradle<CurrenciesCradle>().eventBus.emit(CURRENCY_CHANGED_EVENT, {});
        };
        // Every write runs as a Command on `commandBus` (issue #2474), which
        // records its one audit entry; the service holds no audit writer.
        return new CurrencyService(emFactory, commandBus, announce, () =>
          ctx.cradle<CurrenciesCradle>().currencyReferenceRegistry,
        );
      })
      .singleton(),
  });

  // ---------------------------------------------------------------------------
  // Feature 077 (D-87 drain) — who still points at a currency?
  //
  // `CurrencyService.remove` used to answer that with five hand-written counts
  // over `promotions`, `price_lists`, `dictionaries` and the kernel's channels.
  // Three of the four named another module's table in a string, which no
  // import-level boundary check can see. Contributors push a descriptor from
  // their own boot hook now, and this module asks the registry instead.
  //
  // A plain `ctx.di.register`, not a port: a contributor resolves it from a boot
  // hook, and a boot hook that resolved a transient gate would stop the backend
  // from starting the moment this module was switched off. The descriptor is
  // inert; `currencyAdminPort`, which writes currencies, is the port and does
  // fail closed. Enumeration policy is stated at the class.
  ctx.di.register({
    currencyReferenceRegistry: ctx
      .asFunction(() => new CurrencyReferenceRegistry())
      .singleton(),
  });

  /**
   * The insert `dictionaries` needs against this table. Its catalogue exists so
   * that `countries.default_currency_code` is satisfiable on a fresh install;
   * it used to write the 53 rows here as raw SQL from its own reconciler.
   */
  ctx.di.providePort<CurrencySeedPort>(
    'currencySeedPort',
    ctx
      .asFunction(({ emFactory }: CurrenciesCradle) => new CurrencySeedService(emFactory))
      .singleton(),
  );

  // ---------------------------------------------------------------------------
  // Feature 075, Phase P — the published surface.
  //
  // Six of the fifteen inbound sites read the `Currency` **entity** rather than
  // this module's service: `dictionaries` resolving a label or validating a
  // code. These two ports are what they and the service consumers rewire to.
  //
  // `currencyService` above keeps its plain `ctx.di.register`, unchanged,
  // because retiring it is a cut and Phase P cuts nothing.
  // ---------------------------------------------------------------------------

  ctx.di.providePort<CurrencyReadPort>(
    'currencyReadPort',
    ctx
      .asFunction(({ emFactory }: CurrenciesCradle) => new CurrencyReadService(emFactory))
      .singleton(),
  );

  ctx.di.providePort<CurrencyAdminPort>(
    'currencyAdminPort',
    ctx
      .asFunction(() =>
        createCurrencyAdminPort(() => ctx.cradle<CurrenciesCradle>().currencyService),
      )
      .singleton(),
  );

  /**
   * The admin surface for this module's own table (2026-08-29), moved here from
   * `languages`.
   *
   * `ctx.routes` is what makes the module-presence gate structural: it wraps the
   * whole registration, so every route this module ever adds is covered
   * (Constitution XVII item 1, "never gate per handler"). `languages` had to say
   * in a comment that the currency routes answered 503 when this module was
   * absent, because there the gate was a property of the two ports it happened
   * to resolve rather than of the registration.
   *
   * The two ports are resolved lazily and are this module's own — a
   * self-resolution, so no boundary is crossed and the gates are the ones every
   * other consumer already gets. Destructuring them here instead would run the
   * gate at *registration* time, which `buildServer` performs whatever the
   * module's effective state is, and so would stop the next start rather than
   * the routes (D-40).
   */
  ctx.routes(async (app) => {
    const { requireAdmin } = ctx.cradle<CurrenciesCradle>();
    await registerCurrencyRoutes(app, {
      currencyRead: lazyPort<CurrencyReadPort>(ctx, 'currencyReadPort'),
      currencyAdmin: lazyPort<CurrencyAdminPort>(ctx, 'currencyAdminPort'),
      requireAdmin,
    });
  });
}

/**
 * The module's persisted entity classes, on the `./backend` subpath, as one
 * array and **no named class export** (D-168).
 *
 * This is the shape the platform reads when the package is *installed*: the
 * boot-time loader (`src/packages/package-runtime.ts`, `exported['entities']`)
 * and the static declaration reader (`scripts/lib/package-declarations.ts`),
 * which is the third source of `check:module-boundary`'s `table→owner` map and
 * the package pass of `check-entity-tenant-classification`. A missing array is
 * answered with `[]` — zero entities registered, no error anywhere.
 */
export const entities = [
  Currency,
];
