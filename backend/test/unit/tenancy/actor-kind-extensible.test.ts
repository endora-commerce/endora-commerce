import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { closedSets } from '../../../scripts/lib/contract-surface.js';

/**
 * The actor kinds and the scope modes are closed sets a consumer reads
 * (ruling D-302, `specs/conventions/contract-surface.md` § *Closed sets a
 * consumer reads*), and they are marked extensible one release before any of
 * them gains a member.
 *
 * `specs/203-request-scope-anonymous/` adds a member for a request that
 * identifies nobody to each of the three, in a later release. A hook reads
 * `ctx.actor.kind`, a module switches over `getTenantContext().mode`, and an
 * exhaustive switch over either stops compiling the day a member is added. The
 * marker is what tells that consumer to keep a default branch, and it counts
 * only when a release shipped it — so it lands here, alone, and the member
 * lands after.
 *
 * Held through the comparison's own reader (`closedSets`), so a marker this
 * test accepts is one `check:release-intent` would parse the same way. The
 * handling is frozen once shipped; it says what an unknown value means for a
 * consumer that decides access, which is the reader that matters: nothing.
 */

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

const FILES = [
  'packages/platform/src/tenancy/tenant-context.ts',
  'packages/platform/src/commands/command.ts',
] as const;

const NO_PERMISSION = 'treat it as an unidentified caller that holds no permission';
const NO_ORGANIZATION = 'treat it as a scope that reaches no organization';

function read(): ReturnType<typeof closedSets> {
  return closedSets({
    root: REPO,
    files: new Map(FILES.map((file) => [file, readFileSync(resolve(REPO, file), 'utf8')])),
  });
}

describe('the actor-kind and scope-mode unions are marked extensible (D-302)', () => {
  it('every marker parses in the grammar the comparison reads', () => {
    expect(read().malformed).toEqual([]);
  });

  it.each([
    ['packages/platform/src/tenancy/tenant-context.ts', 'TenantScopeMode', NO_ORGANIZATION, [
      'single-org',
      'allowed-set',
      'excluded-set',
      'all',
      'system',
    ]],
    ['packages/platform/src/tenancy/tenant-context.ts', 'TenantActorKind', NO_PERMISSION, [
      'customer',
      'admin',
      'system',
      'api_key',
    ]],
    ['packages/platform/src/commands/command.ts', 'CommandActorKind', NO_PERMISSION, [
      'admin',
      'customer',
      'system',
      'api_key',
    ]],
  ])('%s exports %s with the handling stated and its members unchanged', (file, alias, handling, members) => {
    const set = read().sets.get(`${file}#${alias}`);
    expect(set, `${alias} is an exported closed set in ${file}`).toBeDefined();
    expect(set?.handling).toBe(handling);
    expect([...(set?.members ?? [])].sort()).toEqual([...members].sort());
  });

  it('the actor shapes read their kind through the marked aliases', () => {
    const tenancy = readFileSync(resolve(REPO, FILES[0]), 'utf8');
    const commands = readFileSync(resolve(REPO, FILES[1]), 'utf8');
    expect(tenancy).toMatch(/readonly mode: TenantScopeMode;/);
    expect(tenancy).toMatch(/readonly kind: TenantActorKind;/);
    expect(commands).toMatch(/readonly kind: CommandActorKind;/);
  });
});
