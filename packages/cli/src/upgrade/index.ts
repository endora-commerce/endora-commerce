/**
 * `endora upgrade [<version>]` — an instance from one release to the next
 * (`specs/140-instance-upgrade/`).
 *
 * ## Why it exists
 *
 * The scaffolded README said *"a fix reaches you through `pnpm update`"*, and
 * measured against npmjs that command does three wrong things to an instance
 * (spec M1…M4): it leaves the exact `contracts` pin behind, so two copies of
 * the contracts resolve and every module reports an unmet peer while the
 * command exits 0; it cannot cross a minor at all, because in `0.x` a caret
 * stops at the next one; and it never moves a release package pnpm installed
 * as a peer by itself. Every one of those is silent. This verb is the one
 * command that does the upgrade the way the release is built — every package
 * of the release at one number — and then runs the instance's own `setup`.
 *
 * ## What belongs to the release is a name, never a scope (FR-002)
 *
 * Modules published outside the release share the scope and version on
 * their own, so "every
 * `@endora-commerce/*` package" would move one to a version that does not
 * exist. The population is the release index this CLI carries
 * (`lib/release-index.ts`) — the release's own statement of what it published —
 * matched by name. Anything else is left as written and **reported**, because
 * a package the command looked at and skipped is a line the operator should see.
 *
 * ## MikroORM and ioredis in the instance root move with the platform (issue #2042)
 *
 * An instance declares `@mikro-orm/*` and `ioredis` in its **root** manifest, at
 * the ranges its platform declared on the day it was created. They are not
 * packages of the release, but the release's packages resolve against them: a
 * root left on `^6` under a platform that needs `^7` installs, and fails later
 * in `tsc`. So each one the target platform declares moves up to that range,
 * and never down.
 *
 * ## A peer pnpm installed by itself moves with the release (issue #4027)
 *
 * A release may need a newer major of a library the instance never declared. Its lockfile
 * entry is dropped with the release's own, for the same reason (M4). One the instance
 * **declares** too low is its own line, so the run refuses and names the command.
 * `--finish` judges the install once more, before anything is built or migrated: it runs as
 * the release being moved to, so it also covers an upgrade started by a CLI without this rule.
 *
 * ## Validate completely, then write, then run
 *
 * `install/index.ts`' discipline. Every precondition — the instance, its
 * installed platform, the target, every declared release package published at
 * it, the storefront — is decided before the first byte is written, and every
 * failure is one refusal naming all of them. Then the manifests and lockfiles
 * are written; then the commands run, each printed first, a failure exiting
 * with that step's own code and printing what is left. `--dry-run` stops after
 * the plan.
 *
 * ## What it writes, and why the lockfile is edited at all (FR-004)
 *
 * Each range is rewritten **in place** in the manifest text — operator kept,
 * version moved, no other byte touched — because a client's manifest is theirs
 * and a re-serialised one is a diff they did not ask for (M3 is `pnpm update`
 * doing exactly that). The lockfile loses every entry naming a release package
 * at another version than the target: pnpm keeps the resolution of a peer it
 * installed by itself through every `update`, `install`, `dedupe` and
 * `--fix-lockfile` (M4), and a dropped entry is the one thing it re-resolves.
 */
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';

import { findInstanceRoot } from '../generate/index.js';
import {
  movableVersion,
  ownReleaseIndexPath,
  parseReleaseIndex,
  rewriteRange,
} from '../lib/release-index.js';
import {
  askedPeers,
  lockedPackages,
  oldLockfileVersion,
  stalePeers,
  type DeclaredPeers,
  type LockedPackage,
  type PeerAsk,
  type PeerRanges,
  type StalePeer,
} from '../lib/lockfile-peers.js';
import { INSTALL_AFTER_CHANGE, INSTALL_AFTER_CHANGE_COMMAND } from '../lib/pnpm-install.js';
import { catalogPin, pnpmPins, type PnpmPin } from '../lib/pnpm-pins.js';
import { compareVersions, plainRange, reaches } from '../lib/version-range.js';
import { workspaceGlobs } from '../new-module/host.js';
import { ROOT_TSCONFIG } from './legacy-decorators.js';
import { applyWiringPlan, planWiring, type WiringPlan } from './wiring.js';

// The range rule lives beside the release index because `endora generate`
// writes a release range too, and this file already imports that one.
export { compareVersions, rewriteRange };

/** A refusal the operator can act on — exit 1. */
export class UpgradeInputError extends Error {
  override readonly name = 'UpgradeInputError';
}

/** An input this run could not read — exit 2. */
export class UpgradeHostError extends Error {
  override readonly name = 'UpgradeHostError';
}

/**
 * Which version of `name` the registry resolves `spec` to — `'latest'` or an
 * exact version — or `null` when it publishes none.
 */
export type RegistryProbe = (name: string, spec: string) => Promise<string | null>;

/** The ranges one published manifest declares: its peers over its dependencies. */
export type DeclaredRanges = Readonly<Record<string, string>>;

/** What `name@version` declares in the registry, or `null` when it could not be read. */
export type RegistryRanges = (name: string, version: string) => Promise<DeclaredRanges | null>;

/** The peers `name@version` declares in the registry, or `null` when it could not be read. */
export type RegistryPeers = (name: string, version: string) => Promise<DeclaredPeers | null>;

/** One command of the run. Data, so a test asserts the list rather than a shell. */
export interface UpgradeStep {
  readonly id: 'install' | 'setup' | 'storefront-install';
  /** What is printed before it runs — what a person types. */
  readonly command: string;
  readonly purpose: string;
  readonly bin: string;
  readonly argv: readonly string[];
  readonly cwd: string;
}

export interface UpgradeOptions {
  /** Where it was typed; the instance is the workspace root above it. */
  readonly cwd?: string | undefined;
  /** The release to move to. Absent: the registry's `latest` of the platform. */
  readonly version?: string | undefined;
  /**
   * The storefront. `undefined` takes the sibling `endora install` writes
   * (`<dir>-storefront`) when it is there; a string names one, relative to
   * {@link cwd}; `false` leaves every storefront alone.
   */
  readonly storefront?: string | false | undefined;
  readonly dryRun?: boolean | undefined;
  /** Where each line goes as it is produced. Every line is on the result too. */
  readonly echo?: ((line: string) => void) | undefined;
  /** How a step runs. Defaults to spawning it with the terminal inherited. */
  readonly run?: ((step: UpgradeStep) => Promise<number>) | undefined;
  /** Which versions are published. Defaults to asking `pnpm view` in the instance. */
  readonly registry?: RegistryProbe | undefined;
  /** What a published version declares. Defaults to asking `pnpm view` in the instance. */
  readonly registryRanges?: RegistryRanges | undefined;
  /** The peers a published version declares. Defaults to asking `pnpm view` in the instance. */
  readonly registryPeers?: RegistryPeers | undefined;
  /** The release index naming the release's packages. Defaults to this CLI's own. */
  readonly releaseIndexFile?: string | undefined;
}

