import type { ChannelUrlFacts } from '@endora-commerce/contracts';
import { storefrontPagePathFor } from '@endora-commerce/contracts';
import { NewsletterSubscriber } from './entities/newsletter-subscriber.entity.js';
import { z } from 'zod';
import type { Worker } from 'bullmq';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Redis } from 'ioredis';
import {
  NEWSLETTER_SETTING_CODES,
  type CustomerAccountReadPort,
  type EmailMailerPort,
  type TemplateEmailPort,
  type LanguageReadPort,
} from '@endora-commerce/contracts';
import { SalesChannel, type SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import type { PlatformLogger } from '@endora-commerce/platform/kernel';
import type { SettingsReadPort } from '@endora-commerce/platform/kernel';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { NewsletterTokenHelper } from './services/token.helper.js';
import { NewsletterConfirmationEmail } from './services/confirmation-email.js';
import { NewsletterOptInService } from './services/opt-in.service.js';
import { NewsletterSubscriberService, newsletterLinkBuilder } from './services/subscriber.service.js';
import {
  NewsletterContentService,
  type NewsletterBlockRendering,
} from './services/content.service.js';
import { NewsletterAudienceResolver } from './services/audience-resolver.js';
import { NewsletterCampaignDispatchService } from './services/campaign-dispatch.service.js';
import { NewsletterCampaignService } from './services/campaign.service.js';
import { NewsletterSubscriberAdminService } from './services/subscriber-admin.service.js';
import type { NewsletterErasureNotices } from './services/erasure-notice.service.js';
import type { SubscriberErasureArchive } from './services/subscriber-consent-proofs.js';
import { NewsletterTagService } from './services/tag.service.js';
import { NewsletterCustomFieldService } from './services/custom-field.service.js';
import { NewsletterAutomationService } from './services/automation.service.js';
import { NewsletterTrackingService } from './services/tracking.service.js';
import { newsletterTrackingLinks, resolveEngagementTracking } from './services/engagement-tracking.js';
import { NewsletterStatsService } from './services/stats.service.js';
import { NewsletterEmailBlockService } from './services/email-block.service.js';
import { NewsletterProviderAdminService, type SettingsWriter } from './services/provider-admin.service.js';
import type { AdminAuditContext } from './services/provider-admin.types.js';
import {
  NewsletterProviderRegistry,
  type CredentialResolvePort,
} from './services/provider/provider-registry.js';
import {
  campaignPlanJobs,
  createCampaignPlanQueue,
  createSendQueue,
  createAutomationStepQueue,
  createAutomationResumeQueue,
  requeueAutomationStep,
  scheduleAutomationRepair,
  scheduleCampaignRepair,
  createCampaignPlanWorker,
  createSendWorker,
  createAutomationStepWorker,
  createAutomationResumeWorker,
  createConfirmationQueue,
  createConfirmationWorker,
  createErasureNoticeWorker,
} from './services/queues/newsletter-queues.js';
import type { NewsletterAccountLinkService } from './services/account-link.service.js';
import { NewsletterSelfService } from './services/self.service.js';
import { NewsletterConsentCatalog } from './services/consent-catalog.service.js';
import { readPrivacyPolicyUrl } from './services/privacy-policy-link.js';
import { NewsletterConsentDefinitionService } from './services/consent-definition.service.js';
import { registerNewsletterStorefrontRoutes } from './routes.storefront.js';
import { registerNewsletterAdminRoutes } from './routes.admin.js';
import { registerNewsletterSelfRoutes } from './routes.self.js';

/**
 * The attach function this module hands its composition root.
 *
 * Typed on `fastify`'s own `FastifyInstance` rather than on the platform's
 * `ModulePlugin`, which `contracts/host-package.md` §1.4g classifies **A**: the
 * host does not publish it, so a packaged module cannot name it. The
 * already-packaged `quote_requests` types its attach function the same way.
 */
type ModuleAttach = (app: FastifyInstance) => Promise<void>;

export interface NewsletterModuleOptions {
  emFactory: () => EntityManager;
  settings: SettingsReadPort;
  tokenSecret: string;
  /**
   * The channel a subscriber with no origin channel belongs to — the
   * deployment's system-default one, or `null` when it has none. Only the
   * opt-in policy uses it: mode and confirmation TTL are per-storefront
   * settings, so "the system-default channel's value" is the right answer for a
   * subscriber with no channel and the platform-wide value is not. The provider
   * configuration, which *is* platform-wide, reads `null` directly and no
   * longer takes this at all (feature 072, D-41).
   *
   * An **accessor** since `specs/117-instance-bring-up/` Phase 6: it was an
   * awaited value, which is the one member of the old `newsletterBridge` that
   * only a composition root could produce. Both readers are already `async`.
   */
  resolveDefaultChannelId: () => Promise<string | null>;
  resolveChannelIdByCode: (code: string) => Promise<string | null>;
  publicBaseUrl: string;
  /** Where links to a channel's shop start; `null` is the deployment's storefront (issue #3206). */
  storefrontAddressFor: (salesChannelId: string | null) => Promise<string>;
  /** Feature 167 — a channel's URL-language facts, for the prefixed storefront redirects. */
  resolveChannelUrlFacts?: (salesChannelId: string) => Promise<ChannelUrlFacts | null>;
  requireAdmin: (permission?: string) => (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  /** Settings admin write surface (provider config + secret). */
  settingsWrite: SettingsWriter;
  /** Resolve the admin audit context from a request (for secret writes). */
  resolveAuditContext: (req: FastifyRequest) => AdminAuditContext;
  /** Customer session guard (self routes). */
  requireCustomer: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  /** Resolve the signed-in customer's account id (org-less). */
  resolveCustomerAccountId: (req: FastifyRequest) => string;
  /**
   * `customerAccountReadPort`, owned by `customer_accounts` — which account has
   * verified an address, and so owns its subscriber, with the organisation the
   * row has to carry (feature 087 Group B, D-187). Typed as the published
   * contract rather than by naming `customer_accounts`' own service class
   * (Principle I).
   */
  customerAccounts: CustomerAccountReadPort;
  /** Gives a subscriber to the account that has verified its address. */
  accountLinks: NewsletterAccountLinkService;
  /**
   * `emailMailer`, owned by `email` — the container's registration, contributed
   * here by a root. Typed as the published contract (feature 075, Phase C)
   * rather than by naming `email`'s own `Mailer` alias: this module described
   * the transport it needs by reaching into the module that owns it, which is
   * the compile-time coupling Principle I forbids even when nothing is called.
   */
  mailer?: EmailMailerPort;
  /** `templateEmailPort`, owned by `transactional_emails`: the confirmation e-mail an operator can reword. */
  templateEmail?: TemplateEmailPort;
  /**
   * The platform's Command Bus. Every subscriber write — subscribe, confirm,
   * unsubscribe, suppress, deactivate, delete — runs a Command on it (issue
   * #1381, Principle XIII), and so does every write to a tag, custom field,
   * e-mail block, campaign and automation (issue #1395). The bus records each
   * write's one audit entry; nothing in the module records one by hand.
   */
  commandBus: CommandBus;
  /** Optional observability emitter (wraps the in-process EventBus). */
  emitEvent?: (name: string, payload: Record<string, unknown>) => void;
  /** Redis connection — when present, dispatch is queue-backed (Principle X). */
  redis?: Redis;
  /** Whether this process runs queue consumers (BACKEND_ROLE != api). */
  runWorkers?: boolean;
  /**
   * The lifecycle gate for a constructed BullMQ worker — `ctx.worker`, threaded
   * in by `backend.ts`.
   *
   * This module builds its three consumers inside the attach function, because
   * two of them need `app.log` and one needs an awaited settings read, so it
   * has no `ModuleContext` in scope where the workers exist. It used to call
   * `defineModuleWorker('newsletter', …)` directly, which
   * `contracts/host-package.md` §1.4c classifies **A**: publishing that wrapper
   * would re-open by bare specifier the seam `check:subscribe-seam` closed by
   * relative path. Taking the seam as an argument is the same gate reached the
   * sanctioned way.
   */
  registerWorker: (worker: Worker, options?: { logger?: PlatformLogger }) => void;
  /**
   * Issue #3755 — where a deleted subscriber's consents go (the archive of e-mail consents), the notices of
   * the erased addresses, and whether a proof would be kept now. The notices' worker is built with the
   * others below.
   */
  erasure: {
    readonly proofs: SubscriberErasureArchive;
    readonly notices: NewsletterErasureNotices;
    readonly proofKept: () => boolean;
  };
  /**
   * Feature 058 — resolves the `newsletter.email_credentials` reference into a
   * usable SMTP transport. Injected as a narrow port (Principle I); when absent
   * the registry uses the legacy `newsletter.smtp.*` settings.
   */
  credentials?: CredentialResolvePort;
  /** Resolve transactional email branding (logo + accent) for a sales channel. */
  resolveEmailBranding?: (
    salesChannelId: string | null,
  ) => Promise<{ logoUrl: string; accentColor: string }>;
  /**
   * The e-mail block renderers the composed modules contributed, and where a
   * failing one is reported (`specs/141-module-block-renderers/`). Read per
   * render, so a module switched off contributes nothing to the next message.
   */
  blockRendering?: NewsletterBlockRendering;
  /**
   * Feature 196 — what the consent definitions need from outside the module:
   * the platform's membership accessor for their channels (Principle XII), the
   * languages their texts are keyed by, and the storefront revalidation that
   * drops the cached public read after a write (FR-005). Ports, resolved per
   * call by the composition.
   */
  consents: {
    membership: SalesChannelMembershipPort;
    languages: LanguageReadPort;
    revalidateStorefront: (tags: string[]) => Promise<void>;
  };
}

/**
 * Composition root for the newsletter module (feature 048). Builds the service
 * graph, the (optional) BullMQ dispatch queues + workers, and registers the
 * storefront + admin routes, all gated on the module's enabled state.
 */
export function newsletterModule(options: NewsletterModuleOptions): ModuleAttach {
  const tokens = new NewsletterTokenHelper(options.tokenSecret);
  const optIn = new NewsletterOptInService(options.settings, tokens);
  const content = new NewsletterContentService(options.blockRendering ?? {});
  const audience = new NewsletterAudienceResolver(options.emFactory, options.resolveDefaultChannelId);
  const providers = new NewsletterProviderRegistry(
    options.settings,
    options.credentials,
  );

  const links = newsletterLinkBuilder(options.publicBaseUrl);

  const subscriberAdmin = new NewsletterSubscriberAdminService(options.emFactory, options.commandBus, options.accountLinks, options.erasure);
  const tags = new NewsletterTagService(options.emFactory, options.commandBus);
  const customFields = new NewsletterCustomFieldService(options.emFactory, options.commandBus);
  const tracking = new NewsletterTrackingService(options.emFactory);
  const stats = new NewsletterStatsService(options.emFactory);
  const blocks = new NewsletterEmailBlockService(options.emFactory, options.commandBus);
  const providerAdmin = new NewsletterProviderAdminService(
    options.settings,
    options.settingsWrite,
    providers,
  );

  const dispatch = new NewsletterCampaignDispatchService({
    emFactory: options.emFactory,
    audience,
    content,
    optIn,
    links,
    resolveProvider: () => providers.resolveProvider(),
    resolveSender: () => providers.resolveSender(),
    resolveEmbeds: (language) => blocks.resolveEmbeds(language),
    ...(options.resolveEmailBranding
      ? { resolveEmailBranding: options.resolveEmailBranding }
      : {}),
    resolveDefaultChannelId: options.resolveDefaultChannelId,
    tracking: {
      tokens,
      links: newsletterTrackingLinks(options.publicBaseUrl),
      resolveSwitches: (salesChannelId) => resolveEngagementTracking(options.settings, salesChannelId),
    },
  });

  // Producer-side queues (needed by the API to enqueue, regardless of worker role).
  const planQueue = options.redis ? createCampaignPlanQueue(options.redis) : undefined;
  const sendQueue = options.redis ? createSendQueue(options.redis) : undefined;
  const automationStepQueue = options.redis ? createAutomationStepQueue(options.redis) : undefined;
  const automationResumeQueue = options.redis ? createAutomationResumeQueue(options.redis) : undefined;

  const confirmationQueue = options.redis ? createConfirmationQueue(options.redis) : undefined;

  const automations = new NewsletterAutomationService({
    emFactory: options.emFactory,
    audience,
    content,
    optIn,
    links,
    resolveProvider: () => providers.resolveProvider(),
    resolveSender: () => providers.resolveSender(),
    enqueueStep: async (runId, stepIndex, delayMs) => {
      if (automationStepQueue) {
        await automationStepQueue.add('step', { runId, stepIndex }, delayMs ? { delay: delayMs } : {});
      }
    },
    enqueueResume: async (automationId) => {
      await automationResumeQueue?.add('resume', { automationId });
    },
    requeueStep: async (runId, stepIndex) => {
      if (automationStepQueue) await requeueAutomationStep(automationStepQueue, runId, stepIndex);
    },
    commandBus: options.commandBus,
    resolveEmbeds: (language) => blocks.resolveEmbeds(language),
    ...(options.resolveEmailBranding
      ? { resolveEmailBranding: options.resolveEmailBranding }
      : {}),
    resolveDefaultChannelId: options.resolveDefaultChannelId,
  });

  // Feature 196 — the consent definitions and the catalog that resolves them
  // for a request's channel and language; every subscribe asks it first.
  const consentCatalog = new NewsletterConsentCatalog({
    emFactory: options.emFactory,
    membership: options.consents.membership,
    languages: options.consents.languages,
    privacyPolicyUrl: (channelId) => readPrivacyPolicyUrl(options.settings, channelId),
  });

  const confirmationEmail = new NewsletterConfirmationEmail({
    emFactory: options.emFactory,
    optIn,
    links,
    ...(options.mailer ? { mailer: options.mailer } : {}),
    ...(options.templateEmail ? { templateEmail: options.templateEmail } : {}),
  });

  const subscribers = new NewsletterSubscriberService({
    emFactory: options.emFactory,
    optIn,
    resolveDefaultChannelId: options.resolveDefaultChannelId,
    customerAccounts: options.customerAccounts,
    confirmationEmail,
    ...(confirmationQueue ? { enqueueConfirmation: (job) => confirmationQueue.add('send', job) } : {}),
    ...(options.resolveChannelUrlFacts ? { channelById: options.resolveChannelUrlFacts } : {}),
    commandBus: options.commandBus,
    ...(options.emitEvent ? { emitEvent: options.emitEvent } : {}),
    // Issue #1833 — a committed subscribe or confirmation enrols the
    // subscriber into the active automations it newly matches. Reached only
    // through this module's own routes, which the lifecycle gates, so a
    // switched-off newsletter enrols nobody.
    enrolAutomations: (transition) => automations.enrolMatching(transition),
    automationsClosedTo: (subscriberId) => automations.closedTo(subscriberId),
    consentCatalog,
  });

  const self = new NewsletterSelfService(options.emFactory, subscribers, options.accountLinks, options.customerAccounts);

  // The kernel's published channel entity, as `delivery_methods` reads it: an
  // inactive channel is a channel, and a consent may be bound to one.
  const channelExists = async (salesChannelId: string): Promise<boolean> =>
    (await options.emFactory().count(SalesChannel, { id: salesChannelId })) > 0;

  const consentDefinitions = new NewsletterConsentDefinitionService({
    emFactory: options.emFactory,
    commandBus: options.commandBus,
    membership: options.consents.membership,
    languages: options.consents.languages,
    channelExists,
    revalidate: (tags) => options.consents.revalidateStorefront([...tags]),
  });

  const campaigns = new NewsletterCampaignService({
    emFactory: options.emFactory,
    audience,
    dispatch,
    content,
    isProviderConfigured: () => providers.isConfigured(),
    commandBus: options.commandBus,
    resolveEmbeds: (language) => blocks.resolveEmbeds(language),
    ...(options.resolveEmailBranding
      ? { resolveEmailBranding: options.resolveEmailBranding }
      : {}),
    resolveDefaultChannelId: options.resolveDefaultChannelId,
    ...(planQueue && sendQueue ? { plans: campaignPlanJobs(planQueue, sendQueue) } : {}),
  });

  return async (app) => {

    // Queue consumers (Principle X): separable, pause on disable.
    if (options.runWorkers && options.redis && planQueue && sendQueue) {
      let rate = 14;
      try {
        // Platform-wide: one send-rate cap for the deployment's one SMTP
        // transport (feature 072, D-41).
        rate = await options.settings.get(
          NEWSLETTER_SETTING_CODES.RATE_LIMIT_PER_SECOND,
          null,
          z.number(),
        );
      } catch {
        // default
      }
      options.registerWorker(
        createCampaignPlanWorker(options.redis, sendQueue, {
          planCampaign: (campaignId, jobId) => dispatch.planCampaign(campaignId, jobId),
          requeueLostPlans: () => campaigns.requeueLostPlans(),
        }),
        { logger: app.log },
      );
      await scheduleCampaignRepair(planQueue);
      options.registerWorker(
        createSendWorker(options.redis, sendQueue, dispatch, rate),
        { logger: app.log },
      );
      if (automationStepQueue) {
        options.registerWorker(
          createAutomationStepWorker(options.redis, automations, rate),
          { logger: app.log },
        );
      }
      if (automationResumeQueue) {
        options.registerWorker(
          createAutomationResumeWorker(options.redis, automations),
          { logger: app.log },
        );
        await scheduleAutomationRepair(automationResumeQueue);
      }
      options.registerWorker(createConfirmationWorker(options.redis, confirmationEmail), { logger: app.log });
      options.registerWorker(createErasureNoticeWorker(options.redis, options.erasure.notices, rate), { logger: app.log });
    }

    // Encapsulated, not gated. `backend.ts` registers this through `ctx.routes`,
    // which already applies `defineModuleRoutes('newsletter', …)` — gating here
    // too would add a second, identical `onRequest` check to every route the
    // module owns (feature 072). The `register` call stays: it is what keeps
    // this module's hooks and decorators out of the rest of the app.
    await app.register(async (scoped) => {
      await registerNewsletterStorefrontRoutes(scoped, {
        subscribers,
        optIn,
        tokens,
        tracking,
        consentCatalog,
        resolveChannelIdByCode: options.resolveChannelIdByCode,
        resolveDefaultChannelId: options.resolveDefaultChannelId,
        // Issue #3206, feature 167 (FR-034) — the host and the language prefix are one channel's.
        subscriberPageUrl: async (subscriberId, path, language) => {
          if (subscriberId === null) return `${await options.storefrontAddressFor(null)}${path}`;
          const subscriber = await options.emFactory().findOne(NewsletterSubscriber, { id: subscriberId });
          const factsOf = async (id: string | null) => (id ? ((await options.resolveChannelUrlFacts?.(id)) ?? null) : null);
          let channelId = subscriber?.salesChannelId ?? null;
          let channel = await factsOf(channelId);
          if (!channel) {
            // No channel, or one deleted since: the default channel's shop.
            channelId = await options.resolveDefaultChannelId();
            channel = await factsOf(channelId);
          }
          return `${await options.storefrontAddressFor(channelId)}${storefrontPagePathFor({ path, channel, requestedLanguage: language })}`;
        },
      });
      await registerNewsletterAdminRoutes(scoped, {
        campaigns,
        subscribers,
        subscriberAdmin,
        customerAccounts: options.customerAccounts,
        tags,
        customFields,
        automations,
        stats,
        providerAdmin,
        blocks,
        consentDefinitions,
        salesChannelOptions: async () =>
          (await options.emFactory().find(SalesChannel, {}, { orderBy: { code: 'asc' } })).map((channel) => ({
            id: channel.id,
            code: channel.code,
            name: channel.name,
            active: channel.active,
            systemDefault: channel.systemDefault,
          })),
        channelExists,
        languageExists: async (code) => (await options.consents.languages.findByCode(code)) !== null,
        resolveAuditContext: options.resolveAuditContext,
        requireAdmin: options.requireAdmin,
      });
      await registerNewsletterSelfRoutes(scoped, {
        self,
        requireCustomer: options.requireCustomer,
        resolveCustomerAccountId: options.resolveCustomerAccountId,
      });
    });
  };
}
