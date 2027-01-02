import { z } from 'zod';
import type { AdminI18nTranslatePort, CatalogStorefrontLinkPort, ChannelMemberEntityType, ChannelUrlFacts } from '@endora-commerce/contracts';
import type { EmailBlockRendererRegistryPort } from '@endora-commerce/contracts';
import type { EmailBlockRenderer } from '@endora-commerce/email-components/render/block-renderers';
import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Redis } from 'ioredis';
import type { FastifyRequest } from 'fastify';
import {
  CUSTOMER_ACCOUNT_ANONYMIZED_EVENT,
  CUSTOMER_ACCOUNT_CREATED_EVENT,
  CUSTOMER_ACCOUNT_EMAIL_VERIFIED_EVENT,
  type CustomerAccountAnonymizedEventV1,
  type CustomerAccountEmailVerifiedEventV1,
  type CustomerAccountReadPort,
  type EmailDefaultsRegistryPort,
  type EmailDeliveryMessageErasurePort,
  type LanguageReadPort,
  type TemplateEmailPort,
} from '@endora-commerce/contracts';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import { StorefrontRevalidator } from '@endora-commerce/platform/http';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { EventBus } from '@endora-commerce/platform/events';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import {
  effectiveState,
  lazyPort,
  resolvePublicApiBaseUrl,
  deferRequireAdmin,
  createStorefrontAddressResolver,
} from '@endora-commerce/platform/kernel';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import type { ConsentProofArchivePort } from '@endora-commerce/mod-customer-accounts/ports';
import { newsletterFooterTexts } from './services/footer-texts.js';
import { newsletterModule, type NewsletterModuleOptions } from './plugin.js';
import { NewsletterAutomationRun } from './entities/newsletter-automation-run.entity.js';
import { NewsletterAutomation } from './entities/newsletter-automation.entity.js';
import { NewsletterCampaignSubscriber } from './entities/newsletter-campaign-subscriber.entity.js';
import { NewsletterCampaign } from './entities/newsletter-campaign.entity.js';
import { NewsletterConsentDefinition } from './entities/newsletter-consent-definition.entity.js';
import { NewsletterCustomField } from './entities/newsletter-custom-field.entity.js';
import {
  NEWSLETTER_CONFIRMATION_EMAIL_CODE,
  NEWSLETTER_CONFIRMATION_EMAIL_DEFAULT,
  NEWSLETTER_ERASURE_NOTICE_EMAIL_CODE,
  NEWSLETTER_ERASURE_NOTICE_EMAIL_DEFAULT,
} from './email-templates/transactional-defaults.js';
import { NewsletterErasureNotice } from './entities/newsletter-erasure-notice.entity.js';
import { NewsletterEmailBlockSalesChannel } from './entities/newsletter-email-block-sales-channel.entity.js';
import { NewsletterEmailBlock } from './entities/newsletter-email-block.entity.js';
import { NewsletterEngagementEvent } from './entities/newsletter-engagement-event.entity.js';
import { NewsletterSendRecord } from './entities/newsletter-send-record.entity.js';
import { NewsletterSubscriberConsent } from './entities/newsletter-subscriber-consent.entity.js';
import { NewsletterSubscriberTag } from './entities/newsletter-subscriber-tag.entity.js';
import { NewsletterSubscriber } from './entities/newsletter-subscriber.entity.js';
import { NewsletterSuppression } from './entities/newsletter-suppression.entity.js';
import { NewsletterTag } from './entities/newsletter-tag.entity.js';
import { NewsletterSubscriberOrganizationMergeParticipant, type NewsletterSubscriberMergeParticipantDeps } from './merge/organization-merge-participant.js';
import { NEWSLETTER_ERASE_FOR_ACCOUNT_ACTION } from './commands/erase-subscribers-for-account.command.js';
import { NewsletterAccountLinkService } from './services/account-link.service.js';
import { NewsletterErasureService } from './services/erasure.service.js';
import { NewsletterErasureNotices } from './services/erasure-notice.service.js';
import { createErasureNoticeQueue, queueErasureNotice } from './services/queues/newsletter-queues.js';
import { createSubscriberErasureArchive, type SubscriberErasureArchive } from './services/subscriber-consent-proofs.js';
import { NewsletterConfirmationSendCleanupService } from './services/confirmation-send-cleanup.service.js';
import { NewsletterAccountSubscriptions } from './services/account-subscription.port.js';
import { NewsletterOptInService } from './services/opt-in.service.js';
import { newsletterLinkBuilder } from './services/subscriber.service.js';
import { NewsletterTokenHelper } from './services/token.helper.js';
import { NEWSLETTER_ERASURE_SCOPE_REASON, startNewsletterMaintenance } from './workers/newsletter-maintenance.js';

