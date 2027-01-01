import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { shellNamesTrail } from '../../../packages/admin-shell/src/components/AppShell';
import { MODULE_ADMIN_CONTRIBUTIONS } from '../../src/modules.generated';

/**
 * Issue #3882 — a screen neither a sidebar row nor its own trail names shows
 * the words of its address, in every language. So every route the shell and the
 * modules declare, whether or not the module is on, is covered by a row, or is
 * listed here with the file in which the screen names itself.
 */
const ROOT = join(import.meta.dirname, '../../..');

const NAMES_ITSELF: Readonly<Record<string, string>> = {
  // The old address of the pages list, kept for deep links.
  '/cms': 'packages/modules/cms/src/admin/pages/PagesListPage.tsx',
  // Reached from the command palette, and has no menu row on purpose.
  '/communication-consent-proofs': 'packages/modules/customer_accounts/src/admin/pages/ConsentProofsPage.tsx',
  // The old address of the audit report, kept for deep links.
  '/dictionaries/audit': 'packages/modules/dictionaries/src/admin/pages/AuditPage.tsx',
  // Every result, opened from the search dialog.
  '/global-search': 'packages/modules/admin_search/src/admin/pages/GlobalSearchPage.tsx',
  // A tab beside the deliveries, which hold the module's one row.
  '/invoice-ledger/routing': 'packages/modules/invoice_ledger/src/admin/pages/LedgerRoutingPage.tsx',
};

/** Old addresses that forward at once to a screen with a trail, so no top bar is read on them. */
const FORWARDS: Readonly<Record<string, string>> = {
  '/crm/tags': 'packages/modules/crm/src/admin/pages/CrmTagsRedirect.tsx',
  '/security': 'packages/modules/mfa/src/admin/pages/SecurityRedirect.tsx',
};

const moduleRoutes = MODULE_ADMIN_CONTRIBUTIONS.flatMap((entry) =>
  (entry.contributions.routes ?? []).map((route) => route.path),
);
const hostRoutes = [
  ...readFileSync(join(ROOT, 'packages/admin-shell/src/App.tsx'), 'utf8').matchAll(/<Route path="(\/[^"]*)"/g),
]
  .map((match) => match[1]!)
  // The login screen has no top bar.
  .filter((path) => path !== '/login');

/** An address of the route: a parameter's value is no word a trail may be derived from. */
const addressOf = (path: string): string => path.replace(/:[^/]+/g, 'x').replace(/\/\*$/, '/x');

describe('every admin screen has a breadcrumb in the panel\'s language (issue #3882)', () => {
  it('reads the routes of the modules and of the shell', () => {
    expect(moduleRoutes.length).toBeGreaterThan(150);
    expect(hostRoutes).toContain('/platform/policy-points');
  });

  it('covers each route by a sidebar row or by the screen\'s own trail', () => {
    const uncovered = [...new Set([...moduleRoutes, ...hostRoutes])].filter(
      (path) => !shellNamesTrail(addressOf(path), MODULE_ADMIN_CONTRIBUTIONS),
    );
    expect(uncovered.sort()).toEqual([...Object.keys(NAMES_ITSELF), ...Object.keys(FORWARDS)].sort());
  });

  it.each(Object.entries(NAMES_ITSELF))('%s sets its own trail', (_path, file) => {
    expect(readFileSync(join(ROOT, file), 'utf8')).toMatch(/\buseBreadcrumbTrail\(/);
  });

  it.each(Object.entries(FORWARDS))('%s only forwards', (_path, file) => {
    expect(readFileSync(join(ROOT, file), 'utf8')).toMatch(/<Navigate\b/);
  });
});
