/**
 * What the release's packages were resolved against, read from a `pnpm-lock.yaml`
 * (issue #4027).
 *
 * pnpm installs a peer nobody declared by itself and then keeps the version its lockfile
 * holds. When a release moves `web-push` from `^3` to `^4`, every later install still resolves
 * 3, prints *unmet peer* and exits 0, and the instance stops at `migrate` with its packages
 * already moved. The lockfile holds both halves of the question: `snapshots:` the version each
 * package was given, `packages:` the range it asks for. So an install is judged without
 * `node_modules` and without a registry.
 */
import { compareVersions, lowestOf } from './version-range.js';

export type PeerRanges = Readonly<Record<string, string>>;

/** What one package asks of the tree it is installed in. */
export interface DeclaredPeers {
  readonly peers: PeerRanges;
  /** Those of `peers` it does without: `peerDependenciesMeta.<name>.optional`. */
  readonly optional: readonly string[];
}

/** The peers of one package, by its name. */
export interface PeerAsk extends DeclaredPeers {
  readonly name: string;
}

/** One package of the release in a lockfile, at one version. */
export interface LockedPackage extends PeerAsk {
  readonly version: string;
  /** Every version each of its dependencies was resolved to, over its peer contexts. */
  readonly resolved: Readonly<Record<string, readonly string[]>>;
  /**
   * Whether `snapshots:` has an entry for it. A lockfile pnpm wrote always does. One whose
   * entries this command dropped does not, until an install has gone through.
   */
  readonly settled: boolean;
}

/** A peer installed at a version older than a package of the release asks for. */
export interface StalePeer {
  readonly name: string;
  readonly version: string;
  /** The highest range asked for, and the first package, by name, that asks for it. */
  readonly wanted: string;
  readonly by: string;
}

/**
 * The `lockfileVersion` of a lockfile pnpm 8 or older wrote, or `null` for a later one. Before
 * 9.0 there was no `snapshots:` table and the keys had another form, so {@link lockedPackages}
 * reads no package in it and nothing about the install can be judged.
 */
export function oldLockfileVersion(text: string): string | null {
  const version = /^lockfileVersion:\s*['"]?(\d+(?:\.\d+)*)/m.exec(text)?.[1];
  return version !== undefined && Number.parseInt(version, 10) < 9 ? version : null;
}

const KEY = /^((?:@[^/@]+\/)?[^@/]+)@(\d[^()]*)/;
const unquoted = (text: string): string => text.replace(/^(['"])(.*)\1$/, '$2');

/** The packages of `release` in a lockfile's text, in name order. */
export function lockedPackages(text: string, release: ReadonlySet<string>): readonly LockedPackage[] {
  const found = new Map<string, { name: string; version: string; peers: Record<string, string>; optional: string[]; resolved: Record<string, string[]>; settled: boolean }>();
  let table = '';
  let current: ReturnType<typeof found.get>;
  let field = '';
  let meta = '';
  for (const line of text.split('\n')) {
    if (/^\S/.test(line)) {
      table = line.replace(/:.*$/, '');
      current = undefined;
    } else if (table !== 'packages' && table !== 'snapshots') {
      continue;
    } else if (/^ {2}\S/.test(line)) {
      current = undefined;
      const match = KEY.exec(unquoted(line.trim().replace(/:\s*(?:\{\})?$/, '')));
      if (match === null || !release.has(match[1]!)) continue;
      const key = `${match[1]!}@${match[2]!}`;
      current = found.get(key) ?? { name: match[1]!, version: match[2]!, peers: {}, optional: [], resolved: {}, settled: false };
      if (table === 'snapshots') current.settled = true;
      found.set(key, current);
    } else if (/^ {4}\S/.test(line)) {
      field = line.trim().replace(/:.*$/, '');
    } else if (current !== undefined && table === 'packages' && field === 'peerDependenciesMeta') {
      if (/^ {6}\S/.test(line)) meta = unquoted(line.trim().replace(/:$/, ''));
      else if (/^ {8}optional: true\s*$/.test(line)) current.optional.push(meta);
    } else if (current !== undefined) {
      const entry = /^ {6}(\S+): (.+)$/.exec(line);
      if (entry === null) continue;
      const name = unquoted(entry[1]!);
      const value = unquoted(entry[2]!.trim());
      if (table === 'packages' && field === 'peerDependencies') current.peers[name] = value;
      if (table === 'snapshots' && (field === 'dependencies' || field === 'optionalDependencies')) {
        const version = value.replace(/\(.*$/, '');
        const versions = (current.resolved[name] ??= []);
        if (!versions.includes(version)) versions.push(version);
      }
    }
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name) || compareVersions(a.version, b.version));
}

/**
 * The highest range asked of each third-party peer, and who asks. An optional peer counts only
 * when `used` names it; without `used`, every one counts.
 */
export function askedPeers(
  asks: readonly PeerAsk[],
  release: ReadonlySet<string>,
  used?: ReadonlySet<string>,
): ReadonlyMap<string, { readonly range: string; readonly lowest: string; readonly by: string }> {
  const asked = new Map<string, { range: string; lowest: string; by: string }>();
  for (const { name: by, peers, optional } of asks) {
    for (const [name, range] of Object.entries(peers)) {
      if (used !== undefined && optional.includes(name) && !used.has(name)) continue;
      const lowest = release.has(name) ? null : lowestOf(range);
      if (lowest === null) continue;
      const before = asked.get(name);
      if (before === undefined || compareVersions(lowest, before.lowest) > 0) asked.set(name, { range, lowest, by });
    }
  }
  return asked;
}

/**
 * The peers a lockfile holds below what `asks` — the release's packages, at the version the
 * instance moves to or is at — need. A peer **newer** than asked for is an operator's own
 * choice and is not reported.
 */
export function stalePeers(
  locked: readonly LockedPackage[],
  asks: readonly PeerAsk[],
  release: ReadonlySet<string>,
): readonly StalePeer[] {
  const stale: StalePeer[] = [];
  for (const [name, { range, lowest, by }] of askedPeers(asks, release)) {
    const versions = new Set(locked.flatMap((entry) => entry.resolved[name] ?? []));
    for (const version of versions) {
      if (/^\d/.test(version) && compareVersions(version, lowest) < 0) stale.push({ name, version, wanted: range, by });
    }
  }
  return stale.sort((a, b) => a.name.localeCompare(b.name) || compareVersions(a.version, b.version));
}
