import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { UrlRedirectNotFoundPath } from '../entities/url-redirect-not-found-path.entity.js';

/**
 * The operator's writes on the not-found log (`specs/213-url-redirects/` research R-10, R-15;
 * FR-034, FR-040): `url_redirect.not_found.dismiss`, and the resolution of an entry by the rule
 * created from it, which `url_redirect.create` performs in its own transaction
 * ({@link resolveNotFoundEntry}). The counts the storefront reports are telemetry and written
 * outside the Command Bus (`services/not-found-log.ts`).
 *
 * An entry is platform-global operational state — a path and its counts, nothing about a visitor —
 * so its values may be recorded in the audit entry (`specs/conventions/audit-state.md`).
 */

/** An entry's audit projection: the path and its markers, never the counters. */
function entryAuditState(entry: UrlRedirectNotFoundPath): Record<string, unknown> {
  return {
    id: entry.id,
    salesChannelId: entry.salesChannelId,
    path: entry.path,
    dismissedAt: entry.dismissedAt === null || entry.dismissedAt === undefined ? null : entry.dismissedAt.toISOString(),
    resolvedRuleId: entry.resolvedRuleId ?? null,
  };
}

export interface DismissNotFoundInput {
  readonly id: string;
}

/** Hides an entry from the open list; a dismissed path keeps counting, shown only when asked for. */
export function makeDismissNotFoundCommand(input: DismissNotFoundInput): Command<UrlRedirectNotFoundPath> {
  return {
    action: 'url_redirect.not_found.dismiss',
    objectType: 'url_redirect_not_found_path',
    objectId: input.id,
    run: async ({ em }) => {
      const entry = await em.findOne(UrlRedirectNotFoundPath, { id: input.id });
      if (entry === null) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'This not-found entry does not exist.', { notFoundEntryId: input.id });
      }
      const before = entryAuditState(entry);
      if (entry.dismissedAt === null || entry.dismissedAt === undefined) {
        entry.dismissedAt = new Date();
        await em.flush();
      }
      return { result: entry, before, after: entryAuditState(entry) };
    },
  };
}

/**
 * The refusal for a `notFoundEntryId` that names no entry, or an entry on a channel the rule does not
 * cover: the platform's `400 VALIDATION_FAILED`, naming the field (T137, review N7).
 */
export function notFoundEntryRefusal(entryId: string): HttpError {
  return new HttpError(400, ERROR_CODES.VALIDATION_FAILED, 'The not-found entry does not exist on this sales channel.', {
    field: 'notFoundEntryId',
    notFoundEntryId: entryId,
  });
}

/** The entry a rule on `salesChannelId` (`null`: every channel) may be created from, or the refusal. */
export async function findNotFoundEntry(em: EntityManager, entryId: string, salesChannelId: string | null): Promise<UrlRedirectNotFoundPath> {
  const entry = await em.findOne(UrlRedirectNotFoundPath, { id: entryId });
  if (entry === null || (salesChannelId !== null && entry.salesChannelId !== salesChannelId)) throw notFoundEntryRefusal(entryId);
  return entry;
}

/** Marks the entry resolved by `ruleId`, on the rule's own transaction (research R-10). */
export async function resolveNotFoundEntry(em: EntityManager, entryId: string, salesChannelId: string | null, ruleId: string): Promise<void> {
  const entry = await findNotFoundEntry(em, entryId, salesChannelId);
  entry.resolvedRuleId = ruleId;
}
