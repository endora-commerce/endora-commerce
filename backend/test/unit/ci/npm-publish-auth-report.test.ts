/**
 * `scripts/npm-publish-auth-report.mjs` reads npm's debug logs after
 * `changeset publish` and says, per package, which npm published it and whether
 * the OIDC exchange or the token authenticated it. `changeset publish` discards
 * npm's output on success, so these logs are the only witness.
 *
 * The fixtures are shaped on logs npm 11.21.3 and npm 10 wrote for a real
 * `pnpm publish --dry-run` of `@endora-commerce/contracts`, with the registry
 * replaced and the lines a publish adds (the PUT) appended. What is asserted is
 * the report's reading of them, and that nothing resembling a credential ever
 * reaches its output, whatever line of the log it sits on.
 *
 * The second half holds `publish.yml` to the wiring the report depends on:
 * pnpm told which npm to start, that npm asked in the publish step itself, the
 * logs kept in a known directory, and the report run before the step exits with
 * the publish's own status.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { readJobEnv, readJobSteps, readWorkflowJobs } from '../../helpers/actions-workflows.js';

const SCRIPT = fileURLToPath(new URL('../../../../scripts/npm-publish-auth-report.mjs', import.meta.url));
const WORKFLOW = fileURLToPath(new URL('../../../../.github/workflows/publish.yml', import.meta.url));

const REGISTRY = 'https://registry.npmjs.org';
const NPM_TOKEN = `npm_${'Ab1'.repeat(12)}`;
const JWT = 'eyJhbGciOiJSUzI1NiJ9.eyJyZXBvc2l0b3J5IjoiZXhhbXBsZSJ9.c2lnbmF0dXJlLXZhbHVl';

/** npm's log-file layout: a running line number, the level, then the message. */
function npmLog(lines: readonly string[]): string {
  return `${lines.map((line, index) => `${index} ${line}`).join('\n')}\n`;
}

function publishLog({
  npm = '11.21.3',
  tarball,
  name,
  middle,
  exit = 0,
}: {
  npm?: string;
  tarball: string;
  name: string;
  middle: readonly string[];
  exit?: number;
}): string {
  return npmLog([
    `verbose cli /opt/hostedtoolcache/node/22.22.2/x64/bin/node /home/runner/work/_temp/npm11/node_modules/.bin/npm`,
    `info using npm@${npm}`,
    'info using node@v22.22.2',
    'silly config load:file:/home/runner/.npmrc',
    `verbose title npm publish ${tarball}`,
    `verbose argv "publish" "--ignore-scripts" "${tarball}" "--json" "--access" "public" "--tag" "latest" "--no-git-checks"`,
    `verbose publish [ '${tarball}' ]`,
    `http cache file:/tmp/0d3ea7a0/${tarball} 0ms (cache hit)`,
    ...middle,
    `notice Publishing to ${REGISTRY}/ with tag latest and public access`,
    `verbose exit ${exit}`,
    ...(exit === 0 ? ['info ok'] : []),
  ]).replace(/\$NAME/g, name);
}

const ID_TOKEN = `http fetch GET https://pipelines.actions.githubusercontent.com/abc/idtoken?api-version=2.0&audience=npm%3Aregistry.npmjs.org 200 41ms`;

const OIDC_SUCCESS = publishLog({
  tarball: 'endora-commerce-contracts-0.118.0.tgz',
  name: '@endora-commerce%2fcontracts',
  middle: [
    ID_TOKEN,
    `http fetch POST 201 ${REGISTRY}/-/npm/v1/oidc/token/exchange/package/$NAME 312ms`,
    'verbose oidc Successfully retrieved and set token',
    `http fetch GET 200 ${REGISTRY}/$NAME 88ms (cache miss)`,
    `http fetch PUT 200 ${REGISTRY}/$NAME 2051ms`,
  ],
});

const EXCHANGE_REFUSED = publishLog({
  tarball: 'endora-commerce-platform-0.118.0.tgz',
  name: '@endora-commerce%2fplatform',
  middle: [
    ID_TOKEN,
    `http fetch POST 404 ${REGISTRY}/-/npm/v1/oidc/token/exchange/package/$NAME 120ms`,
    'verbose oidc Failed token exchange request with body message: OIDC token exchange error - package not found',
    `http fetch GET 200 ${REGISTRY}/$NAME 70ms (cache miss)`,
    `http fetch PUT 200 ${REGISTRY}/$NAME 1980ms`,
  ],
});

