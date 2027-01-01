import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  AdminI18nTranslatePort,
  AssetReadPort,
  DocumentRenderPort,
  DocumentTypeRegistryPort,
  CatalogAttributeReadPort,
  CatalogGalleryPort,
  CatalogProductAvailabilityPort,
  CatalogProductUrlKeyReadPort,
  CatalogProductReadPort,
  CustomerAccountReadPort,
  CustomerSignInStepRegistryPort,
  ListingPriceDetailPort,
  OrganizationDetailsPort,
  OrganizationTaxProfilePort,
  TaxServicePort,
} from '@endora-commerce/contracts';
import { createProductTaxRateResolver } from '@endora-commerce/contracts';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import { effectiveState, lazyPort } from '@endora-commerce/platform/kernel';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import type { SettingsReadPort } from '@endora-commerce/platform/kernel';
import { registerCustomerErasure } from './customer-erasure.js';
import { ComparisonService } from './services/comparison-service.js';
import { createGuestComparisonStep } from './services/guest-comparison-step.js';
import { ComparisonAdminService } from './services/comparison-admin.service.js';
import { ComparableAttributeProjection } from './services/comparable-attribute-projection.js';
import { ShareTokenGenerator } from './services/share-token-generator.js';
import { ComparisonPdfRenderer } from './services/comparison-pdf-renderer.js';
import { AssetByteFetcher } from './services/asset-byte-fetcher.js';
import { registerComparisonsPublicRoutes } from './routes.public.js';
import { createComparisonDocumentType } from './document/comparison-document-type.js';
import { registerComparisonsShareRoutes } from './routes.share.js';
import { registerComparisonsAdminRoutes } from './routes.admin.js';
import { ComparisonProduct } from './entities/comparison-product.entity.js';
import { Comparison } from './entities/comparison.entity.js';
import { ComparisonOrganizationMergeParticipant, type ComparisonMergeParticipantDeps } from './merge/organization-merge-participant.js';

/**
 * `comparisons` — the module that made a whole service to throw it away
 * (feature 072, wave 2, T111).
 *
 * `ComparisonService`'s second constructor parameter was `_catalogQuery:
 * CatalogQueryService` — underscore-prefixed, unused, kept with the comment
 * "constructor contract kept; attribute reads moved to `catalogAttributes`".
 * To feed it, each composition root built an entire `CatalogQueryService`,
 * one of four per composition, and handed it to a parameter that discards it.
 * The parameter is gone and so is the construction; `catalogAttributeRead` is
 * what this module actually reads attributes through, and it stays.
 *
 * **`requireAdmin` becomes required, and this one failed *safe* before.** Where
 * `cms` and `assets_library` defaulted an absent gate to a permissive no-op,
 * this module's plugin read
 *
 *     if (options.requireAdmin) { await registerComparisonsAdminRoutes(…) }
 *
 * so an omitted gate removed the admin surface rather than opening it. That is
 * the right direction to fail in, and it is still worth removing: whether an
 * API exists at all should not be a side effect of an argument being passed.
 * Both roots passed one, so the surface is unchanged.
 *
 * `settingsService` stops being optional too. Absent, `compare.max_products`
 * silently fell back to a constant on every call, which is the quiet form —
 * an operator's configured limit ignored with no indication.
 *
 * `comparisonService` is a **port**: the login flow adopts an anonymous
 * comparison through it, across a module boundary.
 */

export interface ComparisonsCradle {
  readonly emFactory: () => EntityManager;
  readonly requireAdmin: RequireAdminFactory;
  readonly settingsReadPort: SettingsReadPort;
  readonly comparisonService: ComparisonService;
  readonly comparisonAdminService: ComparisonAdminService;
  readonly comparisonShareTokens: ShareTokenGenerator;
}

