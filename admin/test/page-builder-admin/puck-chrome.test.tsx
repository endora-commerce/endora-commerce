import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import type { ReactNode } from 'react';
import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Config } from '@puckeditor/core';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import {
  PUCK_DICTIONARY_KEYS,
  usePuckChrome,
  withRootNameLabel,
  type PuckSubject,
} from '../../../packages/page-builder-admin/src/chrome/puck-chrome';

/** Issues #3135 and #3181 — Puck's own words, in the admin's language. */

const bundle = (language: 'en' | 'pl'): Record<string, string> =>
  JSON.parse(readFileSync(resolve(process.cwd(), `../packages/modules/_i18n/i18n/${language}.json`), 'utf8')) as Record<
    string,
    string
  >;

/** Puck exports the type of its dictionary, not the dictionary: read it from the package. */
function puckDictionary(): Record<string, string> {
  const dist = dirname(createRequire(import.meta.url).resolve('@puckeditor/core'));
  for (const file of readdirSync(dist).filter((name) => /\.m?js$/.test(name))) {
    const source = readFileSync(resolve(dist, file), 'utf8');
    const start = source.indexOf('var defaultDictionary = {');
    if (start < 0) continue;
    const body = source.slice(start, source.indexOf('};', start));
    return Object.fromEntries([...body.matchAll(/^\s*"([a-z0-9-]+)": "([^"]*)"/gm)].map((m) => [m[1], m[2]]));
  }
  throw new Error('no default dictionary in @puckeditor/core');
}

const chrome = (language: 'en' | 'pl', subject?: PuckSubject) =>
  renderHook(() => usePuckChrome(subject), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <TranslationProvider
        language={language}
        initialBundle={{ core: bundle(language) }}
        {...(language === 'en' ? {} : { initialFallbackBundle: { core: bundle('en') } })}
      >
        {children}
      </TranslationProvider>
    ),
  }).result.current;

const placeholders = (text: string): string[] => (text.match(/\{\w+\}/g) ?? []).sort();

describe('the words of the page builders (#3135)', () => {
  it('covers every message of the installed Puck, with its English words', () => {
    expect([...PUCK_DICTIONARY_KEYS].sort()).toEqual(Object.keys(puckDictionary()).sort());
    expect(chrome('en').dictionary).toEqual(puckDictionary());
  });

  it('answers each message in Polish and keeps the placeholders Puck fills', () => {
    const english = puckDictionary();
    const polish = chrome('pl').dictionary as Record<string, string>;
    for (const key of PUCK_DICTIONARY_KEYS) {
      expect(bundle('pl')[`pageBuilder.puck.${key}`], key).toBeTruthy();
      expect(placeholders(polish[key]!), key).toEqual(placeholders(english[key]!));
    }
    expect(polish['label-page']).toBe('Strona');
    expect(polish['outline-header-title']).toBe('Struktura');
  });

  it('names what the canvas holds', () => {
    expect(chrome('pl', 'email').dictionary['label-page']).toBe('E-mail');
    expect(chrome('pl', 'document').dictionary['label-page']).toBe('Dokument');
  });

  it('names the three preview widths', () => {
    const viewports = [360, 800, 1280].map((width) => ({ width, height: 'auto' as const, label: 'x' }));
    expect(chrome('pl').nameViewports(viewports).map((v) => v.label)).toEqual(['Telefon', 'Tablet', 'Komputer']);
  });

  it("labels Puck's own root field, and leaves declared root fields alone", () => {
    const bare = withRootNameLabel({ components: {}, root: { render: () => <i /> } } as Config, 'Nazwa');
    expect(bare.root?.fields).toEqual({ title: { type: 'text', label: 'Nazwa' } });
    expect(bare.root?.render).toBeTypeOf('function');
    const own = { components: {}, root: { fields: { margin: { type: 'number' } } } } as unknown as Config;
    expect(withRootNameLabel(own, 'Nazwa')).toBe(own);
  });
});