/**
 * `newsletter` — the module whose secret the harness pins (feature 072, wave 2,
 * T114), and which assembled nine of its own inputs in a composition root until
 * `specs/117-instance-bring-up/` Phase 6.
 *
 * **`newsletterBridge` is gone.** It was contributed by
 * `backend/src/composition.ts` and by `backend/test/helpers/test-server.ts` and
 * by nothing else, so a composition that is neither — which is every client
 * instance, whose whole composition is one `composeApp({ deploymentRoot })`
 * call — could not resolve it, and the module's own registration read
 * `b.tokenSecret` eagerly, so that composition failed the moment anything
 * touched `newsletter`.
 *
 * The argument for the bridge was that the harness differs from production and
 * *"what the harness does differently is information about the seam"*. That is
 * still true and it is an argument for a **contribution point**, not for a
 * required value: a module default the harness overwrites says the same thing
 * and leaves a composition that overwrites nothing with a working module.
 * `newsletterEmailBranding`, eleven lines below, has been the right shape all
 * along.
 *
 * Every member was a port, a platform contribution or an environment input —
 * none was a judgement anybody makes:
 *
 *  - `tokenSecret` -> `newsletterTokenSecret`, the platform's own value, so
 *    `NEWSLETTER_TOKEN_SECRET` stays a platform-declared input that
 *    `check:env-inputs` can see (T6-B1 route (b)).
 *  - `defaultChannelId` -> `salesChannelResolutionPort.getSystemDefault()`, as
 *    an accessor: it was the one member only a root could produce, because it
 *    was an *awaited value*.
 *  - `resolveChannelIdByCode` -> `salesChannelCodeIdPort`.
 *  - `publicBaseUrl` -> `resolvePublicApiBaseUrl()`, the platform's helper.
 *  - `storefrontBaseUrl` -> the platform's own registration of that name.
 *  - `loadCustomerEmail` -> `customerAccountReadPort`, which the services now
 *    ask themselves.
 *  - `mailer` -> `emailMailer`.
 *  - `emitEvent` -> `eventBus`.
 *  - `resolveCustomerAccountId` -> the platform's `customerAccountIdResolver`,
 *    which is the identical closure under its own name.
 *
 * `auditLog` is gone: every write the module audits runs a Command, and the
 * Command Bus records its entry (issues #1381, #1395). Subscribing and
 * unsubscribing are consent records, so the bus stays required: consent that
 * was recorded nowhere is indistinguishable from consent that was never given.
 *
 * `newsletterEmailBranding` reads the shop's e-mail logo and colour from
 * `transactional_emails`' `emailBrandingAccessor`, at every e-mail. A root had to
 * contribute it before issue #3112, so on an installation whose root contributes
 * nothing every campaign went out with the neutral fallback.
 */

