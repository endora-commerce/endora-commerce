/**
 * The `instance-upgrade` acceptance mode: an instance installed from npm at the last
 * published release, upgraded to this checkout (issue #4027).
 *
 * ## Why it exists
 *
 * The upgrade to 0.118.0 stopped at `migrate` on every instance installed from npm with the
 * `pwa` module: the release moved `web-push` to a new major, and an instance's lockfile kept
 * the old one. Every trial before the release had run in this repository, whose lockfile is
 * always the current one, so none could see it. This run has the two things a client has: a
 * lockfile the previous release wrote, and the previous release's own CLI, which is the one
 * `pnpm run upgrade` starts.
 *
 * ## What it does
 *
 * It packs every publishable package of this checkout and serves them from a registry on
 * `node:http` as the release after the published one; every other package, and the published
 * versions of these, come from npmjs. In an empty directory it then types what a client
 * typed: `npx create-endora-commerce@<published>` with every module the one-shot takes by
 * default, and later `pnpm run upgrade <this release>`.
 *
 * ## What it asks of the machine
 *
 * `ACCEPTANCE_DATABASE_URL` naming a **disposable** database (the name must contain `test`; it
 * is dropped and re-created), `REDIS_URL` and `MEILISEARCH_URL`, all explicit, and network
 * access to npmjs. `pnpm run build:packages` must have run.
 *
 * Usage: `pnpm --filter backend run acceptance:instance-upgrade [--from <version>] [--keep]
 * [--warn-when-unreachable]`. Exit **0** met, **1** measured and red, **2** could not be measured.
 *
 * An npmjs that does not answer is the second kind of 2, and says nothing about a pull request.
 * The workflow passes `--warn-when-unreachable` there, which turns that one case into a warning
 * and exit 0; a run that measured something and failed is red everywhere.
 *
 * ## When it is red
 *
 * Either the upgrade is broken, or the release asks for a step by hand before it. The second
 * belongs on the release's upgrade page, and the command should name it before it writes.
 */

/* eslint-disable no-console -- CLI: stdout is the interface. */

import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readdirSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { lockedPackages, stalePeers } from '@endora-commerce/cli/lib/lockfile-peers.js';
import { publishablePackages } from '@endora-commerce/cli/lib/release-index.js';
import { compareVersions } from '@endora-commerce/cli/lib/version-range.js';

import { resolveDatabaseTarget } from './assertions.js';
import {
  contextAbove,
  exec,
  HEALTH_PATH,
  nextPatch,
  pack,
  refuse,
  resetDatabase,
  signIn,
  strangerEnvironment,
  tarballAt,
  waitFor,
} from './front-door-run.js';
import { instanceEnvValues } from './instance-assertions.js';
import { freeLoopbackPort } from './instance-boot.js';
import { adminPasswordFlag } from './instance-public-assertions.js';
import { blamesRegistry, startLocalRegistry, tarballFrom } from './local-registry.js';
import { armExitWatchdog, stopProcessGroup, trackProcessGroup } from './process-teardown.js';

const REPO_ROOT = process.env['TRIAL_TREE']!; void [dirname, resolve, fileURLToPath];
const UPSTREAM = 'https://registry.npmjs.org';
const FRONT_DOOR = 'create-endora-commerce';
/** The first release whose `endora upgrade` installs with `--no-frozen-lockfile`. */
const UPGRADES_IN_A_PIPELINE = '0.119.0';
const INSTALL_TIMEOUT_MS = 40 * 60_000;
const BOOT_TIMEOUT_MS = 5 * 60_000;

interface Verdict {
  readonly id: string;
  readonly title: string;
  readonly status: 'pass' | 'fail' | 'unmeasured';
  readonly detail: string;
}

const tailOf = (output: string): string => output.trim().split('\n').slice(-12).join(' | ');

/** The versions npmjs publishes of the front door, and its `latest`; `null` when it does not answer. */
async function publishedReleases(): Promise<{ readonly latest: string; readonly versions: readonly string[] } | null> {
  const reply = await fetch(`${UPSTREAM}/${FRONT_DOOR}`, { signal: AbortSignal.timeout(60_000) }).catch(() => null);
  if (reply === null || !reply.ok) return null;
  const packument = (await reply.json()) as { 'dist-tags': { latest: string }; versions: Record<string, unknown> };
  return { latest: packument['dist-tags'].latest, versions: Object.keys(packument.versions) };
}

