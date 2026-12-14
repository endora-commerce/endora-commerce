import { describe, expect, it } from 'vitest';
import { loadModuleBundles } from './bundle-loader.js';
import { KEY_RENAMES_FILE, KeyRenamesLoadError, loadKeyRenames, planKeyRenames, type RenameCandidate } from './key-renames.js';

/**
 * Spec 206 WP-9, T091 (FR-071) — a module may ship `<bundlesDir>/renames.json`,
 * `{ "old.key": "new.key" }`, so that the operator's overrides follow a key the
 * module renamed. On reconcile an override whose key is a rename source moves
 * to the target when the target exists and holds no override of its own at the
 * same language and scope; otherwise it stays, and the status derivation lists
 * it `orphaned` once the old key is gone.
 */

function files(map: Record<string, string>) {
  return {
    readFile: (path: string) => {
      const name = path.split('/').pop()!;
      if (!(name in map)) throw new Error(`ENOENT ${path}`);
      return map[name]!;
    },
    readDir: () => Object.keys(map),
    fileExists: (path: string) => path.endsWith('/i18n') || path.split('/').pop()! in map,
  };
}

describe('loadKeyRenames', () => {
  it('reads the file beside the bundles', () => {
    expect(KEY_RENAMES_FILE).toBe('renames.json');
    const renames = loadKeyRenames('orders', '/m', 'i18n', files({ 'renames.json': '{"old.title":"new.title"}' }));
    expect([...renames]).toEqual([['old.title', 'new.title']]);
  });

  it('answers no renames for a module without the file', () => {
    expect(loadKeyRenames('orders', '/m', 'i18n', files({ 'en.json': '{}' })).size).toBe(0);
  });

  it('follows a chain to its end, so an override two releases behind still lands on the current key', () => {
    const renames = loadKeyRenames('orders', '/m', 'i18n', files({ 'renames.json': '{"a":"b","b":"c"}' }));
    expect(Object.fromEntries(renames)).toEqual({ a: 'c', b: 'c' });
  });

  it.each([
    ['malformed JSON', '{', 'parse-failed'],
    ['a nested value', '{"a":{"b":"c"}}', 'invalid-shape'],
    ['a key renamed to itself', '{"a":"a"}', 'invalid-shape'],
    ['a cycle', '{"a":"b","b":"a"}', 'cycle'],
  ])('refuses %s', (_label, content, reason) => {
    try {
      loadKeyRenames('orders', '/m', 'i18n', files({ 'renames.json': content }));
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(KeyRenamesLoadError);
      expect((error as KeyRenamesLoadError).reason).toBe(reason);
      expect((error as KeyRenamesLoadError).moduleId).toBe('orders');
    }
  });
});

describe('the bundle loader and renames.json', () => {
  it('does not read renames.json as a language bundle', () => {
    const loaded = loadModuleBundles(
      'orders',
      '/m',
      'i18n',
      files({ 'en.json': '{"new.title":"Title"}', 'pl.json': '{"new.title":"Tytuł"}', 'renames.json': '{"old.title":"new.title"}' }),
    );
    expect([...loaded.byLanguage.keys()].sort()).toEqual(['en', 'pl']);
  });
});

describe('planKeyRenames', () => {
  const CH = '00000000-0000-4000-8000-0000000000c1';
  let next = 0;
  const candidate = (key: string, language = 'pl', salesChannelId: string | null = null): RenameCandidate => {
    next += 1;
    return { id: `row-${next}`, key, language, salesChannelId };
  };
  const keys = new Set(['new.title', 'new.count', 'taken.target']);
  const keyExists = (key: string): boolean => keys.has(key);

  it('moves an override from a renamed key to its target, per language and scope', () => {
    const pl = candidate('old.title');
    const de = candidate('old.title', 'de');
    const channel = candidate('old.title', 'pl', CH);
    const plan = planKeyRenames({ renames: new Map([['old.title', 'new.title']]), rows: [pl, de, channel], keyExists });
    expect(plan.moves).toEqual([
      { row: pl, to: 'new.title' },
      { row: de, to: 'new.title' },
      { row: channel, to: 'new.title' },
    ]);
    expect(plan.left).toEqual([]);
  });

  it('leaves an override whose target the module does not ship', () => {
    const row = candidate('old.gone');
    const plan = planKeyRenames({ renames: new Map([['old.gone', 'missing.key']]), rows: [row], keyExists });
    expect(plan.moves).toEqual([]);
    expect(plan.left).toEqual([{ row, to: 'missing.key', reason: 'target_missing' }]);
  });

  it("leaves an override whose target already holds the operator's text at the same language and scope", () => {
    const source = candidate('old.taken');
    const target = candidate('taken.target');
    const otherScope = candidate('old.taken', 'pl', CH);
    const plan = planKeyRenames({ renames: new Map([['old.taken', 'taken.target']]), rows: [source, target, otherScope], keyExists });
    expect(plan.left).toEqual([{ row: source, to: 'taken.target', reason: 'target_taken' }]);
    expect(plan.moves).toEqual([{ row: otherScope, to: 'taken.target' }]);
  });

  it('moves only the first of two sources renamed to one target', () => {
    const first = candidate('old.a');
    const second = candidate('old.b');
    const plan = planKeyRenames({
      renames: new Map([
        ['old.a', 'new.title'],
        ['old.b', 'new.title'],
      ]),
      rows: [first, second],
      keyExists,
    });
    expect(plan.moves).toEqual([{ row: first, to: 'new.title' }]);
    expect(plan.left).toEqual([{ row: second, to: 'new.title', reason: 'target_taken' }]);
  });

  it('leaves a row whose key is not a rename source alone', () => {
    const plan = planKeyRenames({ renames: new Map([['old.title', 'new.title']]), rows: [candidate('new.count')], keyExists });
    expect(plan).toEqual({ moves: [], left: [] });
  });
});
