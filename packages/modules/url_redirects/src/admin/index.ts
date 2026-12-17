/**
 * `url_redirects`' admin surface (`specs/213-url-redirects/`): four routes and one sidebar entry.
 *
 * Every palette action of the manifest (`open-url-redirects`, `new-url-redirect`,
 * `open-not-found-log`, `open-redirect-tester`) lands on one of these routes. Until the editors
 * of Phase 7 arrive the routes render placeholder pages (T031); the paths, permissions and nav
 * entry are the final ones.
 *
 * Each route requires the read code: a read-only operator may open every screen, and the write
 * code is enforced by the API on save (the `megamenu` precedent; `check:action-route-permissions`
 * asks for sufficiency, not equality).
 */
import type { AdminContributions } from '@endora-commerce/admin-kit/contributions';

const LIST_ROUTE = '/url-redirects';

export const contributions: AdminContributions = {
  routes: [
    {
      path: LIST_ROUTE,
      component: () => import('./pages/PlaceholderPage.js').then((m) => ({ default: m.RulesPage })),
      requiredPermission: 'url_redirects:read',
      index: true,
    },
    {
      path: '/url-redirects/new',
      component: () => import('./pages/PlaceholderPage.js').then((m) => ({ default: m.NewRulePage })),
      requiredPermission: 'url_redirects:write',
    },
    {
      path: '/url-redirects/not-found',
      component: () => import('./pages/PlaceholderPage.js').then((m) => ({ default: m.NotFoundLogPage })),
      requiredPermission: 'url_redirects:read',
    },
    {
      path: '/url-redirects/tester',
      component: () => import('./pages/PlaceholderPage.js').then((m) => ({ default: m.TesterPage })),
      requiredPermission: 'url_redirects:read',
    },
  ],
  nav: [
    {
      to: LIST_ROUTE,
      labelKey: 'nav.urlRedirects.label',
      icon: 'Signpost',
      // Beside SEO (`contracts/admin-api.md` §6), after it.
      section: 'channels',
      weight: 410,
      requiredPermission: 'url_redirects:read',
    },
  ],
};
