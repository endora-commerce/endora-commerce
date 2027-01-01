import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Issue #3755 — a subscriber's consents go to the proof archive whenever the subscriber is deleted, so every
 * way a `newsletter_subscribers` row can be deleted has to pass through it. A static read of the tree, since
 * a deletion path added later would otherwise erase consents without any test noticing:
 *
 * - **in this module**, every `em.remove(…)` in a file that names `NewsletterSubscriber` removes either a
 *   suppression the file names, or a subscriber after `archiveBeforeDelete(` in the same file;
 * - **anywhere**, no statement deletes the table's rows another way: no `nativeDelete(NewsletterSubscriber`,
 *   no query builder `delete` over it, and no SQL `delete from "newsletter_subscribers"` outside a migration
 *   or a test.
 */
const BACKEND = fileURLToPath(new URL('.', import.meta.url));
const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name.startsWith('.')) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (/\.(ts|tsx|mts)$/.test(name) && !/\.test\.tsx?$/.test(name) && !name.endsWith('.d.ts')) out.push(path);
  }
  return out;
}

/** The files a row could be deleted from at runtime: every package's and the backend's sources. */
function runtimeSources(): string[] {
  const roots = [join(REPO, 'backend', 'src'), join(REPO, 'backend', 'scripts')];
  for (const group of ['packages', join('packages', 'modules')]) {
    for (const name of readdirSync(join(REPO, group))) {
      const src = join(REPO, group, name, 'src');
      try {
        if (statSync(src).isDirectory()) roots.push(src);
      } catch {
        // A directory without sources, such as the modules group itself.
      }
    }
  }
  return [...new Set(roots)].flatMap((root) => walk(root)).filter((file) => !/[/\\]migrations[/\\]/.test(file));
}

/** What a file removes with `em.remove(…)`, by the expression it hands over. */
const removals = (source: string): string[] => [...source.matchAll(/\bem\.remove\(\s*([\w.]+)\s*\)/g)].map((match) => match[1]!);

/**
 * The statements outside this module that delete subscribers without the archive, each with why. The demo's
 * reset deletes the subscriptions of the demo organisation it seeded, which are nobody's consents.
 */
const DELETES_WITHOUT_ARCHIVE: Record<string, string> = {
  'packages/demo-composition/src/demo-usage.ts': "the demo's reset withdraws what using the demo organisation left behind",
};

/** The suppressions a subscriber write lifts — a suppression row, not a subscriber. */
const SUPPRESSION_REMOVALS: Record<string, readonly string[]> = {
  'commands/confirm-subscriber.command.ts': ['suppressed'],
  'commands/subscribe-subscriber.command.ts': ['suppressed'],
};

describe('every deletion of a newsletter subscriber archives its consents (#3755)', () => {
  const files = walk(BACKEND).map((file) => ({ file: relative(BACKEND, file).split('\\').join('/'), source: readFileSync(file, 'utf8') }));
  const naming = files.filter(({ source }) => /\bNewsletterSubscriber\b/.test(source));

  it('finds the two erasures, each archiving before it removes', () => {
    const deleting = naming
      .filter(({ file, source }) => removals(source).some((removed) => !(SUPPRESSION_REMOVALS[file] ?? []).includes(removed)))
      .map(({ file }) => file)
      .sort();
    expect(deleting).toEqual(['commands/delete-subscriber.command.ts', 'commands/erase-subscribers-for-account.command.ts']);
    for (const file of deleting) {
      const source = naming.find((entry) => entry.file === file)!.source;
      const archive = source.indexOf('archiveBeforeDelete(');
      expect(archive, `${file} archives`).toBeGreaterThan(-1);
      expect(archive, `${file} archives before it removes`).toBeLessThan(source.search(/\bem\.remove\(/));
    }
  });

  it('removes nothing else in a file that names the subscriber entity', () => {
    for (const [file, allowed] of Object.entries(SUPPRESSION_REMOVALS)) {
      const source = naming.find((entry) => entry.file === file)?.source;
      expect(source, file).toBeDefined();
      expect(removals(source!).every((removed) => allowed.includes(removed)), file).toBe(true);
    }
  });

  it('deletes no subscriber row by any other statement, anywhere in the runtime tree', () => {
    const offenders = runtimeSources().filter((file) => {
      const source = readFileSync(file, 'utf8');
      return (
        /nativeDelete\(\s*NewsletterSubscriber\s*[,)]/.test(source) ||
        /createQueryBuilder\(\s*NewsletterSubscriber\b[^)]*\)[\s\S]{0,200}?\.delete\(/.test(source) ||
        /delete\s+from\s+"?newsletter_subscribers"?(?![\w])/i.test(source)
      );
    });
    const found = offenders.map((file) => relative(REPO, file).split('\\').join('/'));
    expect(found.filter((file) => !(file in DELETES_WITHOUT_ARCHIVE))).toEqual([]);
    // An entry whose statement is gone is stale, and is dropped with it.
    expect(Object.keys(DELETES_WITHOUT_ARCHIVE).filter((file) => !found.includes(file))).toEqual([]);
  });
});
