import { describe, expect, it } from 'vitest';
import { ModuleNonBindingDependencySchema } from '@endora-commerce/contracts';
import { manifest } from '../manifest.js';

/**
 * What `url_redirects` declares in its manifest (`specs/213-url-redirects/`, tasks T002, T003,
 * T028; `contracts/events-and-ports.md` §4).
 *
 * Under `backend/` rather than beside `manifest.ts`: only the manifest is published at the
 * package's root subpath, and `manifests:generate` refuses a sibling file there.
 */
describe('url_redirects manifest — identity and edges', () => {
  it('is the url_redirects module, with its bundles and documentation', () => {
    expect(manifest.id).toBe('url_redirects');
    expect(manifest.i18n).toEqual({ bundlesDir: 'i18n' });
    expect(manifest.docs).toEqual({ dir: 'docs' });
  });

  it('says on the modules screen what switching it off withdraws', () => {
    expect(manifest.description).toMatch(/off/i);
    expect(manifest.description).toMatch(/redirect/i);
  });

  it('depends on _i18n, auth and settings only — not seo (ruling OQ-1), not catalog, cms or blog (R-8)', () => {
    // `_i18n` words the import report in the request's language (T081a).
    expect([...manifest.dependencies].sort()).toEqual(['_i18n', 'auth', 'settings']);
  });

  it('declares admin_users degrades-without on adminUserReadPort, not as a dependency', () => {
    // 213 T160 (owner ruling): administrator names are read by id; absent, the id stays.
    expect(manifest.dependencies).not.toContain('admin_users');
    expect(manifest.nonBindingDependencies).toEqual([
      expect.objectContaining({ moduleId: 'admin_users', name: 'adminUserReadPort', kind: 'degrades-without' }),
    ]);
    const [edge] = manifest.nonBindingDependencies ?? [];
    expect(ModuleNonBindingDependencySchema.parse(edge)).toEqual(edge);
    expect(edge?.whenAbsent).toMatch(/by id/);
  });

  it('is on by default (ruling OQ-3)', () => {
    expect(manifest.activation).toEqual({ settingCode: 'url_redirects.enabled', default: true });
  });
});

describe('url_redirects manifest — permissions, actions, errors (T028)', () => {
  it('declares the read and write codes with labels', () => {
    expect(manifest.permissions?.map((p) => p.code)).toEqual([
      'url_redirects:read',
      'url_redirects:write',
    ]);
    for (const permission of manifest.permissions ?? []) expect(permission.label.length).toBeGreaterThan(0);
  });

  it('declares the four palette actions with the Signpost icon and their gates (research R-17)', () => {
    const actions = new Map((manifest.actions ?? []).map((a) => [a.id, a]));
    expect([...actions.keys()]).toEqual([
      'open-url-redirects',
      'new-url-redirect',
      'open-not-found-log',
      'open-redirect-tester',
    ]);
    expect(actions.get('open-url-redirects')).toMatchObject({
      targetRoute: '/url-redirects',
      requiredPermission: 'url_redirects:read',
    });
    expect(actions.get('new-url-redirect')).toMatchObject({
      targetRoute: '/url-redirects/new',
      requiredPermission: 'url_redirects:write',
    });
    expect(actions.get('open-not-found-log')).toMatchObject({
      targetRoute: '/url-redirects/not-found',
      requiredPermission: 'url_redirects:read',
    });
    expect(actions.get('open-redirect-tester')).toMatchObject({
      targetRoute: '/url-redirects/tester',
      requiredPermission: 'url_redirects:read',
    });
    for (const action of actions.values()) {
      expect(action.icon).toBe('Signpost');
      expect(action.keywordsKey).toBe(`actions.${camel(action.id)}.keywords`);
    }
  });

  it('declares every error code of admin-api.md §5', () => {
    expect((manifest.errorCodes ?? []).map((e) => e.code).sort()).toEqual(
      [
        'URL_REDIRECT_RULE_NOT_FOUND',
        'URL_REDIRECT_SOURCE_INVALID',
        'URL_REDIRECT_SOURCE_PROTECTED',
        'URL_REDIRECT_SOURCE_TAKEN',
        'URL_REDIRECT_SOURCE_REGEX_NOT_SUPPORTED',
        'URL_REDIRECT_PATTERN_INVALID',
        'URL_REDIRECT_TARGET_INVALID',
        'URL_REDIRECT_TARGET_OFFSITE',
        'URL_REDIRECT_TARGET_ENTITY_NOT_FOUND',
        'URL_REDIRECT_LOOP',
        'URL_REDIRECT_CHAIN',
        'URL_REDIRECT_SHADOWS_LIVE_PAGE',
        'URL_REDIRECT_LIMIT_REACHED',
        'URL_REDIRECT_LANGUAGE_NOT_SERVED',
        'URL_REDIRECT_VERSION_CONFLICT',
        'URL_REDIRECT_SOURCE_CASE_VARIANT',
        'URL_REDIRECT_CASE_VARIANTS_EXIST',
        'URL_REDIRECT_IMPORT_NOT_REVERTIBLE',
        'URL_REDIRECT_BULK_CHANGE_IN_PROGRESS',
        'URL_REDIRECT_TEST_HOST_NOT_ALLOWED',
        'URL_REDIRECT_TEST_LIMIT_REACHED',
        'URL_REDIRECT_OPERATION_NOT_FOUND',
        'URL_REDIRECT_OPERATION_ALREADY_UNDONE',
      ].sort(),
    );
  });
});

describe('url_redirects manifest — settings (research R-17)', () => {
  const settings = new Map((manifest.settings?.settings ?? []).map((s) => [s.code, s]));

  it('declares the activation control and the eight settings in the url_redirects group', () => {
    expect([...settings.keys()].sort()).toEqual(
      [
        'url_redirects.enabled',
        'url_redirects.case_sensitive',
        'url_redirects.automatic_enabled',
        'url_redirects.allowed_external_hosts',
        'url_redirects.not_found_log_enabled',
        'url_redirects.not_found_retention_days',
        'url_redirects.tester_allowed_hosts',
        'url_redirects.tester_basic_auth',
      ].sort(),
    );
    for (const setting of settings.values()) expect(setting.groupCode).toBe('url_redirects');
  });

  it('has the documented types and defaults', () => {
    expect(settings.get('url_redirects.enabled')).toMatchObject({ valueType: 'boolean', defaultValue: true });
    expect(settings.get('url_redirects.case_sensitive')).toMatchObject({ valueType: 'boolean', defaultValue: false });
    expect(settings.get('url_redirects.automatic_enabled')).toMatchObject({ valueType: 'boolean', defaultValue: true });
    expect(settings.get('url_redirects.allowed_external_hosts')).toMatchObject({
      valueType: 'string',
      multiline: true,
      defaultValue: '',
    });
    expect(settings.get('url_redirects.not_found_log_enabled')).toMatchObject({
      valueType: 'boolean',
      defaultValue: true,
    });
    expect(settings.get('url_redirects.not_found_retention_days')).toMatchObject({
      valueType: 'number',
      defaultValue: 90,
    });
    expect(settings.get('url_redirects.tester_allowed_hosts')).toMatchObject({
      valueType: 'string',
      multiline: true,
      defaultValue: '',
    });
    expect(settings.get('url_redirects.tester_basic_auth')).toMatchObject({ valueType: 'secret', defaultValue: '' });
  });
});

function camel(id: string): string {
  return id.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
}
