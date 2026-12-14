/**
 * What a generated instance gets by default, beside the core application:
 *
 *   1. its entry points leave the trusted-proxy setting to the platform, which
 *      reads `TRUSTED_PROXY_HOPS` / `TRUSTED_PROXY_ADDRESSES` itself — the
 *      deploy examples pass and document both, so an entry that dropped them
 *      would make the proxy every request's client;
 *   2. the image build context leaves out `.env` files, installed dependencies
 *      and local data, the backend image copies what its build reads rather than
 *      the whole tree, and it runs as a user other than root;
 *   3. the development services listen on 127.0.0.1 unless the operator says
 *      otherwise.
 *
 * Every assertion is over the rendered bytes a client receives.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  DEV_COMPOSE_PATH,
  developmentPublishedPorts,
} from '../../src/new-instance/deploy.js';
import { planInstance, type PlanInput } from '../../src/new-instance/template.js';
import { analyzeEntrySource } from '../../src/rules/trusted-proxy-entries.js';
import { applyWiringPlan, planWiring } from '../../src/upgrade/wiring.js';
import { PREVIOUS_WIRING } from '../../src/upgrade/wiring-renderings.js';
import { parseComposeYaml, serviceNames, type YamlMapping } from './compose-yaml.js';

const SCOPE = '@endora-commerce/';
const BIND = '${DEV_SERVICES_BIND_ADDRESS:-127.0.0.1}';

function planInput(overrides: Partial<PlanInput> = {}): PlanInput {
  return {
    name: 'acme-shop',
    deployment: 'acme-shop',
    scope: SCOPE,
    platformVersion: '1.2.3',
    enginesNode: '>=22.17.0',
    packageManager: 'pnpm@9.15.0',
    modules: [{ id: 'settings', packageName: `${SCOPE}mod-settings`, version: '0.4.5' }],
    adminShellVersion: null,
    adminKitVersion: null,
    adminRanges: new Map(),
    adminPeers: new Map(),
    cliVersion: '1.2.3',
    docsRanges: new Map(),
    declaredRanges: new Map([
      ['@mikro-orm/core', '^6'],
      ['fastify', '^5'],
      ['zod', '^4'],
      ['typescript', '^5.9.3'],
    ]),
    registry: null,
    npmrc: null,
    topology: 'single-host',
    declared: [],
    existingEnv: '',
    generated: new Map(),
    ...overrides,
  };
}

function withAdmin(): PlanInput {
  return planInput({
    adminShellVersion: '4.5.6',
    adminKitVersion: '4.5.6',
    adminRanges: new Map([
      ['react', '^19.0.0'],
      ['react-dom', '^19.0.0'],
      ['vite', '^7.3.2'],
      ['@vitejs/plugin-react', '^5.2.0'],
      ['tailwindcss', '^4.2.4'],
      ['@tailwindcss/vite', '^4.2.4'],
    ]),
  });
}

function fileAt(input: PlanInput, path: string): string {
  const file = planInstance(input).files.find((entry) => entry.path === path);
  expect(file, `${path} is not in the plan`).toBeDefined();
  return file!.content;
}

/** The non-comment, non-blank lines of an ignore file or a Dockerfile. */
function instructions(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));
}

describe('generated instances read the trusted-proxy setting', () => {
  for (const entry of ['backend/src/index.ts', 'backend/src/worker.ts']) {
    it(`${entry} builds a server and leaves the setting to the platform`, () => {
      const analysis = analyzeEntrySource(fileAt(planInput(), entry), entry);
      expect(analysis.sites).toBe(1);
      expect(analysis.findings).toEqual([]);
    });
  }
});

