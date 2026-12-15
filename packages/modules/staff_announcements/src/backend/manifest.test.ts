import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { STAFF_ANNOUNCEMENT_ERROR_CODES } from '@endora-commerce/contracts';
import * as manifestModule from '../manifest.js';
import { manifest } from '../manifest.js';

describe('staff_announcements manifest', () => {
  it('is an operator-toggleable module that ships switched off (FR-022)', () => {
    expect(manifest.id).toBe('staff_announcements');
    expect(manifest.activation).toEqual({
      settingCode: 'staff_announcements.enabled',
      default: false,
    });
    const control = manifest.settings?.settings.find(
      (s) => s.code === 'staff_announcements.enabled',
    );
    expect(control).toMatchObject({
      groupCode: 'staff_announcements',
      valueType: 'boolean',
      defaultValue: false,
    });
  });

  it('depends on exactly the modules whose ports and guards it resolves', () => {
    expect([...(manifest.dependencies ?? [])].sort()).toEqual([
      'admin_notifications',
      'admin_roles',
      'admin_users',
      'auth',
      'settings',
    ]);
    expect(manifest.nonBindingDependencies ?? []).toEqual([]);
  });

  it('declares the acknowledgement default setting, off by default (FR-012)', () => {
    const setting = manifest.settings?.settings.find(
      (s) => s.code === 'staff_announcements.acknowledgement_required_default',
    );
    expect(setting).toMatchObject({
      groupCode: 'staff_announcements',
      valueType: 'boolean',
      defaultValue: false,
    });
  });

  it('declares its erasure action and ships no way to start it (FR-010)', () => {
    expect(manifest.erasureActions).toEqual(['staff_announcement.recipient.erase_for_admin_user']);
    expect('cliCommands' in manifestModule).toBe(false);
  });

  it('documents itself in its own docs layer', () => {
    expect(manifest.docs).toEqual({ dir: 'docs' });
    expect(manifest.i18n).toEqual({ bundlesDir: 'i18n' });
  });

  it('declares exactly the contracts error codes (contracts/admin-api.md)', () => {
    expect((manifest.errorCodes ?? []).map((e) => e.code)).toEqual([...STAFF_ANNOUNCEMENT_ERROR_CODES]);
  });

  it('declares the one management permission (contracts/module-manifest.md §1)', () => {
    expect(manifest.permissions).toEqual([
      {
        code: 'staff_announcements:manage',
        module: 'staff_announcements',
        label: 'Manage staff announcements and view their read reports',
      },
    ]);
  });

  it('declares the three palette actions of contracts/admin-ui.md §2, each labelled in both bundles (T061)', () => {
    expect(
      (manifest.actions ?? []).map((action) => [action.id, action.targetRoute, action.requiredPermission, action.icon, action.weight]),
    ).toEqual([
      ['open-staff-announcements', '/staff-announcements', 'staff_announcements:manage', 'Megaphone', 620],
      ['new-staff-announcement', '/staff-announcements/new', 'staff_announcements:manage', 'Megaphone', 621],
      ['open-my-announcements', '/my-announcements', undefined, 'Inbox', 622],
    ]);
    for (const language of ['en', 'pl'] as const) {
      const shipped = JSON.parse(
        readFileSync(new URL(`../../i18n/${language}.json`, import.meta.url), 'utf8'),
      ) as Record<string, string>;
      for (const action of manifest.actions ?? []) {
        for (const key of [action.labelKey, action.descriptionKey, action.keywordsKey]) {
          expect(shipped[key ?? ''], `${language}: ${key}`).toBeTruthy();
        }
      }
    }
  });
});
