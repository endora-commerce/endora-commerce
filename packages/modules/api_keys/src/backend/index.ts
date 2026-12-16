import type { FastifyRequest } from 'fastify';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  createDegradingAdminProductVisibility,
  CUSTOMER_ACCOUNT_ANONYMIZED_EVENT,
  CUSTOMER_ACCOUNT_BLOCKED_EVENT,
  CUSTOMER_ACCOUNT_DELETED_EVENT,
  isRestrictedAdmin,
  type AdminProductVisibilityPort,
  type CustomerAccountReadPort,
  type OrganizationDetailsPort,
  type PermissionReadPort,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import type { AuditPort } from '@endora-commerce/platform/kernel';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import {
  effectiveState,
  lazyPort,
  deferRequireAdmin,
} from '@endora-commerce/platform/kernel';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import type { ApiKeyService } from './services/api-key-service.js';
import { integrationsModule } from './plugin.js';
import { ApiKey } from './entities/api-key.entity.js';
import { ApiKeyOrganizationMergeParticipant, type ApiKeyMergeParticipantDeps } from './merge/organization-merge-participant.js';
import {
  activeKeyIdsBoundTo,
  makeRevokeKeyForWithdrawnAccountCommand,
  type ApiKeyWithdrawalReason,
} from './commands/api-key-revoke-for-withdrawn-account.command.js';

/**
 * `api_keys` — the module `auth` reads at every request (feature 072, wave 2,
 * T100).
 *
 * The task note asks for one thing specifically: this module is composed
 * **first** in production so its authenticator reaches the auth plugin, and
 * that ordering has to survive the conversion. It does, by a different
 * mechanism than a line position. `auth` resolves `apiKeyResolver` from the
 * cradle *inside its request hook*, so what matters is that the name is
 * registered before a request arrives, not before `auth` composes — and every
 * module registers before the first route is even attached, so it is true by
 * construction rather than by a comment asking the next editor not to move a
 * `const`. (This module used to carry an `EARLY_PASS_MODULE_IDS` entry saying
 * so; D-45 deleted the list, and nothing about the guarantee moved.)
 *
 * `apiKeyResolver` becomes a port this module provides, and its
 * `HOST_REGISTERED_PORTS` entry goes — the third such entry retired, after
 * `dictionaries` took back two. What a root used to register on this module's
 * behalf was a one-line closure over `apiKeyService.authenticate`; the module
 * can say that itself.
 *
 * `requireApiKey` and `requireBoundApiKey` are ports too. `catalog`'s external
 * namespace is gated by both, across a module boundary, and an operator
 * switching API keys off should get the explicit 503 rather than a gate that
 * quietly stops asserting anything.
 *
 * `auditLogService` stops being optional. It is the sink for the audited 403s
 * these gates emit — `api_key.out_of_scope` and `api_key.not_bound` — so an
 * absent one means the denials happen and nothing records them, which is the
 * worst version of an audit trail: present enough to be trusted, incomplete
 * enough to mislead.
 */

export interface ApiKeysCradle {
  readonly emFactory: () => EntityManager;
  readonly auditLogService: AuditPort;
  /**
   * Runs the operator's issue and revoke (issue #2474) and the revocation of a
   * withdrawn service account's keys.
   */
  readonly commandBus: Pick<CommandBus, 'run'>;
  readonly requireAdmin: RequireAdminFactory;
  /**
   * Who the acting admin is, from the production actor (feature 080, T051).
   * Root-supplied, like the other request resolvers; both roots answer it from
   * `request.actor` and throw 401 for a non-admin.
   */
  readonly adminContextResolver: (req: FastifyRequest) => { adminUserId: string };
  readonly apiKeys: ReturnType<typeof integrationsModule>;
  readonly apiKeyService: ApiKeyService;
  readonly requireApiKey: ReturnType<typeof integrationsModule>['handle']['requireApiKey'];
  readonly requireBoundApiKey: ReturnType<
    typeof integrationsModule
  >['handle']['requireBoundApiKey'];
}

