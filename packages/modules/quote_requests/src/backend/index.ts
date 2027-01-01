import type { EntityManager } from '@mikro-orm/postgresql';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { EntityExtensionReads } from '@endora-commerce/platform/kernel';
import type { EventBus } from '@endora-commerce/platform/events';
import {
  CUSTOMER_ACCOUNT_ANONYMIZED_EVENT,
  ERROR_CODES,
  QUOTE_REQUEST_PDF_LIMITS,
  QUOTE_REQUEST_WEBHOOK_EVENT_TYPES,
  QUOTE_VALIDITY_DAYS_MAX,
  SALES_CHANNEL_TIME_ZONE_SETTING,
  createProductTaxRateResolver,
  isUuidShape,
  salesChannelTimeZoneFor,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type {
  Actor,
  AdminI18nTranslatePort,
  AdminProductVisibilityPort,
  AdminNotificationRecordPort,
  AdminSearchProviderRegistryPort,
  AdminRolePort,
  AdminTenantScopePort,
  AdminUserReadPort,
  BuyerLinePricePort,
  CartWritePort,
  CatalogAttributeReadPort,
  CatalogGalleryPort,
  CatalogProductAvailabilityPort,
  CatalogProductReadPort,
  CatalogProductUrlKeyReadPort,
  CustomerAccountAnonymizedEventV1,
  CustomerAccountReadPort,
  CustomerNotificationRecordPort,
  CustomerPushPort,
  CustomFieldCarryPort,
  CustomFieldCarryReceiverPort,
  CustomFieldListFilterPort,
  CustomFieldDefinitionReadPort,
  DocumentRenderPort,
  DocumentTypeRegistryPort,
  EmailDefaultsRegistryPort,
  OrderReadPort,
  OrderQuoteSourcePort,
  OrganizationDetailsPort,
  AddressReadPort,
  RelatedPayerLinkReadPort,
  OrganizationPermissionPort,
  OrganizationRoleReadPort,
  PermissionReadPort,
  OrganizationTaxProfilePort,
  QuoteRequestCommandPort,
  QuoteRequestReadPort,
  RfqCustomerPort,
  SalesChannelAttributionRegistryPort,
  SalesRepAssignmentPort,
  SettingWriteValidatorRegistryPort,
  TaxServicePort,
  TransactionalEmailSender,
  WebhookEventRegistryPort,
} from '@endora-commerce/contracts';
import type { AuditPort, AuditRedactionPort, ModuleContext } from '@endora-commerce/platform/kernel';
import type { Redis } from 'ioredis';
import { defaultValidityDaysFromSetting } from './services/operator-quote-sharing.js';
import { createLineSettingsReaders, type LineSettingsReaders } from './services/line-settings.js';
import { createLineCatalog } from './services/line-catalog.js';
import { createAccessorySuggestions } from './services/accessory-suggestions.js';
import { createQuoteVisibility, type QuoteVisibility, type QuoteVisibilityDeps } from './services/quote-visibility.js';
import { createVisibilitySettingValidator } from './services/visibility-setting-validator.js';
import { createLineSettingsValidator } from './services/line-settings-validator.js';
import { QuoteRequestReadService } from './services/quote-request-read-port.js';
import { QuoteRequestCustomFieldCarryReceiver } from './services/quote-request-custom-field-carry-receiver.js';
import { QuoteRequestCommandService } from './services/quote-request-command-port.js';
import {
  createQuoteRequestAdminSearchProvider,
  type QuoteRequestAdminSearchProviderDeps,
} from './admin-search-provider.js';
import {
  QUOTE_REQUEST_MERGE_PARTICIPATION_KEYS,
  QuoteRequestMergeParticipant,
} from './merge/organization-merge-participant.js';
import { adminRoleLabel, type AdminContext } from './services/rfq-admin-service.js';
import { NegotiationPolicyService } from './services/negotiation-policy-service.js';
import { QUOTE_REQUEST_ERASE_CUSTOMER_TEXTS_ACTION } from './commands/erase-customer-texts.command.js';
import { CUSTOMER_TEXT_ERASURE_REASON, CustomerTextErasureService } from './services/customer-text-erasure-service.js';
import { startCustomerTextErasure } from './workers/customer-text-erasure-worker.js';
import { startRfqExpirySweep } from './workers/rfq-expiry-sweep-worker.js';
import { startRfqNotificationDelivery } from './workers/rfq-notification-delivery-worker.js';
import { createNotificationKickProducer } from './services/notifications/kick.js';
import { registerQuoteRequestSalesChannelAttributions } from './services/sales-channel-attributions.js';
import {
  effectiveState,
  enterSystemScope,
  lazyEntityExtensionReads,
  lazyPort,
  SettingNotRegistered,
  SettingOutOfScopeForChannel,
  deferRequireAdmin,
  deferRequireAdminAny,
  storefrontAddressFor,
} from '@endora-commerce/platform/kernel';
import type { RequireAdminAnyFactory, RequireAdminFactory } from '@endora-commerce/platform/kernel';
import { resolveCommandActor, type CommandBus } from '@endora-commerce/platform/commands';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import type { SalesChannelResolutionPort, SettingsReadPort } from '@endora-commerce/platform/kernel';
import { QUOTE_REQUESTS_SETTING_CODES } from '../manifest.js';
import { quoteRequestsModule, type QuoteRequestsModuleOptions } from './plugin.js';
import { createQuoteLineVisibility } from './services/admin-product-visibility.js';
import { commandPortOperator } from './services/command-port-operator.js';
import { QuoteRequest } from './entities/quote-request.entity.js';
import { QuoteRequestEvent } from './entities/quote-request-event.entity.js';
import { QuoteRequestItem } from './entities/quote-request-item.entity.js';
import { QuoteRequestItemGroup } from './entities/quote-request-item-group.entity.js';
import { QuoteRequestSeparator } from './entities/quote-request-separator.entity.js';
import { QuoteRequestListSavedView } from './entities/quote-request-list-saved-view.entity.js';
import { QuoteRequestNotification } from './entities/quote-request-notification.entity.js';
import { QuoteRequestRevision } from './entities/quote-request-revision.entity.js';
import { QuoteRequestOrgPolicy } from './entities/quote-request-org-policy.entity.js';
import { QuoteRequestAccountPolicy } from './entities/quote-request-account-policy.entity.js';
import { QuoteRequestCustomerErasure } from './entities/quote-request-customer-erasure.entity.js';
import { QuoteDocumentDataBuilder } from './document/data-builder.js';
import { QuoteRequestDocumentService } from './document/document-service.js';
import { createQuoteRequestDocumentType } from './document/quote-request-document-type.js';
import { QUOTE_REQUEST_PDF_EMAIL_CODE } from './commands/document-template-commands.js';
import { QUOTE_REQUEST_PDF_EMAIL_DEFAULT } from './email-templates/quote-pdf-defaults.js';
import { QUOTE_NOTIFICATION_EMAIL_DEFAULTS } from './email-templates/quote-notification-defaults.js';

/**
 * `quote_requests` — four settings resolvers that belonged to the module
 * (feature 072, wave 3, T132).
 *
 * `resolveExpiryRule` (`resolveExpiryDays` until issue #239 made it per channel),
 * `resolveBoolSetting`, `resolveBusinessIdPrefix` and
 * `resolveBusinessIdSuffix` each read a `quote_requests.*` setting and fall back
 * to this module's own default. All four were written out in a composition root
 * — twice, once per root, with the same try/catch — so that the module "isn't
 * coupled to the settings read API". It resolves a settings port already; the
 * indirection put four of the module's own knobs somewhere they could drift,
 * and they did: the harness passed neither business-ID resolver, so RFQ numbers
 * in tests never carried the prefix or suffix production stamps on them.
 *
 * The sales-rep scope has the same story with a sharper edge. Absent, the RFQ
 * admin scope silently stops being subtree-aware, so a sales representative
 * holding `organizations:rollup` sees only their own rows. The harness passed
 * nothing, so feature 056's rollup was exercised by no test at all. It became a
 * `salesRepSubtree` contribution out of which this module assembled its own
 * `SalesRepAssignmentService`; issue #108 found the third such assembly, in
 * `customers`, missing the optional argument that carries the roll-up. So the
 * assembly moved to its owner and this module resolves
 * `organizationSalesRepScopePort` — one implementation, nothing to forget.
 *
 * The two actor resolvers stay root-shaped for the reason they always were:
 * production reads `request.actor` and throws a 401 envelope, the harness reads
 * `request.testActor`. That is a composition's answer to "who is asking".
 */

/** What `quote_requests` resolves from the container, and the names it owns. */
export interface QuoteRequestsCradle {
  readonly emFactory: () => EntityManager;
  readonly eventBus: EventBus;
  readonly requireAdmin: RequireAdminFactory;
  /** Feature 146, US4 — the policy reads open to `customers:read` or `customers:manage`. */
  readonly requireAdminAny: RequireAdminAnyFactory;
  /** Feature 146, US4 — the two price-negotiation writes run as Commands (Principle XIII). */
  readonly commandBus: CommandBus;
  readonly requireCustomer: QuoteRequestsModuleOptions['requireCustomer'];
  readonly settingsReadPort: SettingsReadPort;
  /**
   * The channel a global-scope settings read resolves against: the deployment's
   * system-default sales channel, or `null` when it has none. A root input
   * (`check-port-dependencies.ts`), resolved by `stripe`, `autopay`,
   * `inventory` and others under this same name.
   */
  readonly settingsChannelResolver: () => Promise<string | null>;
  /**
   * Every sales channel, for the expiry sweep's per-channel `expiry_days`
   * (issue #239). A kernel port; channel configuration is platform data, so the
   * sweep's tenant-free probe may read it.
   */
  readonly salesChannelResolutionPort: SalesChannelResolutionPort;
  readonly customFieldValueService: NonNullable<
    QuoteRequestsModuleOptions['customFieldValues']
  >;
  /**
   * Defaulted by this module since `specs/117-instance-bring-up/` Phase 6 — see
   * `registerActorResolvers` below. A root that answers differently still
   * contributes over it; the test harness does, reading its own
   * `request.testActor` and widening `isPlatformAdmin` on purpose.
   */
  readonly rfqCustomerContextResolver: QuoteRequestsModuleOptions['resolveCustomerContext'];
  readonly rfqAdminContextResolver: QuoteRequestsModuleOptions['resolveAdminContext'];
  /**
   * The buyer's rate of each product class a quote holds, defaulted by this
   * module since `specs/117-instance-bring-up/` Phase 6 — see
   * `registerTaxRateResolver` below.
   */
  readonly rfqTaxRateResolver: QuoteRequestsModuleOptions['productTaxRates'];
  /**
   * The sales-rep assignment scope, owned by `organizations` (issue #108).
   *
   * T138 split it into the two ports it is *built* from — the org tree and the
   * `organizations:rollup` capability check — and this module assembled a
   * `SalesRepAssignmentService` out of them. That put the assembly in three
   * places, and the one place that got it wrong (`customers`, which omitted the
   * optional subtree argument entirely) compiled. The assembled port is one
   * name, and nobody can assemble it differently.
   */
  readonly organizationSalesRepScopePort: QuoteRequestsModuleOptions['salesRepAssignment'];
  /** `specs/222-quote-request-visibility/` — which quotes the caller sees, for every read and write here. */
  readonly quoteRequestVisibility: QuoteVisibility;
  /**
   * Whether this process runs queue consumers (Principle X) — the platform's
   * one module-agnostic answer, `false` in the test kit.
   */
  readonly processRunsWorkers: boolean;
  /**
   * The connection a module may build a BullMQ queue on. `undefined` is a
   * composition saying it wants no queues, and the expiry sweep's consumer is
   * then not built.
   */
  readonly moduleQueueRedis: Redis | undefined;
  /**
   * The delivery queue's kick (`specs/179-rfq-and-customer-notifications/`
   * research R-8), built on `moduleQueueRedis`: none on a composition without
   * queues, where the kick does nothing.
   */
  readonly quoteRequestNotificationKick: ReturnType<typeof createNotificationKickProducer>;
  readonly quoteRequests: ReturnType<typeof quoteRequestsModule>;
  /**
   * Feature 146, US4 — the request owner's price-negotiation lock (research
   * R11). This module's own; resolved per call by `RfqService`, so the one
   * instance is what the routes of Phase 10b and the enforcement both read.
   */
  readonly quoteRequestNegotiationPolicyService: NegotiationPolicyService;
  /**
   * Feature 153 — the quote PDF: choices, remembered template, download and
   * the e-mail (`specs/153-quote-request-pdf-template/`).
   */
  readonly quoteRequestDocumentService: QuoteRequestDocumentService;
  readonly quoteRequestPdfMaxAttachmentBytes: number;
  /** `specs/208-quote-line-editing/` — the platform-wide readers of the two line settings. */
  readonly quoteLineSettingsReaders: LineSettingsReaders;
  /** `transactional_emails`' sender, read per send (the `crm` and `returns` precedent). */
  readonly transactionalEmailSenderAccessor: () => TransactionalEmailSender | undefined;
  /** Platform-owned: erases an anonymised customer's values from the audit history (issue #844). */
  readonly auditRedactionService: AuditRedactionPort;
  /** Issue #3914 — removes an anonymised customer's own texts. */
  readonly quoteRequestCustomerTextErasure: CustomerTextErasureService;
  readonly rfqService: ReturnType<typeof quoteRequestsModule>['handle'] extends () => infer H
    ? H extends { rfqService: infer S }
      ? S
      : never
    : never;
}

/**
 * Conditions this module has already reported. Module scope and never reset, so
 * the guard is deliberately **per process** rather than per read: an unresolved
 * channel or a mis-scoped setting is a deployment fact that holds for every
 * subsequent read, and RFQ settings are read on every quote creation and every
 * storefront page load. One line per condition is what makes it findable; one
 * line per read is what makes it invisible. Same shape as
 * `transactional_emails`' `noTransportWarned`.
 */
const warnedConditions = new Set<string>();

function warnOnce(condition: string, message: string): void {
  if (warnedConditions.has(condition)) return;
  warnedConditions.add(condition);
  console.warn(message);
}

/**
 * The two actor-shaped names this module reads, defaulted here
 * (`specs/117-instance-bring-up/` Phase 6, FR-033).
 *
 * They were contributed by `backend/src/composition.ts` and by
 * `backend/test/helpers/test-server.ts` and by nothing else, so a composition
 * that is neither of those two — which is every client instance, `composeApp`
 * being the whole of what one calls — could not resolve them. `composeApp`'s
 * own options say what that state is: `contribute` is *"the one slot where a
 * value a module defaults may be overwritten"*, and a name **nothing** defaults
 * supplied through it is a required value wearing an override's clothes.
 *
 * Both bodies are this module's own and carry no deployment judgement. They
 * read `request.actor`, which is the platform's decoration since T118b, and
 * the admin one reads two ports this manifest already declares as binding
 * `dependencies`: `admin_users` and `admin_roles` (the customer one read
 * `customer_accounts` for the legacy role until `specs/170-organization-roles/`
 * WP-05). A root that wants a
 * different answer still contributes one — the test harness does, and its
 * divergence is deliberate — which is what the window is for.
 */
function registerActorResolvers(ctx: ModuleContext): void {
  ctx.di.register({
    /**
     * Who is asking, in this module's shape: the account, its Organization and
     * the role the actor carries (`specs/170-organization-roles/`, R-15).
     * Whether the caller sees the whole Organization is not stated here: the
     * service asks `organizationPermissionPort` (R-30), so the legacy `role`
     * column is no longer read.
     *
     * The Organization guard asserts an invariant rather than describing a
     * business state (D-178) — `customer_accounts.organization_id` is `NOT NULL`
     * and an individual is backed by a personal organisation — so a caller
     * reaching it is a broken invariant and not a buyer who should be told to
     * attach something they cannot attach. It is kept rather than deleted
     * because `Actor`'s `organizationId` is `string | null` at this seam and
     * `CustomerContext`'s is `string`.
     */
    rfqCustomerContextResolver: ctx
      .asFunction(() => {
        return async (request: FastifyRequest) => {
          const actor = request.actor as Actor | undefined;
          if (actor?.kind !== 'customer') {
            throw new HttpError(401, ERROR_CODES.UNAUTHORIZED, 'Customer session required.');
          }
          if (!actor.organizationId) {
            throw new HttpError(
              500,
              ERROR_CODES.INTERNAL,
              'Invariant violated: a customer account has no Organization (Principle XI).',
              { code: 'customer_account_organization_missing' },
            );
          }
          return {
            customerAccountId: actor.customerAccountId,
            organizationId: actor.organizationId,
            organizationRoleId: actor.organizationRoleId ?? null,
          };
        };
      })
      .singleton(),
    /**
     * Who is administering, with the role the admin surface renders beside the
     * RFQ and scopes its list by.
     *
     * `getById` rather than a nullable lookup, and it cannot 404 here:
     * `admin_users_admin_role_fk` is `on delete restrict`, so a non-null
     * `adminRoleId` names a row that exists.
     */
    rfqAdminContextResolver: ctx
      .asFunction(() => {
        const admins = lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort');
        const roles = lazyPort<AdminRolePort>(ctx, 'adminRolePort');
        return async (request: FastifyRequest) => {
          const actor = request.actor as Actor | undefined;
          if (actor?.kind !== 'admin') {
            throw new HttpError(401, ERROR_CODES.UNAUTHORIZED, 'Admin session required.');
          }
          return rfqAdminContextFor(admins, roles, actor.adminUserId);
        };
      })
      .singleton(),
  });
}

/**
 * The rate of each product class an open quote's lines are shown at
 * (`specs/117-instance-bring-up/` Phase 6, FR-033; issue #3290): the resolver the
 * cart and the catalogue use, over the rule placement charges an order by.
 *
 * Two ports, both already binding `dependencies` of this manifest: the
 * organisation's VAT status and country from `organizations`, and the rate
 * itself from `taxes`.
 *
 * **No `catch`, and that is the design** (issue #84). `taxRateFor` answers
 * "nothing applies" as a *value* — `{ source: 'none' }`, with no rate to read —
 * so the only errors that reach this seam are a failing database and a
 * switched-off owner, and returning 0 for either would quote a zero-VAT price
 * on an operator's behalf and call it an answer. Both owners are
 * `nonDeactivatable`, so neither has an off state here; the refusal is what
 * reaches a caller if that ever changes.
 */
function registerTaxRateResolver(ctx: ModuleContext): void {
  ctx.di.register({
    rfqTaxRateResolver: ctx
      .asFunction(() =>
        createProductTaxRateResolver({
          taxProfiles: lazyPort<OrganizationTaxProfilePort>(ctx, 'organizationTaxProfilePort'),
          taxes: lazyPort<TaxServicePort>(ctx, 'taxService'),
        }),
      )
      .singleton(),
  });
}

export function registerModule(ctx: ModuleContext): void {
  registerActorResolvers(ctx);
  registerTaxRateResolver(ctx);
  ctx.di.register({
    quoteRequestNegotiationPolicyService: ctx
      .asFunction(
        () =>
          new NegotiationPolicyService({
            // `customer_accounts` is a binding dependency: off, the read
            // throws and the lock fails closed (analyze M5).
            customerAccounts: lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
          }),
      )
      .singleton(),
  });
  ctx.di.register({
    quoteRequestNotificationKick: ctx
      .asFunction(({ moduleQueueRedis }: QuoteRequestsCradle) => createNotificationKickProducer(moduleQueueRedis, ctx.log))
      .singleton(),
  });
  ctx.di.register({
    quoteRequests: ctx
      .asFunction(({ emFactory, eventBus, commandBus, quoteRequestNotificationKick }: QuoteRequestsCradle) => {
        /**
         * This module's own settings, read through the port it already holds,
         * against the **resolved** sales channel.
         *
         * It used to pass the literal `'default'` as the `salesChannelId`, a
         * spelling that came down from the composition root T132 lifted this
         * out of. `'default'` is a channel *code*; `setting_values.sales_channel_id`
         * is `uuid`, so PostgreSQL rejected every one of these reads
         * (`invalid input syntax for type uuid: "default"`), the bare `catch`
         * below swallowed it, and all four settings answered with their module
         * fallback on every call — expiry never applied, RFQ numbers never
         * carried the configured prefix or suffix, and an operator switching a
         * storefront flag off changed nothing.
         *
         * What the handler may absorb is now enumerated, because a bare `catch`
         * around a port call turns fail-closed into fail-open
         * (`docs/docs/architecture/kernel.md`; the composition checklist's rule 7):
         *
         *  - `SettingNotRegistered` — "no value configured yet", the normal
         *    state before the manifest reconciler has run. Quiet fallback.
         *  - `SettingOutOfScopeForChannel` — the operator scoped this setting to
         *    other channels, so no value applies here. The module default is the
         *    right answer, but the scoping is almost certainly unintended, so it
         *    is warned about.
         *  - everything else — a shape mismatch, a driver error, a
         *    `ModuleDisabledError` from a switched-off owner — propagates.
         */
        const setting = async <T>(
          code: string,
          schema: z.ZodType<T>,
          fallback: T,
        ): Promise<T> => {
          const channelId = await ctx.cradle<QuoteRequestsCradle>().settingsChannelResolver();
          return settingFor(code, schema, fallback, channelId);
        };
        /** {@link setting} for a named channel — the expiry sweep reads every channel's (issue #239). */
        const settingFor = async <T>(
          code: string,
          schema: z.ZodType<T>,
          fallback: T,
          channelId: string | null,
        ): Promise<T> => {
          const cradle = ctx.cradle<QuoteRequestsCradle>();
          // `setting_values.sales_channel_id` is a `uuid` column, so a channel id that is
          // not one cannot match a row — PostgreSQL rejects the comparison outright. The
          // check is here rather than in the settings service because this is the caller
          // that has somewhere to degrade to.
          if (channelId === null || !isUuidShape(channelId)) {
            // Both roots answer this resolver with the system-default channel's
            // id, falling back to `ORGANIZATIONS_SETTINGS_CHANNEL_ID` — an env
            // knob whose own default is the string `'default'`. So "no channel"
            // arrives here in two shapes, `null` and a non-uuid placeholder, and
            // neither can address a `setting_values` row. Degrading to the
            // module default keeps RFQs working, but silently is exactly the
            // failure above, so it is reported.
            warnOnce(
              'unresolved-channel',
              `[quote_requests] no sales channel resolved for settings (got ` +
                `${channelId === null ? 'null' : `"${channelId}"`}) — every ` +
                `quote_requests.* setting falls back to its module default ` +
                `(logged once per process).`,
            );
            return fallback;
          }
          try {
            return await cradle.settingsReadPort.get(code, channelId, schema);
          } catch (error) {
            if (error instanceof SettingNotRegistered) return fallback;
            if (error instanceof SettingOutOfScopeForChannel) {
              warnOnce(
                `out-of-scope:${code}`,
                `[quote_requests] setting "${code}" is not in scope for sales channel ` +
                  `"${channelId}" — falling back to the module default ` +
                  `(logged once per process).`,
              );
              return fallback;
            }
            throw error;
          }
        };

        // Spec 202 (T084) — `product_visibility_rules` is `degrades-without`: presence is decided
        // here, in front of the port; absent, no operator line is checked or narrowed. One shell
        // for the operator writes and the line catalogue (spec 208), so both judge a line alike.
        const productVisibility = createQuoteLineVisibility({
          isPresent: () => effectiveState.isPresent('product_visibility_rules'),
          port: () => lazyPort<AdminProductVisibilityPort>(ctx, 'adminProductVisibilityPort'),
        });

        return quoteRequestsModule({
          // `specs/199-quote-request-parties/` D1 — the channel setting alone: an empty env, so the
          // `STOREFRONT_BASE_URL` rung never answers for a channel.
          channelStorefrontUrl: (salesChannelId) =>
            storefrontAddressFor(
              (id) => ctx.cradle<QuoteRequestsCradle>().settingsReadPort.get('sales_channels.storefront_url', id, z.string()),
              salesChannelId,
              null,
            ),
          emFactory,
          eventBus,
          log: ctx.log,
          notificationKick: quoteRequestNotificationKick.kick,
          customFieldValues: lazyPort<QuoteRequestsCradle['customFieldValueService']>(
            ctx,
            'customFieldValueService',
          ),
          // Spec 202 (T084) — `product_visibility_rules` is `degrades-without`: presence is
          // decided here, in front of the port; absent, no operator line is checked.
          productVisibility,
          // `specs/208-quote-line-editing/` T042 (R-7) — the two line-catalogue routes' reads, narrowed
          // by the same visibility shell as the writes (`visibleLines`); the catalogue ports are
          // binding (`catalog` is a dependency) and are asked only for ids visible lines name.
          lineCatalog: createLineCatalog({
            visibility: productVisibility,
            catalogProducts: lazyPort<CatalogProductReadPort>(ctx, 'catalogProductReadPort'),
            attributes: lazyPort<CatalogAttributeReadPort>(ctx, 'catalogAttributeReadPort'),
            gallery: lazyPort<CatalogGalleryPort>(ctx, 'galleryService'),
            settings: {
              lineAttributeColumns: () => ctx.cradle<QuoteRequestsCradle>().quoteLineSettingsReaders.lineAttributeColumns(),
              kindAttribute: () => ctx.cradle<QuoteRequestsCradle>().quoteLineSettingsReaders.kindAttribute(),
            },
            // #2582 — boolean cells print the bundle's yes and no, as the quote PDF does.
            translate: (key, language, params, options) =>
              lazyPort<AdminI18nTranslatePort>(ctx, 'adminI18nService').translate('quote_requests', key, language, params, options),
          }),
          // `specs/208-quote-line-editing/` T044/T045 (R-10) — accessory suggestions, through the same
          // visibility shell: hidden sources are dropped before links are read, hidden targets left out.
          accessorySuggestions: createAccessorySuggestions({
            visibility: productVisibility,
            catalogProducts: lazyPort<CatalogProductReadPort>(ctx, 'catalogProductReadPort'),
          }),
          // Feature 157 — the admin list's custom-field filters.
          customFieldListFilter: lazyPort<CustomFieldListFilterPort>(ctx, 'customFieldListFilterPort'),
          requireAdmin: deferRequireAdmin(() => ctx.cradle<QuoteRequestsCradle>().requireAdmin),
          requireAdminAny: deferRequireAdminAny(() => ctx.cradle<QuoteRequestsCradle>().requireAdminAny),
          commandBus,
          requireCustomer: (req, reply) =>
            ctx.cradle<QuoteRequestsCradle>().requireCustomer(req, reply),
          resolveCustomerContext: (req) =>
            ctx.cradle<QuoteRequestsCradle>().rfqCustomerContextResolver(req),
          resolveAdminContext: (req) =>
            ctx.cradle<QuoteRequestsCradle>().rfqAdminContextResolver(req),
          productTaxRates: (input) => ctx.cradle<QuoteRequestsCradle>().rfqTaxRateResolver(input),
          // Issue #108 — `organizations`' scope, resolved. This used to be the
          // two feature-056 subtree deps, out of which this module built its own
          // `SalesRepAssignmentService`: one of three assemblies of one class,
          // and the shape whose optional third argument `customers` omitted.
          salesRepAssignment: lazyPort<QuoteRequestsCradle['organizationSalesRepScopePort']>(
            ctx,
            'organizationSalesRepScopePort',
          ),
          quoteVisibility: ctx.cradle<QuoteRequestsCradle>().quoteRequestVisibility,
          // Feature 075, Phase C — the five owners this module read out of
          // directly, and the one it wrote into. Each was an `em.find` /
          // `em.create` against another module's table, which no gate can see;
          // all six are already binding `dependencies` of this manifest, and
          // `carts.replaceItemsForCustomer` moves the quote-to-cart conversion
          // inside the module that owns the tables (D-78 rule 1).
          catalogProducts: lazyPort<CatalogProductReadPort>(ctx, 'catalogProductReadPort'),
          // Issue #259 — the channel assortment gate on the three quote-line
          // seams. A kernel registration, so there is no seventh module edge.
          channelMembership: lazyPort<SalesChannelMembershipPort>(
            ctx,
            'salesChannelMembershipPort',
          ),
          catalogAvailability: lazyPort<CatalogProductAvailabilityPort>(
            ctx,
            'catalogProductAvailabilityPort',
          ),
          customerAccounts: lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
          organizations: lazyPort<OrganizationDetailsPort>(ctx, 'organizationDetailsPort'),
          adminUsers: lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort'),
          // `specs/228-bulk-owner-reassignment/` (R-12) — the platform-owned audit log, read per call.
          assignmentLog: { findByObjectIds: (input) => ctx.cradle<{ auditLogService: AuditPort }>().auditLogService.findByObjectIds(input) },
          adminRoles: lazyPort<AdminRolePort>(ctx, 'adminRolePort'),
          orders: lazyPort<OrderReadPort>(ctx, 'orderReadPort'),
          // `specs/219-quote-base-document/` (research R-06) — acknowledged beside `orderReadPort`.
          orderQuoteSource: lazyPort<OrderQuoteSourcePort>(ctx, 'orderQuoteSourcePort'),
          // `specs/199-quote-request-parties/` — the payer's address (`addresses` is a binding
          // dependency) and the branch's payer links. `related_payers` is switchable and declared
          // `degrades-without`: its port is asked only while it is present, else no linked payers
          // (FR-014).
          addresses: lazyPort<AddressReadPort>(ctx, 'addressReadPort'),
          linkedPayers: async (buyerOrganizationId, opts) =>
            effectiveState.isPresent('related_payers')
              ? lazyPort<RelatedPayerLinkReadPort>(ctx, 'relatedPayerLinkReadPort').linkedPayers(buyerOrganizationId, opts)
              : [],
          // `specs/170-organization-roles/` — the customer routes' permission
          // guards (FR-040) and the *Administrator*-only Organization-wide
          // visibility (R-30). `organizations` is a binding dependency; the
          // port is resolved per call, so its effective state decides.
          organizationPermissions: () =>
            lazyPort<OrganizationPermissionPort>(ctx, 'organizationPermissionPort'),
          // `specs/179-rfq-and-customer-notifications/` WP-03 — the two reads
          // the recipient rule adds (research R-3, R-5): `organizations`' role
          // read for the Organization-wide viewers, `admin_roles`' effective
          // permissions for `rfqs:handle`. Both owners are binding
          // dependencies; both are resolved per call.
          organizationRoles: () => lazyPort<OrganizationRoleReadPort>(ctx, 'organizationRoleReadPort'),
          permissions: lazyPort<PermissionReadPort>(ctx, 'permissionService'),
          // Issue #1906 — the reach of the assignee a command hook names on the
          // buyer's create. `organizations` is a binding dependency; resolved per call.
          adminTenantScope: lazyPort<AdminTenantScopePort>(ctx, 'adminTenantScopePort'),
          // The completion reactor's second look at an order whose commit was
          // still in flight (`specs/143-crm-sales-opportunities/`, FR-104). Off
          // the bus's chain, so in a system scope of its own — the handler's
          // ends when it returns — and never rejecting: there is nobody left to
          // hear it, so a failure is logged. Whether this module is still on is
          // asked by the work itself, before every read. The bus's shutdown
          // drain waits for it, so the container still resolves.
          deferAfterCommit: (work) => {
            const looking = enterSystemScope('quote_requests: an order read again after its commit', async () => {
              await work();
            }).catch((error: unknown) => {
              ctx.log.warn(
                { error: error instanceof Error ? error.message : String(error) },
                'quote_requests: an order could not be read again after its commit',
              );
            });
            ctx.cradle<QuoteRequestsCradle>().eventBus.waitFor(looking, {
              eventName: 'an order, read again',
              subscriber: 'quote_requests',
            });
            return looking;
          },
          isStillPresent: () => effectiveState.isPresent('quote_requests'),
          carts: lazyPort<CartWritePort>(ctx, 'cartWritePort'),
          // Feature 146 — the reference price a customer write stores per line
          // (FR-001). `price_lists` is a binding `dependencies` entry for it;
          // the one tolerated failure is in `services/reference-price.ts`.
          buyerLinePrices: lazyPort<BuyerLinePricePort>(ctx, 'buyerLinePricePort'),
          // Feature 146, US4 — resolved at each call rather than captured, so
          // the container's current registration is the one asked.
          negotiationPolicy: {
            assertProposalsAllowed: (customerAccountId, lines, em) =>
              ctx
                .cradle<QuoteRequestsCradle>()
                .quoteRequestNegotiationPolicyService.assertProposalsAllowed(customerAccountId, lines, em),
            precheckProposalsAllowed: (customerAccountId, lines, em) =>
              ctx
                .cradle<QuoteRequestsCradle>()
                .quoteRequestNegotiationPolicyService.precheckProposalsAllowed(customerAccountId, lines, em),
          },
          negotiationDisplay: () => ctx.cradle<QuoteRequestsCradle>().quoteRequestNegotiationPolicyService,
          // Issue #239 — the sweep holds each request to its own channel's
          // value; it used to read the default channel's alone and apply it to
          // every channel. A request with no channel keeps the default's.
          resolveExpiryRule: async () => {
            const schema = z.number().int().nonnegative();
            const code = QUOTE_REQUESTS_SETTING_CODES.EXPIRY_DAYS;
            const channels = await ctx.cradle<QuoteRequestsCradle>().salesChannelResolutionPort.listAll();
            const byChannel = new Map<string, number>();
            for (const channel of channels) {
              byChannel.set(channel.id, await settingFor(code, schema, 0, channel.id));
            }
            return { byChannel, withoutChannel: await setting(code, schema, 0) };
          },
          resolveBoolSetting: (key) =>
            setting(
              key === 'show_add_to_quote_on_card'
                ? QUOTE_REQUESTS_SETTING_CODES.SHOW_ADD_TO_QUOTE_ON_CARD
                : QUOTE_REQUESTS_SETTING_CODES.SHOW_ADD_TO_QUOTE_ON_PDP,
              z.boolean(),
              true,
            ),
          // `specs/192-quote-request-draft-share/` (R-12) — one global value,
          // read with no channel of its own: the module's settings channel.
          // Read without a shape so a value out of range (above
          // `QUOTE_VALIDITY_DAYS_MAX`, negative, a fraction) falls back to `0`,
          // no deadline, instead of a shape-mismatch error on every create.
          resolveDefaultValidityDays: async () => {
            const code = QUOTE_REQUESTS_SETTING_CODES.DEFAULT_VALIDITY_DAYS;
            const stored = await setting<unknown>(code, z.unknown(), 0);
            const days = defaultValidityDaysFromSetting(stored);
            if (days !== null) return days;
            ctx.log.warn(
              { setting: code, value: stored },
              `quote_requests: setting "${code}" holds a value outside 0…${QUOTE_VALIDITY_DAYS_MAX} days — read as 0, no deadline`,
            );
            return 0;
          },
          // `specs/205-quote-conversion-line-consolidation/` (FR-003) — the basket's channel,
          // named by the conversion: `settingFor`, not `setting()`, which would read the
          // module's settings channel instead. An unresolvable channel degrades to off.
          resolveConsolidateLinesOnConversion: (salesChannelId) =>
            settingFor(QUOTE_REQUESTS_SETTING_CODES.CONSOLIDATE_LINES_ON_CONVERSION, z.boolean(), false, salesChannelId),
          // `specs/208-quote-line-editing/` (data-model §1.5) — platform-wide values, never a
          // channel's: `quoteLineSettingsReaders`, registered below.
          resolveLineAttributeColumns: () => ctx.cradle<QuoteRequestsCradle>().quoteLineSettingsReaders.lineAttributeColumns(),
          resolveKindAttribute: () => ctx.cradle<QuoteRequestsCradle>().quoteLineSettingsReaders.kindAttribute(),
          resolveBusinessIdPrefix: () =>
            setting(QUOTE_REQUESTS_SETTING_CODES.BUSINESS_ID_PREFIX, z.string(), ''),
          resolveBusinessIdSuffix: () =>
            setting(QUOTE_REQUESTS_SETTING_CODES.BUSINESS_ID_SUFFIX, z.string(), ''),
          // Feature 153 — the quote PDF routes' service, resolved when the
          // routes are mounted.
          documentService: () => ctx.cradle<QuoteRequestsCradle>().quoteRequestDocumentService,
          // `specs/179-rfq-and-customer-notifications/` WP-05, WP-08, WP-10 —
          // what the delivery worker delivers through. The bell's, the
          // customer centre's and the push's owners are switchable and only
          // degrade this module (the manifest's `degrades-without` edges):
          // their presence is asked in front of each port by the delivery
          // service, never caught behind it. The sender is read off the cradle
          // per send — a function announced late, which `lazyPort` cannot
          // forward (the PDF e-mail's precedent). A push is rendered from this
          // module's own bundle through `_i18n`, a binding dependency.
          delivery: {
            bell: lazyPort<AdminNotificationRecordPort<EntityManager>>(ctx, 'adminNotificationRecordPort'),
            centre: lazyPort<CustomerNotificationRecordPort<EntityManager>>(ctx, 'customerNotificationRecordPort'),
            push: lazyPort<CustomerPushPort>(ctx, 'customerPushPort'),
            translate: (key, language, params, options) =>
              lazyPort<AdminI18nTranslatePort>(ctx, 'adminI18nService').translate('quote_requests', key, language, params, options),
            sender: () => ctx.cradle<QuoteRequestsCradle>().transactionalEmailSenderAccessor(),
            salesChannels: {
              getById: (id) => ctx.cradle<QuoteRequestsCradle>().salesChannelResolutionPort.getById(id),
              getSystemDefault: () => ctx.cradle<QuoteRequestsCradle>().salesChannelResolutionPort.getSystemDefault(),
            },
            // The setting, then `STOREFRONT_BASE_URL` — as the setting defines
            // itself — and no third rung.
            storefrontUrl: (salesChannelId) =>
              storefrontAddressFor(
                (id) =>
                  ctx
                    .cradle<QuoteRequestsCradle>()
                    .settingsReadPort.get('sales_channels.storefront_url', id, z.string()),
                salesChannelId,
              ),
            timeZone: (salesChannelId) =>
              salesChannelTimeZoneFor(
                (id) =>
                  ctx.cradle<QuoteRequestsCradle>().settingsReadPort.get(SALES_CHANNEL_TIME_ZONE_SETTING, id, z.string()),
                salesChannelId,
              ),
            isPresent: (moduleId) => effectiveState.isPresent(moduleId),
          },
        });
      })
      .singleton(),
  });

  ctx.di.register({
    quoteRequestVisibility: ctx
      .asFunction(() =>
        createQuoteVisibility({
          settings: lazyPort<SettingsReadPort>(ctx, 'settingsReadPort'),
          permissions: lazyPort<QuoteVisibilityDeps['permissions']>(ctx, 'permissionService'),
          salesRepAssignment: lazyPort<SalesRepAssignmentPort>(ctx, 'organizationSalesRepScopePort'),
        }),
      )
      .singleton(),
  });

  // The type parameter is feature 075 Phase P's compile-time proof that the
  // service still satisfies `RfqCustomerPort` — the two methods `carts`,
  // `orders`, `shopping_lists`, `quick_order` and `customers` measurably call.
  // Both already answer with contract DTOs, so no adapter was needed.
  ctx.di.providePort<QuoteRequestReadPort>(
    'quoteRequestReadPort',
    ctx
      .asFunction(
        ({ emFactory, quoteRequestVisibility }: QuoteRequestsCradle) =>
          new QuoteRequestReadService(
            emFactory,
            (key, language) =>
              lazyPort<AdminI18nTranslatePort>(ctx, 'adminI18nService').translate('quote_requests', key, language),
            quoteRequestVisibility,
            // `specs/187-side-table-extensions/` FR-058 — `include` on the
            // record reads; resolved only for a read that names one.
            lazyEntityExtensionReads(() => ctx.cradle<{ entityExtensionReads: EntityExtensionReads }>().entityExtensionReads),
          ),
      )
      .singleton(),
  );

  /**
   * Feature 162 — a Sales Opportunity's custom-field values received into a
   * Quote Request created from it (`specs/162-custom-fields-value-carry/`,
   * contract `carry-api.md` §4.2). `crm` decides this module's presence before
   * it calls; the carry itself is planned by `custom_fields`.
   */
  ctx.di.providePort<CustomFieldCarryReceiverPort>(
    'quoteRequestCustomFieldCarryPort',
    ctx
      .asFunction(
        ({ commandBus, quoteRequestVisibility }: QuoteRequestsCradle) =>
          new QuoteRequestCustomFieldCarryReceiver({
            commandBus,
            quoteVisibility: quoteRequestVisibility,
            customFieldCarry: lazyPort<CustomFieldCarryPort>(ctx, 'customFieldCarryPort'),
          }),
      )
      .singleton(),
  );

  /**
   * Issue #1824 (`specs/186-aggregate-ports/` US5, D-293) — the QuoteRequest
   * aggregate's write port: each method runs the Command the admin route for
   * the same operation runs, through the same runner, with the ambient actor.
   * The semantics, the refusals and the owner-off answer are on
   * `QuoteRequestCommandPort` in the contracts. The history names the ambient
   * administrator with the label the admin routes show, else the system.
   */
  ctx.di.providePort<QuoteRequestCommandPort>(
    'quoteRequestCommandPort',
    ctx
      .asFunction(({ quoteRequests }: QuoteRequestsCradle) => {
        const admins = lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort');
        const roles = lazyPort<AdminRolePort>(ctx, 'adminRolePort');
        return new QuoteRequestCommandService({
          admin: () => quoteRequests.handle().adminService,
          documents: () => ctx.cradle<QuoteRequestsCradle>().quoteRequestDocumentService,
          // Spec 202 (security review 3a) — an administrator's context without an id throws here
          // rather than writing as the system, whose line check refuses nothing.
          operator: () =>
            commandPortOperator(resolveCommandActor(), async (adminUserId) => (await rfqAdminContextFor(admins, roles, adminUserId)).roleLabel),
        });
      })
      .singleton(),
  );

  ctx.di.providePort<RfqCustomerPort>(
    'rfqService',
    ctx
      .asFunction(({ quoteRequests }: QuoteRequestsCradle) => quoteRequests.handle().rfqService)
      .singleton(),
  );

  /**
   * US5 — an order created from a quote request completes it (issue #107).
   *
   * This was a bare `eventBus.on` in the plugin body: with `quote_requests`
   * switched off it still flipped the RFQ to Completed, appended a `completed`
   * event row and enqueued the customer notification — while every route that
   * could show the customer that quote request refused. `ctx.subscribe` makes
   * the module's effective state decide.
   */
  ctx.subscribe('order.created.v1', async (payload) => {
    await ctx
      .cradle<QuoteRequestsCradle>()
      .quoteRequests.handle()
      .orderCompletionReactor.onOrderCreated(payload);
  });

  /**
   * The texts an anonymised customer wrote (issue #3914). The grant is closed over here and never
   * registered: the bus runs the erasure only with it (`specs/189-command-middleware/` D-296.13).
   * The subscriber stops with the module; the daily pass finds what it missed, and the platform
   * runs it while the module is off (issue #3915).
   */
  const erasure = ctx.erasureGrant(QUOTE_REQUEST_ERASE_CUSTOMER_TEXTS_ACTION);
  ctx.di.register({
    quoteRequestCustomerTextErasure: ctx
      .asFunction(
        ({ emFactory, commandBus, auditRedactionService }: QuoteRequestsCradle) =>
          new CustomerTextErasureService({
            emFactory,
            commandBus,
            auditRedaction: auditRedactionService,
            erasure,
          }),
      )
      .singleton(),
  });
  const textErasure = (): CustomerTextErasureService => ctx.cradle<QuoteRequestsCradle>().quoteRequestCustomerTextErasure;
  const textErasurePass = ctx.erasurePass({
    id: 'customer-texts',
    scopeReason: CUSTOMER_TEXT_ERASURE_REASON,
    hasWork: () => textErasure().hasWork(),
    accounts: (page) => textErasure().accounts(page),
    erase: (customerAccountId) => textErasure().erase(customerAccountId),
  });
  ctx.subscribe(CUSTOMER_ACCOUNT_ANONYMIZED_EVENT, async (payload) => {
    const { customerAccountId } = payload as CustomerAccountAnonymizedEventV1;
    await ctx.cradle<QuoteRequestsCradle>().quoteRequestCustomerTextErasure.eraseForAccount(customerAccountId);
  });

  /**
   * How many quote requests are attributed to a sales channel (feature 075,
   * D-87).
   *
   * `sales_channels` used to count them itself, naming this module's table and
   * this module's column in raw SQL. A read port would have been the wrong
   * repair and this module is the reason: `sales_channels` is
   * `nonDeactivatable`, and the lifecycle refuses to disable a module a
   * non-deactivatable one depends on, so a `dependencies` entry pointing this
   * way would have made this module permanently undeactivatable in order to
   * count rows before a channel delete.
   *
   * A **contribution** hook: it pushes an inert counter into
   * `salesChannelAttributionRegistry`, an ungated registry, and carries no
   * presence probe (D-67/D-68). It must not carry one for a second reason here
   * — the registry's policy is to honour an absent contributor, because the
   * rows survive a deactivation and `quote_requests_sales_channel_fk` is
   * `on delete restrict`, so a probe would turn a 422 naming this module into a
   * raw constraint violation.
   */
  ctx.onBoot(() => {
    registerQuoteRequestSalesChannelAttributions(
      lazyPort<SalesChannelAttributionRegistryPort>(ctx, 'salesChannelAttributionRegistry'),
      ctx.cradle<QuoteRequestsCradle>().emFactory,
    );
  });

  /**
   * The events this module offers to outbound webhooks — a **contribution**
   * hook.
   *
   * It pushes two event names into `webhookEventRegistry`, an ungated registry
   * `webhooks` owns, and carries no presence probe: the registry leaves out a
   * contributor that is not present when it is read, so a push made while this
   * module is off costs nothing, and one skipped here would make switching the
   * module on need a restart before its events were offered. `webhooks` names
   * neither event — a module owns its events (Principle I) — and sends the
   * payload whole, which is why the two have strict schemas in the contracts
   * package.
   *
   * Nothing is read back and nothing degrades: with `webhooks` off the events
   * are emitted as ever and nobody is told; in an instance without `webhooks`
   * the push is dropped by the platform.
   */
  ctx.onBoot(() => {
    const registry = lazyPort<WebhookEventRegistryPort>(ctx, 'webhookEventRegistry');
    for (const eventType of QUOTE_REQUEST_WEBHOOK_EVENT_TYPES) {
      registry.register({ ownerModuleId: 'quote_requests', eventType });
    }
  });

  /**
   * The Quote Request record type for admin global search
   * (`specs/150-admin-global-search/`, T033) — a **contribution** hook: it
   * pushes an inert provider into `admin_search`'s ungated registry and does
   * nothing else, so it carries no presence probe (D-67/D-68). The registry
   * leaves the provider out at enumeration while this module is switched off,
   * so switching it back on needs no restart.
   *
   * The provider asks the same admin context the list's routes resolve (the
   * role decides `isPlatformAdmin`), so it applies exactly the list's
   * visibility.
   */
  ctx.onBoot(() => {
    lazyPort<AdminSearchProviderRegistryPort>(ctx, 'adminSearchProviderRegistry').register(
      createQuoteRequestAdminSearchProvider(quoteRequestAdminSearchDeps(ctx)),
    );
  });

  // ---------------------------------------------------------------------------
  // Feature 153 — the quote PDF (`specs/153-quote-request-pdf-template/`)
  // ---------------------------------------------------------------------------
  ctx.di.register({
    /**
     * The largest PDF the send attaches (owner answer Q4, FR-097). A
     * registration rather than a constant so a composition — and the contract
     * suite — can lower it without producing a 10 MiB document.
     */
    quoteRequestPdfMaxAttachmentBytes: ctx.asValue<number>(QUOTE_REQUEST_PDF_LIMITS.maxAttachmentBytes),
    quoteRequestDocumentService: ctx
      .asFunction(
        ({ emFactory, commandBus, quoteRequestVisibility }: QuoteRequestsCradle) =>
          new QuoteRequestDocumentService({
            emFactory,
            commandBus,
            quoteVisibility: quoteRequestVisibility,
            salesRepScope: lazyPort<SalesRepAssignmentPort>(ctx, 'organizationSalesRepScopePort'),
            // `refuses-without`: resolved per call and never probed, so while
            // document templates are off every quote PDF route answers 503.
            renderPort: () => lazyPort<DocumentRenderPort>(ctx, 'documentRenderPort'),
            builder: new QuoteDocumentDataBuilder({
              catalogProducts: lazyPort<CatalogProductReadPort>(ctx, 'catalogProductReadPort'),
              attributes: lazyPort<CatalogAttributeReadPort>(ctx, 'catalogAttributeReadPort'),
              customFieldDefinitions: lazyPort<CustomFieldDefinitionReadPort>(ctx, 'customFieldDefinitionReadPort'),
              organizations: lazyPort<OrganizationDetailsPort>(ctx, 'organizationDetailsPort'),
              customerAccounts: lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
              adminUsers: lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort'),
              // A kernel registration: no module edge.
              salesChannels: lazyPort<SalesChannelResolutionPort>(ctx, 'salesChannelResolutionPort'),
              // Issue #1904 — the product name in the document's language and
              // the product page: `catalog`'s effective texts and URL keys, on
              // the channel's storefront address as the customer e-mails read it.
              catalogTexts: lazyPort<CatalogProductAvailabilityPort>(ctx, 'catalogProductAvailabilityPort'),
              catalogUrlKeys: lazyPort<CatalogProductUrlKeyReadPort>(ctx, 'catalogProductUrlKeyReadPort'),
              storefrontUrl: (salesChannelId) =>
                storefrontAddressFor(
                  (id) =>
                    ctx
                      .cradle<QuoteRequestsCradle>()
                      .settingsReadPort.get('sales_channels.storefront_url', id, z.string()),
                  salesChannelId,
                ),
              quoteVat: async (quote, productIds) =>
                (await ctx.cradle<QuoteRequestsCradle>().quoteRequests.handle().rfqService.vatOfQuotes([quote], () => productIds)).get(quote.id)!,
              // `specs/199-quote-request-parties/` T035 — the payer, read as the admin detail reads it.
              parties: (quote) => ctx.cradle<QuoteRequestsCradle>().quoteRequests.handle().partyCandidates.partiesOf(quote, 'admin'),
              // Issue #2582 — the yes and no a boolean value prints, in the document's language.
              translate: (key, language, params, options) =>
                lazyPort<AdminI18nTranslatePort>(ctx, 'adminI18nService').translate('quote_requests', key, language, params, options),
            }),
            customerAccounts: lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
            // A function announced late; `lazyPort` forwards method calls only,
            // so it is read off the cradle per send (the `crm` precedent).
            sender: () => ctx.cradle<QuoteRequestsCradle>().transactionalEmailSenderAccessor(),
            log: (message, context) => ctx.log.warn(context, message),
            timeZone: (salesChannelId) =>
              salesChannelTimeZoneFor(
                (id) =>
                  ctx.cradle<QuoteRequestsCradle>().settingsReadPort.get(SALES_CHANNEL_TIME_ZONE_SETTING, id, z.string()),
                salesChannelId,
              ),
            maxAttachmentBytes: () => ctx.cradle<QuoteRequestsCradle>().quoteRequestPdfMaxAttachmentBytes,
          }),
      )
      .singleton(),
  });

  /**
   * The *Quote request* document type — a **contribution** hook: it pushes an
   * inert registration into `document_templates`' ungated registry and carries
   * no presence probe (`specs/conventions/module-activation.md`). The registry
   * answers the type only while this module is present, so switching it off
   * hides the type and its templates and deletes nothing.
   */
  ctx.onBoot(() => {
    const attributes = lazyPort<CatalogAttributeReadPort>(ctx, 'catalogAttributeReadPort');
    lazyPort<DocumentTypeRegistryPort>(ctx, 'documentTypeRegistry').register(
      createQuoteRequestDocumentType({
        attributes: () => attributes.listByFlag('isVisibleOnProductPage'),
        // Issue #2582 — the PDF's own texts in the document's language, from this module's bundle.
        translate: (key, language, params, options) =>
          lazyPort<AdminI18nTranslatePort>(ctx, 'adminI18nService').translate('quote_requests', key, language, params, options),
      }),
    );
  });

  /**
   * The *Quote request PDF* e-mail's default subject and body (owner answer
   * Q4) — a **contribution** hook into `emailDefaultsPort`, the ungated
   * registry `transactional_emails` reads once at boot; no presence probe.
   */
  ctx.onBoot(() => {
    const registry = lazyPort<EmailDefaultsRegistryPort>(ctx, 'emailDefaultsPort');
    registry.register(QUOTE_REQUEST_PDF_EMAIL_CODE, QUOTE_REQUEST_PDF_EMAIL_DEFAULT, 'quote_requests');
    // `specs/179-rfq-and-customer-notifications/` FR-020 — the eleven
    // notification e-mails' defaults (en, pl), the same contribution.
    for (const [code, defaults] of Object.entries(QUOTE_NOTIFICATION_EMAIL_DEFAULTS)) {
      registry.register(code, defaults, 'quote_requests');
    }
  });

  ctx.di.register({
    // `specs/208-quote-line-editing/` (data-model §1.5, N-03) — read platform-wide.
    quoteLineSettingsReaders: ctx
      // The port is a gate: read it at the point of use, never captured (check-port-dependencies).
      .asFunction(() => createLineSettingsReaders(lazyPort<SettingsReadPort>(ctx, 'settingsReadPort')))
      .singleton(),
  });

  /**
   * `specs/208-quote-line-editing/` (data-model §1.5) — the write rule of the two line settings,
   * a **contribution** hook into `settings`' validator registry (the `blog` precedent). The
   * registry skips a contributor that is off, and `settings` refuses writes to an absent module's
   * settings before any validator runs.
   */
  ctx.onBoot(() => {
    lazyPort<SettingWriteValidatorRegistryPort>(ctx, 'settingWriteValidatorRegistry').register(
      createLineSettingsValidator(lazyPort<CatalogAttributeReadPort>(ctx, 'catalogAttributeReadPort')),
    );
    lazyPort<SettingWriteValidatorRegistryPort>(ctx, 'settingWriteValidatorRegistry').register(createVisibilitySettingValidator());
  });

  ctx.routes(async (app) => {
    const cradle = ctx.cradle<QuoteRequestsCradle>();
    await cradle.quoteRequests.register(app);
    app.addHook('onClose', () => cradle.quoteRequestNotificationKick.close());

    // The clock of the expiry sweep: a Job Scheduler and its consumer. Until
    // this call existed nothing ran `RfqExpiryWorker.sweep()` at all — see
    // `workers/rfq-expiry-sweep-worker.ts`. `ctx.worker` applies
    // `defineModuleWorker('quote_requests', …)`, which is what stops the
    // consumer with the module: while it is switched off, no tick runs.
    //
    // Attached here rather than at registration for the reason every worker in
    // the tree is: this is where `app.log` exists, and a `BACKEND_ROLE=worker`
    // process reaches it. Built only where the host says this process consumes
    // queues and offers a connection to build one on; the shared test server
    // says neither, and drives `sweep()` directly.
    await startRfqExpirySweep({
      processRunsWorkers: cradle.processRunsWorkers,
      moduleQueueRedis: cradle.moduleQueueRedis,
      expiry: cradle.quoteRequests.handle().expiryWorker,
      log: ctx.log,
      attach: (worker) => ctx.worker(worker, { logger: app.log }),
      onClose: (close) => {
        app.addHook('onClose', close);
      },
    });

    // The daily pass over accounts the anonymisation event did not reach (issue #3914).
    await startCustomerTextErasure({
      processRunsWorkers: cradle.processRunsWorkers,
      moduleQueueRedis: cradle.moduleQueueRedis,
      pass: textErasurePass,
      attach: (worker) => ctx.worker(worker, { logger: app.log }),
      onClose: (close) => {
        app.addHook('onClose', close);
      },
    });

    // The clock of notification delivery (`specs/179-rfq-and-customer-notifications/`
    // research R-8): a Job Scheduler every minute and the kick the writers add,
    // on one queue, consumed through `ctx.worker` for the same reason as the
    // sweep above — while this module is off no record is delivered, and the
    // records wait, pending, for it to come back.
    await startRfqNotificationDelivery({
      processRunsWorkers: cradle.processRunsWorkers,
      moduleQueueRedis: cradle.moduleQueueRedis,
      delivery: cradle.quoteRequests.handle().deliveryService,
      log: ctx.log,
      attach: (worker) => ctx.worker(worker, { logger: app.log }),
      onClose: (close) => {
        app.addHook('onClose', close);
      },
    });
  });

  // `specs/192-organization-merge/` T060 — this module's part of an
  // Organization merge, through its own Command (`quote_request.merge_reassign`):
  // the negotiation policy (survivor wins, fill gaps) and the quote requests
  // with their notification rows (re-point). Registration only; the runner
  // calls them per merge, never while this module is off.
  for (const part of ['policy', 'records'] as const) {
    ctx.merge.participate(
      'organization',
      QUOTE_REQUEST_MERGE_PARTICIPATION_KEYS[part],
      new QuoteRequestMergeParticipant(part, {
        emFactory: () => ctx.cradle<QuoteRequestsCradle>().emFactory(),
        commandBus: { run: (command) => ctx.cradle<QuoteRequestsCradle>().commandBus.run(command) },
      }),
    );
  }
}

/**
 * The module's persisted entity classes, on the `./backend` subpath, as one
 * array and **no named class export** (D-168).
 *
 * This is the shape the platform already reads, in two places: the boot-time
 * loader (`src/packages/package-runtime.ts`, `exported['entities']`) and the
 * static declaration reader (`scripts/lib/package-declarations.ts`), which is
 * the third source of `check:module-boundary`'s `table→owner` map and the
 * package pass of `check-entity-tenant-classification`. `blog` published
 * `export *` lines instead until D-168, which satisfied only the committed host
 * registry — the one path that stops being taken the day the module is
 * *installed* rather than linked, at which point the loader read `undefined`,
 * returned `[]`, and registered zero entities without a word.
 *
 * The absence of a named export is the load-bearing half. With one,
 * `import type { QuoteRequest } from '@endora-commerce/mod-quote-requests/backend'`
 * compiles in any consumer — ours, a deployment's, a stranger's — and only a
 * check whose population is *this* repository could ever object. Without it,
 * that import is TS2459 in the consumer's own tree (the barrel imports the
 * classes to build the array, so TypeScript gives the more precise "declares it
 * locally, but it is not exported"), which is Principle I holding by
 * construction. Nothing legitimate is lost: D-32 already forbids an ORM
 * relation from another module into these classes, and every other cross-module
 * read goes through a contract type — `QuoteRequestReadPort` and
 * `RfqCustomerPort`, both published above.
 *
 * Identity matters more here than anywhere else in the package: MikroORM keys
 * its metadata on the class, so a consumer that reached these files by a second
 * specifier would register a second `QuoteRequest` and lose one of them at
 * discovery (D-160.6, measured). One array behind one declared subpath is the
 * only way in.
 */
export const entities = [
  QuoteRequest,
  QuoteRequestEvent,
  QuoteRequestItem,
  QuoteRequestItemGroup,
  QuoteRequestListSavedView,
  QuoteRequestNotification,
  QuoteRequestRevision,
  QuoteRequestOrgPolicy,
  QuoteRequestAccountPolicy,
  QuoteRequestCustomerErasure,
  QuoteRequestSeparator,
];

/**
 * What global search's Quote Request provider reads through: this module's own
 * admin service, under the request's tenant scope — which is the whole of the
 * list's visibility since issue #957 — and this module's bundle for status
 * labels. Built outside the boot hook so the hook only registers — the closures
 * run per search, never at boot.
 */
function quoteRequestAdminSearchDeps(ctx: ModuleContext): QuoteRequestAdminSearchProviderDeps {
  const i18n = lazyPort<AdminI18nTranslatePort>(ctx, 'adminI18nService');
  return {
    search: (query) =>
      ctx.cradle<QuoteRequestsCradle>().quoteRequests.handle().adminService.searchForAdmin(query),
    translate: (key, language) => i18n.translate('quote_requests', key, language),
  };
}

/**
 * Who is administering, as the quote request routes read it: what the event
 * records call the actor. Which organizations they reach is the tenant scope's
 * answer, not this one's (issue #957).
 */
async function rfqAdminContextFor(
  admins: AdminUserReadPort,
  roles: AdminRolePort,
  adminUserId: string,
): Promise<AdminContext> {
  const adminUser = await admins.findById(adminUserId);
  const role = adminUser?.adminRoleId ? await roles.getById(adminUser.adminRoleId) : null;
  return {
    adminUserId,
    isPlatformAdmin: role?.code === 'platform_admin',
    roleLabel: adminRoleLabel(role),
  };
}
