import type { ProjectDetail } from '@endora-commerce/contracts';

/**
 * *New quote request* on a Project (`specs/207-new-quote-entry-points/`
 * `contracts/entry-points.md` §3) — the address of `quote_requests`' create
 * screen, opened from here.
 *
 * Pure: no React, no backend import. The backend's subscriber answers the same
 * origin type from `src/backend/services/quote-request-origin-link-service.ts`;
 * a test there imports this file and holds the two equal.
 */

/** The `origin.type` this module's subscriber answers to; `quote_requests` hands it on unread. */
export const PROJECT_ORIGIN_TYPE = 'projects_project';

/** The marker this module puts in its own return address, so the Quote Requests group answers. */
export const CREATED_QUOTE_REQUEST = 'quote_request';

/** The query parameter the marker travels in. */
export const CREATED_PARAM = 'created';

/** The Project's *Linked records* tab, marked as the way back from a create. */
export function quoteRequestReturnTo(projectId: string): string {
  return `/projects/${projectId}?tab=links&${CREATED_PARAM}=${CREATED_QUOTE_REQUEST}`;
}

/**
 * Where *New quote request* leads for `project`: the Project as origin, its
 * Organization as the branch when it has exactly one (none otherwise — the
 * representative picks it), and the way back to its *Linked records* tab.
 */
export function newQuoteRequestHref(project: Pick<ProjectDetail, 'id' | 'organizations'>): string {
  const params = new URLSearchParams({ originType: PROJECT_ORIGIN_TYPE, originId: project.id });
  const [only, ...others] = project.organizations;
  if (only && others.length === 0) params.set('organizationId', only.id);
  params.set('returnTo', quoteRequestReturnTo(project.id));
  return `/quote-requests/new?${params.toString()}`;
}