const FIRST_PUBLISH = publishLog({
  tarball: 'endora-commerce-mod-url-redirects-0.118.0.tgz',
  name: '@endora-commerce%2fmod-url-redirects',
  middle: [
    ID_TOKEN,
    `http fetch POST 404 ${REGISTRY}/-/npm/v1/oidc/token/exchange/package/$NAME 101ms`,
    'verbose oidc Failed token exchange request with body message: Package not found',
    `http fetch GET 404 ${REGISTRY}/$NAME 60ms (cache skip)`,
    `http fetch PUT 200 ${REGISTRY}/$NAME 1700ms`,
  ],
});

const NPM_10 = publishLog({
  npm: '10.9.7',
  tarball: 'endora-commerce-admin-kit-0.118.0.tgz',
  name: '@endora-commerce%2fadmin-kit',
  middle: [`http fetch PUT 200 ${REGISTRY}/$NAME 1500ms`],
});

const SKIPPED = publishLog({
  tarball: 'endora-commerce-cli-0.118.0.tgz',
  name: '@endora-commerce%2fcli',
  middle: [
    'silly oidc Skipped because incorrect permissions for id-token within GitHub workflow',
    `http fetch GET 200 ${REGISTRY}/$NAME 60ms (cache miss)`,
    `http fetch PUT 200 ${REGISTRY}/$NAME 1700ms`,
  ],
});

const PUT_REFUSED = publishLog({
  tarball: 'endora-commerce-storefront-kit-0.118.0.tgz',
  name: '@endora-commerce%2fstorefront-kit',
  exit: 1,
  middle: [
    ID_TOKEN,
    `http fetch POST 201 ${REGISTRY}/-/npm/v1/oidc/token/exchange/package/$NAME 312ms`,
    'verbose oidc Successfully retrieved and set token',
    `http fetch GET 200 ${REGISTRY}/$NAME 88ms (cache miss)`,
    `http fetch PUT 403 ${REGISTRY}/$NAME 900ms`,
    'error code E403',
  ],
});

/** Credentials on every kind of line: one the report reads, and ones it never should. */
const CREDENTIALS = publishLog({
  tarball: 'endora-commerce-contracts-0.118.0.tgz',
  name: '@endora-commerce%2fcontracts',
  middle: [
    `silly config //registry.npmjs.org/:_authToken=${NPM_TOKEN}`,
    `verbose headers {"authorization":"Bearer ${JWT}"}`,
    ID_TOKEN,
    `http fetch POST 400 ${REGISTRY}/-/npm/v1/oidc/token/exchange/package/$NAME 120ms`,
    `verbose oidc Failed token exchange request with body message: rejected ${NPM_TOKEN} Bearer ${JWT}`,
    `verbose oidc Failure with message: Authorization: Bearer ${JWT} _authToken=${NPM_TOKEN} ${JWT}`,
    `http fetch GET 200 ${REGISTRY}/$NAME 70ms (cache miss)`,
    `http fetch PUT 200 ${REGISTRY}/$NAME 1980ms`,
  ],
});

const VIEW = npmLog([
  'info using npm@11.21.3',
  'verbose argv "view" "@endora-commerce/contracts" "--json"',
  'verbose exit 0',
]);