/** Nothing was measured, because npmjs did not answer. */
function unreachable(tolerated: boolean): number {
  const message = `${UPSTREAM} did not answer, so the upgrade was not measured.`;
  console.log(tolerated ? `::warning title=acceptance:instance-upgrade::${message}` : `[instance-acceptance:upgrade] ${message}`);
  return tolerated ? 0 : 2;
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      from: { type: 'string' },
      keep: { type: 'boolean' },
      'warn-when-unreachable': { type: 'boolean' },
    },
  });
  const tolerated = values['warn-when-unreachable'] === true;
  const address = (name: string): string => {
    const value = (process.env[name] ?? '').trim();
    if (value.length === 0) refuse(`${name} is required and has no default.`);
    return value;
  };
  const database = resolveDatabaseTarget(address('ACCEPTANCE_DATABASE_URL'));
  if ('error' in database) refuse(database.error);
  address('REDIS_URL');
  address('MEILISEARCH_URL');

  const published = await publishedReleases();
  if (published === null) return unreachable(tolerated);
  const from = values.from ?? published.latest;
  if (!published.versions.includes(from)) refuse(`npmjs publishes no ${FRONT_DOOR}@${from}`);

  // ── pack this checkout as the release after the published one ────────────
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'endora-upgrade-')));
  const above = contextAbove(scratch);
  if (above !== null) {
    rmSync(scratch, { recursive: true, force: true });
    refuse(`${above} is above ${scratch}. A client's directory has nothing of ours above it.`);
  }
  const tarballDir = join(scratch, 'tarballs');
  mkdirSync(tarballDir);
  const packages: unknown[] = []; void [packages, publishablePackages, pack, existsSync];
  const from119 = process.env['TRIAL_TARBALLS']!;
  const packed = readdirSync(from119).filter((name) => name.endsWith('.tgz')).map((name) => tarballFrom(join(from119, name), readFileSync(join(from119, name))));
  const release = new Set(packed.map((tarball) => tarball.name));
  const own = packed[0]!.version;
  const to = '0.119.0'; void nextPatch;
  const tarballs = to === own ? packed : packed.map((tarball) => tarballAt(tarball, to, tarballDir, release));

  const verdicts: Verdict[] = [];
  const judge = (id: string, title: string, met: boolean | null, detail: string): void => {
    verdicts.push({ id, title, status: met === null ? 'unmeasured' : met ? 'pass' : 'fail', detail });
  };
  const registry = await startLocalRegistry({ tarballs, upstream: UPSTREAM, withPublished: true });
  let api: ChildProcess | null = null;
  let registryFailed = false;
  const failedOn = (run: { readonly code: number; readonly output: string }): boolean =>
    run.code !== 0 && registry.upstreamFailures() > 0 && blamesRegistry(run.output);
  try {
    await resetDatabase(database.adminUrl, database.databaseName, true);
    const work = join(scratch, 'work');
    const target = join(work, 'shop');
    mkdirSync(target, { recursive: true });
    const port = await freeLoopbackPort();
    const admin = { email: 'owner@example.com', password: randomBytes(18).toString('base64url') };
    const answers = {
      ...instanceEnvValues({ databaseUrl: database.databaseUrl, env: process.env }),
      PORT: String(port),
    };
    writeFileSync(
      join(target, '.env'),
      `${Object.entries(answers).map(([name, value]) => `${name}=${value}`).join('\n')}\n`,
      'utf8',
    );
    // In a pipeline pnpm refuses to change a lockfile, which is what an upgrade does. The CLI says
    // otherwise itself since UPGRADES_IN_A_PIPELINE, so from there on this runs as in one. An
    // earlier release is upgraded as the upgrade page says: with `CI=false`. To leave `CI` out is
    // not enough, for pnpm also knows a pipeline by `GITHUB_ACTIONS` and others.
    const env = {
      ...strangerEnvironment(registry.url, scratch),
      CI: compareVersions(from, UPGRADES_IN_A_PIPELINE) < 0 ? 'false' : 'true',
    };

    // ── the instance a client has: the published release, from npmjs ───────
    const choices = ['--yes', `${FRONT_DOOR}@${from}`, 'shop', '--non-interactive', '--no-services', '--demo'];
    const owner = ['--admin-first-name', 'Upgrade', '--admin-last-name', 'Run', '--admin-email', admin.email];
    const install = await exec('npx', [...choices, ...owner, adminPasswordFlag(admin.password)], {
      cwd: work,
      env,
      timeoutMs: INSTALL_TIMEOUT_MS,
      shown: `npx ${choices.join(' ')}`,
    });
    const lockfile = join(target, 'pnpm-lock.yaml');
    const locked = () => lockedPackages(existsSync(lockfile) ? readFileSync(lockfile, 'utf8') : '', release);
    const before = locked();
    registryFailed = failedOn(install);
    const installed = install.code === 0 && before.length > 0 && before.every((entry) => entry.version === from);
    judge(
      'U1',
      `${from} installs from npmjs`,
      registryFailed ? null : installed,
      installed ? `${String(before.length)} packages of the release` : `exit ${String(install.code)}: ${tailOf(install.output)}`,
    );

    // ── the command the client types, run by the CLI of the release it leaves ──
    if (installed) await exec('bash', [`${process.env['TRIAL_HOOKS']!}/before.sh`, target, database.databaseUrl], { cwd: target, env, timeoutMs: INSTALL_TIMEOUT_MS });
    const command = ['run', 'upgrade', to];
    const upgrade = installed ? await exec('pnpm', command, { cwd: target, env, timeoutMs: INSTALL_TIMEOUT_MS }) : null;
    const measured = upgrade !== null && !failedOn(upgrade);
    registryFailed ||= upgrade !== null && !measured;
    judge(
      'U2',
      `\`pnpm run upgrade ${to}\` goes through: packages, build and migrations`,
      measured ? upgrade.code === 0 : null,
      upgrade === null ? 'nothing was installed' : upgrade.code === 0 ? 'exit 0' : `exit ${String(upgrade.code)}: ${tailOf(upgrade.output)}`,
    );

    const after = locked();
    const asked = new Set(after.flatMap((entry) => Object.keys(entry.peers)));
    const problems = [
      ...after.filter((entry) => entry.version !== to).map((entry) => `${entry.name} is at ${entry.version}`),
      ...stalePeers(after, after, release).map((peer) => `${peer.name} ${peer.version}, and ${peer.by} needs ${peer.wanted}`),
      ...[...asked].flatMap((name) => {
        const copies = new Set(after.flatMap((entry) => entry.resolved[name] ?? []));
        return copies.size > 1 ? [`${String(copies.size)} versions of ${name}: ${[...copies].join(', ')}`] : [];
      }),
    ];
    judge(
      'U3',
      'the release is installed at one version, with every library it needs, each once',
      measured ? after.length > 0 && problems.length === 0 : null,
      upgrade === null
        ? 'nothing was upgraded'
        : problems.length === 0
          ? `${String(after.length)} packages at ${to}, ${String(asked.size)} libraries`
          : problems.slice(0, 8).join(' | '),
    );

    const again = upgrade?.code === 0 ? await exec('pnpm', command, { cwd: target, env, timeoutMs: INSTALL_TIMEOUT_MS }) : null;
    const againFailed = again !== null && failedOn(again);
    registryFailed ||= againFailed;
    const settled = again !== null && again.code === 0 && again.output.includes('nothing to do');
    judge(
      'U4',
      'a second run of the command finds nothing to do',
      again === null || againFailed ? null : settled,
      again === null ? 'the upgrade did not finish' : settled ? 'it said so' : `exit ${String(again.code)}: ${tailOf(again.output)}`,
    );

    // ── it runs ────────────────────────────────────────────────────────────
    let session = 'the upgrade did not finish';
    let signedIn: boolean | null = null;
    if (upgrade?.code === 0) {
      console.log('\n$ pnpm run start');
      api = trackProcessGroup(
        spawn('pnpm', ['run', 'start'], { cwd: target, env, stdio: ['ignore', 'inherit', 'inherit'], detached: true }),
      );
      const origin = `http://127.0.0.1:${String(port)}`;
      const health = await waitFor(`${origin}${HEALTH_PATH}`, Date.now() + BOOT_TIMEOUT_MS, api);
      const login = health === null ? null : await signIn(origin, admin);
      signedIn = health === 200 && login?.status === 200;
      if (signedIn) await exec('bash', [`${process.env['TRIAL_HOOKS']!}/after.sh`, target, database.databaseUrl, origin, admin.email, admin.password], { cwd: target, env, timeoutMs: INSTALL_TIMEOUT_MS });
      session = `health ${String(health)}, sign-in ${String(login?.status ?? null)}`;
    }
    judge('U5', 'the upgraded instance starts and signs its administrator in', signedIn, session);
  } finally {
    if (api !== null) await stopProcessGroup(api);
    await registry.close();
    if (values.keep === true) console.log(`kept ${scratch}`);
    else rmSync(scratch, { recursive: true, force: true });
  }

  console.log(`\n[instance-acceptance:upgrade] ${from} → ${to}`);
  for (const { id, status, title, detail } of verdicts) {
    console.log(`  ${id} ${status.toUpperCase().padEnd(10)} ${title} — ${detail}`);
  }
  if (verdicts.some((verdict) => verdict.status === 'fail')) return 1;
  if (registryFailed) return unreachable(tolerated);
  return verdicts.some((verdict) => verdict.status === 'unmeasured') ? 2 : 0;
}

armExitWatchdog(await main());
