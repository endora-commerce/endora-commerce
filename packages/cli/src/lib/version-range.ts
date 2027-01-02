/**
 * The little of semver the upgrade compares: versions, and the ranges a manifest of this
 * release or of an instance writes. A range outside that — `>=6`, a tag, `file:` — has no
 * answer here, and each caller says what it does then.
 */

/** Semver precedence over `x.y.z[-pre]`, which is every version a release carries. */
export function compareVersions(left: string, right: string): number {
  const split = (version: string): [number[], string | null] => {
    const [core, ...pre] = version.split('-');
    return [core!.split('.').map(Number), pre.length > 0 ? pre.join('-') : null];
  };
  const [a, preA] = split(left);
  const [b, preB] = split(right);
  for (let index = 0; index < 3; index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference;
  }
  if (preA === preB) return 0;
  if (preA === null) return 1;
  if (preB === null) return -1;
  return preA.localeCompare(preB, 'en', { numeric: true });
}

/** `^6`, `~7.2` or `7.2.11`: a range with one lower bound, which is what two of can be compared. */
const PLAIN_RANGE = /^([~^]?)(\d+)(?:\.(\d+))?(?:\.(\d+(?:-[0-9A-Za-z.-]+)?))?$/;

export function plainRange(spec: string): { readonly operator: string; readonly lowest: string } | null {
  const match = PLAIN_RANGE.exec(spec.trim());
  if (match === null) return null;
  return { operator: match[1]!, lowest: `${match[2]!}.${match[3] ?? '0'}.${match[4] ?? '0'}` };
}

/** The lowest version a range takes, over its `||` alternatives; `null` when one cannot be read. */
export function lowestOf(range: string): string | null {
  const lowest = range.split('||').map((part) => plainRange(part)?.lowest ?? null);
  return lowest.reduce((a, b) => (a === null || b === null ? null : compareVersions(a, b) <= 0 ? a : b));
}

/**
 * Whether an install of `spec` can give `version` or a newer one: `^7.1.0` reaches 7.2.11,
 * `^3.0.0` does not reach 4.0.0. A range that cannot be read is taken to reach it, because
 * pnpm answers that question itself and nothing here may stop an upgrade on a guess.
 */
export function reaches(spec: string, version: string): boolean {
  return spec.split('||').some((part) => {
    const range = plainRange(part);
    if (range === null || compareVersions(range.lowest, version) >= 0) return true;
    return compareVersions(version, ceilingOf(part.trim(), range)) < 0;
  });
}

/** The first version above a plain range. */
function ceilingOf(spec: string, range: { readonly operator: string; readonly lowest: string }): string {
  const [major = 0, minor = 0, patch = 0] = range.lowest.split('-')[0]!.split('.').map(Number);
  const written = spec.replace(/^[~^]/, '').split('.').length;
  if (written === 1 || (range.operator === '^' && major > 0)) return `${String(major + 1)}.0.0`;
  if (range.operator === '~' || written === 2 || (range.operator === '^' && minor > 0)) {
    return `${String(major)}.${String(minor + 1)}.0`;
  }
  return `${String(major)}.${String(minor)}.${String(patch + 1)}`;
}
