import { existsSync, globSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SUPPORTED_LANGUAGES } from '@endora-commerce/contracts';

/**
 * Issue #3869 — a module's check of a setting refuses in the panel's language.
 *
 * `VALIDATION_FAILED` has no sentence of its own, so the error envelope answers
 * such a refusal in English unless it is marked with a sentence of the module's
 * bundle (`localizableError`). This holds every setting check to it: one added
 * tomorrow without a sentence fails here. A refusal under any other code is
 * answered with the sentence registered for that code.
 */

const REPO = resolve(import.meta.dirname, '../../../..');

const sources = globSync('packages/modules/*/src/backend/**/*.ts', { cwd: REPO })
  .filter((file) => !file.endsWith('.test.ts'))
  .map((file) => ({ file, source: readFileSync(resolve(REPO, file), 'utf8') }));
/** The setting checks, and every other source that names one of these sentences. */
const checks = sources.filter(({ source }) => /: SettingWriteValidator \{/.test(source) && source.includes('ERROR_CODES.VALIDATION_FAILED'));

const count = (source: string, text: string): number => source.split(text).length - 1;
const placeholders = (sentence: string): string[] => [...sentence.matchAll(/\{(\w+)\}/g)].map((match) => match[1]!).sort();

describe('the refusals of the setting checks (#3869)', () => {
  it('finds the checks', () => {
    expect(checks.length).toBeGreaterThan(10);
  });

  it.each(checks)('$file marks each refusal with a sentence', ({ source }) => {
    expect(count(source, 'localizableError(')).toBe(count(source, 'ERROR_CODES.VALIDATION_FAILED'));
  });

  it.each([...new Set([...checks, ...sources.filter(({ source }) => source.includes("'settingRefusals."))])])('$file names sentences its module has in every language', ({ file, source }) => {
    const keys = [...new Set([...source.matchAll(/'(settingRefusals\.[\w.]+)'/g)].map((match) => match[1]!))];
    expect(keys).not.toEqual([]);
    const bundles = SUPPORTED_LANGUAGES.map((language) => {
      const path = resolve(REPO, file.split('/').slice(0, 3).join('/'), 'i18n', `${language}.json`);
      return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Record<string, string>) : {};
    });
    for (const key of keys) {
      const sentences = bundles.map((bundle) => bundle[key]);
      expect(sentences, key).not.toContain(undefined);
      expect(new Set(sentences.map((sentence) => placeholders(sentence!).join())).size, key).toBe(1);
    }
  });
});
