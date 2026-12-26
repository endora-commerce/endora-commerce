import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  hashSourceBody,
  cacheEntryPath,
  docIdFromSourcePath,
  materializedDocPath,
  pinMatches,
  readCacheEntry,
  readCacheEntryResult,
  serializeCacheEntry,
  sourceBodyLines,
  sourceKeyOf,
  writeCacheEntry,
  type TranslationCacheEntry,
  type TranslationCacheLayout,
} from '../../../scripts/lib/docs-translation-cache.js';

function layout(root: string): TranslationCacheLayout {
  return {
    repoRoot: root,
    cacheRoot: join(root, 'docs/translation-cache'),
    i18nDocsRoot: (locale: string) =>
      join(root, 'docs/i18n', locale, 'docusaurus-plugin-content-docs/current'),
  };
}

function sampleEntry(overrides: Partial<TranslationCacheEntry> = {}): TranslationCacheEntry {
  return {
    sourcePath: 'docs/docs/intro.md',
    locale: 'pl',
    sourceLines: sourceBodyLines('---\ntitle: Intro\n---\n\nWelcome.\n'),
    ...overrides,
  };
}

describe('docs-translation-cache', () => {
  it('derives stable source keys and doc ids', () => {
    expect(sourceKeyOf('docs/docs/architecture/kernel.md')).toBe(
      'docs--docs--architecture--kernel.md',
    );
    expect(docIdFromSourcePath('docs/docs/architecture/kernel.md')).toBe('architecture/kernel');
    expect(docIdFromSourcePath('packages/modules/catalog/docs/catalog.md')).toBe('modules/catalog');
    expect(docIdFromSourcePath('generated:module-reference/catalog')).toBe(
      'module-reference/catalog',
    );
  });

  it('maps materialized paths to the Docusaurus i18n layout', () => {
    const root = mkdtempSync(join(tmpdir(), 'docs-cache-'));
    try {
      const paths = layout(root);
      expect(materializedDocPath('pl', 'architecture/kernel', paths)).toBe(
        join(root, 'docs/i18n/pl/docusaurus-plugin-content-docs/current/architecture/kernel.md'),
      );
      expect(cacheEntryPath('pl', 'docs/docs/intro.md', paths)).toBe(
        join(root, 'docs/translation-cache/pl/docs--docs--intro.md.json'),
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('writes and reads cache entries under locale directories', () => {
    const root = mkdtempSync(join(tmpdir(), 'docs-cache-'));
    try {
      const paths = layout(root);
      const entry = sampleEntry();
      writeCacheEntry(entry, paths);
      expect(readCacheEntry('pl', entry.sourcePath, paths)).toEqual(entry);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('hashes only the normalised body with front matter stripped', () => {
    const source = '---\ntitle: Command Bus\n---\n\nBody text.\n';
    const withEditedTitle = source.replace('title: Command Bus', 'title: Different title');
    expect(hashSourceBody(source)).toBe(hashSourceBody(withEditedTitle));
    expect(hashSourceBody(source)).not.toBe(hashSourceBody(`${source}\nMore text.`));
  });

  it.each([
    ['a changed line', 'One.\n\nTwo, edited.\n\nThree.\n'],
    ['an added line', 'One.\n\nTwo.\nMore.\n\nThree.\n'],
    ['a removed line', 'One.\n\nThree.\n'],
    ['a moved section', 'Two.\n\nOne.\n\nThree.\n'],
    ['an added empty line', 'One.\n\n\nTwo.\n\nThree.\n'],
    ['trailing space', 'One. \n\nTwo.\n\nThree.\n'],
    ['a missing last line break', 'One.\n\nTwo.\n\nThree.'],
  ])('notices %s, in either form of pin', (_name, edited) => {
    const english = 'One.\n\nTwo.\n\nThree.\n';
    const perLine = sampleEntry({ sourceLines: sourceBodyLines(english) });
    const wholePage = { sourcePath: 'docs/docs/intro.md', locale: 'pl', sourceHash: hashSourceBody(english) };
    for (const pin of [perLine, wholePage]) {
      expect(pinMatches(pin, english)).toBe(true);
      expect(pinMatches(pin, `---\ntitle: Any\n---\n${english.replace(/\n/g, '\r\n')}`)).toBe(true);
      expect(pinMatches(pin, edited)).toBe(false);
    }
  });

  it('writes the pin only — never a copy of the translated page (issue #671)', () => {
    const root = mkdtempSync(join(tmpdir(), 'docs-cache-'));
    try {
      const paths = layout(root);
      const entry = sampleEntry();
      writeCacheEntry(entry, paths);
      const written = JSON.parse(
        readFileSync(cacheEntryPath('pl', entry.sourcePath, paths), 'utf8'),
      ) as Record<string, unknown>;
      expect(Object.keys(written).sort()).toEqual(['locale', 'sourceLines', 'sourcePath']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('reports an entry carrying anything beyond the pin as malformed', () => {
    const root = mkdtempSync(join(tmpdir(), 'docs-cache-'));
    try {
      const paths = layout(root);
      const entry = sampleEntry();
      const path = cacheEntryPath('pl', entry.sourcePath, paths);
      const write = (value: unknown): void => {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`, 'utf8');
      };

      expect(readCacheEntryResult('pl', entry.sourcePath, paths)).toEqual({ kind: 'absent' });

      const { sourceLines, ...identity } = entry;
      const stored = { ...identity, sourceLines: [...sourceLines, 'end'] };
      write(stored);
      expect(readCacheEntryResult('pl', entry.sourcePath, paths)).toEqual({ kind: 'pin', entry });

      // The pre-#671 shape: the whole translated page duplicated into the pin.
      write({ ...stored, content: '---\ntitle: Wstęp\n---\n\nWitamy.\n' });
      expect(readCacheEntryResult('pl', entry.sourcePath, paths)).toEqual({
        kind: 'malformed',
        reason: 'unexpected-key:content',
      });

      for (const lines of [['not-a-digest', 'end'], [...sourceLines], ['end'], [], 'end']) {
        write({ ...identity, sourceLines: lines });
        expect(readCacheEntryResult('pl', entry.sourcePath, paths)).toEqual({
          kind: 'malformed',
          reason: 'invalid-field:sourceLines',
        });
      }

      // A key twice parses, to the second one.
      write(serializeCacheEntry(entry).replace('  "locale"', '  "sourceLines": ["end"],\n  "locale"'));
      expect(readCacheEntryResult('pl', entry.sourcePath, paths)).toEqual({
        kind: 'malformed',
        reason: 'not-canonical',
      });

      // The form before the digest per line: one hash of the page.
      const wholePage = { ...identity, sourceHash: hashSourceBody('Welcome.\n') };
      const meta = { provider: 'manual', updatedAt: '2026-09-17T08:00:00.000Z' };
      write({ ...wholePage, meta });
      expect(readCacheEntryResult('pl', entry.sourcePath, paths)).toEqual({ kind: 'pin', entry: wholePage });
      write({ ...wholePage, meta, sourceLines: ['end'] });
      expect(readCacheEntryResult('pl', entry.sourcePath, paths)).toEqual({
        kind: 'malformed',
        reason: 'unexpected-key:meta',
      });
      write({ ...wholePage, meta, sourceHash: 'not-a-digest' });
      expect(readCacheEntryResult('pl', entry.sourcePath, paths)).toEqual({
        kind: 'malformed',
        reason: 'invalid-field:sourceHash',
      });

      write({ ...stored, sourcePath: 'docs/docs/other.md' });
      expect(readCacheEntryResult('pl', entry.sourcePath, paths)).toEqual({
        kind: 'malformed',
        reason: 'invalid-field:sourcePath',
      });

      write({ ...stored, locale: 'de' });
      expect(readCacheEntryResult('pl', entry.sourcePath, paths)).toEqual({
        kind: 'malformed',
        reason: 'invalid-field:locale',
      });

      // An unresolved merge conflict left in the file.
      write('<<<<<<< HEAD\n{}\n=======\n{}\n>>>>>>> branch\n');
      expect(readCacheEntryResult('pl', entry.sourcePath, paths)).toEqual({
        kind: 'malformed',
        reason: 'invalid-json',
      });
      expect(() => readCacheEntry('pl', entry.sourcePath, paths)).toThrow(/invalid-json/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
