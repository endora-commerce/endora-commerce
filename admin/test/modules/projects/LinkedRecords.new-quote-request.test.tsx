import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import type { ProjectDetail, ProjectLink } from '@endora-commerce/contracts';
import { expectNoAxeViolations } from '../../helpers/axe';
import { setMobileViewport } from '../../setup';
import { ORGANIZATION_ID, PROJECT_ID, detail, en, pl, renderProjects } from './projects-fixtures';

/**
 * *New quote request* on a Project (`specs/207-new-quote-entry-points/`, User
 * Story 1; FR-001 – FR-005, FR-008, FR-015, FR-020 – FR-022;
 * `contracts/entry-points.md` §3).
 *
 * The action sits in the Quote Requests group of the Project's linked records,
 * beside the picker, and is offered exactly when the picker is. It opens the
 * create screen of `quote_requests` with this Project as the origin, the
 * Project's one Organization as the branch, and the way back to this tab. On
 * return the group says the Quote Request is being linked, then that it is —
 * or that it was created but not linked, with a way to open it.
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

const { withReturnTo } = await import('@endora-commerce/admin-kit/lib');
const { LinkedRecordsTab } = await import(
  '../../../../packages/modules/projects/src/admin/pages/project-detail/tabs/LinkedRecordsTab'
);
const { manifest } = await import('@endora-commerce/mod-projects');

const LINKS_PATH = `/api/v1/admin/projects/${PROJECT_ID}/links`;
const SECOND_ORG = '00000000-0000-4000-8000-0000000000a2';
const NEW_QUOTE_ID = '00000000-0000-4000-8000-0000000207c3';
const RETURN_HERE = `/projects/${PROJECT_ID}?tab=links&created=quote_request`;

const WRITER = ['projects:read', 'projects:write', 'orders:read', 'rfqs:handle', 'crm:read'];
const EVERY_OWNER = ['projects', 'orders', 'quote_requests', 'crm'];

const QUOTE_KEYS = ['links.quote.create', 'links.quote.linking', 'links.quote.linked', 'links.quote.notLinked', 'links.quote.open'];

function newQuoteLink(): ProjectLink {
  return {
    id: '00000000-0000-4000-8000-0000000207d1',
    kind: 'quote_request',
    recordId: NEW_QUOTE_ID,
    available: true,
    number: 'Q-000207',
    status: 'Created from admin',
    href: `/quote-requests/${NEW_QUOTE_ID}`,
    linkedBy: null,
    linkedAt: '2026-12-09T10:00:00.000Z',
  };
}

/** What each read of the links answers, in order; the last one repeats. */
let reads: Array<ProjectLink[] | Promise<ProjectLink[]>>;

beforeEach(() => {
  setMobileViewport(false);
  getSpy.mockReset();
  reads = [[]];
  let index = 0;
  getSpy.mockImplementation((path: string) => {
    if (path === LINKS_PATH) {
      const answer = reads[Math.min(index, reads.length - 1)]!;
      index += 1;
      return Promise.resolve(answer).then((data) => ({ data }));
    }
    if (path.startsWith('/api/v1/admin/')) return Promise.resolve({ data: [] });
    return Promise.reject(new Error(`unexpected GET ${path}`));
  });
});

function project(overrides: Partial<ProjectDetail> = {}): ProjectDetail {
  return detail({ organizations: [{ id: ORGANIZATION_ID, name: 'Acme' }], ...overrides });
}

const linkReads = (): number => getSpy.mock.calls.filter(([path]) => path === LINKS_PATH).length;

async function renderTab(
  options: {
    project?: ProjectDetail;
    permissions?: readonly string[];
    present?: readonly string[];
    language?: 'en' | 'pl';
    search?: string;
    state?: unknown;
    reload?: () => Promise<void>;
  } = {},
): Promise<HTMLElement> {
  const view = renderProjects(
    <LinkedRecordsTab project={options.project ?? project()} onChange={vi.fn()} reload={options.reload ?? vi.fn(async () => {})} />,
    {
      path: `/projects/${PROJECT_ID}${options.search ?? '?tab=links'}`,
      permissions: options.permissions ?? WRITER,
      present: options.present ?? EVERY_OWNER,
      ...(options.language ? { language: options.language } : {}),
      ...(options.state === undefined ? {} : { state: options.state }),
    },
  );
  await screen.findByRole('heading', { name: (options.language === 'pl' ? pl : en)('links.group.order') });
  return view.container;
}

