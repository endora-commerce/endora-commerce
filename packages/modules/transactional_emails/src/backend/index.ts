import { TransactionalEmailStateService } from './services/transactional-email-state.js';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { FastifyRequest } from 'fastify';
import type {
  AdminI18nTranslatePort,
  AssetReadPort,
  CatalogStorefrontLinkPort,
  EmailBlockRendererRegistryPort,
  SettingWriteValidatorRegistryPort,
  TemplateEmailPort,
  TransactionalEmailStatePort,
  ModuleManifest,
  TransactionalEmailSender,
} from '@endora-commerce/contracts';
import type { EmailBlockRenderer } from '@endora-commerce/email-components/render/block-renderers';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import { deferRequireAdmin, lazyPort } from '@endora-commerce/platform/kernel';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import type { SalesChannelResolutionPort } from '@endora-commerce/platform/kernel';
import type { SettingsReadPort } from '@endora-commerce/platform/kernel';
import { transactionalEmailsModule, type TransactionalEmailsModuleOptions } from './plugin.js';
import type { BrandingService, AssetUrlResolver } from './services/branding.service.js';
import type { TransactionalEmailService } from './services/transactional-email.service.js';
import { makeTemplateEmail, type TemplateEmail } from './services/template-email.js';
import { EmailDefaultsRegistry } from './services/email-defaults-registry.js';
import { createLogoAssetValidator } from './services/logo-asset-validator.js';
import { EmailBlockSalesChannel } from './entities/email-block-sales-channel.entity.js';
import { EmailBlock } from './entities/email-block.entity.js';
import { EmailTemplateSalesChannel } from './entities/email-template-sales-channel.entity.js';
import { EmailTemplate } from './entities/email-template.entity.js';
import { TransactionalEmailContent } from './entities/transactional-email-content.entity.js';
import { TransactionalEmail } from './entities/transactional-email.entity.js';

/**
 * `transactional_emails` — the last of the 65 (feature 072, T120).
 *
 * It sat in wave 2 and was skipped, which is why `composition.ts` still called
 * a module factory after every other module had stopped needing one. Both roots
 * held `let transactionalEmailSender` and `let emailBrandingService`, filled in
 * by this module's two `expose…` callbacks, and **six** consumers read the
 * sender back out of that variable.
 *
 * Both sinks become accessor ports, the seam `orders` got in T141: the services
 * are constructed inside the plugin body, so they do not exist until route
 * registration, and an accessor resolved before then answers `null` honestly.
 *
 * **`templateEmailPort` is the substantive part.** `inventory` and
 * `organizations` both send template-routed mail against the system-default
 * channel, and both got there through `makeOrgTemplateEmail` — a 59-line
 * adapter that lived in `organizations` and that each root imported and passed
 * down to `inventory`. Every line of it is about the transactional sender and
 * the channel an unscoped email resolves against, so it moved here (see
 * `services/template-email.ts`) and both modules resolve one port. That removes
 * a converted module importing another converted module's helper, which is what
 * the root indirection had been hiding.
 *
 * The harness passed neither `resolveAssetUrl` nor `exposeBranding`, so email
 * asset URLs and branding resolution ran in no test. Both are wired for both
 * compositions now.
 */

/** What `transactional_emails` resolves from the container, and the names it owns. */
export interface TransactionalEmailsCradle {
  readonly emFactory: () => EntityManager;
  readonly commandBus: CommandBus;
  readonly settingsReadPort: SettingsReadPort;
  readonly salesChannelResolutionPort: SalesChannelResolutionPort;
  readonly requireAdmin: RequireAdminFactory;
  readonly adminContextResolver: (req: FastifyRequest) => { adminUserId: string | null };
  readonly resolvedModuleRegistry: ReadonlyArray<{ manifest: ModuleManifest }>;
  readonly emailMailer: NonNullable<TransactionalEmailsModuleOptions['mailer']>;
  readonly emailDeliveryRecorder: NonNullable<TransactionalEmailsModuleOptions['deliveryRecorder']>;
  readonly settingsAdminService: NonNullable<TransactionalEmailsModuleOptions['settingsAdmin']>;
  /** How an asset id becomes a URL in an e-mail; a composition may contribute its own. */
  readonly transactionalEmailAssetUrl: AssetUrlResolver;
  readonly transactionalEmailSenderAccessor: () => TransactionalEmailSender | undefined;
  readonly emailBrandingAccessor: () => BrandingService | undefined;
  readonly templateEmailPort: TemplateEmail;
  /**
   * Where a module declaring a transactional email puts its default subject and
   * content (T143a).
   *
   * The registry is read once, by the boot reconciler in this module's plugin
   * body, so a contributor pushes from `ctx.onBoot` — boot hooks run during
   * composition and plugin bodies only when the Fastify app is built, so the
   * ordering holds by construction rather than by luck. This is the "push at
   * boot" shape: a module contributing a *descriptor* to a registry the host
   * enumerates, as opposed to the pull shape, where a dependent resolves an
   * answer.
   *
   * **Ungated** — `ctx.di.register`, not `ctx.di.providePort` (D-39). See the
   * registration below for why the distinction is the difference between a
   * degraded feature and a dead deployment.
   */
  readonly emailDefaultsPort: EmailDefaultsRegistry;
  readonly emailDefaultsRegistryInstance: EmailDefaultsRegistry;
  readonly transactionalEmails: ReturnType<typeof transactionalEmailsModule>;
}

