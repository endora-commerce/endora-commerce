import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import {
  ApiKeyService,
  type ApiKeyBindingPorts,
  type ApiKeyIssuerRestriction,
  type AuthenticatedApiKey,
} from './services/api-key-service.js';
import { registerApiKeysAdminRoutes } from './routes.js';
import type { AuditPort, PlatformLogger } from '@endora-commerce/platform/kernel';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';

/**
 * Composition root for the US7 surface — API keys + webhooks.
 * Returns a handle so other modules (e.g. catalog routes.api-key.ts) can
 * consume the api-key gate this builds.
 */

export interface IntegrationsModuleOptions {
  emFactory: () => EntityManager;
  requireAdmin: RequireAdminFactory;
  auditLogService: AuditPort;
  /**
   * Runs issuing and revoking a key as Commands (issue #2474), which record
   * each write's audit entry and name the acting admin themselves. Never run
   * by the gates: authenticating a key is not a Command.
   */
  commandBus: Pick<CommandBus, 'run'>;
  /**
   * `organizations`' and `customer_accounts`' published reads, which the
   * binding rules B3 and B4 decide on (feature 075, D-87). Both were raw SQL
   * against those modules' tables inside the service.
   */
  bindingPorts: ApiKeyBindingPorts;
  /**
   * `specs/202-product-visibility-rules/` (FR-098) — whether an issuer's product visibility is
   * restricted; such an administrator may not create a key. Required.
   */
  issuerRestriction: ApiKeyIssuerRestriction;
  /** The module's logger. */
  log: PlatformLogger;
  /**
   * Who the acting admin is, from the production actor (feature 080, T051).
   * Threaded through to the admin routes, which used to read
   * `request.testActor` — see `ApiKeysAdminDeps.resolveAdminUserId`.
   */
  resolveAdminUserId: (request: FastifyRequest) => string;
  /**
   * An administrator's effective permission codes, from `admin_roles`. The
   * admin routes refuse to issue a key with a scope its issuer does not hold.
   */
  listAdminPermissions: (adminUserId: string) => Promise<readonly string[]>;
}

/**
 * Feature 062 — the resolved binding `requireBoundApiKey` stashes on the
 * request for the distributor services.
 */
export interface ApiKeyRequestBinding {
  apiKeyId: string;
  scopes: string[];
  organizationId: string;
  salesChannelId: string;
  customerAccountId: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by `requireBoundApiKey` after a successful binding assertion. */
    apiKeyBinding?: ApiKeyRequestBinding;
  }
}

export interface IntegrationsModuleHandle {
  apiKeyService: ApiKeyService;
  /**
   * Pre-handler factory that authenticates a Bearer token via ApiKeyService
   * and gates on the requested scope. Used by api-key route surfaces (e.g.
   * the catalog by-sku upsert in routes.api-key.ts) — out-of-scope returns
   * 403 + an audit row tagging the api key (T220).
   */
  requireApiKey: (
    scope: string,
  ) => (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  /**
   * Feature 062 — distributor gate: authenticate → scope (audited 403,
   * unchanged) → binding assertion (403 `API_KEY_NOT_BOUND` + audit
   * `api_key.not_bound`) → stash the resolved binding on the request.
   */
  requireBoundApiKey: (
    scope: string,
  ) => (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
}

export function integrationsModule(options: IntegrationsModuleOptions): {
  plugin: (app: FastifyInstance) => Promise<void>;
  handle: IntegrationsModuleHandle;
} {
  const apiKeyService = new ApiKeyService(
    options.emFactory,
    options.bindingPorts,
    options.commandBus,
    options.issuerRestriction,
    options.log,
  );

  // Shared authenticate + scope assertion used by both gates.
  const resolveScopedKey = async (
    request: FastifyRequest,
    scope: string,
  ): Promise<AuthenticatedApiKey> => {
    const header = request.headers.authorization;
    if (!header?.startsWith('Bearer ')) {
      throw new HttpError(401, ERROR_CODES.UNAUTHORIZED, 'API key required.');
    }
    const token = header.slice('Bearer '.length).trim();
    const resolved = await apiKeyService.authenticate(token);
    if (!resolved) {
      throw new HttpError(401, ERROR_CODES.UNAUTHORIZED, 'API key is invalid or revoked.');
    }
    if (!resolved.scopes.includes(scope)) {
      // command-coverage-ignore: the gates' out-of-scope and not-bound refusals change no data and are recorded where each gate decides them.
      if (options.auditLogService) {
        await options.auditLogService.record({
          action: 'api_key.out_of_scope',
          objectType: 'api_key',
          objectId: resolved.apiKeyId,
          stateBefore: null,
          stateAfter: { attemptedScope: scope, grantedScopes: resolved.scopes },
        });
      }
      throw new HttpError(
        403,
        ERROR_CODES.API_KEY_OUT_OF_SCOPE,
        `API key lacks the required scope: ${scope}.`,
        // Issue #86 — the scope where a program can read it without cutting
        // it out of prose, and what lets the bundle sentence name it. Only
        // the scope this route requires: the scopes the key *does* hold go to
        // the audit row above, for the operator, and never into an answer to
        // whoever holds the token.
        { requiredScope: scope },
      );
    }
    return resolved;
  };

  const requireApiKey =
    (scope: string) => async (request: FastifyRequest): Promise<void> => {
      await resolveScopedKey(request, scope);
    };

  // Feature 062 — distributor gate (contracts/api-key-binding.md §4).
  const requireBoundApiKey =
    (scope: string) => async (request: FastifyRequest): Promise<void> => {
      const resolved = await resolveScopedKey(request, scope);
      if (
        !resolved.organizationId ||
        !resolved.salesChannelId ||
        !resolved.customerAccountId
      ) {
        if (options.auditLogService) {
          await options.auditLogService.record({
            action: 'api_key.not_bound',
            objectType: 'api_key',
            objectId: resolved.apiKeyId,
            stateBefore: null,
            stateAfter: { attemptedScope: scope },
          });
        }
        throw new HttpError(
          403,
          ERROR_CODES.API_KEY_NOT_BOUND,
          'This endpoint requires a distributor-bound API key.',
        );
      }
      request.apiKeyBinding = {
        apiKeyId: resolved.apiKeyId,
        scopes: resolved.scopes,
        organizationId: resolved.organizationId,
        salesChannelId: resolved.salesChannelId,
        customerAccountId: resolved.customerAccountId,
      };
    };

  return {
    handle: {
      apiKeyService,
      requireApiKey,
      requireBoundApiKey,
    },
    plugin: async (app) => {
      await registerApiKeysAdminRoutes(app, {
        apiKeyService,
        requireAdmin: options.requireAdmin,
        resolveAdminUserId: options.resolveAdminUserId,
        listAdminPermissions: options.listAdminPermissions,
      });
    },
  };
}
