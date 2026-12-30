import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { contributions as projectsAdmin } from '@endora-commerce/mod-projects/admin';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import {
  actionRouteFindings,
  expectDeclared,
  expectLabels,
  expectTargetsOwnRoutes,
  type ExpectedAction,
} from './palette-actions-shared.js';

/**
 * Projects under ⌘K (`specs/163-projects-and-tasks/` FR-041, T130;
 * `contracts/admin-surfaces.md` §4): four actions, each on a screen of the
 * module's own, gated by the code that screen and its API enforce — and since
 * issue #516 two more, for the role and loss-reason dictionaries the sidebar
 * lists (Principle XVI: a sidebar entry the palette cannot find is a gap).
 *
 * §4 writes the ids as `projects.open`, `projects.new`, …; a manifest action id
 * is a lower-case slug (`ModuleActionSchema`) and the palette scopes it by its
 * module already, so the ids below are the slugs those names stand for.
 */
const EXPECTED: readonly ExpectedAction[] = [
  {
    id: 'open-projects',
    route: '/projects',
    permission: 'projects:read',
    icon: 'ClipboardList',
    label: { en: 'Projects', pl: 'Projekty' },
  },
  {
    id: 'new-project',
    route: '/projects/new',
    permission: 'projects:write',
    icon: 'FolderPlus',
    label: { en: 'New project', pl: 'Nowy projekt' },
  },
  {
    id: 'open-project-templates',
    route: '/projects/settings',
    permission: 'projects:configure',
    icon: 'Layers',
    label: { en: 'Project templates', pl: 'Szablony projektów' },
  },
  {
    id: 'open-project-analytics',
    route: '/projects/analytics',
    permission: 'projects:analytics',
    icon: 'LineChart',
    label: { en: 'Project analytics', pl: 'Analityka projektów' },
  },
  {
    id: 'open-project-roles',
    route: '/projects/settings/roles',
    permission: 'projects:configure',
    icon: 'Users',
    label: { en: 'Project roles', pl: 'Role w projekcie' },
  },
  {
    id: 'open-project-loss-reasons',
    route: '/projects/settings/loss-reasons',
    permission: 'projects:configure',
    icon: 'Tag',
    label: { en: 'Project loss reasons', pl: 'Powody utraty projektów' },
  },
  // `specs/223-project-value-and-parties/` FR-026, FR-049 — the Organization roles.
  {
    id: 'open-project-organization-roles',
    route: '/projects/settings/organization-roles',
    permission: 'projects:configure',
    icon: 'Building2',
    label: { en: 'Project organization roles', pl: 'Role organizacji w projektach' },
  },
  // `specs/192-organization-merge/` US6, FR-082 — the merge flow and the merges list.
  {
    id: 'merge-projects',
    route: '/projects/merge',
    permission: 'projects:merge',
    icon: 'ClipboardList',
    label: { en: 'Merge projects', pl: 'Scal projekty' },
  },
  {
    id: 'open-project-merges',
    route: '/projects/merges',
    permission: 'projects:merge',
    icon: 'ClipboardList',
    label: { en: 'Project merges', pl: 'Scalenia projektów' },
  },
];

describe('projects palette actions (163 FR-041, T130)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  }, 60_000);

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('declares the four actions of §4, the two of issue #516, the two of the Project merge and the Organization roles', () => {
    expectDeclared('projects', EXPECTED);
  });

  it('each opens a screen of the module’s own admin layer, on the action’s code', () => {
    expectTargetsOwnRoutes('projects', projectsAdmin);
  });

  it('each resolves to a real API route with that route’s permission (check:action-route-permissions)', () => {
    const result = actionRouteFindings('projects');
    expect(result.violations).toEqual([]);
    expect(result.stale).toEqual([]);
    // The Templates, Roles, Loss-reasons and Organization roles screens are
    // `projects:configure` in the admin, while the list each lands on is
    // read-gated: other project screens read it to offer its entries. The
    // check's ledger records those four disagreements, and only them.
    expect(result.ledgered.map((finding) => finding.actionId).sort()).toEqual([
      'open-project-loss-reasons',
      'open-project-organization-roles',
      'open-project-roles',
      'open-project-templates',
    ]);
  });

  it('serves the nine, labelled in English and Polish', async () => {
    await expectLabels(h, 'projects', EXPECTED);
  });
});
