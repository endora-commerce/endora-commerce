import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { readStages } from '../../helpers/dockerfile.js';

/**
 * What this repository's images are built from and run as.
 *
 *   * The build context leaves out every `.env` in the tree, at any depth — a
 *     pattern with no `**` matches the top level only, so `backend/.env`,
 *     `storefront/.env` and `deploy/.env` used to travel with the sources, and
 *     `COPY backend/ backend/` put the first of them into the image.
 *   * The two Node images run their process as the image's `node` user, and
 *     the directory the backend's assets volume is mounted over is that user's.
 *
 * The CLI renders the same two properties into every generated instance; its
 * own test is `packages/cli/test/new-instance/generated-instance-defaults.test.ts`.
 */

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const read = (path: string): string => readFileSync(join(REPO_ROOT, path), 'utf8');

function ignoreLines(): string[] {
  return read('.dockerignore')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));
}

/** The keyword-and-argument lines of a Dockerfile's last stage, the one that ships. */
function finalStage(path: string): string[] {
  const stages = readStages(read(path));
  return stages.at(-1)!.instructions.map((instruction) => `${instruction.keyword} ${instruction.rest}`);
}

describe('the image build context leaves out .env files', () => {
  it('excludes every .env at any depth, and keeps the examples', () => {
    const lines = ignoreLines();
    for (const pattern of ['**/.env', '**/.env.*', '!**/.env.example']) {
      expect(lines, `.dockerignore lacks \`${pattern}\``).toContain(pattern);
    }
    expect(lines.indexOf('!**/.env.example')).toBeGreaterThan(lines.indexOf('**/.env.*'));
    expect(lines.filter((line) => /^!.*\.env$/.test(line))).toEqual([]);
  });
});

describe('the Node images run as a user other than root', () => {
  for (const path of ['backend/Dockerfile', 'storefront/Dockerfile']) {
    it(`${path} switches to \`node\` before its command`, () => {
      const lines = finalStage(path);
      const users = lines.filter((line) => line.startsWith('USER '));
      expect(users).toEqual(['USER node']);
      expect(lines.indexOf('USER node')).toBeLessThan(lines.findIndex((line) => line.startsWith('CMD ')));
      // Nothing builds after the switch: a build step as `node` would not be
      // able to write where the steps before it wrote as root.
      const after = lines.slice(lines.indexOf('USER node'));
      expect(after.filter((line) => /^RUN .*pnpm .*build/.test(line))).toEqual([]);
    });
  }

  it('the backend image hands the assets directory its volume mounts over to that user', () => {
    expect(read('deploy/compose.prod.yml')).toContain('backend-assets:/app/backend/var');
    const lines = finalStage('backend/Dockerfile');
    expect(
      lines.some((line) => line.startsWith('RUN ') && line.includes('/app/backend/var') && line.includes('chown node:node')),
    ).toBe(true);
  });
});