const group = (kind: 'order' | 'quote_request' | 'opportunity', language: 'en' | 'pl' = 'en'): HTMLElement =>
  screen.getByRole('heading', { name: (language === 'pl' ? pl : en)(`links.group.${kind}`) }).closest('section') as HTMLElement;

const createAction = (): HTMLElement | null => screen.queryByRole('link', { name: en('links.quote.create') });

const paramsOf = (link: HTMLElement): { path: string; params: URLSearchParams } => {
  const [path = '', query = ''] = (link.getAttribute('href') ?? '').split('?');
  return { path, params: new URLSearchParams(query) };
};

const arrival = { search: '?tab=links&created=quote_request', state: { createdDocument: { id: NEW_QUOTE_ID } } };

describe('New quote request — where it leads (FR-001, FR-002)', () => {
  it('opens the create screen with this Project as origin, its one Organization as branch, and the way back here', async () => {
    await renderTab();
    const action = await within(group('quote_request')).findByRole('link', { name: en('links.quote.create') });
    const { path, params } = paramsOf(action);
    expect(path).toBe('/quote-requests/new');
    expect(params.get('originType')).toBe('projects_project');
    expect(params.get('originId')).toBe(PROJECT_ID);
    expect(params.get('organizationId')).toBe(ORGANIZATION_ID);
    expect(params.get('returnTo')).toBe(RETURN_HERE);
    expect(params.has('customerAccountId')).toBe(false);
  });

  it('names no branch for a Project with two Organizations — the representative picks it', async () => {
    await renderTab({
      project: project({ organizations: [{ id: ORGANIZATION_ID, name: 'Acme' }, { id: SECOND_ORG, name: 'Beta' }] }),
    });
    const action = await within(group('quote_request')).findByRole('link', { name: en('links.quote.create') });
    const { params } = paramsOf(action);
    expect(params.has('organizationId')).toBe(false);
    expect(params.get('originId')).toBe(PROJECT_ID);
    expect(params.get('returnTo')).toBe(RETURN_HERE);
  });
});

describe('New quote request — who sees it (FR-003, FR-004, FR-015)', () => {
  it('is in the Quote Requests group, beside the picker, and in no other group (FR-005)', async () => {
    await renderTab();
    const quotes = group('quote_request');
    expect(await within(quotes).findByRole('link', { name: en('links.quote.create') })).toBeInTheDocument();
    expect(within(quotes).getByRole('button', { name: en('links.add.submit.quote_request') })).toBeInTheDocument();
    expect(within(group('order')).queryByRole('link', { name: en('links.quote.create') })).toBeNull();
    expect(within(group('opportunity')).queryByRole('link', { name: en('links.quote.create') })).toBeNull();
  });

  it('is not offered to a reader of the Project who may not write it', async () => {
    await renderTab({ project: project({ permissions: { canWrite: false, canConfigure: false } }) });
    expect(createAction()).toBeNull();
  });

  it('is not offered without rfqs:handle', async () => {
    await renderTab({ permissions: WRITER.filter((code) => code !== 'rfqs:handle') });
    expect(createAction()).toBeNull();
  });

  it('is not offered while quote_requests is off, and nothing is asked of it', async () => {
    await renderTab({ present: EVERY_OWNER.filter((id) => id !== 'quote_requests') });
    expect(createAction()).toBeNull();
    expect(getSpy.mock.calls.some(([path]) => String(path).startsWith('/api/v1/admin/quote-requests'))).toBe(false);
  });

  it('is not offered on an internal Project (no Organization)', async () => {
    await renderTab({ project: project({ organizations: [] }) });
    expect(createAction()).toBeNull();
  });
});

