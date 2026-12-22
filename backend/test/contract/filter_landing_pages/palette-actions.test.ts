import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { contributions as filterLandingPagesAdmin } from '@endora-commerce/mod-filter-landing-pages/admin';
import { withModuleOff } from '../../helpers/off-state.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import {
  actionRouteFindings,
  expectDeclared,
  expectLabels,
  expectTargetsOwnRoutes,
  servedActions,
  type ExpectedAction,
} from '../projects/palette-actions-shared.js';

/**
 * Filter landing pages under ⌘K (`specs/218-filter-landing-pages/` FR-040, T035; Principles XVI,
 * XVII): the list and a new page, each on the permission of the screen it opens, labelled in English
 * and Polish, and served to nobody while the module is off — on either axis — and again once it is
 * back.
 */
const EXPECTED: readonly ExpectedAction[] = [
  {
    id: 'open-filter-landing-pages',
    route: '/filter-landing-pages',
    permission: 'filter_landing_pages:read',
    icon: 'Search',
    label: { en: 'Filter landing pages', pl: 'Strony docelowe filtrów' },
  },
  {
    id: 'new-filter-landing-page',
    route: '/filter-landing-pages/new',
    permission: 'filter_landing_pages:write',
    icon: 'Search',
    label: { en: 'New filter landing page', pl: 'Nowa strona docelowa filtrów' },
  },
];
const IDS = EXPECTED.map((action) => action.id).sort();

describe('filter_landing_pages palette actions (218 FR-040, T035)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  }, 60_000);

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('declares the list and a new page, on the permission of each', () => {
    expectDeclared('filter_landing_pages', EXPECTED);
  });

  it('each opens a screen of the module’s own admin layer, on the action’s code', () => {
    expectTargetsOwnRoutes('filter_landing_pages', filterLandingPagesAdmin);
  });

  it('each resolves to a real API route with that route’s permission (check:action-route-permissions)', () => {
    const result = actionRouteFindings('filter_landing_pages');
    expect(result.violations).toEqual([]);
    expect(result.stale).toEqual([]);
    expect(result.ledgered).toEqual([]);
  });

  it('serves both while on, labelled in English and Polish', async () => {
    expect(Object.keys(await servedActions(h, 'filter_landing_pages')).sort()).toEqual(IDS);
    await expectLabels(h, 'filter_landing_pages', EXPECTED);
  });

  it('serves none while off on either axis, and both again once back', async () => {
    for (const axis of ['deactivated', 'platform-unavailable'] as const) {
      await withModuleOff('filter_landing_pages', axis, async () => {
        expect(await servedActions(h, 'filter_landing_pages'), axis).toEqual({});
      });
    }
    expect(Object.keys(await servedActions(h, 'filter_landing_pages')).sort()).toEqual(IDS);
  });
});