export interface NewsletterCradle {
  readonly emFactory: () => EntityManager;
  readonly commandBus: CommandBus;
  readonly requireAdmin: RequireAdminFactory;
  readonly requireCustomer: NonNullable<NewsletterModuleOptions['requireCustomer']>;
  readonly settingsReadPort: NonNullable<NewsletterModuleOptions['settings']>;
  readonly settingsAdminService: NonNullable<NewsletterModuleOptions['settingsWrite']>;
  readonly adminAuditActorResolver: NonNullable<NewsletterModuleOptions['resolveAuditContext']>;
  readonly credentialsService: NonNullable<NewsletterModuleOptions['credentials']>;
  /** Undefined in a composition with no queue infrastructure; dispatch then runs inline. */
  readonly moduleQueueRedis: Redis | undefined;
  /** Whether this process runs queue consumers — the platform's answer, as `forms` reads it. */
  readonly processRunsWorkers: boolean;
  /**
   * Feature 196 (FR-029) — erases the subscribers of an anonymised customer
   * account: from the anonymisation event, and from the daily reconciliation.
   */
  readonly newsletterErasureService: NewsletterErasureService;
  /**
   * Issue #3755 — the step both erasures take before they delete: the subscribers' consents go to
   * `customer_accounts`' archive of e-mail consents, and each address due one has its notice queued.
   */
  readonly newsletterSubscriberErasureArchive: SubscriberErasureArchive;
  /** Issue #3755 — sends the notices the erasures queued, and takes the address out once each is done. */
  readonly newsletterErasureNotices: NewsletterErasureNotices;
  readonly newsletterConfirmationSendCleanupService: NewsletterConfirmationSendCleanupService;
  readonly newsletterAccountLinkService: NewsletterAccountLinkService;
  /**
   * The key confirmation and unsubscribe links are signed with. The platform's
   * own registration — `NEWSLETTER_TOKEN_SECRET`, falling back to the session
   * key — so that the environment read stays in the tree `check:env-inputs`
   * judges (T6-B1). A harness pins it, because a token signed on one request
   * and verified on another has to be predictable for a test to assert a link.
   */
  readonly newsletterTokenSecret: string;
  readonly emailMailer: NonNullable<NewsletterModuleOptions['mailer']>;
  readonly customerAccountIdResolver: NonNullable<
    NewsletterModuleOptions['resolveCustomerAccountId']
  >;
  readonly storefrontBaseUrl: string;
  readonly eventBus: EventBus;
  readonly salesChannelResolutionPort: {
    getSystemDefault(): Promise<{ id: string }>;
    getById(id: string): Promise<ChannelUrlFacts | null>;
  };
  readonly salesChannelCodeIdPort: { idByCode(code: string): Promise<string | null> };
  /**
   * Owned by `transactional_emails`: the shop's e-mail logo and colour, per
   * sales channel. `undefined` until that module has built the service.
   */
  readonly emailBrandingAccessor: () =>
    | { resolve(salesChannelId: string | null): Promise<{ logoUrl: string; accentColor: string }> }
    | undefined;
  /** The branding of this module's e-mails; a composition may contribute its own. */
  readonly newsletterEmailBranding: NewsletterModuleOptions['resolveEmailBranding'];
  readonly newsletter: ReturnType<typeof newsletterModule>;
  /**
   * Feature 196 — drops the storefront's cached public consent read by tag
   * after a definition write (FR-005). A no-op unless `STOREFRONT_BASE_URL` and
   * `REVALIDATE_SECRET` are configured, best effort when they are — the
   * `forms` shape.
   */
  readonly newsletterStorefrontRevalidator: StorefrontRevalidator;
  /**
   * Feature 196 — the platform's channel-bridge registry, resolved by
   * container name (the `delivery_methods` shape); the narrow part this module
   * calls.
   */
  readonly salesChannelBridgeRegistry: {
    register(bridge: {
      entityType: ChannelMemberEntityType;
      table: string;
      entityIdColumn: string;
      emptyMeansEveryChannel?: boolean;
    }): void;
  };
}

/** What an e-mail looks like when nothing says otherwise. */
const NEUTRAL_BRANDING = { logoUrl: '', accentColor: '#1f2937' };

