import type { AdminContributions } from '@endora-commerce/admin-kit/contributions';

/**
 * The filter landing pages' admin surface (`specs/218-filter-landing-pages/` T035): the list, the
 * editor of a new page and of a stored one, and the sidebar entry under the catalogue. The palette
 * actions are the manifest's (`src/manifest.ts`), as for every module.
 *
 * The editor's two content areas are the `filter_landing_page.content.editor` zone, which this
 * module renders and the CMS fills; without a contributor the editor says so and saves the rest.
 */

const LIST_ROUTE = '/filter-landing-pages';

export const contributions: AdminContributions = {
  routes: [
    {
      path: LIST_ROUTE,
      component: () => import('./pages/FilterLandingPagesList.js').then((m) => ({ default: m.FilterLandingPagesList })),
      requiredPermission: 'filter_landing_pages:read',
      index: true,
    },
    {
      path: '/filter-landing-pages/new',
      component: () => import('./pages/FilterLandingPageEditor.js').then((m) => ({ default: m.FilterLandingPageEditor })),
      requiredPermission: 'filter_landing_pages:write',
    },
    {
      path: '/filter-landing-pages/:id',
      component: () => import('./pages/FilterLandingPageEditor.js').then((m) => ({ default: m.FilterLandingPageEditor })),
      requiredPermission: 'filter_landing_pages:read',
    },
  ],
  nav: [
    {
      to: LIST_ROUTE,
      labelKey: 'nav.filterLandingPages.label',
      icon: 'Search',
      section: 'catalog',
      weight: 60,
      requiredPermission: 'filter_landing_pages:read',
    },
  ],
};
