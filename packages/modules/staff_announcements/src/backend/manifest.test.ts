import { describe, expect, it } from 'vitest';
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
});