export function registerModule(ctx: ModuleContext): void {
  const cradle = (): TransactionalEmailsCradle => ctx.cradle<TransactionalEmailsCradle>();

  /** Filled in at route registration by the module's two `expose…` callbacks. */
  const exposed: {
    sender: TransactionalEmailService | null;
    branding: BrandingService | null;
  } = { sender: null, branding: null };

  ctx.di.register({
    // One registry per composition. It used to be a module-level singleton
    // shared by every composition in the process.
    emailDefaultsRegistryInstance: ctx
      .asFunction(() => new EmailDefaultsRegistry())
      .singleton(),

    // `assets_library`'s own answer, read at every e-mail; `null` for an asset
    // that is gone, so the e-mail goes out without the image. A composition
    // that contributes its own resolver replaces this one. Without either, the
    // logo was missing from every e-mail (issue #3112).
    transactionalEmailAssetUrl: ctx
      .asFunction(
        (): AssetUrlResolver => async (assetId) =>
          (await lazyPort<AssetReadPort>(ctx, 'assetReadPort').resolveUrls([assetId])).get(assetId) ?? null,
      )
      .singleton(),

    transactionalEmails: ctx
      .asFunction(
        ({ emFactory, commandBus, resolvedModuleRegistry }: TransactionalEmailsCradle) =>
          transactionalEmailsModule({
            emFactory,
            commandBus,
            manifests: resolvedModuleRegistry.map((entry) => entry.manifest),
            defaultsRegistry: cradle().emailDefaultsRegistryInstance,
            settingsService: lazyPort<SettingsReadPort>(ctx, 'settingsReadPort'),
            settingsAdmin: lazyPort<TransactionalEmailsCradle['settingsAdminService']>(
              ctx,
              'settingsAdminService',
            ),
            mailer: lazyPort<TransactionalEmailsCradle['emailMailer']>(ctx, 'emailMailer'),
            // D-59 — the three outcomes this module decides before the
            // transport is reached leave no row unless it writes one, and one
            // of them is the operator's own "off".
            deliveryRecorder: lazyPort<TransactionalEmailsCradle['emailDeliveryRecorder']>(
              ctx,
              'emailDeliveryRecorder',
            ),
            // Feature 141 — the e-mail block renderers the composed modules
            // contributed. `email` owns the table, registers it ungated and is
            // non-deactivatable; `renderers()` is called per render, which is
            // where a switched-off contributor's blocks are left out.
            blockRenderers: () =>
              lazyPort<EmailBlockRendererRegistryPort<EmailBlockRenderer>>(
                ctx,
                'emailBlockRendererRegistry',
              ).renderers(),
            registeredBlockNames: () =>
              lazyPort<EmailBlockRendererRegistryPort<EmailBlockRenderer>>(
                ctx,
                'emailBlockRendererRegistry',
              )
                .listAll()
                .map((entry) => entry.name),
            onBlockFailure: ({ block, owner, error }) =>
              ctx.log.warn(
                { block, owner, err: error },
                'a contributed e-mail block failed to render; the message was rendered without it',
              ),
            // Issue #560 — a variable's sample value in the language being
            // edited. `_i18n` is non-deactivatable; the service still keeps the
            // manifest's English sample if the resolver refuses.
            translator: lazyPort<AdminI18nTranslatePort>(ctx, 'adminI18nService'),
            resolveAssetUrl: (assetId: string) => cradle().transactionalEmailAssetUrl(assetId),
            // Issue #1354 — resolved per call: a save that newly stores an asset
            // id asks whether the caller may see it in the library.
            // `assets_library` is non-deactivatable and a declared dependency.
            assets: lazyPort<AssetReadPort>(ctx, 'assetReadPort'),
            // Issue #2457 — the content languages of every sales channel, read
            // per call, bound the tags an e-mail — and since #3776 a block or a
            // template — may be edited in. Every channel,
            // not only the active ones: switching a channel off does not take
            // away the bodies an operator wrote for it.
            salesChannels: () => cradle().salesChannelResolutionPort.listAll(),
            // Issue #3269 — the pages of the products and categories an e-mail shows, on
            // the message's channel. `catalog` is non-deactivatable and a declared dependency.
            catalogLinks: (input) =>
              lazyPort<CatalogStorefrontLinkPort>(ctx, 'catalogStorefrontLinkPort').links(input),
            onCatalogLinksFailure: (error) =>
              ctx.log.warn(
                { err: error },
                'the product and category links of an e-mail could not be looked up; the message was rendered without them',
              ),
            // Issue #3776 — an embed rendered in its own first language, or not at all.
            log: ctx.log,
            requireAdmin: deferRequireAdmin(() => cradle().requireAdmin),
            resolveAdminUserId: (req: FastifyRequest) =>
              cradle().adminContextResolver(req).adminUserId,
            exposeSender: (sender) => {
              exposed.sender = sender;
            },
            exposeBranding: (branding) => {
              exposed.branding = branding;
            },
          }),
      )
      .singleton(),
  });

  ctx.di.providePort(
    'transactionalEmailSenderAccessor',
    ctx
      .asFunction(
        (): (() => TransactionalEmailSender | undefined) => () => exposed.sender ?? undefined,
      )
      .singleton(),
  );

  // `specs/180-off-platform-complaints/` D-11 (research R-21) — whether an e-mail is
  // switched on, for a module that tells its reader one is on its way. Read-only;
  // gated like every port, so it refuses while this module is off.
  ctx.di.providePort<TransactionalEmailStatePort>(
    'transactionalEmailStatePort',
    ctx
      .asFunction(({ emFactory }: TransactionalEmailsCradle) => new TransactionalEmailStateService(emFactory))
      .singleton(),
  );

  ctx.di.providePort(
    'emailBrandingAccessor',
    ctx
      .asFunction((): (() => BrandingService | undefined) => () => exposed.branding ?? undefined)
      .singleton(),
  );

  // One template-email adapter for every module that sends unscoped,
  // template-routed mail. `organizations` and `inventory` each used to get their
  // own, built by a root from a helper the first of them owned.
  // Feature 075, Phase P — the type parameter is the compile-time proof that
  // this adapter still satisfies `TemplateEmailPort`, the shape `organizations`
  // reaches. It is still a gated port and must stay one: `trySend` renders and
  // sends, which is what the gate is for.
  ctx.di.providePort<TemplateEmailPort>(
    'templateEmailPort',
    ctx
      .asFunction((): TemplateEmail =>
        makeTemplateEmail({
          getSender: () => exposed.sender ?? undefined,
          // D-48 — the system-default channel, which always exists. It was
          // `?? null`, which read template-email branding and language
          // platform-wide on a branch that cannot be taken.
          resolveScopeSalesChannelId: async () =>
            (await cradle().salesChannelResolutionPort.getSystemDefault()).id,
          // `null` only for a channel that does not resolve (issue #1256): a
          // caller-named channel that is gone renders on the system default.
          resolveLanguage: async (salesChannelId: string) => {
            const channel = await cradle().salesChannelResolutionPort.getById(salesChannelId);
            return channel ? channel.defaultLanguage || 'en-US' : null;
          },
        }),
      )
      .singleton(),
  );

  /**
   * The contribution seam, deliberately **ungated** (feature 072, D-39).
   *
   * Seven modules push their email defaults into this registry from
   * `ctx.onBoot`, and `runBootHooks()` does not consult module presence. A
   * `providePort` here is a transient gate that throws `MODULE_DISABLED` on
   * resolution, so every one of those seven hooks would have thrown during
   * composition the moment an operator switched `transactional_emails` off —
   * `index.ts` turns that into `process.exit(1)`, and with the API down the
   * `/platform/modules` screen the operator would undo their own change from is
   * unreachable. "Off is non-destructive and reversible" (Constitution XVII) is
   * not satisfied by a platform that will not start.
   *
   * Nothing leaks by leaving it ungated: an entry is inert data — a subject and
   * a content envelope — and every behavioural seam in this module is still a
   * port. `templateEmailPort` sends, `transactionalEmailSenderAccessor` hands
   * out the sender, and both fail closed.
   *
   * Whether an entry is *honoured* while its contributor is absent is the host's
   * question, answered at enumeration and keyed on the owner the registry
   * records — see `services/email-defaults-registry.ts`.
   */
  ctx.di.register({
    emailDefaultsPort: ctx
      .asFunction(
        ({ emailDefaultsRegistryInstance }: TransactionalEmailsCradle) =>
          emailDefaultsRegistryInstance,
      )
      .singleton(),
  });

  /**
   * Issue #1354 — a newly set e-mail logo the administrator may not see in the
   * asset library is refused as a missing one. A contribution into `settings`'
   * registry, which skips it while this module is off.
   */
  ctx.onBoot(() => {
    lazyPort<SettingWriteValidatorRegistryPort>(ctx, 'settingWriteValidatorRegistry').register(
      createLogoAssetValidator(lazyPort<AssetReadPort>(ctx, 'assetReadPort')),
    );
  });

  ctx.routes(async (app) => {
    await cradle().transactionalEmails(app);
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
  EmailBlockSalesChannel,
  EmailBlock,
  EmailTemplateSalesChannel,
  EmailTemplate,
  TransactionalEmailContent,
  TransactionalEmail,
];