describe('the image build context leaves out .env files', () => {
  for (const [label, input] of [
    ['backend only', planInput()],
    ['with an admin member', withAdmin()],
    ['three hosts', planInput({ topology: 'three-host' })],
  ] as const) {
    it(`${label}: a \`.dockerignore\` at the root excludes every .env and the local trees`, () => {
      const lines = instructions(fileAt(input, '.dockerignore'));
      for (const pattern of [
        '**/.env',
        '**/.env.*',
        '!**/.env.example',
        '**/node_modules',
        'deploy/.env',
        '.git',
        'backend/var',
      ]) {
        expect(lines, `.dockerignore lacks \`${pattern}\``).toContain(pattern);
      }
      // A negation that brought `.env` back would undo the first line.
      expect(lines.filter((line) => /^!.*\.env$/.test(line))).toEqual([]);
    });
  }

  it('the admin keeps its committed `.env.production`, the one file its image build reads', () => {
    const lines = instructions(fileAt(withAdmin(), '.dockerignore'));
    const exclude = lines.indexOf('**/.env.*');
    const keep = lines.indexOf('!admin/.env.production');
    expect(keep).toBeGreaterThan(exclude);
  });

  it('the backend image copies what its build reads, not the whole tree', () => {
    const lines = instructions(fileAt(planInput(), 'deploy/Dockerfile.backend'));
    expect(lines).not.toContain('COPY . .');
    expect(lines.filter((line) => /^COPY\s+\.\s/.test(line))).toEqual([]);
    expect(lines).toContain('COPY apps/ apps/');
    expect(lines).toContain('COPY backend/ backend/');
  });

  it('the admin image copies what its build reads, not the whole tree', () => {
    const lines = instructions(fileAt(withAdmin(), 'deploy/Dockerfile.admin'));
    expect(lines.filter((line) => /^COPY\s+(--\S+\s+)*\.\s/.test(line))).toEqual([]);
    expect(lines).toContain('COPY apps/ apps/');
    expect(lines).toContain('COPY admin/ admin/');
    // The backend's sources are not an input of the admin bundle.
    expect(lines).not.toContain('COPY backend/ backend/');
  });

  it("the admin image runs nginx as the image's `nginx` user, on an unprivileged port", () => {
    const text = fileAt(withAdmin(), 'deploy/Dockerfile.admin');
    // A `RUN` continued over several lines is one instruction.
    const run = instructions(text.slice(text.indexOf('FROM nginx')).replace(/\\\n\s*/g, ' '));
    expect(run.filter((line) => line.startsWith('USER '))).toEqual(['USER nginx']);
    expect(run.slice(run.indexOf('USER nginx') + 1).filter((line) => line.startsWith('RUN '))).toEqual([]);
    const prepared = run.filter((line) => line.startsWith('RUN ')).join('\n');
    expect(prepared).toMatch(/pid\s+\/tmp\//);
    expect(prepared).toMatch(/chown[^\n]*nginx:nginx[^\n]*\/var\/cache\/nginx/);
    expect(run.filter((line) => line.startsWith('EXPOSE '))).toEqual(['EXPOSE 8080']);
    expect(text).toMatch(/^\s*listen 8080;$/m);
    expect(text).not.toMatch(/^\s*listen 80;$/m);
  });

  for (const [label, input] of [
    ['single host', withAdmin()],
    ['three hosts', { ...withAdmin(), topology: 'three-host' as const }],
  ] as const) {
    it(`${label}: every compose example publishes and probes the port the admin image exposes`, () => {
      const composes = planInstance(input).files.filter(
        (file) => /^deploy\/.*compose[^/]*\.ya?ml$/.test(file.path) && /^ {2}admin:$/m.test(file.content),
      );
      expect(composes.length, 'no compose example carries an admin service').toBeGreaterThan(0);
      for (const { path, content } of composes) {
        const document = parseComposeYaml(content);
        const admin = (document['services'] as YamlMapping)['admin'] as YamlMapping;
        expect((admin['ports'] as readonly unknown[]).map(String), path).toEqual(['${ADMIN_HOST_PORT}:8080']);
        expect(JSON.stringify(admin['healthcheck']), path).toContain('http://127.0.0.1:8080/');
      }
    });
  }

  it('the backend image runs as a user other than root', () => {
    const lines = instructions(fileAt(planInput(), 'deploy/Dockerfile.backend'));
    const users = lines.filter((line) => line.startsWith('USER '));
    expect(users).toEqual(['USER node']);
    const user = lines.indexOf('USER node');
    // After every build step, so the build keeps its permissions, and before the command.
    expect(user).toBeGreaterThan(lines.findIndex((line) => line.startsWith('RUN pnpm run build:backend')));
    expect(user).toBeLessThan(lines.findIndex((line) => line.startsWith('CMD ')));
    // The local assets directory the compose example mounts a volume over is the user's.
    expect(lines.some((line) => line.includes('/app/backend/var') && line.includes('chown node:node'))).toBe(true);
  });
});

describe('dev services listen on 127.0.0.1', () => {
  it('every port compose.dev.yml publishes is bound to the loopback address by default', () => {
    const document = parseComposeYaml(fileAt(planInput(), DEV_COMPOSE_PATH));
    const services = document['services'] as YamlMapping;
    for (const name of serviceNames(document)) {
      const ports = ((services[name] as YamlMapping)['ports'] as readonly unknown[]).map(String);
      for (const port of ports) expect(port.startsWith(`${BIND}:`), `${name}: ${port}`).toBe(true);
    }
  });

  it('the ports `endora install` moves are still read off the bound form', () => {
    expect(developmentPublishedPorts(fileAt(planInput(), DEV_COMPOSE_PATH))).toEqual([
      { variable: 'POSTGRES_PORT', fallback: 5432, service: 'postgres' },
      { variable: 'REDIS_PORT', fallback: 6379, service: 'redis' },
      { variable: 'MEILISEARCH_PORT', fallback: 7700, service: 'meilisearch' },
      { variable: 'MAILPIT_SMTP_PORT', fallback: 1025, service: 'mailpit' },
      { variable: 'MAILPIT_UI_PORT', fallback: 8025, service: 'mailpit' },
    ]);
  });

  it('the production examples publish the same way they did: no development binding', () => {
    expect(fileAt(planInput(), 'deploy/compose.prod.yml')).not.toContain('DEV_SERVICES_BIND_ADDRESS');
  });
});

describe('`endora upgrade` brings an existing instance along', () => {
  let root: string | undefined;
  afterEach(() => {
    if (root !== undefined) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  function instance(): string {
    root = mkdtempSync(join(tmpdir(), 'instance-defaults-'));
    const write = (path: string, content: string): void => {
      mkdirSync(dirname(join(root!, path)), { recursive: true });
      writeFileSync(join(root!, path), content, 'utf8');
    };
    write(
      'package.json',
      `${JSON.stringify({ name: 'acme-shop', private: true, devDependencies: { [`${SCOPE}platform`]: '0.112.0' } }, null, 2)}\n`,
    );
    write('backend/package.json', `${JSON.stringify({ name: 'acme-shop-backend', scripts: {} }, null, 2)}\n`);
    // The 0.112.0 rendering this instance's manifest names, selected by release:
    // a later release records only the wiring files it changed.
    const released = PREVIOUS_WIRING.find((entry) => entry.release === '0.112.0')!;
    for (const [path, content] of Object.entries(released.files)) {
      write(path, content.replaceAll('{{name}}', 'acme-shop').replaceAll('{{scope}}', SCOPE));
    }
    return root;
  }

  it('writes the `.dockerignore` an instance does not have yet', () => {
    const dir = instance();
    applyWiringPlan(planWiring(dir));
    expect(readFileSync(join(dir, '.dockerignore'), 'utf8')).toBe(fileAt(withAdmin(), '.dockerignore'));
  });

  it('leaves a `.dockerignore` the operator already has as it is', () => {
    const dir = instance();
    writeFileSync(join(dir, '.dockerignore'), 'mine\n', 'utf8');
    applyWiringPlan(planWiring(dir));
    expect(readFileSync(join(dir, '.dockerignore'), 'utf8')).toBe('mine\n');
  });

  it('reports an entry that passes its own trusted-proxy value, and rewrites nothing for it', () => {
    const dir = instance();
    const path = join(dir, 'backend/src/index.ts');
    const edited = readFileSync(path, 'utf8').replace(
      'modules: composition.modules,',
      'modules: composition.modules,\n  trustedProxy: 0,',
    );
    writeFileSync(path, edited, 'utf8');
    const plan = planWiring(dir);
    const reported = plan.edited.filter((entry) => entry.what.includes('trustedProxy'));
    expect(reported).toHaveLength(1);
    expect(reported[0]!.what).toMatch(/^backend\/src\/index\.ts:\d+ /);
    expect(reported[0]!.remedy).toContain('TRUSTED_PROXY_HOPS');
    applyWiringPlan(plan);
    expect(readFileSync(path, 'utf8')).toBe(edited);
  });
});