export function registerModule(ctx: ModuleContext): void {
  // `specs/192-organization-merge/` T055 — this module's part of an
  // Organization merge, under the key its manifest declares.
  const mergeDeps = (): ApiKeyMergeParticipantDeps => ctx.cradle<ApiKeyMergeParticipantDeps>();
  ctx.merge.participate(
    'organization',
    'bound-keys',
    new ApiKeyOrganizationMergeParticipant({
      emFactory: () => mergeDeps().emFactory(),
      commandBus: { run: (command) => mergeDeps().commandBus.run(command) },
    }),
  );

  const permissions = lazyPort<PermissionReadPort>(ctx, 'permissionService');
  // `specs/202-product-visibility-rules/` (FR-098; research R-25 decision 3) — the issuer's
  // product visibility, through the `degrades-without` shell the manifest
  // declares: the presence probe answers first, so with
  // `product_visibility_rules` absent, disabled or switched off nobody is
  // restricted and the port is never resolved. A failure while present is not
  // caught. Read per call: a mapping change applies on the next request.
  const productVisibility = createDegradingAdminProductVisibility({
    isPresent: () => effectiveState.isPresent('product_visibility_rules'),
    port: () => lazyPort<AdminProductVisibilityPort>(ctx, 'adminProductVisibilityPort'),
  });
  ctx.di.register({
    // One registration holds the whole graph: the two gates close over the
    // same `resolveScopedKey`, so building them separately would mean two
    // authenticators disagreeing about what a scope means.
    apiKeys: ctx
      .asFunction(
        ({ emFactory, auditLogService }: ApiKeysCradle) =>
          integrationsModule({
            emFactory,
            auditLogService,
            // Resolved per run rather than captured, as the merge participant
            // does: building this graph — the gates every keyed request passes
            // — never resolves the bus, and only the two operator writes run it.
            commandBus: { run: (command) => ctx.cradle<ApiKeysCradle>().commandBus.run(command) },
            // Resolved per check rather than captured: `requireAdmin` is a
            // transient port gate, and a captured one keeps admitting requests
            // after `auth` is switched off.
            requireAdmin: deferRequireAdmin(() => ctx.cradle<ApiKeysCradle>().requireAdmin),
            resolveAdminUserId: (request) =>
              ctx.cradle<ApiKeysCradle>().adminContextResolver(request).adminUserId,
            // `admin_roles`' gated permission read: a key's scopes are held to
            // its issuer's own permissions.
            listAdminPermissions: (adminUserId) => permissions.listPermissions(adminUserId),
            issuerRestriction: {
              isRestricted: (adminUserId) => isRestrictedAdmin(productVisibility, adminUserId),
            },
            log: ctx.log,
            // Feature 075 (D-87) — the two owners the binding rules ask about.
            // Both were `em.getKnex().raw('select … from "organizations"')` and
            // `… from "customer_accounts"` inside the service: raw SQL naming
            // no specifier, so the boundary compiled and returned rows. Gated
            // ports, so a singleton may not hold one directly.
            bindingPorts: {
              organizations: lazyPort<OrganizationDetailsPort>(ctx, 'organizationDetailsPort'),
              customerAccounts: lazyPort<CustomerAccountReadPort>(
                ctx,
                'customerAccountReadPort',
              ),
            },
          }),
      )
      .singleton(),
  });

  ctx.di.providePort(
    'apiKeyService',
    ctx.asFunction(({ apiKeys }: ApiKeysCradle) => apiKeys.handle.apiKeyService).singleton(),
  );

  ctx.di.providePort(
    'requireApiKey',
    ctx.asFunction(({ apiKeys }: ApiKeysCradle) => apiKeys.handle.requireApiKey).singleton(),
  );

  ctx.di.providePort(
    'requireBoundApiKey',
    ctx.asFunction(({ apiKeys }: ApiKeysCradle) => apiKeys.handle.requireBoundApiKey).singleton(),
  );

  ctx.di.providePort(
    'apiKeyResolver',
    ctx
      .asFunction(
        ({ apiKeys }: ApiKeysCradle) =>
          async (token: string) =>
            apiKeys.handle.apiKeyService.authenticate(token),
      )
      .singleton(),
  );

  /**
   * A bound key acts as its service account, so withdrawing the account
   * revokes the key. `authenticate` already refuses a key whose account is
   * blocked, deleted or anonymized; revoking it as well is what keeps an
   * unblock or a restore from bringing it back. One Command per key, so each
   * key's history names its own revocation.
   *
   * Subscribed through `ctx.subscribe`, so while this module is off nothing is
   * revoked and the owner's write is untouched — the module behaves as if it
   * were not installed. Run under a system scope: the announcement can come
   * from an administrator's request, a buyer administrator's member removal or
   * the retention sweep, and the revocation is the same consequence of each.
   */
  const revokeKeysOf = async (payload: unknown, reason: ApiKeyWithdrawalReason): Promise<void> => {
    const { customerAccountId } = payload as { customerAccountId?: unknown };
    if (typeof customerAccountId !== 'string') return;
    const { emFactory, commandBus } = ctx.cradle<ApiKeysCradle>();
    await withSystemScope('api_keys: revoke the keys of a withdrawn service account', async () => {
      const ids = await activeKeyIdsBoundTo(emFactory().fork(), customerAccountId);
      for (const apiKeyId of ids) {
        await commandBus.run(makeRevokeKeyForWithdrawnAccountCommand({ apiKeyId, reason }));
      }
    });
  };
  ctx.subscribe(CUSTOMER_ACCOUNT_BLOCKED_EVENT, (payload) => revokeKeysOf(payload, 'service_account_blocked'));
  ctx.subscribe(CUSTOMER_ACCOUNT_DELETED_EVENT, (payload) => revokeKeysOf(payload, 'service_account_removed'));
  ctx.subscribe(CUSTOMER_ACCOUNT_ANONYMIZED_EVENT, (payload) => revokeKeysOf(payload, 'service_account_removed'));

  ctx.routes(async (app) => {
    // The factory's own plugin, not a re-registration: it mounts the admin
    // routes and nothing else, and duplicating that here would be a second
    // place to keep in step.
    await ctx.cradle<ApiKeysCradle>().apiKeys.plugin(app);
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
  ApiKey,
];
