import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { serializeCacheEntry, sourceBodyLines } from '../../../scripts/lib/docs-translation-cache.js';

/**
 * Two branches that each change an English page and pin it, merged by git. Where git merges the page
 * it merges the pin, and a pin merged without a conflict is the pin of the merged page.
 */
let repo: string;
const git = (...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...args], {
    cwd: repo,
    encoding: 'utf8',
  });

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'pin-merge-'));
  git('init', '-q', '-b', 'base');
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

const pinOf = (page: string): string =>
  serializeCacheEntry({ sourcePath: 'docs/docs/page.md', locale: 'pl', sourceLines: sourceBodyLines(page) });

function commit(pages: readonly string[]): void {
  pages.forEach((page, index) => {
    writeFileSync(join(repo, `${index}.md`), page);
    writeFileSync(join(repo, `${index}.json`), pinOf(page));
  });
  git('add', '-A');
  git('commit', '-q', '--allow-empty', '-m', 'x');
}

/** What git makes of each page and its pin when `ours` and `theirs` leave `base`. */
function merged(base: readonly string[], ours: readonly string[], theirs: readonly string[]) {
  commit(base);
  git('checkout', '-q', '-b', 'theirs');
  commit(theirs);
  git('checkout', '-q', '-b', 'ours', 'base');
  commit(ours);
  spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', 'merge', '-q', '--no-edit', 'theirs'], { cwd: repo });
  const conflicts = new Set(git('diff', '--name-only', '--diff-filter=U').split('\n'));
  return base.map((_page, index) => ({
    page: conflicts.has(`${index}.md`) ? null : readFileSync(join(repo, `${index}.md`), 'utf8'),
    pin: conflicts.has(`${index}.json`) ? null : readFileSync(join(repo, `${index}.json`), 'utf8'),
  }));
}

const PAGE = `---
title: Page
---

# Page

Opening.

## First

First text.

## Second

Second text.

| Setting | Meaning |
| --- | --- |
| a | one |
| b | two |
| c | three |

## Third

Third text.
`;
const edit = (from: string, to: string): string => {
  expect(PAGE).toContain(from);
  return PAGE.replace(from, to);
};

describe('two pins merged by git', () => {
  it.each([
    ['two sections apart', edit('Opening.', 'Opening, new.'), edit('Third text.', 'Third, new.')],
    ['neighbouring sections', edit('First text.', 'First, new.'), edit('Second text.', 'Second, new.')],
    ['a heading and the text under it', edit('## First', '## The first'), edit('First text.', 'First, new.')],
    ['two rows of one table', edit('| a | one |', '| a | 1 |'), edit('| c | three |', '| c | 3 |')],
    ['a section added and the next one changed', edit('## Second', '## New\n\nNew text.\n\n## Second'), edit('Second text.', 'Second, new.')],
    ['a section removed and another changed', edit('## First\n\nFirst text.\n\n', ''), edit('Third text.', 'Third, new.')],
    ['the last line and the first', edit('Third text.', 'Third, new.'), edit('# Page', '# The page')],
    ['the same change on both sides', edit('First text.', 'First, new.'), edit('First text.', 'First, new.')],
  ])('%s: a clean merge, and the pin of the merged page', (_name, ours, theirs) => {
    const [result] = merged([PAGE], [ours], [theirs]);
    expect(result!.page).not.toBeNull();
    expect(result!.pin).toBe(pinOf(result!.page!));
  });

  it.each([
    ['the same line', edit('First text.', 'First, mine.'), edit('First text.', 'First, theirs.')],
    ['two lines that touch', edit('| a | one |', '| a | 1 |'), edit('| b | two |', '| b | 2 |')],
    ['a removed section that the other side changed', edit('## First\n\nFirst text.\n\n', ''), edit('First text.', 'First, new.')],
  ])('%s: a conflict in the pin as in the page', (_name, ours, theirs) => {
    expect(merged([PAGE], [ours], [theirs])).toEqual([{ page: null, pin: null }]);
  });

  it('gives a pin that does not fit when only one side pinned its change', () => {
    commit([PAGE]);
    git('checkout', '-q', '-b', 'theirs');
    writeFileSync(join(repo, '0.md'), edit('Third text.', 'Third, new.'));
    git('commit', '-qam', 'no pin');
    git('checkout', '-q', '-b', 'ours', 'base');
    commit([edit('First text.', 'First, new.')]);
    git('merge', '-q', '--no-edit', 'theirs');
    expect(readFileSync(join(repo, '0.json'), 'utf8')).not.toBe(pinOf(readFileSync(join(repo, '0.md'), 'utf8')));
  });

  it('holds over 400 pages with random changes on both sides', () => {
    let seed = 20261226;
    const below = (n: number): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * n);
    };
    const line = (): string => ['', '', '## H', '- item', '  nested', `text ${below(12)}`, `| ${below(9)} |`][below(7)]!;
    const change = (page: string): string => {
      const lines = page.split('\n');
      for (let edits = 1 + below(3); edits > 0; edits -= 1) {
        const at = below(lines.length);
        const block = Array.from({ length: 1 + below(3) }, line);
        const kind = below(4);
        if (kind === 0) lines.splice(at, 1, line());
        else if (kind === 1) lines.splice(at, 0, ...block);
        else if (kind === 2) lines.splice(at, block.length);
        else lines.splice(below(lines.length), 0, ...lines.splice(at, block.length));
      }
      return lines.join('\n');
    };
    const base = Array.from({ length: 400 }, () => `${Array.from({ length: 10 + below(40) }, line).join('\n')}\n`);
    const results = merged(base, base.map(change), base.map(change));

    const pages = results.filter((result) => result.page !== null);
    const both = pages.filter((result) => result.pin !== null);
    for (const { page, pin } of both) expect(pin).toBe(pinOf(page!));
    // These pages repeat the same few lines and move them about, so git, which also looks at
    // indentation when a change could sit in two places, now and then places it otherwise in the pin
    // and refuses there. That costs a re-pin; it never yields a pin that is wrong.
    expect(pages.length - both.length).toBeLessThanOrEqual(8);
    // Both outcomes are really met.
    expect(both.length).toBeGreaterThan(100);
    expect(results.length - pages.length).toBeGreaterThan(50);
  }, 60_000);
});