export function registerModule(ctx: ModuleContext): void {
  ctx.di.register({ comparisonsCustomerErasure: ctx.asFunction(registerCustomerErasure(ctx)).singleton() });

  // `specs/192-organization-merge/` T051 — this module's part of an
  // Organization merge, under the key its manifest declares.
  const mergeDeps = (): ComparisonMergeParticipantDeps => ctx.cradle<ComparisonMergeParticipantDeps>();
  ctx.merge.participate(
    'organization',
    'comparisons',
    new ComparisonOrganizationMergeParticipant({
      emFactory: () => mergeDeps().emFactory(),
      commandBus: { run: (command) => mergeDeps().commandBus.run(command) },
    }),
  );

  ctx.di.providePort(
    'comparisonService',
    ctx
      .asFunction(
        ({ emFactory }: ComparisonsCradle) =>
          new ComparisonService(
            emFactory,
            new ComparableAttributeProjection(),
            ctx.cradle<ComparisonsCradle>().comparisonShareTokens,
            // Feature 075, Phase C — the products a comparison holds are
            // `catalog`'s rows. They used to be read with `em.find(Product, …)`
            // from inside this module, which no gate can see; over the port the
            // same read answers 503 when `catalog` is off, which is the
            // binding dependency this manifest declares.
            lazyPort<CatalogProductReadPort>(ctx, 'catalogProductReadPort'),
            // Issue #259 / feature 163 — the availability gate on the add seam
            // and each column's `available` flag: `catalog`'s answer, with the
            // kernel's channel membership inside it. `catalog` is already a
            // binding dependency of this manifest.
            lazyPort<CatalogProductAvailabilityPort>(ctx, 'catalogProductAvailabilityPort'),
            // Feature 075 / D-87 — the base image of a column, over `catalog`'s
            // batch gallery read. It used to be a three-table join written
            // here, reaching two of `catalog`'s tables and one of
            // `assets_library`'s; a raw statement names no import specifier, so
            // nothing in the tree could see it and no gate could stop it. The
            // edge binds — `catalog` is already a dependency of this manifest,
            // and a comparison whose products are unreadable has no column to
            // put an image in.
            lazyPort<CatalogGalleryPort>(ctx, 'galleryService'),
            lazyPort<SettingsReadPort>(ctx, 'settingsReadPort'),
            // The attribute read model, now `catalog`'s published port rather
            // than a hand-made adapter over a name a root registered.
            lazyPort<CatalogAttributeReadPort>(ctx, 'catalogAttributeReadPort'),
            // Issue #132 — a comparison column is a listing and prices through
            // the engine, not off the catalogue's legacy attribute.
            lazyPort<ListingPriceDetailPort>(ctx, 'pricingService'),
            // The viewer's organisation, for the customer group the pricing
            // engine selects a group-targeted list by. The edge binds: a
            // comparison that cannot read the buyer's organisation would quote
            // the channel price to a buyer who has negotiated one, which is
            // silently wrong rather than visibly refused.
            lazyPort<OrganizationDetailsPort>(ctx, 'organizationDetailsPort'),
            // Feature 087 Group B / D-187 — the organisation an owned
            // comparison is stamped with, derived from the owning account
            // rather than from the ambient request context. Both write paths
            // need it and only one of them has a request:
            // `adoptAnonymousComparison` runs inside the post-login hook. The
            // edge binds — a comparison this module cannot attribute is a row
            // `comparisons_organization_attribution_chk` refuses, so failing
            // closed at the port is the same answer arriving earlier and with
            // the account named. Nothing to declare: the same port is already
            // resolved for `comparisonAdminService` below, and
            // `check:port-dependencies` reads the manifest's transitive
            // closure.
            lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
            // Feature 163 (T113a, R28) — a column links to the product's effective
            // URL key at the reader's (channel, language); `catalog` owns the port.
            lazyPort<CatalogProductUrlKeyReadPort>(ctx, 'catalogProductUrlKeyReadPort'),
            // Issue #3195 — the reader's VAT rate per column, by the rule the cart uses.
            createProductTaxRateResolver({
              taxProfiles: lazyPort<OrganizationTaxProfilePort>(ctx, 'organizationTaxProfilePort'),
              taxes: lazyPort<TaxServicePort>(ctx, 'taxService'),
            }),
          ),
      )
      .singleton(),
  );

  ctx.di.register({
    // One generator, registered rather than constructed twice. It happens to be
    // stateless today — `randomBytes(16)` and nothing else — so two instances
    // would agree; registering it means that stays true by construction rather
    // than by the class never gaining a key.
    comparisonShareTokens: ctx.asFunction(() => new ShareTokenGenerator()).singleton(),

    comparisonAdminService: ctx
      .asFunction(
        ({ emFactory }: ComparisonsCradle) =>
          new ComparisonAdminService(
            emFactory,
            // Resolved per call, not captured. `comparisonService` is a
            // transient port gate and Awilix's strict mode refuses a singleton
            // holding one — rightly, since a captured port keeps answering
            // after its module is switched off. `buildOwnerView` is the only
            // method this service reaches.
            {
              buildOwnerView: (
                ...args: Parameters<ComparisonService['buildOwnerView']>
              ) => ctx.cradle<ComparisonsCradle>().comparisonService.buildOwnerView(...args),
            } as ComparisonService,
            // Feature 075, Phase C — the owner column's e-mail address is
            // `customer_accounts`' row, read over its port instead of out of
            // its table.
            lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
          ),
      )
      .singleton(),
  });

  ctx.routes(async (app) => {
    const { requireAdmin, comparisonShareTokens } = ctx.cradle<ComparisonsCradle>();
    // The module's own two ports, read lazily. Route *registration* runs
    // whatever the module's effective state is — `defineModuleRoutes` gates
    // requests, not the wiring — so destructuring a gated port here asked the
    // gate inside `buildServer`, and an operator who had switched `comparisons`
    // off stopped the backend from starting rather than stopping its routes.
    const comparisonService = lazyPort<ComparisonService>(ctx, 'comparisonService');
    await registerComparisonsPublicRoutes(app, {
      comparisonService,
      tokens: comparisonShareTokens,
      // A library image is read by its asset id through `assets_library`'s
      // read port (non-deactivatable; resolved per call, never captured).
      pdfRenderer: new ComparisonPdfRenderer(
        lazyPort<AdminI18nTranslatePort>(ctx, 'adminI18nService'),
        () => new AssetByteFetcher({ assets: lazyPort<AssetReadPort>(ctx, 'assetReadPort') }),
      ),
      // `specs/152-compare-pdf-template/` — the template path of the export.
      // `degrades-without`: the route asks presence first and prints the fixed
      // layout while document templates are off (R-11).
      documentTemplates: {
        isPresent: () => effectiveState.isPresent('document_templates'),
        render: (input) => lazyPort<DocumentRenderPort>(ctx, 'documentRenderPort').render(input),
      },
      documentContext: {
        customerAccounts: lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
        organizations: lazyPort<OrganizationDetailsPort>(ctx, 'organizationDetailsPort'),
        settings: lazyPort<SettingsReadPort>(ctx, 'settingsReadPort'),
      },
    });
    await registerComparisonsShareRoutes(app, { comparisonService });
    await registerComparisonsAdminRoutes(app, {
      adminService: lazyPort<ComparisonAdminService>(ctx, 'comparisonAdminService'),
      requireAdmin,
    });
  });

  registerComparisonDocumentType(ctx);

  // Issue #3096 — a sign-in takes the comparison built while signed out over (R-2 / FR-005), in every
  // composition. A contribution hook, without a presence probe: the registry asks at every sign-in.
  const guestComparisonStep = createGuestComparisonStep(lazyPort<ComparisonService>(ctx, 'comparisonService'));
  ctx.onBoot(() => {
    lazyPort<CustomerSignInStepRegistryPort>(ctx, 'customerSignInStepRegistry').register(guestComparisonStep);
  });
}

/**
 * The Product comparison document type, pushed into `document_templates`'
 * registry (`specs/152-compare-pdf-template/contracts/comparison-document.md`
 * §1). A **contribution-only** hook and deliberately without a presence
 * probe: the registry answers a type only while its module is present, so a
 * type not pushed because a probe returned early would stay missing after an
 * operator switched this module back on, until the next restart. An
 * uncomposed registry drops the push (`contribution-sinks.ts`).
 */
function registerComparisonDocumentType(ctx: ModuleContext): void {
  ctx.onBoot(() => {
    lazyPort<DocumentTypeRegistryPort>(ctx, 'documentTypeRegistry').register(
      createComparisonDocumentType({
        fetcher: () => new AssetByteFetcher({ assets: lazyPort<AssetReadPort>(ctx, 'assetReadPort') }),
        // Issue #2605 — the sample's wording from this module's bundle in the preview language
        // (`_i18n`, non-deactivatable).
        translate: (key, language, params, options) =>
          lazyPort<AdminI18nTranslatePort>(ctx, 'adminI18nService').translate('comparisons', key, language, params, options),
      }),
    );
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
  ComparisonProduct,
  Comparison,
];
