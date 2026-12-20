/**
 * `url_redirects`' admin surface (`specs/213-url-redirects/`): the rule list, the rule form (new
 * and stored), the channel status, the tester, the applied imports with their undo, the bulk
 * deletions with theirs, the not-found log, and one sidebar entry beside SEO.
 *
 * Every palette action of the manifest (`open-url-redirects`, `new-url-redirect`,
 * `open-not-found-log`, `open-redirect-tester`) lands on one of these routes. The not-found log
 * (T099) and the tester (T106) are their own screens; no route renders the T031 placeholder any more.
 *
 * Each route but the create form requires the read code: a read-only operator may open every
 * screen, a stored rule read-only, and the write code is enforced by the API on save (the
 * `megamenu` precedent; `check:action-route-permissions` asks for sufficiency, not equality).
 *
 * The breadcrumb trail derives from the sidebar entry; the rule form adds the rule's old address
 * and the status screen its title (`useBreadcrumbTrail`).
 */
import type { AdminContributions } from '@endora-commerce/admin-kit/contributions';

const LIST_ROUTE = '/url-redirects';

export const contributions: AdminContributions = {
  routes: [
    {
      path: LIST_ROUTE,
      component: () => import('./pages/RulesList.js').then((m) => ({ default: m.RulesList })),
      requiredPermission: 'url_redirects:read',
      index: true,
    },
    {
      path: '/url-redirects/new',
      component: () => import('./pages/RuleForm.js').then((m) => ({ default: m.RuleForm })),
      requiredPermission: 'url_redirects:write',
    },
    {
      path: '/url-redirects/status',
      component: () => import('./pages/ChannelStatus.js').then((m) => ({ default: m.ChannelStatus })),
      requiredPermission: 'url_redirects:read',
    },
    {
      path: '/url-redirects/imports',
      component: () => import('./pages/Imports.js').then((m) => ({ default: m.Imports })),
      requiredPermission: 'url_redirects:read',
    },
    {
      // The bulk deletions that can still be undone (owner ruling OD-1); Undo is gated on the write code in the page.
      path: '/url-redirects/deletions',
      component: () => import('./pages/Deletions.js').then((m) => ({ default: m.Deletions })),
      requiredPermission: 'url_redirects:read',
    },
    {
      path: '/url-redirects/not-found',
      component: () => import('./pages/NotFoundLog.js').then((m) => ({ default: m.NotFoundLog })),
      requiredPermission: 'url_redirects:read',
    },
    {
      path: '/url-redirects/tester',
      component: () => import('./pages/Tester.js').then((m) => ({ default: m.Tester })),
      requiredPermission: 'url_redirects:read',
    },
    {
      path: '/url-redirects/:id',
      component: () => import('./pages/RuleForm.js').then((m) => ({ default: m.RuleForm })),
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
