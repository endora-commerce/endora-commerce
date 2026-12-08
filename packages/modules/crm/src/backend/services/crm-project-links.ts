import type { ProjectCommandPort, ProjectReadPort } from '@endora-commerce/contracts';
import { effectiveState } from '@endora-commerce/platform/kernel';

/**
 * A quote's Opportunity follows the quote's Project (`specs/203-quote-led-crm/` research R-08,
 * FR-015, FR-019): through `projects`' own ports, read and command. `projects` is
 * operator-switchable and this module only degrades without it (the manifest's
 * `degrades-without` edges): every caller asks {@link CrmProjectLinks.isPresent} first, and
 * nothing here or in a caller catches a closed gate as a signal.
 *
 * A function rather than an object literal at the composition site, for `check:port-catches`.
 */
export interface CrmProjectLinks {
  isPresent(): boolean;
  /** The Project holding `quote_request`/`id`, if the caller may see it. Only while present. */
  projectOfQuote(quoteRequestId: string): Promise<string | null>;
  /** The link holding the Opportunity, if any. Only while present. */
  linkOfOpportunity(opportunityId: string): Promise<{ projectId: string; linkId: string } | null>;
  /** Links the Opportunity to the Project. Only while present. */
  linkOpportunity(projectId: string, opportunityId: string): Promise<void>;
  /** Removes a link. Only while present. */
  unlink(projectId: string, linkId: string): Promise<void>;
}

export function createCrmProjectLinks(read: ProjectReadPort, command: ProjectCommandPort): CrmProjectLinks {
  return {
    isPresent: () => effectiveState.isPresent('projects'),
    projectOfQuote: async (quoteRequestId) => (await read.findByRecord('quote_request', quoteRequestId))?.id ?? null,
    linkOfOpportunity: (opportunityId) => read.findLinkByRecord('opportunity', opportunityId),
    linkOpportunity: async (projectId, opportunityId) => {
      await command.link(projectId, { kind: 'opportunity', recordId: opportunityId }, { source: 'crm' });
    },
    unlink: (projectId, linkId) => command.unlink(projectId, linkId, { source: 'crm' }),
  };
}
