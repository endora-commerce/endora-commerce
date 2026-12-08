import type { EntityManager } from '@mikro-orm/postgresql';
import type { Command } from '@endora-commerce/platform/commands';
import { ApiKey } from '../entities/api-key.entity.js';

/**
 * `api_key.revoke`, run because the key's service account was withdrawn.
 *
 * A bound key acts as its customer account, so blocking, deleting or
 * anonymising that account revokes it (`customer_account.blocked.v1`,
 * `.deleted.v1`, `.anonymized.v1`). The action is the operator's own revoke, so
 * a key's history reads one way whoever revoked it; `revokedBecause` says why.
 * Unblocking or restoring the account does not undo it, and nothing here is
 * reversible: a new key has to be issued.
 *
 * Idempotent: a key that is no longer active records nothing. `ApiKey` is a
 * platform-global record, so its id and status codes are what the entry holds.
 */
export type ApiKeyWithdrawalReason = 'service_account_blocked' | 'service_account_removed';

export const API_KEY_REVOKE_ACTION = 'api_key.revoke';

export function makeRevokeKeyForWithdrawnAccountCommand(input: {
  readonly apiKeyId: string;
  readonly reason: ApiKeyWithdrawalReason;
}): Command<boolean> {
  return {
    action: API_KEY_REVOKE_ACTION,
    objectType: 'api_key',
    objectId: input.apiKeyId,
    run: async ({ em }) => {
      const key = await em.findOne(ApiKey, { id: input.apiKeyId });
      if (!key || key.status !== 'active') return { result: false, skipAudit: true };
      key.status = 'revoked';
      key.revokedAt = new Date();
      await em.flush();
      return {
        result: true,
        before: { status: 'active' },
        after: { status: 'revoked', revokedBecause: input.reason },
      };
    },
  };
}

/** The ids of the active keys bound to `customerAccountId`, in a stable order. */
export async function activeKeyIdsBoundTo(em: EntityManager, customerAccountId: string): Promise<string[]> {
  const rows = await em.find(
    ApiKey,
    { customerAccountId, status: 'active' },
    { fields: ['id'], orderBy: { id: 'asc' } },
  );
  return rows.map((row) => row.id);
}
