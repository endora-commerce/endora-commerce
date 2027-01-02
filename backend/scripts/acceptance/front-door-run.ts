/**
 * What the acceptance modes that install Endora Commerce from a registry share
 * (`instance-local-registry.ts`, `instance-upgrade.ts`): a stranger's directory and
 * environment, the packed tarballs, the disposable database and the first questions to a
 * running instance.
 */

/* eslint-disable no-console -- CLI: stdout is the interface. */

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { tarballFrom, type PackedTarball } from './local-registry.js';

export const HEALTH_PATH = '/api/v1/_health';
const LOGIN_PATH = '/api/v1/auth/admin/login';

export function refuse(message: string): never {
  console.error(`[instance-acceptance] cannot measure: ${message}`);
  console.error('[instance-acceptance] exit 2 — neither a pass nor a failure.');
  process.exit(2);
}

/** A workspace, a git repository, a manifest or an install above `dir`. */
export function contextAbove(dir: string): string | null {
  for (let current = resolve(dir); ; current = dirname(current)) {
    for (const marker of ['pnpm-workspace.yaml', '.git', 'package.json', 'node_modules']) {
      if (existsSync(join(current, marker))) return join(current, marker);
    }
    if (dirname(current) === current) return null;
  }
}

/**
 * This process's environment with every package-manager setting removed.
 *
 * Run through `pnpm`, a script inherits `npm_config_*` from it — the registry
 * among them — and a stranger's shell has none of those. What is added back is
 * this run's own: the registry, a user configuration with nothing in it, and a
 * scratch npm cache, so the front door and the CLI land in an npx cache of
 * their own. pnpm's metadata cache is keyed by registry, and this registry's
 * port is new on every run.
 */
export function strangerEnvironment(registry: string, scratch: string): NodeJS.ProcessEnv {
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^(npm_|pnpm_)/i.test(name)),
  );
  const userconfig = join(scratch, 'npmrc');
  writeFileSync(userconfig, '', 'utf8');
  return {
    ...clean,
    npm_config_registry: `${registry}/`,
    npm_config_userconfig: userconfig,
    npm_config_cache: join(scratch, 'npm-cache'),
    npm_config_update_notifier: 'false',
  };
}

/** Run a command with output streamed and its tail kept. Never a shell. */
export function exec(
  command: string,
  args: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number; shown?: string },
): Promise<{ code: number; output: string }> {
  return new Promise((resolveResult) => {
    console.log(`\n$ ${options.shown ?? [command, ...args].join(' ')}`);
    const child = spawn(command, [...args], { cwd: options.cwd, env: options.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    const keep = (chunk: Buffer): void => {
      const text = chunk.toString('utf8');
      output = `${output}${text}`.slice(-400_000);
      process.stdout.write(text);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const timer = setTimeout(() => child.kill('SIGKILL'), options.timeoutMs);
    child.on('error', (error) => {
      clearTimeout(timer);
      resolveResult({ code: 127, output: `${output}\n${error.message}` });
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolveResult({ code: code ?? (signal === null ? 1 : 128), output });
    });
  });
}

/** Pack one package directory into `destination`, answering the tarball's path. */
export function pack(dir: string, destination: string): string {
  const before = new Set(readdirSync(destination));
  const result = spawnSync('pnpm', ['pack', '--pack-destination', destination], {
    cwd: dir,
    encoding: 'utf8',
  });
  if (result.status !== 0) refuse(`\`pnpm pack\` failed in ${dir}:\n${result.stdout}${result.stderr}`);
  const written = readdirSync(destination).filter((entry) => entry.endsWith('.tgz') && !before.has(entry));
  if (written.length !== 1) refuse(`\`pnpm pack\` in ${dir} wrote ${String(written.length)} tarballs, expected one`);
  return join(destination, written[0]!);
}

export async function resetDatabase(adminUrl: string, name: string, drop: boolean): Promise<void> {
  const { Client } = await import('pg');
  const client = new Client({ connectionString: adminUrl });
  try {
    await client.connect();
  } catch (error: unknown) {
    if (!drop) return;
    refuse(`PostgreSQL is not reachable: ${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    await client.query(`drop database if exists "${name}" with (force)`);
    if (drop) await client.query(`create database "${name}"`);
  } finally {
    await client.end().catch(() => undefined);
  }
}

export async function waitFor(url: string, deadline: number, child: ChildProcess): Promise<number | null> {
  while (Date.now() < deadline && child.exitCode === null) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(5_000) });
      return response.status;
    } catch {
      await new Promise((resolveWait) => setTimeout(resolveWait, 2_000));
    }
  }
  return null;
}

/** Sign in and answer the session as a `cookie` header value, or the failure. */
export async function signIn(
  origin: string,
  admin: { email: string; password: string },
): Promise<{ status: number; cookie: string; body: string }> {
  const reply = await fetch(`${origin}${LOGIN_PATH}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: admin.email, password: admin.password }),
    signal: AbortSignal.timeout(20_000),
  });
  const cookie = reply.headers
    .getSetCookie()
    .map((entry) => entry.split(';')[0])
    .join('; ');
  return { status: reply.status, cookie, body: reply.status === 200 ? '' : (await reply.text()).slice(0, 300) };
}

/** `x.y.z` → `x.y.(z+1)`, dropping a pre-release tag. */
export function nextPatch(version: string): string {
  const [major, minor, patch] = version.split('-')[0]!.split('.').map(Number);
  return `${String(major)}.${String(minor)}.${String((patch ?? 0) + 1)}`;
}

/**
 * The same package at version `to`: its manifest's `version`, and every exact pin on a
 * sibling of the release, moved with it — what a later release of the whole set looks like to
 * a registry. Re-packed with the system `tar`, because the bytes must hold the manifest the
 * packument serves.
 */
export function tarballAt(
  tarball: PackedTarball,
  to: string,
  dir: string,
  releaseNames: ReadonlySet<string>,
): PackedTarball {
  const work = mkdtempSync(join(tmpdir(), 'endora-repack-'));
  try {
    const source = join(dir, tarball.file);
    if (spawnSync('tar', ['xzf', source, '-C', work]).status !== 0) {
      throw new Error(`could not unpack ${source}`);
    }
    const manifestPath = join(work, 'package', 'package.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
    const from = tarball.version;
    manifest['version'] = to;
    for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
      const entries = manifest[field] as Record<string, string> | undefined;
      if (entries === undefined) continue;
      for (const [name, spec] of Object.entries(entries)) {
        if (releaseNames.has(name) && spec === from) entries[name] = to;
      }
    }
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    const file = join(dir, tarball.file.replace(/\.tgz$/, `-at-${to}.tgz`));
    if (spawnSync('tar', ['czf', file, '-C', work, 'package']).status !== 0) {
      throw new Error(`could not pack ${file}`);
    }
    return tarballFrom(file, readFileSync(file));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