describe('scripts/npm-publish-auth-report.mjs', () => {
  let directory: string;

  const write = (files: Readonly<Record<string, string>>): void => {
    for (const [file, content] of Object.entries(files)) writeFileSync(join(directory, file), content);
  };
  const report = (dir = directory): { status: number | null; stdout: string; stderr: string } => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [SCRIPT, dir], { encoding: 'utf8' });
    return { status, stdout, stderr };
  };
  const lineFor = (stdout: string, pkg: string): string => {
    const found = stdout.split('\n').filter((line) => line.startsWith(`${pkg} `));
    expect(found, `exactly one line for ${pkg} in:\n${stdout}`).toHaveLength(1);
    return found[0]!;
  };
  const summary = (stdout: string): string => {
    const found = stdout.split('\n').filter((line) => line.startsWith('summary: '));
    expect(found, `one summary line in:\n${stdout}`).toHaveLength(1);
    return found[0]!;
  };

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'npm-publish-auth-report-'));
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  it('reports a package the OIDC exchange authenticated', () => {
    write({ '2026-12-27T10_00_00_000Z-debug-0.log': OIDC_SUCCESS });
    const { status, stdout } = report();
    expect(status).toBe(0);
    const line = lineFor(stdout, '@endora-commerce/contracts@0.118.0');
    expect(line).toContain('npm=11.21.3');
    expect(line).toContain('auth=oidc');
    expect(line).toContain('first-publish=no');
    expect(line).toContain('exit=0');
    expect(line).toContain('id_token GET 200');
    expect(line).toContain('exchange POST 201');
    expect(line).toContain('oidc Successfully retrieved and set token');
    expect(line).toContain('PUT 200');
    expect(summary(stdout)).toContain('1 via OIDC, 0 via token');
  });

  it('reports a refused exchange with the registry\'s own reason, as a token fallback', () => {
    write({ '2026-12-27T10_00_00_000Z-debug-0.log': EXCHANGE_REFUSED });
    const { stdout } = report();
    const line = lineFor(stdout, '@endora-commerce/platform@0.118.0');
    expect(line).toContain('auth=token');
    expect(line).toContain('first-publish=no');
    expect(line).toContain('exchange POST 404');
    expect(line).toContain(
      'oidc Failed token exchange request with body message: OIDC token exchange error - package not found',
    );
    expect(summary(stdout)).toContain('0 via OIDC, 1 via token');
    expect(summary(stdout)).toContain('token on an existing package (1): @endora-commerce/platform@0.118.0');
    expect(summary(stdout)).toContain('first publishes, token expected (0)');
  });

  it('lists a first publish apart from a fallback, from npm\'s own packument lookup', () => {
    write({
      '2026-12-27T10_00_00_000Z-debug-0.log': FIRST_PUBLISH,
      '2026-12-27T10_00_01_000Z-debug-0.log': OIDC_SUCCESS,
    });
    const { stdout } = report();
    const line = lineFor(stdout, '@endora-commerce/mod-url-redirects@0.118.0');
    expect(line).toContain('auth=token');
    expect(line).toContain('first-publish=yes');
    expect(line).toContain('oidc Failed token exchange request with body message: Package not found');
    const text = summary(stdout);
    expect(text).toContain('1 via OIDC, 1 via token');
    expect(text).toContain('first publishes, token expected (1): @endora-commerce/mod-url-redirects@0.118.0');
    expect(text).toContain('token on an existing package (0)');
  });

  it('says so when npm wrote no oidc line at all, as npm 10 does', () => {
    write({ '2026-12-27T10_00_00_000Z-debug-0.log': NPM_10 });
    const { stdout } = report();
    // npm 10 makes no packument request before the PUT, so the tarball names the line.
    const line = lineFor(stdout, 'endora-commerce-admin-kit-0.118.0.tgz');
    expect(line).toContain('npm=10.9.7');
    expect(line).toContain('auth=token');
    expect(line).toContain('first-publish=unknown');
    expect(line).toContain('no oidc line');
    expect(summary(stdout)).toContain('token on an existing package (1): endora-commerce-admin-kit-0.118.0.tgz');
  });

  it('carries npm\'s reason for skipping the exchange', () => {
    write({ '2026-12-27T10_00_00_000Z-debug-0.log': SKIPPED });
    const line = lineFor(report().stdout, '@endora-commerce/cli@0.118.0');
    expect(line).toContain('auth=token');
    expect(line).toContain('oidc Skipped because incorrect permissions for id-token within GitHub workflow');
  });

  it('reports a publish npm failed after the exchange, and names it in the summary', () => {
    write({ '2026-12-27T10_00_00_000Z-debug-0.log': PUT_REFUSED });
    const { status, stdout } = report();
    expect(status).toBe(0);
    const line = lineFor(stdout, '@endora-commerce/storefront-kit@0.118.0');
    expect(line).toContain('auth=oidc');
    expect(line).toContain('exit=1');
    expect(line).toContain('PUT 403');
    expect(summary(stdout)).toContain('npm exited non-zero (1): @endora-commerce/storefront-kit@0.118.0');
  });

  it('never prints a credential, whichever line of the log holds it', () => {
    write({ '2026-12-27T10_00_00_000Z-debug-0.log': CREDENTIALS });
    const { status, stdout, stderr } = report();
    expect(status).toBe(0);
    const output = stdout + stderr;
    expect(output).not.toContain(NPM_TOKEN);
    expect(output).not.toContain('npm_Ab1');
    expect(output).not.toContain(JWT);
    expect(output).not.toMatch(/eyJ[A-Za-z0-9_-]{4,}/);
    expect(output).not.toContain('_authToken=');
    expect(output).not.toMatch(/Bearer\s+(?!\[redacted\])/);
    expect(output).not.toContain('headers');
    // The reason lines are still there, with the values masked.
    const line = lineFor(stdout, '@endora-commerce/contracts@0.118.0');
    expect(line).toContain('oidc Failed token exchange request with body message: rejected [redacted]');
    expect(line).toContain('exchange POST 400');
  });

  it('reads only the logs of `npm publish`, and only npm\'s debug log files', () => {
    write({
      '2026-12-27T09_59_59_000Z-debug-0.log': VIEW,
      'notes.txt': OIDC_SUCCESS,
      '2026-12-27T10_00_00_000Z-debug-0.log': EXCHANGE_REFUSED,
    });
    const { stdout } = report();
    expect(stdout).not.toContain('@endora-commerce/contracts');
    expect(summary(stdout)).toContain('0 via OIDC, 1 via token');
  });

  it('refuses to guess when two npm processes wrote one log file', () => {
    write({ '2026-12-27T10_00_00_000Z-debug-0.log': OIDC_SUCCESS + EXCHANGE_REFUSED });
    const { status, stdout } = report();
    expect(status).toBe(0);
    expect(stdout).toContain('2026-12-27T10_00_00_000Z-debug-0.log auth=unknown');
    expect(stdout).not.toContain('auth=oidc');
    expect(summary(stdout)).toContain('unreadable (1)');
  });

  it('says that it found nothing rather than printing an empty report', () => {
    const { status, stdout } = report();
    expect(status).toBe(0);
    expect(stdout).toContain('no npm publish log');
  });

  it('fails when the logs directory does not exist', () => {
    const { status, stderr } = report(join(directory, 'absent'));
    expect(status).not.toBe(0);
    expect(stderr).toContain('absent');
  });
});

