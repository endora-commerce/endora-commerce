import { describe, expect, it } from 'vitest';
import { FILTER_LANDING_PAGE_ERROR_CODES } from '@endora-commerce/contracts';
import en from '../../i18n/en.json' with { type: 'json' };
import pl from '../../i18n/pl.json' with { type: 'json' };
import { manifest } from '../manifest.js';

/**
 * What `filter_landing_pages` declares in its manifest (`specs/218-filter-landing-pages/` T009a,
 * T009; `contracts/admin-api.md` §4; rulings OQ-7, OQ-9, OQ-10; FR-040, FR-052, FR-053).
 *
 * Under `backend/` rather than beside `manifest.ts`: only the manifest is published at the
 * package's root subpath, and `manifests:generate` refuses a sibling file there.
 */
const enBundle = en as Record<string, string>;
const plBundle = pl as Record<string, string>;

describe('filter_landing_pages manifest — identity and edges (ruling OQ-7)', () => {
  it('is the filter_landing_pages module, with its bundles and documentation', () => {
    expect(manifest.id).toBe('filter_landing_pages');
    expect(manifest.i18n).toEqual({ bundlesDir: 'i18n' });
    expect(manifest.docs).toEqual({ dir: 'docs' });
  });

  it('binds only modules no operator can switch off (research R-1)', () => {
    expect([...manifest.dependencies].sort()).toEqual(['_i18n', 'admin_roles', 'assets_library', 'auth', 'catalog', 'settings']);
  });

  it('contributes to the sitemap and to URL redirects and reads the redirect rules, binding neither (research R-8 – R-10)', () => {
    expect(manifest.nonBindingDependencies).toEqual([
      expect.objectContaining({ moduleId: 'seo', name: 'seoSitemapSourceRegistry', kind: 'contributes-to' }),
      expect.objectContaining({ moduleId: 'url_redirects', name: 'urlAddressSourceRegistry', kind: 'contributes-to' }),
      expect.objectContaining({
        moduleId: 'url_redirects',
        name: 'urlRedirectRuleReadPort',
        kind: 'degrades-without',
        whenAbsent: 'No warning is given when a landing page address is a URL redirect rule source.',
      }),
    ]);
  });
});

describe('the description beside the switch (ruling OQ-9, FR-052)', () => {
  it('warns that switching off makes every landing page address answer "not found"', () => {
    expect(manifest.description).toMatch(/switching it off/i);
    expect(manifest.description).toMatch(/every landing page address/i);
    expect(manifest.description).toMatch(/"not found"/);
  });

  it('says to retire landing pages through URL redirects first', () => {
    expect(manifest.description).toMatch(/retire/i);
    expect(manifest.description).toMatch(/URL redirects first/);
  });

  it('is module.description in the English bundle, and Polish in the Polish one', () => {
    expect(enBundle['module.description']).toBe(manifest.description);
    expect(enBundle['module.name']).toBe(manifest.name);
    const polish = plBundle['module.description'];
    expect(polish).toBeDefined();
    expect(polish).not.toBe(manifest.description);
    expect(polish).toMatch(/nie znaleziono/);
    expect(polish).toMatch(/strony filtrów/i);
    expect(polish).toMatch(/przekierowa/i);
    expect(plBundle['module.name']).toBeDefined();
    expect(plBundle['module.name']).not.toBe(manifest.name);
  });
});

describe('activation and settings (ruling OQ-10, research R-18)', () => {
  it('is on by default', () => {
    expect(manifest.activation).toEqual({ settingCode: 'filter_landing_pages.enabled', default: true });
  });

  it('declares exactly one setting, the activation control — no robots setting (ruling OQ-2 (b))', () => {
    const settings = manifest.settings?.settings ?? [];
    expect(settings.map((setting) => setting.code)).toEqual(['filter_landing_pages.enabled']);
    expect(settings[0]).toMatchObject({ valueType: 'boolean', defaultValue: true, groupCode: 'filter_landing_pages' });
    expect(manifest.settings?.groups).toEqual([{ code: 'filter_landing_pages', name: 'Filter landing pages' }]);
  });

  it('labels the setting and its group in both languages', () => {
    for (const bundle of [enBundle, plBundle]) {
      expect(bundle['settingGroups.filter_landing_pages.name']).toBeTruthy();
      expect(bundle['settingLabels.filter_landing_pages.enabled.name']).toBeTruthy();
      expect(bundle['settingLabels.filter_landing_pages.enabled.description']).toBeTruthy();
    }
  });
});

describe('permissions and error codes (FR-040, contracts/admin-api.md §4)', () => {
  it('declares read and write, advising no other permission: the screens read through this module\'s own routes', () => {
    expect(manifest.permissions).toEqual([
      { code: 'filter_landing_pages:read', label: 'View filter landing pages' },
      { code: 'filter_landing_pages:write', label: 'Manage filter landing pages' },
    ]);
  });

  it('labels both permissions in both languages', () => {
    for (const permission of manifest.permissions ?? []) {
      expect(enBundle[`adminRoles.permission.${permission.code}`]).toBe(permission.label);
      expect(plBundle[`adminRoles.permission.${permission.code}`]).toBeTruthy();
      expect(plBundle[`adminRoles.permission.${permission.code}`]).not.toBe(permission.label);
    }
  });

  it('declares every code of the module, each with a sentence in both languages', () => {
    expect((manifest.errorCodes ?? []).map((entry) => entry.code).sort()).toEqual([...FILTER_LANDING_PAGE_ERROR_CODES].sort());
    for (const code of FILTER_LANDING_PAGE_ERROR_CODES) {
      expect(enBundle[`errors.${code}`], code).toBeTruthy();
      expect(plBundle[`errors.${code}`], code).toBeTruthy();
      expect(plBundle[`errors.${code}`], code).not.toBe(enBundle[`errors.${code}`]);
    }
  });
});
