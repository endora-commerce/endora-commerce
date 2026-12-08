import type { FastifyInstance, FastifyRequest } from 'fastify';
import { MeilisearchError } from 'meilisearch';
import {
  ERROR_CODES,
  LlmToggleRequestSchema,
  type SettingsAdminAuditContext,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { LlmToggleService } from './services/llm-toggle.service.js';
import type { SearchReindexWorker } from './services/search-reindex-worker.js';
import { SearchIndexBusy } from './services/search-index-sync.js';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';

/**
 * Admin HTTP surface — feature 006 / US2 (T025).
 *
 * Mounts under `/api/v1/admin/search/*`:
 *   - POST /llm/toggle — flip `search.llm.enabled` on/off with cross-
 *     setting validation. Refuses to enable for any channel whose
 *     embedder.* triplet is incomplete (FR-011).
 *
 * The three embedder.* values themselves are still saved through the
 * generic Settings admin route (`PUT /api/v1/admin/settings/:code/value`).
 * That keeps the per-field audit trail intact while the toggle remains
 * the single guarded entry point for `enabled`.
 */

export interface SearchAdminDeps {
  llmToggleService: LlmToggleService;
  /** Backs the manual "Reindex now" admin action. */
  reindexWorker: SearchReindexWorker;
  requireAdmin: RequireAdminFactory;
  /** Resolves the audit actor from the request; mirrors Settings' shape. */
  resolveAdminAuditContext?: (req: FastifyRequest) => SettingsAdminAuditContext;
}

export async function registerSearchAdminRoutes(
  app: FastifyInstance,
  deps: SearchAdminDeps,
): Promise<void> {
  const { llmToggleService, reindexWorker, requireAdmin, resolveAdminAuditContext } = deps;

  // Manual full Meilisearch reindex — the on-demand equivalent of the
  // periodic `search.reindex_interval_minutes` sweep. Runs synchronously and
  // returns a per-run summary. Gated by the existing `search:write`
  // permission (no new permission code introduced).
  app.post(
    '/api/v1/admin/search/reindex',
    { preHandler: requireAdmin('search:write') },
    async (_request, reply) => {
      let result: Awaited<ReturnType<SearchReindexWorker['reindex']>>;
      try {
        result = await reindexWorker.reindex();
      } catch (err) {
        // The engine is down, or it is up and refusing us (a rejected API key,
        // say). Either way the reindex did not happen *because of the search
        // backend*, and the operator is the one caller who can act on that —
        // so they get the code the storefront's suggest route already answers
        // a buyer with, and the client's own message, which names the address
        // or the refusal. Every error the Meilisearch client raises derives
        // from this one class; anything else (the database, a defect here)
        // is not this condition and stays a 500.
        // Spec 202 (review checkpoint 4, W3): the index-sync drain held the index lease for the
        // whole wait. Nothing was written; the same "try again" a buyer's search gets.
        if (err instanceof SearchIndexBusy) {
          throw new HttpError(
            503,
            ERROR_CODES.SEARCH_BACKEND_UNAVAILABLE,
            'The search index is being updated; nothing was reindexed. Try again in a minute.',
          );
        }
        if (err instanceof Error && err.name === 'SearchIndexLeaseLost') {
          throw new HttpError(
            503,
            ERROR_CODES.SEARCH_BACKEND_UNAVAILABLE,
            'The reindex stopped part-way because the search index was being updated at the same time. Run it again.',
          );
        }
        if (err instanceof MeilisearchError) {
          throw new HttpError(
            503,
            ERROR_CODES.SEARCH_BACKEND_UNAVAILABLE,
            `The search backend is unavailable: ${err.message}`,
          );
        }
        throw err;
      }
      return reply.send(result);
    },
  );

  app.post(
    '/api/v1/admin/search/llm/toggle',
    { preHandler: requireAdmin('search:write') },
    async (request) => {
      const body = LlmToggleRequestSchema.parse(request.body);
      const actor: SettingsAdminAuditContext = resolveAdminAuditContext
        ? resolveAdminAuditContext(request)
        : { actorAdminUserId: null };
      const result = await llmToggleService.toggle({
        enabled: body.enabled,
        ...(body.salesChannelCodes !== undefined
          ? { salesChannelCodes: body.salesChannelCodes }
          : {}),
        expectedVersion: body.expectedVersion ?? null,
        actor,
      });
      return {
        code: 'search.llm.enabled' as const,
        enabled: result.enabled,
        newVersion: result.newVersion,
        appliedChannelIds: result.appliedChannelIds,
      };
    },
  );
}