describe('publish.yml wires the report to the npm that really publishes', () => {
  const job = readWorkflowJobs(readFileSync(WORKFLOW, 'utf8')).find((each) => each.name === 'publish:packages');
  const steps = job === undefined ? [] : readJobSteps(job);
  const publishStep = steps.find((step) => step.name === 'changeset publish');
  const lines = publishStep?.runLines ?? [];
  const at = (predicate: (line: string) => boolean): number => lines.findIndex(predicate);

  it('finds the publish step', () => {
    expect(publishStep, 'publish.yml has no `changeset publish` step in `publish:packages`').toBeDefined();
    expect(at((line) => line.startsWith('pnpm exec changeset publish'))).toBeGreaterThan(-1);
  });

  it('points pnpm at npm 11 in pnpm\'s own rc, in the step that installs npm 11', () => {
    const install = steps.find((step) => step.runLines.some((line) => line.includes('npm@11.21.3')));
    expect(install?.runLines.join('\n')).toMatch(/npm-path=/);
    expect(install?.runLines.join('\n')).toContain('/pnpm/rc');
  });

  it('asks the npm pnpm will start, in the publish step, before publishing', () => {
    const guard = at((line) => line.includes('pnpm config get npm-path'));
    const publish = at((line) => line.startsWith('pnpm exec changeset publish'));
    expect(guard, 'the publish step does not ask pnpm which npm it starts').toBeGreaterThan(-1);
    expect(guard).toBeLessThan(publish);
    expect(lines.slice(guard, publish).join('\n')).toContain('11.21.3');
  });

  it('keeps npm\'s debug logs in a directory of the runner, on the publish step', () => {
    expect(publishStep?.env.NPM_CONFIG_LOGS_DIR).toContain('runner.temp');
    expect(Number(String(publishStep?.env.NPM_CONFIG_LOGS_MAX).replace(/'/g, ''))).toBeGreaterThan(100);
  });

  it('runs the report after the publish, cannot fail the step, and exits with the publish\'s status', () => {
    const publish = at((line) => line.startsWith('pnpm exec changeset publish'));
    const reportLine = at((line) => line.includes('scripts/npm-publish-auth-report.mjs'));
    const exit = at((line) => line.includes('exit "$status"'));
    expect(reportLine).toBeGreaterThan(publish);
    expect(reportLine).toBeLessThan(exit);
    expect(lines[reportLine]).toMatch(/\|\|/);
  });

  it('offers `authentication` at dispatch, trusted-publishing by default, token-only as the way back', () => {
    const source = readFileSync(WORKFLOW, 'utf8');
    const on = source.slice(source.indexOf('\non:\n'), source.indexOf('\npermissions:'));
    expect(on).toMatch(/authentication:\n(?:\s+#[^\n]*\n)*\s+description:[^\n]*\n\s+type: choice\n\s+options:\n\s+- trusted-publishing\n\s+- token-only\n\s+default: trusted-publishing/);
  });

  it('hands the input to the steps through `env`, never interpolated into a script', () => {
    expect(job === undefined ? undefined : readJobEnv(job).PUBLISH_AUTHENTICATION).toBe('${{ inputs.authentication }}');
    for (const step of steps) {
      expect(step.runLines.join('\n'), `step ${step.name ?? step.runLines[0]} interpolates an expression into its script`).not.toMatch(/\$\{\{\s*(inputs|github\.event\.inputs)\./);
    }
  });

  it('writes npm-path only for trusted-publishing, and refuses an unknown value', () => {
    const install = steps.find((step) => step.runLines.some((line) => line.includes('npm@11.21.3')));
    const text = install?.runLines.join('\n') ?? '';
    expect(text).toMatch(/case "\$PUBLISH_AUTHENTICATION" in\n\s*trusted-publishing\)\n(?:[^\n]*\n){0,3}[^\n]*npm-path=/);
    expect(text).toMatch(/token-only\) ;;/);
    expect(text).toMatch(/\*\)\n[^\n]*unknown authentication[^\n]*\n\s*exit 2/);
  });

  describe('the guard, run as the publish step runs it', () => {
    const guardStart = at((line) => line.includes('npm_path=$(pnpm config get npm-path)'));
    const guardEnd = at((line) => line.startsWith('mkdir -p "$NPM_CONFIG_LOGS_DIR"'));
    const guard = lines.slice(guardStart, guardEnd).join('\n');
    let bin: string;

    beforeEach(() => {
      bin = mkdtempSync(join(tmpdir(), 'publish-guard-'));
      // A pnpm that answers `config get npm-path` as the rc makes it answer, and
      // an npm 11 for it to name.
      writeFileSync(join(bin, 'pnpm'), '#!/bin/sh\necho "${FAKE_NPM_PATH:-undefined}"\n', { mode: 0o755 });
      writeFileSync(join(bin, 'npm11'), '#!/bin/sh\necho 11.21.3\n', { mode: 0o755 });
    });
    afterEach(() => rmSync(bin, { recursive: true, force: true }));

    const run = (authentication: string, npmPath?: string) =>
      spawnSync('bash', ['-eo', 'pipefail', '-c', guard], {
        encoding: 'utf8',
        env: {
          PATH: `${bin}:${process.env.PATH ?? ''}`,
          PUBLISH_AUTHENTICATION: authentication,
          ...(npmPath === undefined ? {} : { FAKE_NPM_PATH: npmPath === 'npm11' ? join(bin, 'npm11') : npmPath }),
        },
      });

    it('is found between the token check and the publish', () => {
      expect(guardStart).toBeGreaterThan(-1);
      expect(guardEnd).toBeGreaterThan(guardStart);
    });

    it('passes trusted-publishing when pnpm names npm 11, and says so in one line', () => {
      const result = run('trusted-publishing', 'npm11');
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toMatch(/^publish:packages — authentication=trusted-publishing: pnpm publishes with npm 11\.21\.3 /m);
    });

    it('stops trusted-publishing when pnpm would start Node\'s own npm', () => {
      const result = run('trusted-publishing');
      expect(result.status).toBe(2);
      expect(result.stderr).toContain('not 11.21.3');
    });

    it('passes token-only when pnpm starts Node\'s own npm, and says so in one line', () => {
      const result = run('token-only');
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toMatch(/^publish:packages — authentication=token-only: pnpm publishes with Node's npm \S+ \(.*\/npm\), every package with ENDORA_NPM_TOKEN$/m);
    });

    it('stops token-only when an npm-path would take pnpm elsewhere', () => {
      const result = run('token-only', 'npm11');
      expect(result.status).toBe(2);
      expect(result.stderr).toContain('authentication=token-only, but pnpm has npm-path=');
    });

    it('stops on a value it does not know', () => {
      const result = run('oidc-maybe', 'npm11');
      expect(result.status).toBe(2);
      expect(result.stderr).toContain("unknown authentication 'oidc-maybe'");
    });
  });

  it('never uploads the debug logs', () => {
    const source = readFileSync(WORKFLOW, 'utf8');
    const uploads = source.split('\n').filter((line) => line.includes('upload-artifact')).length;
    expect(uploads, 'publish.yml uploads one artefact, the built `dist` directories').toBe(1);
    expect(source).not.toMatch(/path:[^\n]*npm-logs/);
  });
});
