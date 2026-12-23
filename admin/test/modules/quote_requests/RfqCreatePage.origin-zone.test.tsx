import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { zoneComponent, type AdminContributions } from '@endora-commerce/admin-kit/contributions';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { organizationSalesChannelsAnswer } from '../../helpers/organization-sales-channels';

/**
 * The create-quote-request screen opened from another record names that record
 * through the `quote_request.create.origin` zone: the screen hands the origin
 * on unread, and the module that owns the origin type says what it is. Opened
 * from nowhere, the zone is not mounted at all.
 */

const getSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: (...a: unknown[]) => getSpy(...a),
      post: vi.fn(() => Promise.resolve({ data: [] })),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

const { RfqCreatePage } = await import(
  '../../../../packages/modules/quote_requests/src/admin/pages/RfqCreatePage'
);

const ORIGIN_ID = '00000000-0000-4000-8000-0000000000b1';

function OriginProbe({ originType, originId }: { originType: string; originId: string }): ReactNode {
  return <p>{`origin ${originType} ${originId}`}</p>;
}

/** The probe's chunk factory: called only once the zone is mounted with the contribution in it. */
const loadProbe = vi.fn(() => Promise.resolve({ default: OriginProbe }));

const PROBE: AdminContributions = {
  zones: [
    zoneComponent('quote_request.create.origin', loadProbe, {
      weight: 100,
      requiredPermission: 'probe:read',
    }),
  ],
};

beforeEach(() => {
  cleanup();
  getSpy.mockReset();
  loadProbe.mockClear();
  getSpy.mockImplementation((path: string) => organizationSalesChannelsAnswer(path) ?? Promise.resolve({ data: [] }));
});

function renderPage(query: string): void {
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[`/quote-requests/new${query}`]}>
        <RfqCreatePage />
      </MemoryRouter>,
      {
        session: adminSession({ permissions: ['*'] }),
        presence: modulePresence({ present: ['quote_requests', 'blog'] }),
        contributions: [{ moduleId: 'blog', contributions: PROBE }],
      },
    ),
    passthroughBundle('core', ['rfqCreate.title']),
  );
}

describe('RfqCreatePage — the quote_request.create.origin zone', () => {
  it('hands the origin it was opened with to the contributions, as it was given', async () => {
    renderPage(`?originType=projects_project&originId=${ORIGIN_ID}`);
    expect(await screen.findByText(`origin projects_project ${ORIGIN_ID}`)).toBeTruthy();
    expect(loadProbe).toHaveBeenCalled();
  });

  it('mounts nothing when it was opened from no record', async () => {
    renderPage('');
    await screen.findByText('rfqCreate.title');
    expect(screen.queryByText(/^origin /)).toBeNull();
    // Not a chunk still in flight: the zone was never mounted, so nothing asked for it.
    expect(loadProbe).not.toHaveBeenCalled();
  });

  it('mounts nothing for an origin it would not send either', async () => {
    renderPage('?originType=projects_project&originId=not-a-uuid');
    await screen.findByText('rfqCreate.title');
    expect(screen.queryByText(/^origin /)).toBeNull();
    expect(loadProbe).not.toHaveBeenCalled();
  });
});
