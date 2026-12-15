import { createHash, randomBytes } from 'crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { ApiKeyBinding } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { ApiKey } from '../entities/api-key.entity.js';
import { API_KEY_REVOKE_ACTION } from './api-key-revoke-for-withdrawn-account.command.js';

/**
 * The operator's API key Commands (issue #2474, Constitution XIII).
 * `POST /api/v1/admin/api-keys` runs `api_key.create` and `DELETE
 * /api/v1/admin/api-keys/:id` runs `api_key.revoke`; the Command Bus records
 * each write's one audit entry, with the actor it derives from the request, in
 * the write's own transaction.
 *
 * The action names, the object and the recorded state are the ones the service
 * wrote by hand before. An `ApiKey` is `@GlobalEntity` — platform configuration
 * — so its entry may carry values (`specs/conventions/audit-state.md` §5): the
 * name, the scopes, the binding's ids and the expiry. The bearer token is
 * minted inside `api_key.create`, and neither it, its hash nor its last four
 * characters are named by any state below.
 */
export const API_KEY_CREATE_ACTION = 'api_key.create';
export const API_KEY_OBJECT_TYPE = 'api_key';

/** Every issued bearer token starts with it; `authenticate` refuses anything else unread. */
export const API_KEY_TOKEN_PREFIX = 'sk_live_';

/** A key as `api_key.create` issues it; the scopes are already held by its issuer. */
export interface ApiKeyCreateValues {
  name: string;
  scopes: string[];
  binding?: ApiKeyBinding;
  expiresAt?: Date;
  createdByAdminUserId?: string;
}

export interface ApiKeyCreateDeps {
  /**
   * The binding rules B1–B5, judged on the Command's own `em`. A refusal is
   * thrown inside the Command, so nothing is written or recorded.
   */
  validate(em: EntityManager, values: ApiKeyCreateValues): Promise<void>;
}

export interface CreatedApiKey {
  apiKey: ApiKey;
  /** Raw bearer token. Returned exactly once, and never recorded. */
  bearerToken: string;
}

/**
 * `api_key.create` — issues a key with a freshly minted `sk_live_` token and
 * stores only its sha256 hash and last four characters.
 *
 * @param rowId the new key's id, chosen before the Command runs so the entry is
 *   recorded against it.
 */
export function makeCreateApiKeyCommand(
  deps: ApiKeyCreateDeps,
  values: ApiKeyCreateValues,
  rowId: string,
): Command<CreatedApiKey> {
  return {
    action: API_KEY_CREATE_ACTION,
    objectType: API_KEY_OBJECT_TYPE,
    objectId: rowId,
    run: async ({ em }) => {
      await deps.validate(em, values);
      const bearerToken = `${API_KEY_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
      const apiKey = em.create(ApiKey, {
        id: rowId,
        name: values.name,
        keyHash: sha256Hex(bearerToken),
        lastFour: bearerToken.slice(-4),
        scopes: values.scopes,
        ...(values.binding
          ? {
              organizationId: values.binding.organizationId,
              salesChannelId: values.binding.salesChannelId,
              customerAccountId: values.binding.customerAccountId,
            }
          : {}),
        ...(values.expiresAt !== undefined ? { expiresAt: values.expiresAt } : {}),
        ...(values.createdByAdminUserId !== undefined
          ? { createdByAdminUserId: values.createdByAdminUserId }
          : {}),
      });
      em.persist(apiKey);
      await em.flush();
      return {
        result: { apiKey, bearerToken },
        before: null,
        after: {
          name: apiKey.name,
          scopes: apiKey.scopes,
          binding: values.binding
            ? {
                organizationId: values.binding.organizationId,
                salesChannelId: values.binding.salesChannelId,
                customerAccountId: values.binding.customerAccountId,
              }
            : null,
          expiresAt: values.expiresAt?.toISOString() ?? null,
        },
      };
    },
  };
}

/**
 * `api_key.revoke`, run by an operator — marks the key revoked. An unknown key
 * is refused inside the Command (404), so a refusal writes and records nothing.
 * The withdrawn-account revoke shares the action and records why instead.
 */
export function makeRevokeApiKeyCommand(deps: { notFound(): Error }, apiKeyId: string): Command<void> {
  return {
    action: API_KEY_REVOKE_ACTION,
    objectType: API_KEY_OBJECT_TYPE,
    objectId: apiKeyId,
    run: async ({ em }) => {
      const apiKey = await em.findOne(ApiKey, { id: apiKeyId });
      if (!apiKey) throw deps.notFound();
      apiKey.status = 'revoked';
      apiKey.revokedAt = new Date();
      await em.flush();
      return { result: undefined, before: { name: apiKey.name }, after: null };
    },
  };
}

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}