/** One range this run moves. */
export interface RangeChange {
  readonly name: string;
  readonly from: string;
  readonly to: string;
}

/** A dependency this run looked at and did not move, and why. */
export interface LeftAlone {
  readonly name: string;
  readonly spec: string;
  readonly why:
    | 'not part of this release'
    | 'not a version range'
    | 'newer than this release needs'
    | 'not declared by the platform';
}

/** Everything decided about one file. */
export interface FilePlan {
  /** Absolute. */
  readonly file: string;
  /** Which repository it belongs to: they are installed by separate commands. */
  readonly tree: 'instance' | 'storefront';
  readonly before: string;
  readonly after: string;
  readonly changes: readonly RangeChange[];
  /** The `@mikro-orm/*` and `ioredis` ranges it moves to what the target platform declares (issue #2042). */
  readonly shared: readonly RangeChange[];
  readonly left: readonly LeftAlone[];
  /** For a lockfile: the entry keys it drops. */
  readonly dropped: readonly string[];
  /** For a lockfile: the peers older than the release needs, among what it drops. */
  readonly peers: readonly StalePeer[];
}

export interface UpgradeResult {
  readonly instanceDir: string;
  readonly storefrontDir: string | null;
  /** The platform version installed when the run started. */
  readonly from: string;
  readonly to: string;
  /** FR-007: nothing to write and nothing to run. */
  readonly upToDate: boolean;
  readonly files: readonly FilePlan[];
  /** Every step the run planned, whether or not it ran. */
  readonly steps: readonly UpgradeStep[];
  readonly exitCode: number;
  readonly lines: readonly string[];
}

const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const DEPENDENCY_FIELDS = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
] as const;

/** What the release's packages and the instance's own code must resolve to one copy of. */
function isShared(name: string): boolean {
  return name.startsWith('@mikro-orm/') || name === 'ioredis';
}

/**
 * The instance root's `@mikro-orm/*` and `ioredis` ranges against what the target platform
 * declares (issue #2042), in the manifest's own text.
 *
 * A range that starts lower than the platform's moves to where the platform's
 * starts, its operator kept; the same or a newer one stays. One that cannot be
 * compared is a refusal unless it is already, word for word, the platform's:
 * so writing that range by hand always settles it.
 */
export function rewriteSharedRanges(
  text: string,
  platform: DeclaredRanges,
): {
  readonly text: string;
  readonly shared: readonly RangeChange[];
  readonly left: readonly LeftAlone[];
  readonly unreadable: readonly { readonly name: string; readonly spec: string; readonly wanted: string }[];
} {
  const changes = new Map<string, RangeChange>();
  const left = new Map<string, LeftAlone>();
  const unreadable = new Map<string, { name: string; spec: string; wanted: string }>();
  let after = text;
  for (const { name, spec } of sharedEntries(text)) {
    const wanted = platform[name];
    if (wanted === undefined) {
      left.set(name, { name, spec, why: 'not declared by the platform' });
      continue;
    }
    if (spec === wanted) continue;
    const own = plainRange(spec);
    const needed = plainRange(wanted);
    if (own === null || needed === null) {
      unreadable.set(name, { name, spec, wanted });
      continue;
    }
    const order = compareVersions(own.lowest, needed.lowest);
    if (order > 0) left.set(name, { name, spec, why: 'newer than this release needs' });
    if (order >= 0) continue;
    const to = `${own.operator}${needed.lowest}`;
    changes.set(name, { name, from: spec, to });
    after = replaceSpec(after, name, spec, to);
  }
  return { text: after, shared: [...changes.values()], left: [...left.values()], unreadable: [...unreadable.values()] };
}

