import type { AuditReferenceRegistryPort } from '@endora-commerce/contracts';
import type { EntityManager } from '@mikro-orm/postgresql';
import { PromptActionRequest } from '../entities/prompt-action-request.entity.js';

/**
 * What a `prompt_action_request` audit row is called (issue #2585): its prompt, read from this
 * module's own table. An audit entry records no prompt (issue #2474).
 *
 * A request belongs to the administrator who submitted it, and the dashboard's Recent activity
 * card is shared. So the owner is part of the query: another reader, or none, gets no label, and
 * the card shows its fixed one. There is no link, because a request has no screen of its own.
 */
export function registerPromptActionAuditReferences(
  registry: AuditReferenceRegistryPort,
  emFactory: () => EntityManager,
): void {
  registry.register({
    ownerModuleId: 'prompt_actions',
    referenceType: 'prompt_action_request',
    resolve: async (ids, _language, reader) => {
      if (!reader) return [];
      const rows = await emFactory().find(
        PromptActionRequest,
        { id: { $in: [...ids] }, adminUserId: reader.adminUserId },
        { fields: ['id', 'prompt'] },
      );
      return rows.map((row) => ({ id: row.id, label: row.prompt, url: null }));
    },
  });
}
