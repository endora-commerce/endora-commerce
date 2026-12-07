/**
 * The trusted-proxy entry rule: an application's entry points leave the
 * client-address setting to the platform, which reads `TRUSTED_PROXY_HOPS` /
 * `TRUSTED_PROXY_ADDRESSES` where the server is built.
 *
 * An entry that passes its own `trustedProxy` replaces what the operator wrote
 * in the environment, and one that hands Fastify a `trustProxy` builds a server
 * the setting never reaches. Both are findings; a mention in a comment or a
 * string is not.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  analyzeEntries,
  analyzeEntrySource,
  declaredEntries,
} from './trusted-proxy-entries.js';

const ENTRY = '/instance/backend/src/index.ts';

const CLEAN_ENTRY = `
import { buildServer, composeApp } from '@endora-commerce/platform/composition';
const composition = await composeApp({ deploymentRoot: '.' });
const app = await buildServer({
  sessionCookieSecret: 'x',
  openApi: { title: 't', version: '0', serverUrl: 'http://localhost' },
  modules: composition.modules,
});
`;

describe('analyzeEntrySource — what an entry may not do', () => {
  it('passes an entry that leaves the setting to the platform', () => {
    const analysis = analyzeEntrySource(CLEAN_ENTRY, ENTRY);
    expect(analysis.sites).toBe(1);
    expect(analysis.findings).toEqual([]);
  });

  it('flags a `trustedProxy` passed to buildServer, which replaces the environment', () => {
    const source = CLEAN_ENTRY.replace('modules: composition.modules,', 'modules: [],\n  trustedProxy: 0,');
    const analysis = analyzeEntrySource(source, ENTRY);
    expect(analysis.findings.map((f) => f.property)).toEqual(['trustedProxy']);
    expect(analysis.findings[0]!.line).toBeGreaterThan(1);
  });

  it('flags the shorthand and the conditional spread this repository used to write', () => {
    const shorthand = CLEAN_ENTRY.replace('modules: composition.modules,', 'trustedProxy,');
    const spread = CLEAN_ENTRY.replace(
      'modules: composition.modules,',
      '...(trustedProxy === undefined ? {} : { trustedProxy }),',
    );
    expect(analyzeEntrySource(shorthand, ENTRY).findings).toHaveLength(1);
    expect(analyzeEntrySource(spread, ENTRY).findings).toHaveLength(1);
  });

  it('flags options assembled before the call, not only inside it', () => {
    const source = `
import { buildServer } from '@endora-commerce/platform/composition';
const options = { sessionCookieSecret: 'x', openApi: { title: 't', version: '0', serverUrl: '' }, trustedProxy: ['10.0.0.1'] };
const app = await buildServer(options);
`;
    expect(analyzeEntrySource(source, ENTRY).findings.map((f) => f.property)).toEqual(['trustedProxy']);
  });

  it('flags a Fastify `trustProxy` in an entry, which the setting never reaches', () => {
    const source = `${CLEAN_ENTRY}\nconst other = Fastify({ trustProxy: false });\n`;
    expect(analyzeEntrySource(source, ENTRY).findings.map((f) => f.property)).toEqual(['trustProxy']);
  });

  it('a member-access call counts as a server being built', () => {
    const source = `
import * as platform from '@endora-commerce/platform/composition';
const app = await platform.buildServer({ sessionCookieSecret: 'x', openApi: { title: 't', version: '0', serverUrl: '' }, trustedProxy: 1 });
`;
    const analysis = analyzeEntrySource(source, ENTRY);
    expect(analysis.sites).toBe(1);
    expect(analysis.findings).toHaveLength(1);
  });

  it('does not judge a file that builds no server', () => {
    const source = "export const settings = { trustedProxy: 1 };\n";
    const analysis = analyzeEntrySource(source, '/instance/backend/src/settings.ts');
    expect(analysis.sites).toBe(0);
    expect(analysis.findings).toEqual([]);
  });

  it('a mention in a comment or a string is not a finding', () => {
    const source = `${CLEAN_ENTRY}\n// trustedProxy: 1 is the platform's to read\nconst note = 'trustProxy: false';\n`;
    expect(analyzeEntrySource(source, ENTRY).findings).toEqual([]);
  });
});

describe('declaredEntries — the independent second author', () => {
  it('reads the entry sources off the member\'s `start` and `worker` scripts', () => {
    expect(
      declaredEntries({
        scripts: {
          start: 'node --env-file-if-exists=../.env dist/index.js',
          worker: 'node dist/worker.js',
          migrate: 'node dist/migrate.js',
        },
      }),
    ).toEqual(['index.ts', 'worker.ts']);
  });

  it('declares nothing for a manifest with neither script', () => {
    expect(declaredEntries({ scripts: { build: 'tsc' } })).toEqual([]);
    expect(declaredEntries({})).toEqual([]);
  });
});

describe('analyzeEntries — over a backend member on disk', () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  function member(files: Record<string, string>, scripts: Record<string, string>): string {
    dir = mkdtempSync(join(tmpdir(), 'trusted-proxy-entries-'));
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts }), 'utf8');
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(join(dir, 'src', path, '..'), { recursive: true });
      writeFileSync(join(dir, 'src', path), content, 'utf8');
    }
    return dir;
  }

  it('reads every source, counts each declared entry that builds a server, and reports findings', () => {
    const root = member(
      {
        'index.ts': CLEAN_ENTRY.replace('modules: composition.modules,', 'trustedProxy: 0,'),
        'worker.ts': CLEAN_ENTRY,
        'lib/helper.ts': 'export const x = 1;\n',
        'index.test.ts': CLEAN_ENTRY.replace('modules: composition.modules,', 'trustedProxy: 0,'),
      },
      { start: 'node dist/index.js', worker: 'node dist/worker.js' },
    );
    const result = analyzeEntries(root);
    expect(result.files).toBe(3);
    expect(result.sites).toBe(2);
    expect(result.expected).toBe(2);
    expect(result.covered).toBe(2);
    expect(result.findings.map((f) => f.file.endsWith('index.ts'))).toEqual([true]);
  });

  it('an entry the scripts name that builds no server is not covered', () => {
    const root = member(
      { 'index.ts': CLEAN_ENTRY, 'worker.ts': 'export {};\n' },
      { start: 'node dist/index.js', worker: 'node dist/worker.js' },
    );
    const result = analyzeEntries(root);
    expect(result.expected).toBe(2);
    expect(result.covered).toBe(1);
  });
});