describe('coming back from the create screen (FR-008)', () => {
  it('says the Quote Request is linked when the first read finds it, and tells the page once', async () => {
    reads = [[newQuoteLink()]];
    const reload = vi.fn(async () => {});
    await renderTab({ ...arrival, reload });
    const quotes = group('quote_request');
    expect(await within(quotes).findByText(en('links.quote.linked', { number: 'Q-000207' }))).toBeInTheDocument();
    expect(linkReads()).toBe(1);
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  });

  it('says it is being linked, reads again, then says it is linked', async () => {
    // The read that finds the link is held open, so the transient "linking"
    // sentence is asserted while it is certainly on screen.
    let releaseLink!: () => void;
    const linkedRead = new Promise<ProjectLink[]>((resolve) => {
      releaseLink = () => resolve([newQuoteLink()]);
    });
    reads = [[], linkedRead];
    const reload = vi.fn(async () => {});
    await renderTab({ ...arrival, reload });
    const quotes = group('quote_request');
    expect(await within(quotes).findByText(en('links.quote.linking'))).toBeInTheDocument();
    await waitFor(() => expect(linkReads()).toBe(2), { timeout: 2000 });
    releaseLink();
    expect(
      await within(quotes).findByText(en('links.quote.linked', { number: 'Q-000207' }), undefined, { timeout: 4000 }),
    ).toBeInTheDocument();
    expect(within(quotes).queryByText(en('links.quote.linking'))).toBeNull();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('says it was created but not linked when the link never comes, with a way to open it', async () => {
    reads = [[]];
    const reload = vi.fn(async () => {});
    await renderTab({ ...arrival, reload });
    const quotes = group('quote_request');
    expect(await within(quotes).findByText(en('links.quote.notLinked'), undefined, { timeout: 9000 })).toBeInTheDocument();
    expect(within(quotes).getByRole('link', { name: en('links.quote.open') })).toHaveAttribute(
      'href',
      withReturnTo(`/quote-requests/${NEW_QUOTE_ID}`, RETURN_HERE),
    );
    // The first read and one per pause: [300, 700, 1500, 3000].
    expect(linkReads()).toBe(5);
    expect(reload).not.toHaveBeenCalled();
  }, 12_000);

  it('says it beside the action, in a status region that is mounted empty on an ordinary visit', async () => {
    await renderTab();
    const action = await within(group('quote_request')).findByRole('link', { name: en('links.quote.create') });
    const region = action.parentElement?.querySelector<HTMLElement>(':scope > [role="status"]');
    if (!region) throw new Error('no status region beside "New quote request"');
    expect(region).toBeEmptyDOMElement();
    // Empty, it is visually hidden but mounted: no blank line under the group.
    expect(region.className).toContain('empty:sr-only');
  });

  it('says nothing without the marker, even with a created id handed over', async () => {
    await renderTab({ state: { createdDocument: { id: NEW_QUOTE_ID } } });
    await within(group('quote_request')).findByRole('link', { name: en('links.quote.create') });
    for (const key of ['links.quote.linking', 'links.quote.notLinked']) {
      expect(screen.queryByText(en(key))).toBeNull();
    }
    expect(linkReads()).toBe(1);
  });

  it('says nothing with the marker but no created id handed over', async () => {
    await renderTab({ search: arrival.search });
    await within(group('quote_request')).findByRole('link', { name: en('links.quote.create') });
    expect(screen.queryByText(en('links.quote.linking'))).toBeNull();
    expect(linkReads()).toBe(1);
  });

  it('has no axe violations with the notice showing', async () => {
    reads = [[newQuoteLink()]];
    const container = await renderTab(arrival);
    await within(group('quote_request')).findByText(en('links.quote.linked', { number: 'Q-000207' }));
    await expectNoAxeViolations(container);
  });
});

describe('coming back after the rights were lost (spec edge case: "Rights lost between opening the form and saving")', () => {
  // The spec says the Quote Request is created and "the notice says not linked".
  // The notice is mounted whenever quote_requests is present, not only where the
  // action is offered: whoever comes back from the create screen is told.
  it('still says it was created but not linked when the Project is no longer writable by the representative', async () => {
    reads = [[]];
    await renderTab({ ...arrival, project: project({ permissions: { canWrite: false, canConfigure: false } }) });
    const quotes = group('quote_request');
    expect(await within(quotes).findByText(en('links.quote.notLinked'), undefined, { timeout: 9000 })).toBeInTheDocument();
    expect(createAction()).toBeNull();
    expect(within(quotes).getByRole('link', { name: en('links.quote.open') })).toHaveAttribute(
      'href',
      withReturnTo(`/quote-requests/${NEW_QUOTE_ID}`, RETURN_HERE),
    );
  }, 12_000);

  it('still says it was created but not linked when rfqs:handle is gone, and offers no way to open it', async () => {
    reads = [[]];
    await renderTab({ ...arrival, permissions: WRITER.filter((code) => code !== 'rfqs:handle') });
    const quotes = group('quote_request');
    expect(await within(quotes).findByText(en('links.quote.notLinked'), undefined, { timeout: 9000 })).toBeInTheDocument();
    // Opening it would only meet a refusal: the detail asks for rfqs:handle.
    expect(within(quotes).queryByRole('link', { name: en('links.quote.open') })).toBeNull();
    expect(createAction()).toBeNull();
  }, 12_000);

  it('issue #3238 — with rfqs:read in place of rfqs:handle, offers the way to open it but not the action', async () => {
    reads = [[]];
    await renderTab({ ...arrival, permissions: [...WRITER.filter((code) => code !== 'rfqs:handle'), 'rfqs:read'] });
    const quotes = group('quote_request');
    expect(await within(quotes).findByText(en('links.quote.notLinked'), undefined, { timeout: 9000 })).toBeInTheDocument();
    // The detail opens to rfqs:read; creating and linking still ask for rfqs:handle.
    expect(within(quotes).getByRole('link', { name: en('links.quote.open') })).toBeInTheDocument();
    expect(createAction()).toBeNull();
    expect(within(quotes).queryByLabelText(en('links.add.record.quote_request'))).toBeNull();
  }, 12_000);

  it('still says it was created but not linked when the Project was merged into another meanwhile', async () => {
    reads = [[]];
    await renderTab({
      ...arrival,
      project: project({
        mergedIntoProjectId: '00000000-0000-4000-8000-0000000207e1',
        permissions: { canWrite: false, canConfigure: false },
      }),
    });
    const quotes = group('quote_request');
    expect(await within(quotes).findByText(en('links.quote.notLinked'), undefined, { timeout: 9000 })).toBeInTheDocument();
    expect(createAction()).toBeNull();
  }, 12_000);

  it('says nothing while quote_requests is off, even on the way back', async () => {
    await renderTab({ ...arrival, present: EVERY_OWNER.filter((id) => id !== 'quote_requests') });
    expect(screen.queryByText(en('links.quote.linking'))).toBeNull();
    expect(linkReads()).toBe(1);
  });
});

describe('the id handed back is checked before it is used (security I-3)', () => {
  it('ignores a created id that is not a UUID: no notice, no read again, no link built from it', async () => {
    reads = [[]];
    const container = await renderTab({ ...arrival, state: { createdDocument: { id: '../../admin-users/x' } } });
    await within(group('quote_request')).findByRole('link', { name: en('links.quote.create') });
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(screen.queryByText(en('links.quote.linking'))).toBeNull();
    expect(linkReads()).toBe(1);
    expect(container.querySelector('a[href*="admin-users"]')).toBeNull();
  });
});

describe('language (FR-021)', () => {
  it('ships every key in English and Polish, the Polish translated', () => {
    for (const key of QUOTE_KEYS) {
      expect(en(key), `en:${key}`).toBeTruthy();
      expect(pl(key), `pl:${key}`).toBeTruthy();
      expect(pl(key), `pl:${key}`).not.toBe(en(key));
    }
    expect(en('links.quote.linked')).toContain('{number}');
    expect(pl('links.quote.linked')).toContain('{number}');
  });

  it('renders the action in Polish', async () => {
    await renderTab({ language: 'pl' });
    expect(
      await within(group('quote_request', 'pl')).findByRole('link', { name: pl('links.quote.create') }),
    ).toBeInTheDocument();
  });
});

describe('no new permission, no new palette action (FR-020, FR-022)', () => {
  it('declares the permission codes it declared before this feature', () => {
    expect(manifest.permissions?.map((permission) => permission.code)).toEqual([
      'projects:read',
      'projects:write',
      'projects:see_all',
      'projects:configure',
      'projects:analytics',
      'projects:merge',
    ]);
  });

  it('declares the palette actions it declared before this feature, and the one spec 223 adds', () => {
    expect(manifest.actions?.map((action) => action.id)).toEqual([
      'open-projects',
      'new-project',
      'open-project-templates',
      'open-project-analytics',
      'open-project-roles',
      'open-project-loss-reasons',
      // `specs/223-project-value-and-parties/` FR-026: the Organization roles screen.
      'open-project-organization-roles',
      'merge-projects',
      'open-project-merges',
    ]);
  });
});
