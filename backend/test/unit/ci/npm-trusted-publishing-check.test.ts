/**
 * `scripts/npm-trusted-publishing-check.mjs` asks npm, before the first publish,
 * whether it accepts the workflow for every package about to be published. The
 * registry and GitHub's id-token endpoint are one local server here, and `pnpm`
 * is a stand-in that lists three packages.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { readJobSteps, readWorkflowJobs } from '../../helpers/actions-workflows.js';

const SCRIPT = fileURLToPath(new URL('../../../../scripts/npm-trusted-publishing-check.mjs', import.meta.url));
const WORKFLOW = fileURLToPath(new URL('../../../../.github/workflows/publish.yml', import.meta.url));

const ID_TOKEN = 'eyJhbGciOiJSUzI1NiJ9.eyJ0ZXN0Ijp0cnVlfQ.c2lnbmF0dXJl';
const NPM_TOKEN = `npm_${'Ab1'.repeat(12)}`;

interface Registry {
  /** The versions npm serves; a package left out is new on npm. */
  versions: Record<string, readonly string[]>;
  /** The statuses the exchange answers, one per request, the last one kept; 201 when left out. */
  exchange: Record<string, readonly number[]>;
  idToken: number;
}

describe('scripts/npm-trusted-publishing-check.mjs', () => {
  let directory: string;
  let server: Server;
  let origin: string;
  let registry: Registry;
  let requests: string[];

  beforeEach(async () => {
    registry = {
      versions: { '@shop/a': ['1.0.0'], '@shop/b': ['1.0.0'], front: ['1.0.0'] },
      exchange: {},
      idToken: 200,
    };
    requests = [];
    server = createServer((request, response) => {
      const path = decodeURIComponent(request.url ?? '');
      requests.push(`${request.method} ${path}`);
      const answer = (status: number, body: unknown): void => {
        response.writeHead(status, { 'content-type': 'application/json' });
        response.end(JSON.stringify(body));
      };
      if (path.startsWith('/idtoken')) {
        const asked = request.headers.authorization === 'Bearer runner';
        answer(asked ? registry.idToken : 401, { value: registry.idToken === 200 ? ID_TOKEN : undefined });
      } else if (path.startsWith('/-/npm/v1/oidc/token/exchange/package/')) {
        const name = path.slice('/-/npm/v1/oidc/token/exchange/package/'.length);
        const left = registry.exchange[name] ?? [201];
        if (left.length > 1) registry.exchange[name] = left.slice(1);
        const known = request.method === 'POST' && request.headers.authorization === `Bearer ${ID_TOKEN}`;
        const status = known ? left[0]! : 401;
        answer(status, status === 201 ? { token: NPM_TOKEN } : { message: `refused ${NPM_TOKEN}` });
      } else {
        const versions = registry.versions[path.slice(1)];
        answer(versions ? 200 : 404, { versions: Object.fromEntries((versions ?? []).map((each) => [each, {}])) });
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;

    directory = mkdtempSync(join(tmpdir(), 'npm-trusted-publishing-'));
    const listed = [
      { name: 'root', version: '0.0.0', private: true },
      { name: '@shop/a', version: '1.1.0', private: false },
      { name: '@shop/b', version: '1.1.0', private: false },
      { name: 'front', version: '1.1.0', private: false },
    ];
    writeFileSync(join(directory, 'pnpm'), `#!/bin/sh\ncat <<'JSON'\n${JSON.stringify(listed)}\nJSON\n`, { mode: 0o755 });
  });
  afterEach(async () => {
    rmSync(directory, { recursive: true, force: true });
    await new Promise((resolve) => server.close(resolve));
  });

  const run = (env: Record<string, string> = {}): Promise<{ status: number | null; stdout: string; stderr: string }> =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [SCRIPT, origin], {
        env: {
          PATH: `${directory}:${process.env.PATH ?? ''}`,
          ACTIONS_ID_TOKEN_REQUEST_URL: `${origin}idtoken?api-version=2.0`,
          ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'runner',
          NPM_TRUSTED_PUBLISHING_RETRY_MS: '1',
          ...env,
        },
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => (stdout += String(chunk)));
      child.stderr.on('data', (chunk) => (stderr += String(chunk)));
      child.on('close', (status) => resolve({ status, stdout, stderr }));
    });

  it('passes when npm accepts every package, having asked for each with npm\'s audience', async () => {
    const { status, stdout, stderr } = await run();
    expect(status, stderr).toBe(0);
    expect(stdout).toContain('trusted publisher of all 3 packages to publish');
    expect(requests.filter((each) => each.startsWith('GET /idtoken'))).toEqual(
      Array.from({ length: 3 }, () => 'GET /idtoken?api-version=2.0&audience=npm:127.0.0.1'),
    );
    expect(requests.filter((each) => each.startsWith('PUT'))).toEqual([]);
  });

  it('stops when npm refuses one, names it, and says what may be wrong', async () => {
    registry.exchange['@shop/b'] = [404];
    const { status, stderr } = await run();
    expect(status).toBe(2);
    expect(stderr).toContain('nothing was published: trusted publishing would fail for 1 of 3 packages');
    expect(stderr).toContain('@shop/b@1.1.0 (the exchange answered 404)');
    expect(stderr).toContain('within 2 days of its creation');
    expect(stderr).not.toContain('@shop/a@');
  });

  it('tells a package that is new on npm from a refused one, and names the procedure', async () => {
    delete registry.versions.front;
    const { status, stderr } = await run();
    expect(status).toBe(2);
    expect(stderr).toMatch(/not on npm yet[^\n]*A package that is new on npm[^\n]*\n {2}front@1\.1\.0\n/);
    expect(requests.some((each) => each.includes('exchange/package/front'))).toBe(false);
  });

  it('does not ask about a version the registry already serves', async () => {
    registry.versions['@shop/a'] = ['1.0.0', '1.1.0'];
    registry.exchange['@shop/a'] = [404];
    const { status, stdout, stderr } = await run();
    expect(status, stderr).toBe(0);
    expect(stdout).toContain('all 2 packages to publish; 1 already published');
  });

  it('tries again when the registry fails for a moment', async () => {
    registry.exchange['@shop/a'] = [503, 201];
    expect((await run()).status).toBe(0);
  });

  it('stops, and does not blame the entry, when the registry keeps failing', async () => {
    registry.exchange['@shop/a'] = [503];
    const { status, stderr } = await run();
    expect(status).toBe(2);
    expect(stderr).toContain('no usable answer');
    expect(stderr).toContain('@shop/a@1.1.0 (the exchange answered 503)');
    expect(stderr).not.toContain('within 2 days');
  });

  it('stops when GitHub gives no id token, or the job may not ask for one', async () => {
    registry.idToken = 403;
    const refused = await run();
    expect(refused.status).toBe(2);
    expect(refused.stderr).toContain('GitHub gave no id token (403)');
    const absent = await run({ ACTIONS_ID_TOKEN_REQUEST_URL: '' });
    expect(absent.status).toBe(2);
    expect(absent.stderr).toContain('no OIDC token is available');
  });

  it('never prints a credential', async () => {
    registry.exchange['@shop/b'] = [404];
    const { stdout, stderr } = await run();
    expect(stdout + stderr).not.toMatch(/eyJ|npm_Ab1|runner/);
  });
});

describe('publish.yml asks npm before it publishes', () => {
  it('runs the check in the publish step, before `changeset publish`, and lets it stop the step', () => {
    const job = readWorkflowJobs(readFileSync(WORKFLOW, 'utf8')).find((each) => each.name === 'publish:packages');
    const lines = readJobSteps(job!).find((step) => step.name === 'changeset publish')?.runLines ?? [];
    const check = lines.findIndex((line) => line.includes('npm-trusted-publishing-check.mjs'));
    expect(lines[check]).toBe('node scripts/npm-trusted-publishing-check.mjs "$ENDORA_NPM_REGISTRY"');
    expect(check).toBeLessThan(lines.findIndex((line) => line.startsWith('pnpm exec changeset publish')));
  });
});
