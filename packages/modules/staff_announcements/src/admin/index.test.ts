import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { manifest } from '../manifest.js';
import { contributions } from './index.js';
import { REPORT_ACCESS_PERMISSIONS } from './lib/permissions.js';

/**
 * `staff_announcements`' admin **declaration**
 * (`specs/212-staff-announcements/contracts/admin-ui.md` §1–§2, task T058).
 *
 * Answerable with no DOM — the entry file is data — so it runs under this
 * package's `environment: 'node'` configuration. How the screens behave is the
 * host's `admin/test/modules/staff_announcements/`.
 */

const ADMIN_ROOT = new URL('./', import.meta.url);
const I18N_ROOT = new URL('../../i18n/', import.meta.url);

function bundle(language: 'en' | 'pl'): Record<string, string> {
  return JSON.parse(readFileSync(new URL(`${language}.json`, I18N_ROOT), 'utf8')) as Record<string, string>;
}

describe('staff_announcements admin contributions', () => {
  it('declares the six screens, static paths before /:id, each on the code its API enforces', () => {
    expect((contributions.routes ?? []).map((route) => [route.path, route.requiredPermission])).toEqual([
      ['/staff-announcements', 'staff_announcements:manage'],
      ['/staff-announcements/new', 'staff_announcements:manage'],
      ['/staff-announcements/:id/report', REPORT_ACCESS_PERMISSIONS],
      ['/staff-announcements/:id', 'staff_announcements:manage'],
      ['/my-announcements', undefined],
      ['/my-announcements/:id', undefined],
    ]);
    expect((contributions.routes ?? []).filter((route) => route.index).map((route) => route.path)).toEqual([
      '/staff-announcements',
    ]);
  });

  it('gates the report on the separable report-access list, which is the manage code today (R-13)', () => {
    expect(REPORT_ACCESS_PERMISSIONS).toEqual(['staff_announcements:manage']);
  });

  it('contributes every screen as a dynamic-import factory', () => {
    for (const route of contributions.routes ?? []) {
      expect(typeof route.component, route.path).toBe('function');
    }
    const entry = readFileSync(new URL('index.ts', ADMIN_ROOT), 'utf8');
    expect(entry).not.toMatch(/^import .* from '\.\/(pages|components)\//m);
  });

  it('puts the management row under Messaging and My announcements, open to every signed-in admin, under Main', () => {
    expect(
      (contributions.nav ?? []).map((row) => [row.to, row.section, row.icon, row.requiredPermission, row.labelKey]),
    ).toEqual([
      ['/staff-announcements', 'messaging', 'Megaphone', 'staff_announcements:manage', 'nav.manage.label'],
      ['/my-announcements', 'main', 'Inbox', undefined, 'nav.mine.label'],
    ]);
  });

  it('gates every route and nav row on a code its manifest declares', () => {
    const declared = new Set((manifest.permissions ?? []).map((permission) => permission.code));
    for (const route of contributions.routes ?? []) {
      for (const code of [route.requiredPermission ?? []].flat()) expect(declared.has(code), route.path).toBe(true);
    }
    for (const row of contributions.nav ?? []) {
      for (const code of [row.requiredPermission ?? []].flat()) expect(declared.has(code), row.to).toBe(true);
    }
  });

  it('labels every nav row in both shipped languages', () => {
    for (const language of ['en', 'pl'] as const) {
      const shipped = bundle(language);
      for (const row of contributions.nav ?? []) expect(shipped[row.labelKey], `${language}: ${row.labelKey}`).toBeTruthy();
    }
  });

  it('ships every English key in Polish too, and no Polish key English lacks', () => {
    expect(Object.keys(bundle('pl')).sort()).toEqual(Object.keys(bundle('en')).sort());
  });
});
