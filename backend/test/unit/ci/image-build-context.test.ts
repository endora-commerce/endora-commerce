import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { readCopy, readStages } from '../../helpers/dockerfile.js';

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

describe('each image copies the paths its build reads, never the whole context', () => {
  for (const path of ['admin/Dockerfile', 'backend/Dockerfile', 'storefront/Dockerfile']) {
    it(`${path}: no stage copies \`.\` out of the build context`, () => {
      const wholeContext = readStages(read(path)).flatMap((stage) =>
        stage.instructions
          .map((instruction) => readCopy(instruction))
          .filter((copy) => copy !== null && copy.fromStage === null && copy.sources.includes('.'))
          .map(() => stage.name ?? '(unnamed)'),
      );
      expect(wholeContext, `${path} copies the whole build context in stage(s)`).toEqual([]);
    });
  }

  it('the admin image takes no application tree but its own', () => {
    const sources = readStages(read('admin/Dockerfile')).flatMap((stage) =>
      stage.instructions.flatMap((instruction) => {
        const copy = readCopy(instruction);
        return copy === null || copy.fromStage !== null ? [] : copy.sources;
      }),
    );
    // The backend contributes its manifest and the overlay layers under `src/apps/`, nothing
    // else; the storefront contributes its manifest only.
    for (const source of sources) {
      expect(source, `admin/Dockerfile copies ${source}`).not.toMatch(/^(backend|storefront)\/?$/);
      if (source.startsWith('backend/')) expect(['backend/package.json', 'backend/src/apps/']).toContain(source);
      if (source.startsWith('storefront/')) expect(source).toBe('storefront/package.json');
    }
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

  it("the admin image runs nginx as the image's `nginx` user, on an unprivileged port", () => {
    const lines = finalStage('admin/Dockerfile');
    expect(lines.filter((line) => line.startsWith('USER '))).toEqual(['USER nginx']);
    // Every step that writes as root comes first; nothing runs as root after the switch.
    const user = lines.indexOf('USER nginx');
    expect(lines.slice(user + 1).filter((line) => line.startsWith('RUN '))).toEqual([]);
    // What nginx writes at run time — its pid file and its temporary files — is that user's.
    const prepared = lines.filter((line) => line.startsWith('RUN ')).join('\n');
    expect(prepared).toMatch(/pid\s+\/tmp\//);
    expect(prepared).toMatch(/chown[^\n]*nginx:nginx[^\n]*\/var\/cache\/nginx/);
    // Below 1024 only root may bind, so the server listens on 8080 and the image says so.
    expect(lines.filter((line) => line.startsWith('EXPOSE '))).toEqual(['EXPOSE 8080']);
    const conf = read('admin/nginx.conf');
    expect(conf).toMatch(/^\s*listen 8080;$/m);
    expect(conf).not.toMatch(/^\s*listen 80;$/m);
  });

  it('the compose example publishes the container port the admin image exposes', () => {
    const compose = read('deploy/compose.prod.yml');
    expect(compose).toContain("'${ADMIN_HOST_PORT:-127.0.0.1:8080}:8080'");
    expect(compose).not.toMatch(/ADMIN_HOST_PORT[^\n]*:80'/);
    // The healthcheck runs inside the container, so it probes the port nginx listens on.
    const admin = compose.slice(compose.indexOf('\n  admin:'), compose.indexOf('\n  admin:') + 800);
    expect(admin).toContain("'http://127.0.0.1:8080/'");
    expect(admin).not.toContain("'http://127.0.0.1:80/'");
  });

  it('the backend image hands the assets directory its volume mounts over to that user', () => {
    expect(read('deploy/compose.prod.yml')).toContain('backend-assets:/app/backend/var');
    const lines = finalStage('backend/Dockerfile');
    expect(
      lines.some((line) => line.startsWith('RUN ') && line.includes('/app/backend/var') && line.includes('chown node:node')),
    ).toBe(true);
  });
});
