import type { ProjectCommandPort, ProjectReadPort } from '@endora-commerce/contracts';
import { effectiveState } from '@endora-commerce/platform/kernel';

/**
 * A quote's Opportunity follows the quote's Project (`specs/209-quote-led-crm/` research R-08,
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

/**
 * `specs/209-quote-led-crm/` research R-08 — a quote's Opportunity sits in its quote's Project:
 * linked when the quote is, moved when the quote moved, unlinked when the quote left. Answers
 * what it did. Only while `projects` is present.
 */
export async function followQuoteProject(
  links: CrmProjectLinks,
  pair: { readonly quoteRequestId: string; readonly opportunityId: string },
): Promise<'linked' | 'moved' | 'unlinked' | 'unchanged'> {
  if (!links.isPresent()) return 'unchanged';
  const projectId = await links.projectOfQuote(pair.quoteRequestId);
  const link = await links.linkOfOpportunity(pair.opportunityId);
  if (projectId === null) {
    if (!link) return 'unchanged';
    await links.unlink(link.projectId, link.linkId);
    return 'unlinked';
  }
  if (link?.projectId === projectId) return 'unchanged';
  if (link) await links.unlink(link.projectId, link.linkId);
  await links.linkOpportunity(projectId, pair.opportunityId);
  return link ? 'moved' : 'linked';
}
