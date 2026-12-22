import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { missingPermissionRequirements } from '@endora-commerce/contracts';
import { PermissionCatalogueService } from '../../../../packages/modules/admin_roles/src/backend/services/permission-catalogue.service.js';
import { resolvedManifestEntries } from '../../../src/lifecycle/registered-manifests.js';
import {
  PICKER_HOSTS,
  SHARED_PICKER_GATES,
  pickersRequiringAdvice,
  renderedPickers,
  withDeclaredRequirements,
} from '../../helpers/picker-hosts.js';

/**
 * Issue #177 — a role built from the permission behind one screen, plus what
 * the role editor advises for it, can use every shared picker that the screen
 * does not hide based on the picker's permission (issue #2722).
 *
 * The advice is `missingPermissionRequirements` over the real catalogue the
 * role editor renders (`PermissionCatalogueService.listAssignable()` over the
 * composed manifests), so a requirement missing from a manifest shows up here
 * exactly as it would on `/admin-roles`: not offered.
 *
 * The first `describe` keeps the host table complete: every admin source that
 * renders a shared picker is a row, and every row still renders what it lists.
 * Each picker's gate is proven against the running routes by the contract test
 * of the same name.
 */

const REPO_ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..', '..');

/** Where an admin screen can live: every package but the kit itself, the admin app, overlays. */
const SOURCE_ROOTS = [
  ...readdirSync(join(REPO_ROOT, 'packages'))
    .filter((name) => name !== 'admin-kit')
    .map((name) => join(REPO_ROOT, 'packages', name)),
  join(REPO_ROOT, 'admin', 'src'),
  join(REPO_ROOT, 'backend', 'src'),
];

const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist', 'build', '.next', 'coverage']);

function* sources(dir: string): Generator<string> {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (SKIPPED_DIRECTORIES.has(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      yield* sources(path);
    } else if (/\.tsx?$/.test(name) && !/\.(test|stories|spec)\.tsx?$/.test(name)) {
      yield path;
    }
  }
}

function scanRenderedPickers(): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const root of SOURCE_ROOTS) {
    for (const file of sources(root)) {
      const pickers = renderedPickers(readFileSync(file, 'utf8'));
      if (pickers.length > 0) found.set(relative(REPO_ROOT, file).split(sep).join('/'), pickers);
    }
  }
  return found;
}

describe('picker hosts — the table covers every screen rendering a shared picker', () => {
  const scanned = scanRenderedPickers();

  it('read the admin sources', () => {
    // A green over no files would be a green about nothing.
    expect(scanned.size).toBeGreaterThanOrEqual(PICKER_HOSTS.length);
  });

  it('registers the CMS page list permission and detects all four hosts', () => {
    expect(SHARED_PICKER_GATES).toHaveProperty('CmsPagePicker', {
      probe: '/api/v1/admin/cms/pages?limit=20',
      anyOf: ['cms.read'],
    });
    const hosts = [...scanned].filter(([, pickers]) => pickers.includes('CmsPagePicker')).map(([file]) => file);
    expect(hosts).toEqual(expect.arrayContaining([
      'packages/modules/cms/src/admin/editors/PageEditor.tsx',
      'packages/modules/forms/src/admin/components/FormSettingsPanel.tsx',
      'packages/modules/megamenu/src/admin/components/MenuItemConfigPanel.tsx',
      'packages/modules/seo/src/admin/pages/SeoPage.tsx',
    ]));
  });

  it('every file rendering a shared picker is a host row, with the pickers it renders', () => {
    const table = new Map(PICKER_HOSTS.map((host) => [host.file, [...host.pickers].sort()]));
    const drift = [...scanned]
      .filter(([file, pickers]) => JSON.stringify(table.get(file)) !== JSON.stringify(pickers))
      .map(([file, pickers]) => `${file}: renders ${pickers.join(', ')}; table says ${table.get(file)?.join(', ') ?? 'nothing'}`);
    const stale = PICKER_HOSTS.filter((host) => !scanned.has(host.file)).map(
      (host) => `${host.file}: in the table, renders no shared picker`,
    );
    expect([...drift, ...stale]).toEqual([]);
  });

  it('marks only pickers that the host actually renders as permission-gated', () => {
    const stale = PICKER_HOSTS.flatMap((host) =>
      (host.permissionGatedPickers ?? [])
        .filter((picker) => !scanned.get(host.file)?.includes(picker))
        .map((picker) => `${host.file}: marks unrendered ${picker} as permission-gated`),
    );
    expect(stale).toEqual([]);
  });
});

