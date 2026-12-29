import { describe, expect, it } from 'vitest';

import {
  CREATED_PARAM,
  CREATED_QUOTE_REQUEST,
  newQuoteRequestHref,
  PROJECT_ORIGIN_TYPE,
} from './quote-request-origin.js';

/**
 * *New quote request* on a Project (`specs/207-new-quote-entry-points/`
 * `contracts/entry-points.md` §3), the admin's half.
 *
 * The backend's subscriber keeps its own copy of the origin type, pinned to the
 * same literal by `src/backend/services/quote-request-origin-link-service.test.ts`.
 * Each layer pins its own copy, so neither test imports the other layer's code
 * (`module-composition.md` § *Backend, admin and the neutral layers*).
 */

describe('the Project as a quote request origin', () => {
  it('sends the origin type projects_project — the word the backend answers to (research R-03)', () => {
    expect(PROJECT_ORIGIN_TYPE).toBe('projects_project');
  });

  it('leads to the create screen with the Project as origin and the way back to its links tab', () => {
    const href = newQuoteRequestHref({
      id: 'p-1',
      organizations: [{ id: 'o-1', name: 'Acme' }],
    });
    const url = new URL(href, 'https://admin.example');
    expect(url.pathname).toBe('/quote-requests/new');
    expect(url.searchParams.get('originType')).toBe('projects_project');
    expect(url.searchParams.get('originId')).toBe('p-1');
    expect(url.searchParams.get('organizationId')).toBe('o-1');
    expect(url.searchParams.get('returnTo')).toBe(`/projects/p-1?tab=links&${CREATED_PARAM}=${CREATED_QUOTE_REQUEST}`);
  });
});
