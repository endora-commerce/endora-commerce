/**
 * `_i18n`'s admin surface — Settings → Translations (spec 206 WP-4, #2420): one
 * route and one sidebar entry, declared by the module that owns the wording
 * they edit (`specs/091-module-owned-admin-surfaces/contracts/admin-contribution.md`).
 *
 * **The path is `/settings/translations`**, on `pwa`'s precedent: the screen is
 * reached from the Settings area (FR-026) and a path is not an ownership claim.
 * The sidebar entry sits in *Platform* right after Settings (200) — instance
 * configuration an operator returns to, before the data tools.
 *
 * **The gate is `translations:read`** (FR-060), the code every read route of
 * the editor API enforces (WP-3, #2419); writes enforce `translations:write`,
 * which the screen consults to show its controls and which does not open it.
 * The module's `open-translations` palette action names the same route and the
 * same code (Principle XVI).
 *
 * **This entry exports data and nothing else** (R2), like every `./admin`
 * layer; the page is a dynamic-import factory (R6).
 */
import type { AdminContributions } from '@endora-commerce/admin-kit/contributions';

import { TRANSLATIONS_PATH } from './paths.js';

const READ_PERMISSION = 'translations:read';

export const contributions: AdminContributions = {
  routes: [
    {
      path: TRANSLATIONS_PATH,
      component: () => import('./pages/TranslationsPage.js'),
      requiredPermission: READ_PERMISSION,
      index: true,
    },
  ],
  nav: [
    {
      to: TRANSLATIONS_PATH,
      // Resolved in `core`, the namespace `_i18n`'s bundle is served under —
      // the shell maps this module's id to it when it labels an entry.
      labelKey: 'nav.translations.label',
      icon: 'Languages',
      section: 'platform',
      // *Platform* is ordered by weight with the host's own rows: Modules 100,
      // Settings 200, Custom fields 300, … Translations directly after Settings.
      weight: 210,
      requiredPermission: READ_PERMISSION,
    },
  ],
};