/** The rows `GET /admin/permissions` hands the role editor, over the composed manifests. */
const CATALOGUE = new PermissionCatalogueService({
  registryEntries: await resolvedManifestEntries(),
}).listAssignable();

describe('picker hosts — what the role editor advises covers every picker (issue #177)', () => {
  const catalogue = CATALOGUE;
  const offered = new Set(catalogue.map((row) => row.code));
  const advise = (held: readonly string[]): string[] =>
    missingPermissionRequirements(held, catalogue);

  it('every host row names codes the role editor offers', () => {
    const unknown = PICKER_HOSTS.flatMap((host) =>
      host.codes.filter((code) => !offered.has(code)).map((code) => `${host.file}: '${code}'`),
    );
    expect(unknown).toEqual([]);
  });

  it('names exactly one screen no permission gates', () => {
    // The administrator's own profile; anything else here would be a row whose
    // pickers no manifest can declare a requirement for.
    expect(PICKER_HOSTS.filter((host) => host.codes.length === 0).map((host) => host.file)).toEqual([
      'packages/admin-shell/src/modules/profile/ProfilePage.tsx',
    ]);
  });

  it("a role holding one screen's permission plus its declared requirements can use every ungated picker on it", () => {
    const short = PICKER_HOSTS.flatMap((host) =>
      host.codes.flatMap((screen) => {
        const role = withDeclaredRequirements([screen], advise);
        return pickersRequiringAdvice(host)
          .filter((picker) => !SHARED_PICKER_GATES[picker].anyOf.some((code) => role.includes(code)))
          .map(
            (picker) =>
              `${host.file}: '${screen}' + its requirements [${role.join(', ')}] cannot use ` +
              `${picker}, which needs one of ${SHARED_PICKER_GATES[picker].anyOf.join(' / ')}`,
          );
      }),
    );
    expect(short).toEqual([]);
  });

  it('still requires advice for both Catalog pickers on the SEO screen', () => {
    const seo = PICKER_HOSTS.find((host) => host.file === 'packages/modules/seo/src/admin/pages/SeoPage.tsx');
    expect(seo).toBeDefined();
    expect([...pickersRequiringAdvice(seo!)].sort()).toEqual(['CategorySelect', 'ProductPicker']);
  });

  it('the role editor names the picker permissions a quote-request handler is missing', () => {
    expect(advise(['rfqs:handle'])).toEqual(
      expect.arrayContaining(['catalog:read', 'customers:read', 'price_lists:read']),
    );
  });

  it('the role editor names the picker permissions an order creator is missing', () => {
    expect(advise(['orders:write'])).toEqual(
      expect.arrayContaining(['catalog:read', 'customers:read']),
    );
  });

  it('the role editor names the organizations read for the integrations screens', () => {
    expect(advise(['integrations:manage'])).toEqual(expect.arrayContaining(['customers:read']));
  });

  it('the audit log viewer needs a read of administrators, not their management', () => {
    const advised = advise(['audit_log:read']);
    expect(advised).toEqual(expect.arrayContaining(['admin_users:read', 'customers:read']));
    expect(advised).not.toContain('admin_users:manage');
  });

  it.each(['megamenu.write', 'cms.write'])('the role editor advises CMS read for %s unless already held', (code) => {
    expect(advise([code])).toContain('cms.read');
    expect(advise([code, 'cms.read'])).not.toContain('cms.read');
  });

  it.each(['forms:write', 'catalog:write'])('the role editor does not advise CMS read for %s', (code) => {
    expect(advise([code])).not.toContain('cms.read');
  });
});
