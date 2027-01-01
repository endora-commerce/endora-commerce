import { emailSafeNamesFrom } from './services/email-safe-components.js';
import type {
  EmailBlockFailureReporter,
  EmailBlockRenderers,
} from '@endora-commerce/email-components/render/block-renderers';
import type { EmailCatalogLinkResolver } from '@endora-commerce/email-components/tree/catalog-links';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { AdminI18nTranslatePort, AssetReadPort, ModuleManifest } from '@endora-commerce/contracts';
import type { SettingsReadPort } from '@endora-commerce/platform/kernel';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type {
  EmailDeliveryRecorder,
  EmailMailerPort,
  SettingsAdminPort,
} from '@endora-commerce/contracts';
import { ContentResolver } from './services/content-resolver.js';
import { BrandingService, type AssetUrlResolver } from './services/branding.service.js';
import { EmbedResolver, type EmbedResolverLog } from './services/embed-resolver.js';
import { TransactionalEmailService } from './services/transactional-email.service.js';
import type { ChannelContentLanguages } from './services/content-language.js';
import { EmailBlockService } from './services/email-block.service.js';
import { EmailTemplateService } from './services/email-template.service.js';
import { TransactionalEmailReconciler } from './services/manifest-reconciler.js';
import type { EmailDefaultsRegistry } from './services/email-defaults-registry.js';
import { registerTransactionalEmailsAdminRoutes } from './routes.admin.js';

export interface TransactionalEmailsModuleOptions {
  emFactory: () => EntityManager;
  settingsService: SettingsReadPort;
  requireAdmin: (permission?: string) => (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  resolveAdminUserId: (req: FastifyRequest) => string | null;
  /** All registered module manifests — drives boot reconciliation of definitions. */
  manifests: ReadonlyArray<ModuleManifest>;
  /**
   * The registry the owning modules pushed their defaults into (T143a).
   *
   * Supplied rather than imported, so it is **one per composition**. The
   * module-level singleton this replaced was shared by every composition in the
   * process.
   */
  defaultsRegistry: EmailDefaultsRegistry;
  /**
   * Runs every write the admin screens make on this module's tables: the
   * per-email activation flip (issue #89, Principle XIII) and the block,
   * template and e-mail body writes (issue #2474).
   */
  commandBus: CommandBus;
  mailer?: EmailMailerPort;
  /**
   * Where a message this module suppresses — or cannot render — is recorded
   * (D-59). The transport records the ones it is handed; these never reach it.
   */
  deliveryRecorder?: EmailDeliveryRecorder;
  resolveAssetUrl?: AssetUrlResolver;
  /** Settings admin service used to persist branding values (US2). */
  settingsAdmin?: SettingsAdminPort;
  /** Contributed e-mail block renderers, read per render (feature 141). */
  blockRenderers?: () => EmailBlockRenderers;
  /** Every block name a module registered an e-mail renderer for, whatever its state. */
  registeredBlockNames?: () => readonly string[];
  /** Told about a contributed block that threw while a message rendered. */
  onBlockFailure?: EmailBlockFailureReporter;
  /** Resolves a variable's `sampleValueKey` in the language being edited (issue #560). */
  translator?: AdminI18nTranslatePort;
  /**
   * Issue #1354 — asked before a block, template or e-mail body newly stores an
   * asset id; a hidden or missing file is refused.
   */
  assets?: Pick<AssetReadPort, 'visibleToCaller'>;
  /**
   * Issue #2457 — every sales channel's content languages, read per call: with
   * an e-mail's own languages, the tags it may be edited and stored under.
   */
  salesChannels?: () => Promise<ReadonlyArray<ChannelContentLanguages>>;
  /** The product and category links of a message, for its channel and language (issue #3269). */
  catalogLinks?: EmailCatalogLinkResolver;
  /** Told about a link lookup that failed; the message still goes out, without those links. */
  onCatalogLinksFailure?: (error: unknown) => void;
  /**
   * Issue #3776 — the module's logger: told about an embedded block or template rendered in its
   * own first language, or not rendered at all. The app's logger when not given.
   */
  log?: EmbedResolverLog;
  /** Exposes the sender back to composition so owning modules can send. */
  exposeSender?: (sender: TransactionalEmailService) => void;
  /** Exposes branding so newsletter (and others) can inject logoUrl/accent. */
  exposeBranding?: (branding: BrandingService) => void;
}

/**
 * Composition root for the transactional_emails module (feature 047). Builds the
 * resolver/branding/embed/render services, reconciles email definitions from
 * manifests at boot, registers the admin routes, and exposes the sender port.
 */
export function transactionalEmailsModule(
  options: TransactionalEmailsModuleOptions,
): (app: FastifyInstance) => Promise<void> {
  return async (app: FastifyInstance): Promise<void> => {
    const contentResolver = new ContentResolver();
    const branding = new BrandingService(
      options.settingsService,
      options.resolveAssetUrl,
      options.settingsAdmin ? { admin: options.settingsAdmin, emFactory: options.emFactory } : undefined,
    );
    const embeds = new EmbedResolver(options.log ?? app.log);

    // What saved e-mail content may hold: the first-party blocks, every block a
    // composed module declares for `email`, and every registered renderer.
    const emailSafeNames = emailSafeNamesFrom(options.manifests, options.registeredBlockNames);

    const service = new TransactionalEmailService({
      emailSafeNames,
      emFactory: options.emFactory,
      contentResolver,
      branding,
      embeds,
      defaults: options.defaultsRegistry,
      commandBus: options.commandBus,
      ...(options.mailer ? { mailer: options.mailer } : {}),
      ...(options.deliveryRecorder ? { deliveryRecorder: options.deliveryRecorder } : {}),
      ...(options.blockRenderers ? { blockRenderers: options.blockRenderers } : {}),
      ...(options.onBlockFailure ? { onBlockFailure: options.onBlockFailure } : {}),
      ...(options.translator ? { translator: options.translator } : {}),
      ...(options.assets ? { assets: options.assets } : {}),
      ...(options.salesChannels ? { salesChannels: options.salesChannels } : {}),
      ...(options.catalogLinks ? { catalogLinks: options.catalogLinks } : {}),
      ...(options.onCatalogLinksFailure ? { onCatalogLinksFailure: options.onCatalogLinksFailure } : {}),
      shopName: (salesChannelId) => branding.shopName(salesChannelId),
    });

    // Issue #3776 — blocks and templates are written in the channels' content languages too.
    const blocks = new EmailBlockService(
      options.emFactory,
      options.commandBus,
      emailSafeNames,
      options.assets,
      options.salesChannels,
    );
    const templates = new EmailTemplateService(
      options.emFactory,
      options.commandBus,
      emailSafeNames,
      options.assets,
      options.salesChannels,
    );

    // Boot reconciliation: upsert definitions from manifests + registered defaults.
    const reconciler = new TransactionalEmailReconciler(
      options.emFactory,
      options.defaultsRegistry,
    );
    try {
      await reconciler.reconcile(options.manifests);
    } catch (err) {
      app.log.error({ err }, '[transactional_emails] manifest reconciliation failed');
      throw err;
    }

    options.exposeSender?.(service);
    options.exposeBranding?.(branding);

    await registerTransactionalEmailsAdminRoutes(app, {
      service,
      branding,
      blocks,
      templates,
      requireAdmin: options.requireAdmin,
      resolveAdminUserId: options.resolveAdminUserId,
      commandBus: options.commandBus,
      defaults: options.defaultsRegistry,
    });
  };
}
