import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, screen, waitFor } from '@testing-library/react';
import { AdminZone } from '@endora-commerce/admin-kit/zones';
import { PROJECT_ID, detail, en, renderProjects } from './projects-fixtures';

/**
 * *New quote request* on a Project opens the quote request create screen with
 * the Project as its origin. `projects` names that Project there, through
 * `quote_request.create.origin`, so the representative sees where the request
 * will be linked before it exists. Any other origin type is not its own, and a
 * Project it cannot read is not said at all: the screen is then the one
 * without the line.
 */

const getSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: vi.fn(),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

const { ApiError } = await import('@endora-commerce/admin-kit/lib');
const projects = await import('@endora-commerce/mod-projects/admin');
const REGISTRY = [{ moduleId: 'projects', contributions: projects.contributions }];

let answer: () => Promise<unknown>;

function renderOrigin(
  originType: string,
  options: { permissions?: readonly string[]; present?: readonly string[] } = {},
): HTMLElement {
  cleanup();
  const { container } = renderProjects(
    <AdminZone name="quote_request.create.origin" props={{ originType, originId: PROJECT_ID }} chrome="card" />,
    {
      permissions: options.permissions ?? ['projects:read'],
      present: options.present ?? ['projects'],
      contributions: REGISTRY,
    },
  );
  return container;
}

beforeEach(() => {
  getSpy.mockReset();
  answer = () => Promise.resolve({ data: detail({ number: 'PRJ-000042', title: 'Warehouse fit-out' }) });
  getSpy.mockImplementation((path: string) =>
    path === `/api/v1/admin/projects/${PROJECT_ID}` ? answer() : Promise.reject(new Error(`unexpected GET ${path}`)),
  );
});

const { QuoteRequestCreateOrigin } = await import(
  '../../../../packages/modules/projects/src/admin/zones/QuoteRequestCreateOrigin'
);

const SAID = en('createOrigin.quoteRequest', { number: 'PRJ-000042', title: 'Warehouse fit-out' });

/** The component itself, without the zone's lazy chunk: an empty render then means it rendered nothing. */
function renderDirect(originType: string): HTMLElement {
  cleanup();
  const { container } = renderProjects(<QuoteRequestCreateOrigin originType={originType} originId={PROJECT_ID} />, {
    permissions: ['projects:read'],
    present: ['projects'],
  });
  return container;
}

describe('projects names the Project a new quote request comes from', () => {
  it('says the Project by its number and title, through the zone', async () => {
    renderOrigin('projects_project');
    expect(await screen.findByText(SAID)).toBeTruthy();
    expect(getSpy).toHaveBeenCalledWith(`/api/v1/admin/projects/${PROJECT_ID}`);
  });

  it('says nothing, and reads nothing, for an origin that is not a Project', async () => {
    const container = renderDirect('crm_opportunity');
    await act(async () => {});
    expect(getSpy).not.toHaveBeenCalled();
    expect(container.textContent).toBe('');
  });

  it.each([403, 404, 500])('says nothing when the Project cannot be read (%i)', async (status) => {
    answer = () => Promise.reject(new ApiError(status, { error: { code: 'PROJECT_NOT_FOUND', message: 'Project not found.' } }));
    const container = renderDirect('projects_project');
    await waitFor(() => expect(getSpy).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(container.textContent).toBe('');
  });

  it.each([
    ['a reader without projects:read', { permissions: [] as string[] }],
    ['projects switched off', { present: [] as string[] }],
  ])('is not there for %s', async (_case, options) => {
    // The chunk is loaded first, so an empty zone below is the filter, not a chunk in flight.
    renderOrigin('projects_project');
    expect(await screen.findByText(SAID)).toBeTruthy();
    getSpy.mockClear();
    const container = renderOrigin('projects_project', options);
    await act(async () => {});
    expect(container.textContent).toBe('');
    expect(getSpy).not.toHaveBeenCalled();
  });
});