export function registerModule(ctx: ModuleContext): void {
  /**
   * Feature 196 — the consent definitions' sales-channel bridge, which this
   * module's migration creates and so this module declares (feature 120,
   * FR-015). A contribution hook, unprobed like `delivery_methods`': the
   * registration is a statement about the schema, and the rows outlive an
   * operator switching the newsletter off.
   */
  ctx.onBoot(() => {
    const { salesChannelBridgeRegistry } = ctx.cradle<NewsletterCradle>();
    for (const bridge of salesChannelBridges) salesChannelBridgeRegistry.register(bridge);
    lazyPort<EmailDefaultsRegistryPort>(ctx, 'emailDefaultsPort').register(
      NEWSLETTER_CONFIRMATION_EMAIL_CODE,
      NEWSLETTER_CONFIRMATION_EMAIL_DEFAULT,
      'newsletter',
    );
    lazyPort<EmailDefaultsRegistryPort>(ctx, 'emailDefaultsPort').register(
      NEWSLETTER_ERASURE_NOTICE_EMAIL_CODE,
      NEWSLETTER_ERASURE_NOTICE_EMAIL_DEFAULT,
      'newsletter',
    );
  });

  // `specs/192-organization-merge/` T052 — this module's part of an
  // Organization merge, under the key its manifest declares.
  const mergeDeps = (): NewsletterSubscriberMergeParticipantDeps => ctx.cradle<NewsletterSubscriberMergeParticipantDeps>();
  ctx.merge.participate(
    'organization',
    'subscribers',
    new NewsletterSubscriberOrganizationMergeParticipant({
      emFactory: () => mergeDeps().emFactory(),
      commandBus: { run: (command) => mergeDeps().commandBus.run(command) },
    }),
  );

  // `specs/189-command-middleware/` D-296.13 — the kernel's grant for the
  // erasure this module's manifest lists in `erasureActions`, closed over by the
  // erasure service below and never registered in the container: the bus runs
  // `newsletter_subscriber.erase_for_account` only with it.
  const erasure = ctx.erasureGrant(NEWSLETTER_ERASE_FOR_ACCOUNT_ACTION);
  // Issue #3915 — the daily tick runs it while the newsletter is on, the platform's daily job while
  // it is off. It asks the named port whether another account has verified an address since.
  const erasurePass = ctx.erasurePass({
    id: 'subscribers',
    scopeReason: NEWSLETTER_ERASURE_SCOPE_REASON,
    erasesAccountsWithoutRecord: true,
    ports: ['consentProofArchivePort', 'customerAccountReadPort', 'emailDeliveryMessageErasurePort'],
    hasWork: async () => {
      const { newsletterErasureService, newsletterErasureNotices } = ctx.cradle<NewsletterCradle>();
      return (await newsletterErasureService.hasWork()) || (!effectiveState.isPresent('newsletter') && (await newsletterErasureNotices.hasWaiting()));
    },
    accounts: (page) => ctx.cradle<NewsletterCradle>().newsletterErasureService.accounts(page),
    erase: (customerAccountId, run) => {
      const { emFactory, commandBus, newsletterErasureService } = ctx.cradle<NewsletterCradle>();
      // `customer_accounts` cannot be uninstalled.
      const customerAccounts = run.port<CustomerAccountReadPort>('customerAccountReadPort')!;
      const links = new NewsletterAccountLinkService({ emFactory, commandBus, customerAccounts });
      const present = effectiveState.isPresent('newsletter');
      return newsletterErasureService.eraseInPass(customerAccountId, {
        // To give a subscriber to another account is no erasure, so it waits while the module is off.
        links: present ? links : { releaseHeldByAnother: (id) => links.keepHeldByAnother(id) },
        proofs: createSubscriberErasureArchive(run.port<ConsentProofArchivePort>('consentProofArchivePort')!, { notifies: present }),
      });
    },
    // `email` cannot be uninstalled.
    clearWaiting: (run) =>
      ctx.cradle<NewsletterCradle>().newsletterErasureNotices.clearWaiting(run.port<EmailDeliveryMessageErasurePort>('emailDeliveryMessageErasurePort')!),
  });

  // Issue #3115 — the running subscription of an account and the link that ends it.
  ctx.di.providePort(
    'newsletterAccountSubscriptionPort',
    ctx
      .asFunction(({ newsletterAccountLinkService, newsletterTokenSecret }: NewsletterCradle) => {
        const optIn = new NewsletterOptInService(
          lazyPort<NonNullable<NewsletterModuleOptions['settings']>>(ctx, 'settingsReadPort'),
          new NewsletterTokenHelper(newsletterTokenSecret),
        );
        const links = newsletterLinkBuilder(resolvePublicApiBaseUrl());
        return new NewsletterAccountSubscriptions({
          links: newsletterAccountLinkService,
          unsubscribeUrl: (subscriberId, language) => links.unsubscribe(optIn.mintUnsubscribeToken(subscriberId, language)),
        });
      })
      .singleton(),
  );
  ctx.di.register({
    newsletterAccountLinkService: ctx
      .asFunction(
        ({ emFactory, commandBus }: NewsletterCradle) =>
          new NewsletterAccountLinkService({
            emFactory,
            commandBus,
            customerAccounts: lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
          }),
      )
      .singleton(),

    newsletterErasureService: ctx
      .asFunction(
        ({ emFactory, commandBus, newsletterAccountLinkService, newsletterSubscriberErasureArchive, newsletterErasureNotices }: NewsletterCradle) =>
          new NewsletterErasureService({
            links: newsletterAccountLinkService,
            emFactory,
            commandBus,
            erasure,
            proofs: newsletterSubscriberErasureArchive,
            notices: newsletterErasureNotices,
          }),
      )
      .singleton(),

    // Issue #3755 — `consentProofArchivePort` per call, on the Command's own `em` (D-169): the manifest's
    // `refuses-without` edge. Its owner is non-deactivatable, so the call is never refused.
    newsletterSubscriberErasureArchive: ctx
      .asFunction(() => createSubscriberErasureArchive(lazyPort<ConsentProofArchivePort>(ctx, 'consentProofArchivePort')))
      .singleton(),

    // Issue #3755 — the notices of the erased addresses: queued where the composition has Redis, sent at once
    // where it has none. Both ports' owners (`transactional_emails`, `email`) are non-deactivatable.
    newsletterErasureNotices: ctx
      .asFunction(({ emFactory, moduleQueueRedis }: NewsletterCradle) => {
        const queue = moduleQueueRedis === undefined ? undefined : createErasureNoticeQueue(moduleQueueRedis);
        return new NewsletterErasureNotices({
          emFactory,
          templateEmail: lazyPort<TemplateEmailPort>(ctx, 'templateEmailPort'),
          deliveries: lazyPort<EmailDeliveryMessageErasurePort>(ctx, 'emailDeliveryMessageErasurePort'),
          ...(queue ? { enqueue: (noticeId: string) => queueErasureNotice(queue, noticeId) } : {}),
          log: ctx.log,
        });
      })
      .singleton(),

    newsletterConfirmationSendCleanupService: ctx
      .asFunction(
        ({ emFactory, commandBus }: NewsletterCradle) =>
          new NewsletterConfirmationSendCleanupService({ emFactory, commandBus, isPresent: () => effectiveState.isPresent('newsletter') }),
      )
      .singleton(),

    newsletterStorefrontRevalidator: ctx
      .asFunction(
        () =>
          new StorefrontRevalidator({
            baseUrl: process.env['STOREFRONT_BASE_URL'],
            secret: process.env['REVALIDATE_SECRET'],
          }),
      )
      .singleton(),

    // The shop's e-mail branding, read at every e-mail. A composition that
    // contributes its own replaces it (issue #3112).
    newsletterEmailBranding: ctx
      .asFunction(
        (): NewsletterCradle['newsletterEmailBranding'] => async (salesChannelId) =>
          (await ctx.cradle<NewsletterCradle>().emailBrandingAccessor()?.resolve(salesChannelId)) ?? NEUTRAL_BRANDING,
      )
      .singleton(),

    newsletter: ctx
      .asFunction(
        ({
          emFactory,
          commandBus,
          moduleQueueRedis,
          newsletterTokenSecret,
          storefrontBaseUrl,
          eventBus,
        }: NewsletterCradle) => {
        const cradle = (): NewsletterCradle => ctx.cradle<NewsletterCradle>();
        return newsletterModule({
          emFactory,
          commandBus,
          settings: lazyPort<NonNullable<NewsletterModuleOptions['settings']>>(
            ctx,
            'settingsReadPort',
          ),
          settingsWrite: lazyPort<NonNullable<NewsletterModuleOptions['settingsWrite']>>(
            ctx,
            'settingsAdminService',
          ),
          credentials: lazyPort<NonNullable<NewsletterModuleOptions['credentials']>>(
            ctx,
            'credentialsService',
          ),
          // Feature 087 Group B / D-187 — the organisation an owned subscriber
          // carries. A new edge for this module, and it needs no manifest
          // change: `check:port-dependencies` uses the transitive closure of
          // `dependencies`, and `customers` (declared) reaches
          // `customer_accounts`. No deactivation-consequence entry either —
          // `customer_accounts` declares `nonDeactivatable`, so it has no
          // absent state for a consequence to describe.
          customerAccounts: lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
          requireAdmin: deferRequireAdmin(() => ctx.cradle<NewsletterCradle>().requireAdmin),
          requireCustomer: (req, reply) =>
            ctx.cradle<NewsletterCradle>().requireCustomer(req, reply),
          resolveAuditContext: (req: FastifyRequest) =>
            ctx.cradle<NewsletterCradle>().adminAuditActorResolver(req),
          // The nine former `newsletterBridge` members, each read where it
          // belongs. A composition that wants a different answer contributes
          // over the name it disagrees with; the harness pins the secret and
          // the two origins, and gets a capturing mailer through `emailMailer`.
          tokenSecret: newsletterTokenSecret,
          publicBaseUrl: resolvePublicApiBaseUrl(),
          storefrontAddressFor: createStorefrontAddressResolver(
            (salesChannelId) => cradle().settingsReadPort.get('sales_channels.storefront_url', salesChannelId, z.string()),
            storefrontBaseUrl,
          ),
          // `lazyPort`, not `cradle().emailMailer`: this factory body runs once,
          // and a cradle read written into it resolves the name there — the
          // captured-registration shape `check:port-dependencies` refuses.
          mailer: lazyPort<NonNullable<NewsletterModuleOptions['mailer']>>(ctx, 'emailMailer'),
          templateEmail: lazyPort<TemplateEmailPort>(ctx, 'templateEmailPort'),
          // An accessor, so nothing is awaited while this factory runs. The
          // opt-in policy is the only reader and it asks per subscribe.
          resolveDefaultChannelId: async () =>
            (await cradle().salesChannelResolutionPort.getSystemDefault()).id,
          resolveChannelIdByCode: (code) => cradle().salesChannelCodeIdPort.idByCode(code),
          resolveChannelUrlFacts: (id) => cradle().salesChannelResolutionPort.getById(id),
          resolveCustomerAccountId: (req) => cradle().customerAccountIdResolver(req),
          accountLinks: cradle().newsletterAccountLinkService,
          erasure: {
            proofs: cradle().newsletterSubscriberErasureArchive,
            notices: cradle().newsletterErasureNotices,
            proofKept: () => lazyPort<ConsentProofArchivePort>(ctx, 'consentProofArchivePort').canArchiveNewsletterProofs(),
          },
          emitEvent: (name, payload) =>
            eventBus.emit(name, {
              eventId: randomUUID(),
              occurredAt: new Date().toISOString(),
              ...payload,
            }),
          // Queue-backed dispatch when the composition has Redis; the module
          // falls back to inline sending when it does not (Principle X).
          ...(moduleQueueRedis === undefined ? {} : { redis: moduleQueueRedis }),
          runWorkers: process.env['BACKEND_ROLE'] !== 'api',
          // The lifecycle gate, threaded in rather than imported. The module
          // builds its consumers inside the attach function — two need
          // `app.log`, one an awaited settings read — so it has no
          // `ModuleContext` where the workers exist; it called
          // `defineModuleWorker('newsletter', …)` for itself until T051, which
          // `contracts/host-package.md` §1.4c classifies **A**. Same gate,
          // through the seam a composed module is meant to use.
          registerWorker: (worker, workerOptions) => {
            ctx.worker(worker, workerOptions);
          },
          // Feature 141 — the e-mail block renderers the composed modules
          // contributed. `email` owns the table, registers it ungated and is
          // non-deactivatable; `renderers()` is called per render, which is
          // where a switched-off contributor's blocks are left out.
          blockRendering: {
            blockRenderers: () =>
              lazyPort<EmailBlockRendererRegistryPort<EmailBlockRenderer>>(
                ctx,
                'emailBlockRendererRegistry',
              ).renderers(),
            onBlockFailure: ({ block, owner, error }) =>
              ctx.log.warn(
                { block, owner, err: error },
                'a contributed e-mail block failed to render; the message was rendered without it',
              ),
            // Issue #3269 — `catalog` is non-deactivatable and reached through
            // `transactional_emails`, so it needs no manifest line.
            catalogLinks: (input) =>
              lazyPort<CatalogStorefrontLinkPort>(ctx, 'catalogStorefrontLinkPort').links(input),
            // Issue #2520 — `_i18n` is non-deactivatable: no absent state to describe.
            footerTexts: newsletterFooterTexts(lazyPort<AdminI18nTranslatePort>(ctx, 'adminI18nService')),
          },
          // Read per call, so a root may contribute branding at any point in
          // its own ordering.
          // Feature 196 — the consent definitions' channels go through the
          // platform's membership accessor (Principle XII) and their texts are
          // keyed by the platform's languages. `languages` is reached through
          // `customers`' closure and declares `nonDeactivatable`, so it needs
          // no manifest line and has no absent state to describe.
          consents: {
            membership: lazyPort<SalesChannelMembershipPort>(ctx, 'salesChannelMembershipPort'),
            languages: lazyPort<LanguageReadPort>(ctx, 'languageReadPort'),
            revalidateStorefront: (tags) => cradle().newsletterStorefrontRevalidator.revalidate(tags),
          },
          resolveEmailBranding: async (salesChannelId: string | null) => {
            const resolve = ctx.cradle<NewsletterCradle>().newsletterEmailBranding;
            return resolve === undefined ? NEUTRAL_BRANDING : resolve(salesChannelId);
          },
        });
        },
      )
      .singleton(),
  });

  ctx.routes(async (app) => {
    // The route registrar is where `app.log` exists, so the revalidator picks it up here.
    ctx.cradle<NewsletterCradle>().newsletterStorefrontRevalidator.setLogger(app.log);
    await ctx.cradle<NewsletterCradle>().newsletter(app);
  });

  /**
   * Feature 196 (FR-029, research R-10) — `customer_account.anonymized.v1`: the
   * account's subscribers and their consent records are erased within the sweep
   * step that anonymised it (`customer_accounts` dispatches in a bus scope the
   * sweep awaits; the `forms` precedent). A failure is the bus's to log and never
   * fails the sweep. `ctx.subscribe` stops it with the module, and the
   * erasure pass erases what it missed.
   */
  ctx.subscribe(CUSTOMER_ACCOUNT_ANONYMIZED_EVENT, async (payload) => {
    const { customerAccountId } = payload as CustomerAccountAnonymizedEventV1;
    await ctx.cradle<NewsletterCradle>().newsletterErasureService.eraseForAccount(customerAccountId);
  });

  /**
   * Whose an address is, is known once an account has verified it, or was
   * created with a verified one: the subscriber of the address is the account's
   * from then on. A lost event, or one of a time when the newsletter was off, is
   * made up for by the daily pass below.
   */
  for (const event of [CUSTOMER_ACCOUNT_EMAIL_VERIFIED_EVENT, CUSTOMER_ACCOUNT_CREATED_EVENT]) {
    ctx.subscribe(event, async (payload) => {
      const { customerAccountId } = payload as CustomerAccountEmailVerifiedEventV1;
      await ctx.cradle<NewsletterCradle>().newsletterAccountLinkService.linkForAccount(customerAccountId);
    });
  }

  // The `newsletter.maintenance` clock (Constitution X): attached where `app.log`
  // exists and through `ctx.worker`, which stops it with the module. Built only
  // where the host says this process consumes queues and offers a connection.
  ctx.routes(async (app) => {
    const cradle = ctx.cradle<NewsletterCradle>();
    await startNewsletterMaintenance({
      deps: {
        isPresent: () => effectiveState.isPresent('newsletter'),
        erasure: erasurePass,
        cleanup: cradle.newsletterConfirmationSendCleanupService,
        notices: cradle.newsletterErasureNotices,
        links: cradle.newsletterAccountLinkService,
        log: ctx.log,
      },
      processRunsWorkers: cradle.processRunsWorkers,
      moduleQueueRedis: cradle.moduleQueueRedis,
      attach: (worker) => ctx.worker(worker, { logger: app.log }),
      onClose: (close) => app.addHook('onClose', close),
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
  NewsletterAutomationRun,
  NewsletterAutomation,
  NewsletterCampaignSubscriber,
  NewsletterCampaign,
  NewsletterConsentDefinition,
  NewsletterCustomField,
  NewsletterEmailBlockSalesChannel,
  NewsletterEmailBlock,
  NewsletterEngagementEvent,
  NewsletterErasureNotice,
  NewsletterSendRecord,
  NewsletterSubscriberConsent,
  NewsletterSubscriberTag,
  NewsletterSubscriber,
  NewsletterSuppression,
  NewsletterTag,
];

/**
 * Feature 196 — the sales-channel bridges this module owns, on the `./backend`
 * subpath where the platform's declaration reader and the test harness find
 * them (`delivery_methods`' shape). A consent definition bound to no channel is
 * shown in every channel (D1a), which `emptyMeansEveryChannel` declares, so
 * `filterEntityIdsAvailableInChannel` is the one place that rule is computed.
 */
export const salesChannelBridges: ReadonlyArray<{
  readonly entityType: ChannelMemberEntityType;
  readonly table: string;
  readonly entityIdColumn: string;
  readonly emptyMeansEveryChannel?: boolean;
}> = [
  {
    entityType: 'newsletter-consent-definition',
    table: 'sales_channel_newsletter_consent_definitions',
    entityIdColumn: 'newsletter_consent_definition_id',
    emptyMeansEveryChannel: true,
  },
];
