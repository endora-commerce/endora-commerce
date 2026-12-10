import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { manifest } from '../manifest.js';

/**
 * Spec 206 WP-3, T034 / T038 (FR-060) — the editor's two permission codes and
 * the error code its writes answer with, declared by `_i18n` and labelled in
 * both shipped bundles. No role is given them: an operator grants them.
 */

const here = dirname(fileURLToPath(import.meta.url));
const bundle = (language: string): Record<string, string> =>
  JSON.parse(readFileSync(join(here, '../../i18n', `${language}.json`), 'utf8')) as Record<string, string>;

describe('the translations editor permissions and codes', () => {
  it('declares translations:read and translations:write', () => {
    const codes = (manifest.permissions ?? []).map((permission) => permission.code);
    expect(codes).toEqual(expect.arrayContaining(['translations:read', 'translations:write']));
  });

  it.each(['en', 'pl'])('labels both codes in %s', (language) => {
    const entries = bundle(language);
    expect(entries['adminRoles.permission.translations:read']).toBeTruthy();
    expect(entries['adminRoles.permission.translations:write']).toBeTruthy();
  });

  it('declares TRANSLATION_OVERRIDE_INVALID with a sentence in both bundles', () => {
    const codes = (manifest.errorCodes ?? []).map((entry) => entry.code);
    expect(codes).toContain('TRANSLATION_OVERRIDE_INVALID');
    for (const language of ['en', 'pl']) expect(bundle(language)['errors.TRANSLATION_OVERRIDE_INVALID']).toBeTruthy();
  });
});
