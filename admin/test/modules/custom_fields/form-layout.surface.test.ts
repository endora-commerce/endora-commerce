import { readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  FORM_LAYOUT_OVERRIDE_CODES,
  FORM_LAYOUT_ROW_STATUSES,
  FORM_LAYOUT_UNDO_CONFLICT_REASONS,
  KnownIconNameSchema,
  OPERATOR_KINDS,
} from '@endora-commerce/contracts';
import { manifest } from '@endora-commerce/mod-custom-fields';
import { contributions } from '@endora-commerce/mod-custom-fields/admin';

/**
 * `specs/193-admin-form-extensions/` T068 (WP-L2) — the operator form layout
 * screen's wiring, read off the declarations rather than restated:
 *
 * - **palette coverage** (Principle XVI, `module-admin-surfaces.md` § Command
 *   palette): *Form layout* is a sidebar destination under *Platform*, beside
 *   *Custom fields*, and an action of the module's own targets it, under the
 *   code its list route enforces (`custom_fields:read`, R-21);
 * - **bundle shape** (`module-i18n.md`): every key the screen names is in the
 *   module's English bundle, every key is in both shipped languages with text,
 *   and each server vocabulary the screen labels — row statuses, override
 *   refusal codes, undo conflict reasons, operator kinds — has a label.
 *
 * The axe checks are the screens' own suites' (`FormLayoutPage.test.tsx`,
 * `FormLayoutEditorPage.test.tsx`), and `test/unit/palette-coverage.test.ts`
 * judges the whole registry.
 */

const MODULE_ROOT = resolve(process.cwd(), '../packages/modules/custom_fields');
const read = (language: string): Record<string, unknown> =>
  JSON.parse(readFileSync(resolve(MODULE_ROOT, `i18n/${language}.json`), 'utf8')) as Record<string, unknown>;
const EN = read('en');
const PL = read('pl');

const LIST = '/custom-fields/forms';
const EDITOR = '/custom-fields/forms/:formId';

describe('the form layout screen is discoverable (T068)', () => {
  it('declares the list and the editor routes, both under custom_fields:read', () => {
    const routes = contributions.routes ?? [];
    expect(routes.find((route) => route.path === LIST)?.requiredPermission).toBe('custom_fields:read');
    expect(routes.find((route) => route.path === EDITOR)?.requiredPermission).toBe('custom_fields:read');
  });

  it('puts its sidebar entry under Platform, right after Custom fields, gated as its route', () => {
    const nav = contributions.nav ?? [];
    const fields = nav.find((entry) => entry.to === '/custom-fields');
    const layout = nav.find((entry) => entry.to === LIST);
    expect(layout).toMatchObject({ section: 'platform', labelKey: 'nav.formLayout.label', requiredPermission: 'custom_fields:read' });
    expect(layout!.weight!).toBeGreaterThan(fields!.weight!);
    // Import/export sits at 400: nothing else comes between the two rows.
    expect(layout!.weight!).toBeLessThan(400);
  });

  it('advertises the list in the palette as actions.openFormLayout, under the code the list enforces', () => {
    const action = (manifest.actions ?? []).find((candidate) => candidate.labelKey === 'actions.openFormLayout.label');
    expect(action).toMatchObject({
      id: 'open-form-layout',
      targetRoute: LIST,
      requiredPermission: 'custom_fields:read',
      descriptionKey: 'actions.openFormLayout.description',
      keywordsKey: 'actions.openFormLayout.keywords',
    });
    expect(KnownIconNameSchema.safeParse(action!.icon).success).toBe(true);
  });
});

/** Every `'formLayout.…'` / `'nav.formLayout.…'` key literal in the screen's sources. */
function keysNamedBySources(): string[] {
  const roots = ['src/admin/pages', 'src/admin/components', 'src/admin/lib'].map((dir) => resolve(MODULE_ROOT, dir));
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((entry) => {
      const path = resolve(dir, entry);
      if (statSync(path).isDirectory()) return walk(path);
      return /\.tsx?$/u.test(entry) && !/\.test\.tsx?$/u.test(entry) ? [path] : [];
    });
  const files = roots.flatMap(walk);
  const keys = new Set<string>();
  for (const file of files) {
    for (const match of readFileSync(file, 'utf8').matchAll(/'((?:nav\.)?formLayout\.[A-Za-z0-9_.-]+)'/gu)) {
      // A key built from a value (`formLayout.status.${status}`) ends in a dot here; its vocabulary is held below.
      if (!match[1]!.endsWith('.')) keys.add(match[1]!);
    }
  }
  return [...keys].sort();
}

describe('the form layout bundles (T068)', () => {
  const ours = (bundle: Record<string, unknown>): string[] =>
    Object.keys(bundle).filter((key) => key.startsWith('formLayout.') || key.startsWith('nav.formLayout.') || key.startsWith('actions.openFormLayout.'));

  it('ships every key in en and pl, flat, with text', () => {
    expect(ours(EN).length).toBeGreaterThan(0);
    expect(ours(PL).sort()).toEqual(ours(EN).sort());
    for (const key of ours(EN)) {
      expect(typeof EN[key], key).toBe('string');
      expect((EN[key] as string).trim(), key).not.toBe('');
      expect(typeof PL[key], key).toBe('string');
      expect((PL[key] as string).trim(), key).not.toBe('');
    }
  });

  it('has an English sentence for every key the screen names', () => {
    const named = keysNamedBySources();
    expect(named.length).toBeGreaterThan(20);
    expect(named.filter((key) => EN[key] === undefined)).toEqual([]);
  });

  it('labels every value of the server vocabularies the screen shows', () => {
    const wanted = [
      ...FORM_LAYOUT_ROW_STATUSES.map((status) => `formLayout.status.${status}`),
      ...FORM_LAYOUT_ROW_STATUSES.filter((status) => status !== 'active').map((status) => `formLayout.status.explain.${status}`),
      ...FORM_LAYOUT_OVERRIDE_CODES.map((code) => `formLayout.error.${code}`),
      ...FORM_LAYOUT_UNDO_CONFLICT_REASONS.map((reason) => `formLayout.undo.reason.${reason}`),
      ...OPERATOR_KINDS.map((kind) => `formLayout.kind.${kind}`),
      ...['core', 'deployment', 'package'].map((origin) => `formLayout.origin.${origin}`),
    ];
    expect(wanted.filter((key) => EN[key] === undefined || PL[key] === undefined)).toEqual([]);
  });
});