/** Every `@mikro-orm/*` and `ioredis` dependency of a manifest, by name. */
function sharedEntries(text: string): readonly { readonly name: string; readonly spec: string }[] {
  const manifest = JSON.parse(text) as Record<string, unknown>;
  return DEPENDENCY_FIELDS.flatMap((field) => Object.entries((manifest[field] ?? {}) as Record<string, unknown>))
    .flatMap(([name, spec]) => (isShared(name) && typeof spec === 'string' ? [{ name, spec }] : []))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** One dependency's spec, replaced in the manifest's own text and nowhere else. */
function replaceSpec(text: string, name: string, from: string, to: string): string {
  return text.replace(
    new RegExp(`("${escapeRegExp(name)}"\\s*:\\s*")${escapeRegExp(from)}"`, 'g'),
    (_whole, head: string) => `${head}${to}"`,
  );
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * One manifest's release ranges, moved in its own text (FR-002, FR-003).
 *
 * The JSON is parsed to learn **which** entries are dependencies, and the text
 * is edited to change them, so the file keeps its indentation, its order and
 * every line the run had no business with.
 */
export function rewriteManifestText(
  text: string,
  release: ReadonlySet<string>,
  target: string,
): {
  readonly text: string;
  readonly changes: readonly RangeChange[];
  readonly left: readonly LeftAlone[];
  /** The release packages this manifest declares at a version this verb moves. */
  readonly declared: readonly string[];
} {
  const manifest = JSON.parse(text) as Record<string, unknown>;
  const changes = new Map<string, RangeChange>();
  const left = new Map<string, LeftAlone>();
  const declared = new Set<string>();
  let after = text;
  for (const field of DEPENDENCY_FIELDS) {
    const entries = manifest[field];
    if (typeof entries !== 'object' || entries === null) continue;
    for (const [name, spec] of Object.entries(entries as Record<string, unknown>)) {
      if (typeof spec !== 'string') continue;
      const scoped = name.startsWith('@');
      if (!release.has(name)) {
        // A third-party package is nobody's business here. A package of a
        // scope the release uses but not in the release — a module versioned on
        // its own — is
        // reported, because skipping it silently is a decision nobody saw.
        if (scoped && [...release].some((member) => member.split('/')[0] === name.split('/')[0])) {
          left.set(name, { name, spec, why: 'not part of this release' });
        }
        continue;
      }
      const moved = rewriteRange(spec, target);
      if (moved === null) {
        left.set(name, { name, spec, why: 'not a version range' });
        continue;
      }
      declared.add(name);
      if (moved === spec) continue;
      changes.set(name, { name, from: spec, to: moved });
      after = replaceSpec(after, name, spec, moved);
    }
  }
  const byName = (a: { name: string }, b: { name: string }): number => a.name.localeCompare(b.name);
  return {
    text: after,
    changes: [...changes.values()].sort(byName),
    left: [...left.values()].sort(byName),
    declared: [...declared].sort(),
  };
}

/**
 * A `pnpm-lock.yaml` without the entries that name a release package at
 * another version than `target` (FR-004), or one of `peers` at its version.
 *
 * Only the `packages:` and `snapshots:` tables are edited, entry by entry — a
 * top-level key at two spaces of indentation and its body. The `importers:`
 * table is left for pnpm to reconcile against the manifests it reads next,
 * which is the reconciliation it does on every install.
 */
export function pruneLockfile(
  text: string,
  release: ReadonlySet<string>,
  target: string | null,
  peers: readonly Pick<StalePeer, 'name' | 'version'>[] = [],
): { readonly text: string; readonly dropped: readonly string[] } {
  const held = peers.map(({ name, version }) => new RegExp(`(?:^|\\()${escapeRegExp(`${name}@${version}`)}(?=$|[()])`));
  const stale = (key: string): boolean => {
    if (held.some((peer) => peer.test(key))) return true;
    if (target === null) return false;
    for (const match of key.matchAll(/(@[a-z0-9-~][a-z0-9-._~]*\/[a-z0-9-~][a-z0-9-._~]*)@(\d[^()\s':]*)/g)) {
      if (release.has(match[1]!) && match[2]! !== target) return true;
    }
    return false;
  };
  const lines = text.split('\n');
  const kept: string[] = [];
  const dropped: string[] = [];
  let table: string | null = null;
  let dropping = false;
  for (const line of lines) {
    if (/^\S/.test(line)) {
      table = line.replace(/:.*$/, '');
      dropping = false;
      kept.push(line);
      continue;
    }
    if ((table === 'packages' || table === 'snapshots') && /^ {2}\S/.test(line)) {
      const key = line.trim().replace(/:\s*(?:\{\})?\s*$/, '').replace(/^['"]|['"]$/g, '');
      dropping = stale(key);
      if (dropping) dropped.push(key);
    }
    if (!dropping) kept.push(line);
  }
  return { text: dropped.length === 0 ? text : kept.join('\n'), dropped };
}

/** The workspace members, from `pnpm-workspace.yaml`: a directory, or one level of `*`. */
function memberDirs(root: string): readonly string[] {
  const dirs = new Set<string>([root]);
  for (const glob of workspaceGlobs(root)) {
    if (glob.startsWith('!')) continue;
    if (glob.endsWith('/*')) {
      const parent = join(root, glob.slice(0, -2));
      if (!existsSync(parent)) continue;
      for (const entry of readdirSync(parent)) {
        const dir = join(parent, entry);
        if (existsSync(join(dir, 'package.json'))) dirs.add(dir);
      }
    } else if (!glob.includes('*') && existsSync(join(root, glob, 'package.json'))) {
      dirs.add(join(root, glob));
    }
  }
  return [...dirs];
}

function readText(file: string): string {
  try {
    return readFileSync(file, 'utf8');
  } catch (error) {
    throw new UpgradeHostError(
      `${file} could not be read: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** What `pnpm view` answers, run in the instance so its `.npmrc` and registry apply; `null` for no answer. */
function pnpmView(cwd: string, argv: readonly string[]): Promise<unknown> {
  return new Promise((answer) => {
    const child = spawn('pnpm', ['view', ...argv, '--json'], { cwd, stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8');
    });
    child.on('error', () => answer(null));
    child.on('close', (code) => {
      if (code !== 0 || out.trim().length === 0) return answer(null);
      try {
        const parsed = JSON.parse(out) as unknown;
        answer(Array.isArray(parsed) ? parsed[parsed.length - 1] : parsed);
      } catch {
        answer(null);
      }
    });
  });
}

/**
 * The registry as `pnpm view` answers it, each manifest asked for once. The whole manifest is
 * asked for: with two fields named, `view` drops one that is absent.
 */
function pnpmRegistry(cwd: string): {
  readonly version: RegistryProbe;
  readonly ranges: RegistryRanges;
  readonly peers: RegistryPeers;
} {
  const asked = new Map<string, Promise<unknown>>();
  const manifest = (spec: string): Promise<unknown> => {
    const answer = asked.get(spec) ?? pnpmView(cwd, [spec]);
    asked.set(spec, answer);
    return answer;
  };
  return {
    version: async (name, spec) => {
      const version = ((await manifest(`${name}@${spec}`)) as { version?: unknown } | null)?.version;
      return typeof version === 'string' ? version : null;
    },
    ranges: async (name, version) => declaredRangesOf(await manifest(`${name}@${version}`)),
    peers: async (name, version) => {
      const answer = await manifest(`${name}@${version}`);
      if (answer === null) return null;
      const { peerDependencies, peerDependenciesMeta } = answer as {
        peerDependencies?: PeerRanges;
        peerDependenciesMeta?: Readonly<Record<string, { optional?: boolean }>>;
      };
      return {
        peers: peerDependencies ?? {},
        optional: Object.entries(peerDependenciesMeta ?? {}).flatMap(([peer, meta]) => (meta.optional === true ? [peer] : [])),
      };
    },
  };
}

function declaredRangesOf(manifest: unknown): DeclaredRanges | null {
  if (typeof manifest !== 'object' || manifest === null) return null;
  const { dependencies, peerDependencies } = manifest as Record<string, Record<string, string> | undefined>;
  return { ...dependencies, ...peerDependencies };
}

/** `items` through `probe`, at most `limit` at a time, answers in order. */
async function bounded<T, R>(items: readonly T[], limit: number, probe: (item: T) => Promise<R>): Promise<R[]> {
  const answers: R[] = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next;
      next += 1;
      answers[index] = await probe(items[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return answers;
}

function spawnStep(step: UpgradeStep): Promise<number> {
  return new Promise((resolveCode) => {
    const child = spawn(step.bin, [...step.argv], { cwd: step.cwd, stdio: 'inherit' });
    child.on('error', () => resolveCode(127));
    child.on('close', (code) => resolveCode(code ?? 1));
  });
}

/** The default sibling `endora install` writes, or the one named. */
function resolveStorefront(
  instanceDir: string,
  cwd: string,
  storefront: string | false | undefined,
  refusals: string[],
): string | null {
  if (storefront === false) return null;
  if (storefront === undefined) {
    const sibling = join(dirname(instanceDir), `${basename(instanceDir)}-storefront`);
    return existsSync(join(sibling, 'package.json')) ? sibling : null;
  }
  const named = isAbsolute(storefront) ? storefront : resolve(cwd, storefront);
  if (!existsSync(join(named, 'package.json'))) {
    refusals.push(
      `\`--storefront-dir ${storefront}\` names ${named}, which holds no package.json. Name the ` +
        'storefront repository, or pass `--no-storefront` to upgrade the instance alone.',
    );
    return null;
  }
  return named;
}

type ManifestText = Pick<FilePlan, 'file' | 'after'>;

/** The release packages one manifest declares. */
function releaseNames(plan: ManifestText, release: ReadonlySet<string>): readonly string[] {
  return ownEntries(plan).flatMap(({ name }) => (release.has(name) ? [name] : []));
}

/** What a manifest installs, as it reads after the run; nothing for a lockfile. */
function ownEntries(plan: ManifestText): readonly { readonly field: string; readonly name: string; readonly spec: string }[] {
  if (!plan.file.endsWith('package.json')) return [];
  const manifest = JSON.parse(plan.after) as Record<string, Record<string, unknown> | undefined>;
  return ['dependencies', 'devDependencies', 'optionalDependencies'].flatMap((field) =>
    Object.entries(manifest[field] ?? {}).flatMap(([name, spec]) =>
      typeof spec === 'string' ? [{ field, name, spec }] : [],
    ),
  );
}

/**
 * The peers `names` declare at `to`, and those of every release package they bring in as a
 * peer. The registry is asked only for what the lockfile does not hold at `to`.
 */
async function targetPeers(
  names: ReadonlySet<string>,
  locked: readonly LockedPackage[],
  to: string,
  registry: RegistryPeers,
  declared: ReadonlySet<string>,
): Promise<readonly PeerAsk[]> {
  const answers = await bounded([...names].sort(), 8, async (name) => {
    const held = locked.find((entry) => entry.name === name && entry.version === to);
    return { name, declares: held ?? (await registry(name, to)) };
  });
  const silent = answers.filter(({ name, declares }) => declares === null && declared.has(name));
  if (silent.length > 0) {
    throw new UpgradeHostError(
      `the registry did not answer which libraries ${silent.map(({ name }) => `${name}@${to}`).join(', ')} ` +
        'needs, so this run cannot tell which installed ones are too old. Nothing was written.',
    );
  }
  // One that is only in the lockfile and has no such version left the release.
  return answers.flatMap(({ name, declares }) =>
    declares === null ? [] : [{ name, peers: declares.peers, optional: declares.optional }],
  );
}

/**
 * Whether the tree at `dir` still has an install to do although its manifests and lockfile hold
 * nothing old. pnpm leaves both the lockfile and `node_modules` alone when a fetch fails, so a
 * run that dropped entries and then failed to install looks finished in the lockfile alone.
 */
function installOwed(dir: string, locked: readonly LockedPackage[], release: ReadonlySet<string>): boolean {
  if (locked.some((entry) => !entry.settled)) return true;
  const installed = installedPackages(dir, release);
  return installed !== null && stalePeers(installed, installed, release).length > 0;
}

/** The release packages in `node_modules`, from the lockfile pnpm keeps of it. */
function installedPackages(dir: string, release: ReadonlySet<string>): readonly LockedPackage[] | null {
  const file = join(dir, 'node_modules', '.pnpm', 'lock.yaml');
  return existsSync(file) ? lockedPackages(readText(file), release) : null;
}

/** What to do about an `overrides` or catalog entry that keeps a library too old. */
function heldBack(pin: PnpmPin, need: { readonly range: string; readonly by: string }, again: string): string {
  return (
    `${pin.file} holds ${pin.name} at \`${pin.spec}\` under \`${pin.where}\`, and ${need.by} needs ` +
    `\`${need.range}\`. Change that entry to \`${need.range}\`, then run \`${again}\`.`
  );
}

/** The command that declares a range. Double quotes: `cmd.exe` keeps single ones and eats `^`. */
function pkgSet(field: string, name: string, range: string): string {
  return `pnpm pkg set "${field}.${name}=${range}"`;
}

/** What to do about a lockfile whose format says too little to judge it, or `null`. */
function unreadableLockfile(file: string, text: string, again: string): string | null {
  const version = oldLockfileVersion(text);
  if (version === null) return null;
  return (
    `${file} has lockfileVersion ${version}, which pnpm 8 or older writes. It does not say which libraries the ` +
    `packages were given. In ${dirname(file)} run \`pnpm install\` with pnpm 9 or later, which rewrites the file ` +
    `and keeps the versions, then \`${again}\`.`
  );
}

/**
 * A refusal for each range the instance declares that cannot give what the release needs. An
 * optional peer is asked about only where the instance has the library: one it does without
 * may stay in an `overrides` entry at any version.
 */
function declaredTooLow(
  plans: readonly ManifestText[],
  locked: readonly LockedPackage[],
  asks: readonly PeerAsk[],
  release: ReadonlySet<string>,
  rootDir: string,
  again: string,
): readonly string[] {
  const used = new Set([
    ...locked.flatMap((entry) => Object.keys(entry.resolved)),
    ...plans.flatMap((plan) => ownEntries(plan).map(({ name }) => name)),
  ]);
  const asked = askedPeers(asks, release, used);
  const pins = pnpmPins(rootDir);
  const held = new Set<string>();
  for (const pin of pins) {
    const need = pin.always && !pin.where.startsWith('catalog') ? asked.get(pin.name) : undefined;
    if (need !== undefined && !reaches(pin.spec, need.lowest)) held.add(heldBack(pin, need, again));
  }
  const ranges = plans
    .filter((plan) => dirname(plan.file) === rootDir || releaseNames(plan, release).length > 0)
    .flatMap((plan) =>
      ownEntries(plan).flatMap(({ field, name, spec }) => {
        const need = asked.get(name);
        if (need === undefined) return [];
        const catalog = catalogPin(pins, name, spec);
        if (catalog !== null) {
          if (!reaches(catalog.spec, need.lowest)) held.add(heldBack(catalog, need, again));
          return [];
        }
        if (reaches(spec, need.lowest)) return [];
        return [
          `${plan.file} declares ${name} as \`${spec}\`, and ${need.by} needs \`${need.range}\`. In ` +
            `${dirname(plan.file)} run \`${pkgSet(field, name, need.range)}\`, then \`${again}\`.`,
        ];
      }),
    );
  return [...held, ...ranges];
}

/** Run `endora upgrade`. Throws a refusal before anything is written. */
export async function runUpgrade(options: UpgradeOptions = {}): Promise<UpgradeResult> {
  const cwd = resolve(options.cwd ?? process.cwd());
  const lines: string[] = [];
  const say = (line: string): void => {
    lines.push(line);
    options.echo?.(line);
  };

  // --- what this run is ---------------------------------------------------
  const instanceDir = findInstanceRoot(cwd);
  if (instanceDir === null || !existsSync(join(instanceDir, 'package.json'))) {
    throw new UpgradeHostError(
      `no \`pnpm-workspace.yaml\` above ${cwd}, so there is no instance to upgrade. Run it inside ` +
        'the tree `endora install` or `endora new instance` wrote — as `pnpm run upgrade`.',
    );
  }
  const indexFile = options.releaseIndexFile ?? ownReleaseIndexPath();
  const release = new Set(parseReleaseIndex(readText(indexFile), indexFile).packages.map((entry) => entry.name));
  const platformName = [...release].find((name) => name.endsWith('/platform'));
  if (platformName === undefined) {
    throw new UpgradeHostError(`${indexFile} names no platform package, so it describes no release.`);
  }

  const refusals: string[] = [];
  const target = options.version?.trim();
  if (target !== undefined && !VERSION.test(target)) {
    // Before the registry is asked anything: a range is not a release.
    throw new UpgradeInputError(
      `\`${target}\` is not a release version. Name one exactly — \`endora upgrade 0.102.0\` — ` +
        'or name none to take the latest. Nothing was written.',
    );
  }

  const rootManifest = JSON.parse(readText(join(instanceDir, 'package.json'))) as {
    scripts?: Record<string, unknown>;
    dependencies?: Record<string, unknown>;
  };
  if (typeof rootManifest.scripts?.['setup'] !== 'string') {
    refusals.push(
      `${join(instanceDir, 'package.json')} declares no \`setup\` script, which is what runs ` +
        'after the packages move. An instance declares one; this is not an instance root.',
    );
  }
  const installedManifest = join(instanceDir, 'node_modules', ...platformName.split('/'), 'package.json');
  let installed: string | null = null;
  if (existsSync(installedManifest)) {
    installed = (JSON.parse(readText(installedManifest)) as { version?: string }).version ?? null;
  }
  // The release the manifest names, which is what the operator chose and what
  // the report says it moves from. It differs from the installed one exactly
  // when a caret reached a newer patch than the exact pin beside it — which is
  // every instance scaffolded from a release after its next patch was out.
  const platformSpec = rootManifest.dependencies?.[platformName];
  const declaredVersion =
    typeof platformSpec === 'string' ? movableVersion(platformSpec) : null;
  if (installed === null) {
    refusals.push(
      `${platformName} is not installed in ${instanceDir}, so there is no installed release to ` +
        'upgrade from. Run `pnpm install` first.',
    );
  }
  const storefrontDir = resolveStorefront(instanceDir, cwd, options.storefront, refusals);
  if (refusals.length > 0) throw refusal(refusals);

  const npm = pnpmRegistry(instanceDir);
  const registry = options.registry ?? npm.version;
  let to = target;
  if (to === undefined) {
    const latest = await registry(platformName, 'latest');
    if (latest === null) {
      throw new UpgradeHostError(
        `the registry answered no \`latest\` for ${platformName}. Name the version: ` +
          '`endora upgrade <version>`.',
      );
    }
    to = latest;
  }
  const from = declaredVersion ?? installed!;
  const newest =
    declaredVersion !== null && compareVersions(declaredVersion, installed!) > 0
      ? declaredVersion
      : installed!;
  if (compareVersions(to, newest) < 0) {
    throw new UpgradeInputError(
      `${to} is older than the installed ${newest}, and an upgrade does not go back: migrations ` +
        'do not run backwards. Nothing was written.',
    );
  }

  // What the target platform needs of MikroORM and ioredis, asked only when the root declares it. The
  // installed copy answers for itself, so an upgrade that already moved its packages needs
  // no registry to put a range right that it left behind.
  const rootText = readText(join(instanceDir, 'package.json'));
  let platformRanges: DeclaredRanges | null = null;
  if (sharedEntries(rootText).length > 0) {
    platformRanges =
      installed === to
        ? declaredRangesOf(JSON.parse(readText(installedManifest)))
        : await (options.registryRanges ?? npm.ranges)(platformName, to);
    if (platformRanges === null) {
      throw new UpgradeHostError(
        `the registry did not answer what ${platformName}@${to} declares, so this run cannot tell what ` +
          "the instance's own `@mikro-orm/*` and `ioredis` ranges have to be. Either that " +
          'version is not published or the registry could not be reached. Nothing was written.',
      );
    }
    const { unreadable } = rewriteSharedRanges(rootText, platformRanges);
    if (unreadable.length > 0) {
      throw refusal(
        unreadable.map(
          ({ name, spec, wanted }) =>
            `the root package.json declares ${name} as \`${spec}\`, which this command cannot compare with ` +
            `the \`${wanted}\` that ${platformName}@${to} declares. Set it to \`${wanted}\` and run the ` +
            'upgrade again.',
        ),
      );
    }
  }

  // --- the plan, decided completely before anything is written ------------
  const trees = [
    { tree: 'instance' as const, dir: instanceDir, manifests: memberDirs(instanceDir) },
    ...(storefrontDir === null
      ? []
      : [{ tree: 'storefront' as const, dir: storefrontDir, manifests: [storefrontDir] }]),
  ];
  const files: FilePlan[] = [];
  const declared = new Set<string>();
  for (const tree of trees) {
    for (const dir of tree.manifests) {
      const file = join(dir, 'package.json');
      const before = readText(file);
      let rewritten: ReturnType<typeof rewriteManifestText>;
      try {
        rewritten = rewriteManifestText(before, release, to);
      } catch {
        throw new UpgradeHostError(`${file} could not be read as JSON.`);
      }
      for (const name of rewritten.declared) declared.add(name);
      const shared =
        platformRanges !== null && dir === instanceDir ? rewriteSharedRanges(rewritten.text, platformRanges) : null;
      files.push({
        file,
        tree: tree.tree,
        before,
        after: shared?.text ?? rewritten.text,
        changes: rewritten.changes,
        shared: shared?.shared ?? [],
        left: [...rewritten.left, ...(shared?.left ?? [])],
        dropped: [],
        peers: [],
      });
    }
    const lockfile = join(tree.dir, 'pnpm-lock.yaml');
    if (existsSync(lockfile) && statSync(lockfile).isFile()) {
      const before = readText(lockfile);
      const pruned = pruneLockfile(before, release, to);
      files.push({ file: lockfile, tree: tree.tree, before, after: pruned.text, changes: [], shared: [], left: [], dropped: pruned.dropped, peers: [] });
    }
  }

  const moves = (tree: FilePlan['tree']): boolean =>
    files.some((plan) => plan.tree === tree && plan.before !== plan.after);
  // An instance whose manifests already name the target but whose install
  // does not — a run whose install failed — still has its install to do.
  const releaseMoves = moves('instance') || moves('storefront') || installed !== to;

  if (releaseMoves) {
    // Every release package the manifests declare has to exist at the target —
    // asked of the registry now, so a release that dropped one is a refusal and
    // not a half-written tree with a failed install under it.
    const names = [...declared].sort();
    const published = await bounded(names, 8, (name) => registry(name, to!));
    const absent = names.filter((_name, index) => published[index] !== to);
    if (absent.length > 0) {
      const list = absent.map((name) => `${name}@${to!}`).join(', ');
      throw new UpgradeInputError(
        absent.includes(platformName)
          ? `the registry publishes no ${platformName}@${to}, so there is no release ${to} to move ` +
              'to. Nothing was written.'
          : `release ${to} does not publish ${absent.length === 1 ? 'a package' : `${String(absent.length)} packages`} ` +
              `this instance declares: ${list}. Remove ${absent.length === 1 ? 'it' : 'them'} from ` +
              'the manifest — or wait for the release that carries them. Nothing was written.',
      );
    }
  }

  const conflicts: string[] = [];
  const owed = new Set<FilePlan['tree']>();
  for (const plan of files) {
    const unreadable = plan.file.endsWith('pnpm-lock.yaml') ? unreadableLockfile(plan.file, plan.before, 'pnpm run upgrade') : null;
    if (unreadable !== null) conflicts.push(unreadable);
  }
  if (conflicts.length > 0) throw refusal(conflicts);
  for (const { tree, dir } of trees) {
    const at = files.findIndex((plan) => plan.file === join(dir, 'pnpm-lock.yaml'));
    const locked = at === -1 ? [] : lockedPackages(files[at]!.before, release);
    // At the target already, the lockfile answers for itself and no registry is asked.
    const asks = releaseMoves
      ? await targetPeers(
          new Set([...files.flatMap((plan) => (plan.tree === tree ? releaseNames(plan, release) : [])), ...locked.map((entry) => entry.name)]),
          locked,
          to,
          options.registryPeers ?? npm.peers,
          declared,
        )
      : locked;
    conflicts.push(...declaredTooLow(files.filter((plan) => plan.tree === tree), locked, asks, release, dir, 'pnpm run upgrade'));
    if (at === -1) continue;
    if (installOwed(dir, locked, release)) owed.add(tree);
    const plan = files[at]!;
    const peers = stalePeers(locked, asks, release);
    const pruned = pruneLockfile(plan.before, release, to, peers);
    files[at] = { ...plan, after: pruned.text, dropped: pruned.dropped, peers };
  }
  if (conflicts.length > 0) throw refusal(conflicts);
  const instanceMoves = moves('instance') || installed !== to || owed.has('instance');
  const storefrontMoves = moves('storefront') || owed.has('storefront');

  if (!instanceMoves && !storefrontMoves) {
    // The packages are where they should be; the wiring may not be. An instance upgraded
    // by a CLI that handed nothing over (0.112.0) is still on that release's wiring, and
    // this second run is what brings it over (#1848).
    const wiring = planWiring(instanceDir);
    if (wiring.changes.length > 0 || wiring.edited.length > 0) {
      say(`endora upgrade — ${instanceDir} is already at ${to}; its wiring is not.`);
      const finished = await finishWiring(instanceDir, wiring, options.dryRun === true, options.run ?? spawnStep, say, {
        instanceDir,
        storefrontDir,
        from,
        to,
        files,
      });
      return { ...finished, lines };
    }
    say(`endora upgrade — ${instanceDir} is already at ${to} — nothing to do.`);
    say(
      'Every release package names it, it is the one installed, and no lockfile holds another. ' +
        'If an earlier upgrade stopped after its install, `pnpm run setup` finishes it and is ' +
        'safe to run again.',
    );
    return { instanceDir, storefrontDir, from, to, upToDate: true, files, steps: [], exitCode: 0, lines };
  }

  const steps: UpgradeStep[] = [];
  if (instanceMoves) {
    steps.push(
      {
        id: 'install',
        command: INSTALL_AFTER_CHANGE_COMMAND,
        purpose: `the instance's packages, at ${to}`,
        bin: 'pnpm',
        argv: INSTALL_AFTER_CHANGE,
        cwd: instanceDir,
      },
      // Handed over (#1848): the CLI this install just put in the instance re-renders the
      // wiring with its own template — this process is the release being left and knows
      // only its own — and then runs `setup`.
      {
        id: 'setup',
        command: 'pnpm exec endora upgrade --finish',
        purpose:
          "the installed release's CLI brings the wiring to its rendering, then `setup`: generate, " +
          'build, type-check, migrate and install any module the release adds — each idempotent',
        bin: 'pnpm',
        argv: ['exec', 'endora', 'upgrade', '--finish'],
        cwd: instanceDir,
      },
    );
  }
  if (storefrontMoves && storefrontDir !== null) {
    steps.push({
      id: 'storefront-install',
      command: INSTALL_AFTER_CHANGE_COMMAND,
      purpose: `the storefront's release packages, at ${to}; its own files are yours and are not touched`,
      bin: 'pnpm',
      argv: INSTALL_AFTER_CHANGE,
      cwd: storefrontDir,
    });
  }

  // --- report --------------------------------------------------------------
  const dry = options.dryRun === true;
  say(
    `endora upgrade — ${instanceDir}: ${from} → ${to}` +
      `${target === undefined ? " (the registry's latest)" : ''}${dry ? ' — dry run, nothing written and nothing run' : ''}`,
  );
  const shown = (plan: FilePlan): string =>
    plan.tree === 'instance'
      ? relative(instanceDir, plan.file)
      : join(`../${basename(storefrontDir!)}`, relative(storefrontDir!, plan.file));
  for (const plan of files) {
    if (plan.changes.length > 0) {
      say(`  ${shown(plan)}: ${String(plan.changes.length)} release range(s) to ${to} — an exact pin stays exact`);
      if (dry) for (const change of plan.changes) say(`    ${change.name} ${change.from} → ${change.to}`);
    }
    for (const move of plan.shared) {
      say(`  ${shown(plan)}: ${move.name} ${move.from} → ${move.to} — what ${platformName} ${to} runs on`);
    }
    for (const kept of plan.left) say(`  ${shown(plan)}: left as written: ${kept.name} ${kept.spec} — ${kept.why}`);
    for (const peer of plan.peers) {
      say(`  ${shown(plan)}: ${peer.name} ${peer.version} → ${peer.wanted} — what ${peer.by} ${to} needs`);
    }
    if (plan.dropped.length > 0) {
      say(
        `  ${shown(plan)}: ${String(plan.dropped.length)} entr${plan.dropped.length === 1 ? 'y' : 'ies'} ` +
          `of packages this release moves ${dry ? 'would be ' : ''}dropped, so pnpm resolves ` +
          'them again — ' +
          'including the peers it installed by itself',
      );
      if (dry) for (const key of plan.dropped) say(`    ${key}`);
    }
  }
  const typed = (step: UpgradeStep): string =>
    step.cwd === instanceDir ? step.command : `${step.command}   # in ${step.cwd}`;
  if (dry) {
    say('');
    say('It would then run:');
    steps.forEach((step, index) => say(`  [${String(index + 1)}/${String(steps.length)}] ${typed(step)}   — ${step.purpose}`));
    return { instanceDir, storefrontDir, from, to, upToDate: false, files, steps, exitCode: 0, lines };
  }

  // --- write, then run -------------------------------------------------------
  for (const plan of files) if (plan.after !== plan.before) writeFileSync(plan.file, plan.after, 'utf8');

  const run = options.run ?? spawnStep;
  for (const [index, step] of steps.entries()) {
    say('');
    say(`[${String(index + 1)}/${String(steps.length)}] ${typed(step)}`);
    say(`      ${step.purpose}`);
    const code = await run(step);
    if (code !== 0) {
      say('');
      say(`${step.command} failed (exit ${String(code)}). Remaining steps, in order:`);
      for (const rest of steps.slice(index)) say(`  cd ${rest.cwd} && ${rest.command}`);
      say(
        `The manifests already name ${to}, so \`endora upgrade ${to}\` run again does the same, ` +
          'from the install on.',
      );
      return { instanceDir, storefrontDir, from, to, upToDate: false, files, steps, exitCode: code, lines };
    }
  }

  say('');
  say(`Upgraded to ${to}. Restart what was running from the old release:`);
  say(`  cd ${instanceDir} && pnpm run start   # the API — and its queue consumers, wherever they run`);
  say('  `setup` rebuilt the admin bundle; serve the new one (`pnpm run preview:admin`, or deploy it)');
  if (storefrontDir !== null) {
    say(`  cd ${storefrontDir} && pnpm run build && pnpm run start   # the storefront, built on ${to}`);
  }
  return { instanceDir, storefrontDir, from, to, upToDate: false, files, steps, exitCode: 0, lines };
}

/** The setup step, run in the instance after the wiring is written. */
function setupStep(instanceDir: string): UpgradeStep {
  return {
    id: 'setup',
    command: 'pnpm run setup',
    purpose: 'generate, build, type-check, migrate and install any module the release adds — each idempotent',
    bin: 'pnpm',
    argv: ['run', 'setup'],
    cwd: instanceDir,
  };
}

/** Report, write and set up: the half of an upgrade the installed release's CLI does. */
async function finishWiring(
  instanceDir: string,
  wiring: WiringPlan,
  dry: boolean,
  run: (step: UpgradeStep) => Promise<number>,
  say: (line: string) => void,
  base: Pick<UpgradeResult, 'instanceDir' | 'storefrontDir' | 'from' | 'to' | 'files'>,
): Promise<UpgradeResult> {
  for (const change of wiring.changes) {
    const done = change.created === true ? 'written — there was none' : "brought to this release's rendering";
    say(`  ${change.what}: ${dry ? 'would be ' : ''}${done}`);
  }
  for (const kept of wiring.edited) {
    say(`  ${kept.what}: edited by hand, left as it is — ${kept.remedy}`);
  }
  // Not said of the root `tsconfig.json`: only a test runner reads it (#1943).
  if (wiring.edited.some((kept) => !kept.what.startsWith(ROOT_TSCONFIG))) {
    say(
      '  A file left as it is still runs: the instance composes as it did before this release ' +
        '(its overlay code is not compiled, and one line at boot says nothing was compared).',
    );
  }
  const steps = wiring.changes.length > 0 ? [setupStep(instanceDir)] : [];
  if (dry) {
    for (const step of steps) say(`  It would then run: ${step.command}`);
    return { ...base, upToDate: false, steps, exitCode: 0, lines: [] };
  }
  applyWiringPlan(wiring);
  for (const step of steps) {
    say(`[setup] ${step.command}`);
    const code = await run(step);
    if (code !== 0) {
      say(`${step.command} failed (exit ${String(code)}). The wiring is written; run it again.`);
      return { ...base, upToDate: false, steps, exitCode: code, lines: [] };
    }
  }
  return { ...base, upToDate: wiring.changes.length === 0, steps, exitCode: 0, lines: [] };
}

export interface UpgradeFinishOptions {
  readonly cwd?: string | undefined;
  readonly dryRun?: boolean | undefined;
  readonly echo?: ((line: string) => void) | undefined;
  readonly run?: ((step: UpgradeStep) => Promise<number>) | undefined;
  /** The release index naming the release's packages. Defaults to this CLI's own. */
  readonly releaseIndexFile?: string | undefined;
}

/**
 * The install judged before anything is built or migrated (issue #4027): a peer pnpm kept
 * below what the release needs is dropped from the lockfile and installed again. Answers
 * `false`, having said what to do, when one is still too old.
 */
async function settlePeers(
  instanceDir: string,
  indexFile: string,
  dry: boolean,
  run: (step: UpgradeStep) => Promise<number>,
  say: (line: string) => void,
): Promise<boolean> {
  const lockfile = join(instanceDir, 'pnpm-lock.yaml');
  if (!existsSync(lockfile)) return true;
  const release = new Set(parseReleaseIndex(readText(indexFile), indexFile).packages.map((entry) => entry.name));
  const again = 'pnpm exec endora upgrade --finish';
  const stop = (reasons: readonly string[]): false => {
    for (const reason of reasons) say(`  ${reason}`);
    say('Stopped before the build and the migrations: the database is as it was.');
    return false;
  };

  const before = readText(lockfile);
  const unreadable = unreadableLockfile(lockfile, before, again);
  if (unreadable !== null) return stop([unreadable]);
  const locked = lockedPackages(before, release);
  const stale = stalePeers(locked, locked, release);
  if (stale.length === 0 && !installOwed(instanceDir, locked, release)) return true;
  const manifests = memberDirs(instanceDir).map((dir) => {
    const file = join(dir, 'package.json');
    return { file, after: readText(file) };
  });
  const conflicts = declaredTooLow(manifests, locked, locked, release, instanceDir, again);
  if (conflicts.length > 0) return stop(conflicts);
  for (const peer of stale) say(`  ${peer.name} ${peer.version} → ${peer.wanted} — what ${peer.by} needs`);
  if (stale.length === 0) say('  an earlier install did not go through, so it runs again');
  if (dry) {
    say(`  It would then run: ${INSTALL_AFTER_CHANGE_COMMAND}`);
    return true;
  }
  if (stale.length > 0) writeFileSync(lockfile, pruneLockfile(before, release, null, stale).text, 'utf8');
  say(`[install] ${INSTALL_AFTER_CHANGE_COMMAND}`);
  const code = await run({
    id: 'install',
    command: INSTALL_AFTER_CHANGE_COMMAND,
    purpose: 'the libraries pnpm had kept at an older version',
    bin: 'pnpm',
    argv: INSTALL_AFTER_CHANGE,
    cwd: instanceDir,
  });
  if (code !== 0) return stop([`\`pnpm install\` failed (exit ${String(code)}). Run \`${again}\` again.`]);
  const after = lockedPackages(readText(lockfile), release);
  const installed = installedPackages(instanceDir, release) ?? after;
  const old = [after, installed].flatMap((packages) => stalePeers(packages, packages, release));
  if (old.length === 0) {
    return installOwed(instanceDir, after, release)
      ? stop([`\`pnpm install\` left ${lockfile} incomplete. Run \`${again}\` again.`])
      : true;
  }
  const pins = pnpmPins(instanceDir);
  return stop([
    ...new Set(
      old.flatMap((peer) => {
        const need = { range: peer.wanted, by: peer.by };
        const holding = pins.filter((pin) => pin.name === peer.name);
        if (holding.length > 0) return holding.map((pin) => heldBack(pin, need, again));
        return [
          `pnpm still installs ${peer.name} ${peer.version}, and ${peer.by} needs \`${peer.wanted}\`. In ${instanceDir} ` +
            `run \`${pkgSet('dependencies', peer.name, peer.wanted)}\`, then \`${again}\`.`,
        ];
      }),
    ),
  ]);
}

/**
 * `endora upgrade --finish` — what the CLI an upgrade just installed does: move the peers the
 * install left too old, bring the wiring to its own rendering (`./wiring.ts`), then run
 * `setup`. The step before it, in the CLI being left, moved the packages; this is the half only
 * the new release can do.
 */
export async function runUpgradeFinish(options: UpgradeFinishOptions = {}): Promise<UpgradeResult> {
  const cwd = resolve(options.cwd ?? process.cwd());
  const lines: string[] = [];
  const say = (line: string): void => {
    lines.push(line);
    options.echo?.(line);
  };
  const instanceDir = findInstanceRoot(cwd);
  if (instanceDir === null) {
    throw new UpgradeHostError(`no \`pnpm-workspace.yaml\` above ${cwd}, so there is no instance to finish.`);
  }
  say(`endora upgrade --finish — ${instanceDir}`);
  const settled = await settlePeers(
    instanceDir,
    options.releaseIndexFile ?? ownReleaseIndexPath(),
    options.dryRun === true,
    options.run ?? spawnStep,
    say,
  );
  if (!settled) {
    return { instanceDir, storefrontDir: null, from: '', to: '', upToDate: false, files: [], steps: [], exitCode: 1, lines };
  }
  const wiring = planWiring(instanceDir);
  const result = await finishWiring(
    instanceDir,
    { changes: wiring.changes, edited: wiring.edited },
    options.dryRun === true,
    options.run ?? spawnStep,
    say,
    { instanceDir, storefrontDir: null, from: '', to: '', files: [] },
  );
  // The wiring may be current already; `setup` is this step's other half regardless.
  if (!options.dryRun && wiring.changes.length === 0 && result.exitCode === 0) {
    const step = setupStep(instanceDir);
    say(`[setup] ${step.command}`);
    const code = await (options.run ?? spawnStep)(step);
    return { ...result, steps: [step], exitCode: code, lines };
  }
  return { ...result, lines };
}

function refusal(reasons: readonly string[]): UpgradeInputError {
  return new UpgradeInputError(
    reasons.length === 1
      ? `${reasons[0]!} Nothing was written.`
      : `\`endora upgrade\` cannot run yet — ${String(reasons.length)} things to settle first:\n` +
          reasons.map((reason) => `  - ${reason}`).join('\n') +
          '\n\nNothing was written.',
  );
}
