/**
 * The deployment examples an instance is scaffolded with
 * (`specs/122-layer-deployment-independence/contracts/layer-independence.md` §3,
 * under **D-230**; `tasks.md` T010–T017).
 *
 * ## What was measured before this existed
 *
 * A scaffolded instance received **no deployment file at all** — no compose
 * file, no nginx configuration, no `.env` for a running stack and no Dockerfile
 * — while `instance-repository.md` R2.1 listed three of them as *"always in the
 * instance"*. Re-derived on this branch: `grep -n "Dockerfile\|compose\.\|deploy/"
 * packages/cli/src/new-instance/template.ts` matched nothing. A client asked for
 * the owner's three-host topology wrote three deployment files from scratch,
 * against a compose example that lives in **our** repository and assumes one
 * host.
 *
 * ## Every assertion here is over a rendered file, parsed
 *
 * T010: *"a test that greps the example for a string proves the string, not the
 * file"*. The compose examples go through {@link parseComposeYaml}, so what is
 * asserted is the service mapping and the `depends_on` edges the document
 * really declares — a `depends_on` one indentation level out of place is red
 * here and invisible to a substring match.
 *
 * ## The finding the three-host split rests on, asserted rather than assumed
 *
 * `deploy/compose.prod.yml`'s dependency graph partitions cleanly at the three
 * layer boundaries: exactly one edge crosses (`storefront -> backend`,
 * `service_healthy`, a readiness convenience) and the only
 * `service_completed_successfully` edges (`backend -> backend-install ->
 * backend-migrate`) live entirely inside the backend host. The renderer
 * **derives** the three-host files by dropping the edges that cross a
 * partition, so the count below is a
 * measurement of the emitted files rather than a restatement of the design: an
 * edge added across a boundary moves it, and a correctness edge crossing one
 * would move it too.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { describe, expect, it } from 'vitest';

import { scopeToMembers, type EnvironmentInput } from '@endora-commerce/contracts';

import { buildArgFlags, type BuildTarget } from '../../src/lib/instance-build-inputs.js';
import { assertTopology, TOPOLOGIES, type Topology } from '../../src/new-instance/deploy.js';
import { InstanceInputError } from '../../src/new-instance/host.js';
import {
  planInstance,
  type PlannedFile,
  type PlanInput,
} from '../../src/new-instance/template.js';
import { dependsOnEdges, parseComposeYaml, serviceNames } from './compose-yaml.js';

const SCOPE = '@endora-commerce/';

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
    docsRanges: new Map([
      ['@docusaurus/core', '^3.10.0'],
      ['@docusaurus/preset-classic', '^3.10.0'],
    ]),
    declaredRanges: new Map([
      ['@mikro-orm/core', '^6'],
      ['@mikro-orm/postgresql', '^6'],
      ['fastify', '^5'],
      ['zod', '^4'],
      ['ioredis', '^5.10.1'],
      ['typescript', '^5.9.3'],
    ]),
    registry: null,
    npmrc: null,
    topology: 'single-host',
    // G3 — an instance with no declared runtime input is a real state (a
    // platform older than feature 117 declares none), and it is the fixture
    // that keeps every case below about its own subject. The cases that are
    // about the declaration hand one in.
    declared: [],
    existingEnv: '',
    generated: new Map(),
    ...overrides,
  };
}

/** A complete instance: every member written. */
function withAdmin(overrides: Partial<PlanInput> = {}): PlanInput {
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
    adminPeers: new Map(),
    ...overrides,
  });
}

function deployFilesOf(input: PlanInput): readonly PlannedFile[] {
  return planInstance(input).files.filter((file) => file.path.startsWith('deploy/'));
}

function fileAt(input: PlanInput, path: string): string {
  const file = planInstance(input).files.find((entry) => entry.path === path);
  expect(file, `${path} is not in the plan`).toBeDefined();
  return file!.content;
}

describe('§3 R3.1 — an instance carries example deployment files, derived from two axes', () => {
  it('`single-host` writes one compose example, one `.env.example` and one nginx example', () => {
    expect(deployFilesOf(withAdmin()).map((file) => file.path).sort()).toEqual([
      'deploy/.env.example',
      'deploy/Dockerfile.admin',
      'deploy/Dockerfile.backend',
      'deploy/README.md',
      'deploy/compose.prod.yml',
      'deploy/nginx.example.conf',
      'deploy/nginx.paths.example.conf',
    ]);
  });

  it('`three-host` writes one compose example and one `.env.example` per host', () => {
    expect(
      deployFilesOf(withAdmin({ topology: 'three-host' })).map((file) => file.path).sort(),
    ).toEqual([
      'deploy/Dockerfile.admin',
      'deploy/Dockerfile.backend',
      'deploy/README.md',
      'deploy/three-host/.env.admin.example',
      'deploy/three-host/.env.backend.example',
      'deploy/three-host/.env.storefront.example',
      'deploy/three-host/compose.admin.yml',
      'deploy/three-host/compose.backend.yml',
      'deploy/three-host/compose.storefront.yml',
    ]);
  });

  it('the derivation keys on the member, so an admin-less instance loses the admin files', () => {
    expect(deployFilesOf(planInput()).map((file) => file.path).sort()).toEqual([
      'deploy/.env.example',
      'deploy/Dockerfile.backend',
      'deploy/README.md',
      'deploy/compose.prod.yml',
      'deploy/nginx.example.conf',
      'deploy/nginx.paths.example.conf',
    ]);
    expect(
      deployFilesOf(planInput({ topology: 'three-host' })).map((file) => file.path).sort(),
    ).toEqual([
      'deploy/Dockerfile.backend',
      'deploy/README.md',
      'deploy/three-host/.env.backend.example',
      'deploy/three-host/.env.storefront.example',
      'deploy/three-host/compose.backend.yml',
      'deploy/three-host/compose.storefront.yml',
    ]);
  });

  it('every deploy file is the client\'s own kind, at the workspace root', () => {
    for (const file of deployFilesOf(withAdmin({ topology: 'three-host' }))) {
      expect(file.kind, file.path).toBe('client');
      expect(file.member, file.path).toBe('root');
    }
  });
});

describe('§3 R3.2 — `--topology` selects; it does not record', () => {
  it('names two topologies and defaults to the one D-230 kept', () => {
    expect([...TOPOLOGIES]).toEqual(['single-host', 'three-host']);
    expect(assertTopology('single-host')).toBe('single-host');
    expect(assertTopology('three-host')).toBe('three-host');
  });

  it('refuses an unrecognised value with the vocabulary, as an operator-fixable refusal', () => {
    const error = ((): unknown => {
      try {
        return assertTopology('two-host');
      } catch (caught: unknown) {
        return caught;
      }
    })();
    expect(error).toBeInstanceOf(InstanceInputError);
    expect((error as Error).message).toContain('two-host');
    expect((error as Error).message).toContain('single-host');
    expect((error as Error).message).toContain('three-host');
  });

  it('no file the tooling reads back mentions the topology, and only prose does at all', () => {
    for (const topology of TOPOLOGIES) {
      const plan = planInstance(withAdmin({ topology }));
      const mentions = plan.files
        .filter((file) => /topolog/i.test(file.content))
        .map((file) => file.path);
      // A topology is a fact about the client's machines. Recording it would be
      // a third home for what an instance is, beside the `dependencies` that
      // are the module set and the members derived from them.
      expect(mentions).toEqual(['deploy/README.md']);
    }
  });
});

describe('§3 R3.3 — what each topology writes, read off the parsed documents', () => {
  const singleHost = (): ReturnType<typeof parseComposeYaml> =>
    parseComposeYaml(fileAt(withAdmin(), 'deploy/compose.prod.yml'));

  const threeHost = (): readonly ReturnType<typeof parseComposeYaml>[] => {
    const input = withAdmin({ topology: 'three-host' });
    return [
      parseComposeYaml(fileAt(input, 'deploy/three-host/compose.backend.yml')),
      parseComposeYaml(fileAt(input, 'deploy/three-host/compose.storefront.yml')),
      parseComposeYaml(fileAt(input, 'deploy/three-host/compose.admin.yml')),
    ];
  };

  it('the single-host example holds the stateful services, the migration and install jobs and the apps', () => {
    expect(serviceNames(singleHost())).toEqual([
      'admin',
      'backend',
      'backend-install',
      'backend-migrate',
      'meilisearch',
      'postgres',
      'redis',
      'storefront',
    ]);
  });

  it('R1.4 — every stateful service is on the backend host, and the apps are alone', () => {
    const [backend, storefront, admin] = threeHost();
    expect(serviceNames(backend!)).toEqual([
      'backend',
      'backend-install',
      'backend-migrate',
      'meilisearch',
      'postgres',
      'redis',
    ]);
    expect(serviceNames(storefront!)).toEqual(['storefront']);
    expect(serviceNames(admin!)).toEqual(['admin']);
  });

  it('the union of the three files is the single-host set, service for service', () => {
    const union = threeHost().flatMap((document) => serviceNames(document)).sort();
    expect(union).toEqual([...serviceNames(singleHost())]);
  });

  it('R3.6 — the split loses exactly one `depends_on` edge, and it is the readiness one', () => {
    const before = dependsOnEdges(singleHost());
    const after = threeHost().flatMap((document) => dependsOnEdges(document));
    const lost = before.filter(
      (edge) => !after.some((kept) => kept.from === edge.from && kept.to === edge.to),
    );
    expect(lost).toEqual([{ from: 'storefront', to: 'backend', condition: 'service_healthy' }]);
    expect(after.length).toBe(before.length - 1);
  });

  it('R3.6 — every completion edge is inside the backend host, and they survive', () => {
    const [backend] = threeHost();
    const completion = dependsOnEdges(backend!).filter(
      (edge) => edge.condition === 'service_completed_successfully',
    );
    expect(completion).toEqual([
      { from: 'backend', to: 'backend-install', condition: 'service_completed_successfully' },
      { from: 'backend-install', to: 'backend-migrate', condition: 'service_completed_successfully' },
    ]);
    // …and they are the only ones in the whole single-host example too, which
    // is what makes the partition free of a correctness cost.
    expect(
      dependsOnEdges(singleHost()).filter(
        (edge) => edge.condition === 'service_completed_successfully',
      ),
    ).toEqual(completion);
  });

  it('R3.6 — nothing replaces the lost edge: no wait-for-it, no init container', () => {
    const [, storefront, admin] = threeHost();
    expect(dependsOnEdges(storefront!)).toEqual([]);
    expect(dependsOnEdges(admin!)).toEqual([]);
    for (const document of threeHost()) {
      const services = document['services'] as Record<string, unknown>;
      for (const definition of Object.values(services)) {
        expect(JSON.stringify(definition)).not.toMatch(/wait-for|wait_for|dockerize/);
      }
    }
  });
});

/**
 * The backend one-shots run files the rendered backend really emits (136 plan
 * W7.3, D-274; FR-104).
 *
 * The example ran `node dist/db/migrate.js up` while the backend the same plan
 * writes compiles `src/migrate.ts` to `dist/migrate.js` — so every client's
 * migrate one-shot exited non-zero and the API, which waits on it, never started.
 * And nothing ran the install hooks: a database whose first act after the
 * migrations is a boot never runs them. So the path is **derived**, not
 * compared to a literal: the rendered `command` is mapped back through the
 * backend's own `rootDir: src` / `outDir: dist` onto a file the plan writes.
 */
describe('W7.3 — the backend one-shots migrate and install, from files the backend emits', () => {
  /** A service's `command` as the argv list it declares on one line. */
  function commandOf(document: ReturnType<typeof parseComposeYaml>, service: string): string[] {
    const definition = (document['services'] as Record<string, Record<string, unknown>>)[service];
    expect(definition, `no \`${service}\` service`).toBeDefined();
    const raw = String(definition!['command'] ?? '');
    const list = /^\[(.*)\]$/.exec(raw);
    expect(list, `\`${service}\`'s command is not a one-line argv list: ${raw}`).not.toBeNull();
    return list![1]!.split(',').map((item) => item.trim().replace(/^['"]|['"]$/g, ''));
  }

  /** `dist/<x>.js` -> `backend/src/<x>.ts`, the mapping the rendered tsconfig makes. */
  function sourceOf(compiled: string): string {
    expect(compiled).toMatch(/^dist\/.+\.js$/);
    return `backend/${compiled.replace(/^dist\//, 'src/').replace(/\.js$/, '.ts')}`;
  }

  const cases: readonly (readonly [string, PlanInput, string])[] = [
    ['single-host', withAdmin(), 'deploy/compose.prod.yml'],
    ['three-host', withAdmin({ topology: 'three-host' }), 'deploy/three-host/compose.backend.yml'],
  ];

  it('the rendered backend compiles `src` to `dist`, so the mapping below is the real one', () => {
    const tsconfig = fileAt(withAdmin(), 'backend/tsconfig.json');
    expect(tsconfig).toMatch(/"outDir":\s*"dist"/);
    expect(tsconfig).toMatch(/"rootDir":\s*"src"/);
  });

  for (const [topology, input, path] of cases) {
    it(`${topology}: \`backend-migrate\` runs the migrate entry point the plan writes`, () => {
      const argv = commandOf(parseComposeYaml(fileAt(input, path)), 'backend-migrate');
      expect(argv[0]).toBe('node');
      const written = planInstance(input).files.map((file) => file.path);
      expect(written).toContain(sourceOf(argv[1]!));
    });

    it(`${topology}: \`backend-install\` runs \`module:install --all\` between migrate and the API`, () => {
      const document = parseComposeYaml(fileAt(input, path));
      const argv = commandOf(document, 'backend-install');
      expect(argv[0]).toBe('node');
      expect(argv.slice(2)).toEqual(['--all']);
      const written = planInstance(input).files.map((file) => file.path);
      expect(written).toContain(sourceOf(argv[1]!));
      // …and it is the file the instance's own `module:install` script runs.
      const scripts = JSON.parse(fileAt(input, 'backend/package.json')) as {
        scripts: Record<string, string>;
      };
      expect(scripts.scripts['module:install']).toContain(argv[1]!);

      const edges = dependsOnEdges(document);
      expect(edges).toContainEqual({
        from: 'backend-install',
        to: 'backend-migrate',
        condition: 'service_completed_successfully',
      });
      expect(edges).toContainEqual({
        from: 'backend',
        to: 'backend-install',
        condition: 'service_completed_successfully',
      });
    });
  }
});

describe('§3 R3.4 and R3.5 — a cross-host URL is a real origin, and the split has a stated cost', () => {
  const storefrontExample = (): string =>
    fileAt(withAdmin({ topology: 'three-host' }), 'deploy/three-host/compose.storefront.yml');

  it('the storefront reaches the backend by its public origin, never by a container name', () => {
    const document = parseComposeYaml(storefrontExample());
    const service = (document['services'] as Record<string, Record<string, Record<string, string>>>)[
      'storefront'
    ]!;
    expect(service['environment']!['BACKEND_BASE_URL']).toBe('https://${API_DOMAIN}');
  });

  it('no three-host example resolves anything on a shared Docker network', () => {
    const input = withAdmin({ topology: 'three-host' });
    for (const file of deployFilesOf(input)) {
      if (!file.path.startsWith('deploy/three-host/')) continue;
      expect(file.content, file.path).not.toContain('http://backend:');
    }
  });

  it('R3.5 — both costs are stated in the file, not in a guide', () => {
    const text = storefrontExample();
    // 1. every server-rendered page gains a network round trip.
    expect(text).toMatch(/round trip/i);
    // 2. `REVALIDATE_SECRET` becomes a bearer secret on a public endpoint.
    expect(text).toContain('REVALIDATE_SECRET');
    expect(text).toMatch(/public endpoint|over the internet|crosses the internet/i);
  });
});

/**
 * The storefront seals its second-factor enrolment cookies with a key of its
 * own, `STOREFRONT_COOKIE_SECRET`, and refuses to write them in production
 * without a strong one. It is the storefront's alone, so it is handed to the
 * storefront service and to no other, and its example is empty: a placeholder
 * would be a key every copy of the file shares.
 */
describe('the storefront cookie key reaches the storefront service, and only it', () => {
  const services = (input: PlanInput, path: string): Record<string, Record<string, unknown>> =>
    parseComposeYaml(fileAt(input, path))['services'] as Record<string, Record<string, unknown>>;

  for (const topology of TOPOLOGIES) {
    it(`${topology}: the storefront environment expands STOREFRONT_COOKIE_SECRET`, () => {
      const input = withAdmin({ topology });
      const storefrontPath =
        topology === 'single-host' ? 'deploy/compose.prod.yml' : 'deploy/three-host/compose.storefront.yml';
      const environment = services(input, storefrontPath)['storefront']!['environment'] as Record<string, string>;
      expect(environment['STOREFRONT_COOKIE_SECRET']).toBe('${STOREFRONT_COOKIE_SECRET}');
      const backendPath = topology === 'single-host' ? 'deploy/compose.prod.yml' : 'deploy/three-host/compose.backend.yml';
      expect(fileAt(input, backendPath).split('x-backend-env')[1]?.split('\nservices:')[0] ?? '').not.toContain(
        'STOREFRONT_COOKIE_SECRET',
      );
    });
  }

  it('its example is empty and says how to generate one', () => {
    for (const [topology, path] of [
      ['single-host', 'deploy/.env.example'],
      ['three-host', 'deploy/three-host/.env.storefront.example'],
    ] as const) {
      const text = fileAt(withAdmin({ topology }), path);
      expect(text, path).toMatch(/^STOREFRONT_COOKIE_SECRET=$/m);
      expect(text, path).toMatch(/openssl rand -hex 32[^\n]*\n(#[^\n]*\n)*STOREFRONT_COOKIE_SECRET=|STOREFRONT_COOKIE_SECRET[\s\S]{0,600}openssl rand -hex 32/);
    }
    expect(fileAt(withAdmin({ topology: 'three-host' }), 'deploy/three-host/.env.backend.example')).not.toContain(
      'STOREFRONT_COOKIE_SECRET',
    );
  });
});

describe('§3 R3.7 — the origin triple is scoped by declared consumer, never by name', () => {
  it('the backend keeps `ADMIN_BASE_URL` and `CORS_ALLOWED_ORIGINS` with no admin member', () => {
    // Both are read by the **backend** — `mfa` composes mailed links from the
    // first and `packages/platform/src/http/server.ts` reads the second — so
    // dropping them with the admin member would be a rule keyed on the
    // variable's name, which is wrong on two of the three inputs that mention
    // the admin.
    const singleHost = fileAt(planInput(), 'deploy/.env.example');
    expect(singleHost).toContain('ADMIN_BASE_URL=');
    expect(singleHost).toContain('CORS_ALLOWED_ORIGINS=');
    const threeHost = fileAt(
      planInput({ topology: 'three-host' }),
      'deploy/three-host/.env.backend.example',
    );
    expect(threeHost).toContain('ADMIN_BASE_URL=');
    expect(threeHost).toContain('CORS_ALLOWED_ORIGINS=');
  });

  it('`VITE_API_BASE_URL` is the admin build\'s and goes with the member', () => {
    // It is an argument to `docker build`, not a value a running container
    // reads, so it appears in the admin image example and in no compose file.
    expect(fileAt(withAdmin(), 'deploy/Dockerfile.admin')).toContain('VITE_API_BASE_URL');
    expect(fileAt(withAdmin(), 'deploy/compose.prod.yml')).not.toContain('VITE_API_BASE_URL');
    expect(
      deployFilesOf(planInput()).some((file) => file.content.includes('VITE_API_BASE_URL')),
    ).toBe(false);
  });

  // Same shape as VITE_API_BASE_URL: build arg on the image, never a compose env.
  it('`VITE_STOREFRONT_BASE_URL` is the admin build\'s and goes with the member', () => {
    expect(fileAt(withAdmin(), 'deploy/Dockerfile.admin')).toContain('VITE_STOREFRONT_BASE_URL');
    expect(fileAt(withAdmin(), 'deploy/compose.prod.yml')).not.toContain('VITE_STOREFRONT_BASE_URL');
    expect(
      deployFilesOf(planInput()).some((file) => file.content.includes('VITE_STOREFRONT_BASE_URL')),
    ).toBe(false);
  });

  it('an admin-less instance names no admin service and no `ADMIN_DOMAIN` in the nginx example', () => {
    expect(serviceNames(parseComposeYaml(fileAt(planInput(), 'deploy/compose.prod.yml')))).toEqual([
      'backend',
      'backend-install',
      'backend-migrate',
      'meilisearch',
      'postgres',
      'redis',
      'storefront',
    ]);
    expect(fileAt(planInput(), 'deploy/nginx.example.conf')).not.toContain('ADMIN_DOMAIN');
    expect(fileAt(withAdmin(), 'deploy/nginx.example.conf')).toContain('ADMIN_DOMAIN');
  });

  it('every variable a compose example expands is declared in that host\'s `.env.example`', () => {
    const pairs: readonly (readonly [string, string])[] = [
      ['deploy/compose.prod.yml', 'deploy/.env.example'],
      ['deploy/three-host/compose.backend.yml', 'deploy/three-host/.env.backend.example'],
      ['deploy/three-host/compose.storefront.yml', 'deploy/three-host/.env.storefront.example'],
      ['deploy/three-host/compose.admin.yml', 'deploy/three-host/.env.admin.example'],
    ];
    for (const [compose, env] of pairs) {
      const input = withAdmin({ topology: compose.includes('three-host') ? 'three-host' : 'single-host' });
      const referenced = [
        ...new Set(
          [...fileAt(input, compose).matchAll(/\$\{([A-Z0-9_]+)(?::[-?][^}]*)?\}/g)].map(
            (match) => match[1]!,
          ),
        ),
      ].sort();
      const declared = [
        ...new Set(
          [...fileAt(input, env).matchAll(/^([A-Z0-9_]+)=/gm)].map((match) => match[1]!),
        ),
      ].sort();
      expect(referenced.length, `${compose} expands no variable at all`).toBeGreaterThan(0);
      // Two-way: a variable the compose file expands and the example does not
      // declare is an operator finding a blank; a variable the example declares
      // and nothing reads is a value nobody can act on.
      expect(declared, `${env} against ${compose}`).toEqual(referenced);
    }
  });

  it('the three `.env` files are not interchangeable, and their contents say so', () => {
    const input = withAdmin({ topology: 'three-host' });
    const backend = fileAt(input, 'deploy/three-host/.env.backend.example');
    const storefront = fileAt(input, 'deploy/three-host/.env.storefront.example');
    const admin = fileAt(input, 'deploy/three-host/.env.admin.example');
    expect(new Set([backend, storefront, admin]).size).toBe(3);
    expect(storefront).not.toContain('POSTGRES_PASSWORD=');
    expect(admin).not.toContain('SESSION_COOKIE_SECRET=');
  });
});

describe('§2 R2.3 and §3 R3.8 — an example Dockerfile per image, with no fourth spelling', () => {
  const dockerfiles: readonly (readonly [BuildTarget, string])[] = [
    ['backend', 'deploy/Dockerfile.backend'],
    ['admin', 'deploy/Dockerfile.admin'],
  ];

  it('every `--build-arg` line in an example is the declaration\'s own', () => {
    for (const [target, path] of dockerfiles) {
      const text = fileAt(withAdmin(), path);
      const emitted = [...text.matchAll(/--build-arg [^\s\\]+(?:="[^"]*")?/g)].map(
        (match) => match[0]!,
      );
      expect(emitted, `${path} passes no build argument`).toEqual([...buildArgFlags(target)]);
    }
  });

  it('both images default `DEPLOYMENT` to the instance\'s own, so a build with no argument is not bare core', () => {
    // A blank `DEPLOYMENT` composes no overlay module and says nothing, so an
    // image built without the `--build-arg` looked exactly like an instance
    // with no overlay. The tree knows which deployment it is. The admin image
    // reads it since #1855: it selects the deployment's admin registry
    // (`specs/190-overlay-full-modules/` FR-081).
    for (const path of ['deploy/Dockerfile.backend', 'deploy/Dockerfile.admin']) {
      const text = fileAt(withAdmin(), path);
      expect(text, path).toMatch(/^ARG DEPLOYMENT=acme-shop$/m);
      expect(text, path).toMatch(/^ENV DEPLOYMENT=\$DEPLOYMENT$/m);
    }
    // And the admin image gains no default for anything else.
    expect(
      [...fileAt(withAdmin(), 'deploy/Dockerfile.admin').matchAll(/^ARG ([A-Z0-9_]+)=/gm)].map((m) => m[1]),
    ).toEqual(['DEPLOYMENT']);
    const admin = fileAt(withAdmin(), 'deploy/Dockerfile.admin');
    expect(admin.indexOf('ARG DEPLOYMENT=')).toBeLessThan(admin.indexOf('RUN pnpm run build:admin'));
  });

  it('every `ARG` the example declares is a consumer the declaration names', () => {
    for (const [target, path] of dockerfiles) {
      const text = fileAt(withAdmin(), path);
      const args = [...text.matchAll(/^ARG ([A-Z0-9_]+)/gm)].map((match) => match[1]!).sort();
      const declared = buildArgFlags(target)
        .map((flag) => /--build-arg ([A-Z0-9_]+)/.exec(flag)![1]!)
        .sort();
      expect(args, path).toEqual(declared);
    }
  });

  it('the storefront gets none — its image is its own repository\'s (D-195)', () => {
    expect(
      deployFilesOf(withAdmin()).some((file) => file.path.includes('Dockerfile.storefront')),
    ).toBe(false);
  });

  it('R2.5 — the admin example states that one bundle serves one backend origin', () => {
    const text = fileAt(withAdmin(), 'deploy/Dockerfile.admin');
    expect(text).toMatch(/build time|at build/i);
    expect(text).toMatch(/rebuild/i);
  });

  it('the examples build through the named per-layer scripts, not a second spelling', () => {
    expect(fileAt(withAdmin(), 'deploy/Dockerfile.backend')).toContain('pnpm run build:backend');
    expect(fileAt(withAdmin(), 'deploy/Dockerfile.admin')).toContain('pnpm run build:admin');
  });
});

describe('T016 — `deploy/README.md` tells one reader how to bring three hosts up', () => {
  it('names every file this render wrote, and no file it did not', () => {
    for (const topology of TOPOLOGIES) {
      const input = withAdmin({ topology });
      const readme = fileAt(input, 'deploy/README.md');
      const written = deployFilesOf(input)
        .map((file) => file.path.slice('deploy/'.length))
        .filter((path) => path !== 'README.md');
      for (const path of written) expect(readme, `${topology}: ${path}`).toContain(path);
      const absent =
        topology === 'single-host'
          ? ['three-host/compose.backend.yml']
          : ['compose.prod.yml', 'nginx.example.conf', 'nginx.paths.example.conf'];
      for (const path of absent) expect(readme, `${topology}: ${path}`).not.toContain(path);
    }
  });

  it('D-215 — its first paragraph says these are examples', () => {
    for (const topology of TOPOLOGIES) {
      const readme = fileAt(withAdmin({ topology }), 'deploy/README.md');
      const first = readme.split('\n\n').slice(0, 2).join('\n\n');
      expect(first, topology).toMatch(/example/i);
    }
  });

  it('the three-host README states the order and that the `.env` files differ', () => {
    const readme = fileAt(withAdmin({ topology: 'three-host' }), 'deploy/README.md');
    expect(readme).toMatch(/not interchangeable/i);
    expect(readme.indexOf('compose.backend.yml')).toBeLessThan(
      readme.indexOf('compose.storefront.yml'),
    );
  });
});

/**
 * `specs/138-separate-components/` FR-021 — the four facts `endora install`
 * prints for a run that stands up a strict subset, stated where an operator
 * laying three machines out by hand reads them.
 */
describe('138 FR-021 — the three-host README states what the machines owe each other', () => {
  it('names the allow-list, the build-time origin, the same-site rule and the module set', () => {
    const readme = fileAt(withAdmin({ topology: 'three-host' }), 'deploy/README.md');
    const section = readme.slice(readme.indexOf('## What the three machines owe each other'));
    expect(section.length).toBeGreaterThan(0);
    expect(section).toContain('CORS_ALLOWED_ORIGINS');
    expect(section).toContain('at build time');
    expect(section).toMatch(/same-site/);
    expect(section).toContain('SameSite=Lax');
    expect(section).toContain('module set');
    expect(section).toContain('--only');
  });

  it('the single-host README does not: there is one machine', () => {
    const readme = fileAt(withAdmin({ topology: 'single-host' }), 'deploy/README.md');
    expect(readme).not.toContain('owe each other');
  });
});

/**
 * `specs/138-separate-components/` addendum, FR-026 and FR-029 — D-284 clause
 * 5 (b): one host with paths. The storefront at `/`, the admin under `/admin`,
 * the API under `/api`.
 */
describe('138 FR-029 — one host with paths has an example of its own', () => {
  const conf = (input: PlanInput): string => fileAt(input, 'deploy/nginx.paths.example.conf');
  const at = (text: string, needle: string): number => {
    const index = text.indexOf(needle);
    expect(index, `the example does not hold ${needle}`).toBeGreaterThan(-1);
    return index;
  };

  it('is one server block, routing by path to the three loopback ports', () => {
    const text = conf(withAdmin());
    expect(text.split(/^server \{/m).length - 1).toBe(1);
    // The API's routes already begin with /api/v1: passed on unchanged.
    expect(text).toMatch(/location \/api\/ \{\s+proxy_pass http:\/\/127\.0\.0\.1:3001;/);
    expect(text).toMatch(/location \/assets\/file\/ \{\s+proxy_pass http:\/\/127\.0\.0\.1:3001;/);
    // The one route under /api that is the storefront's own.
    expect(text).toMatch(/location = \/api\/revalidate \{\s+proxy_pass http:\/\/127\.0\.0\.1:3000;/);
    // The admin image serves at its own root, so the prefix is stripped here.
    expect(text).toMatch(/location \/admin\/ \{\s+proxy_pass http:\/\/127\.0\.0\.1:8080\/;/);
    expect(text).toMatch(/location = \/admin \{\s+return 301 \/admin\/;/);
    expect(text).toMatch(/location \/ \{\s+proxy_pass http:\/\/127\.0\.0\.1:3000;/);
  });

  it('both examples forward the host with its port, or the storefront refuses its own forms', () => {
    // Next aborts a Server Action whose `x-forwarded-host` differs from the
    // request's `Origin`. nginx's `$host` has no port, so behind a proxy on any
    // port but 80/443 every form on the storefront answered 500 — found by the
    // first real run of this layout, on a port of its own.
    for (const path of ['deploy/nginx.paths.example.conf', 'deploy/nginx.example.conf']) {
      const text = fileAt(withAdmin(), path);
      expect(text, path).toContain('proxy_set_header X-Forwarded-Host  $http_host;');
      expect(text, path).toContain('proxy_set_header Host              $http_host;');
      expect(text, path).not.toMatch(/proxy_set_header (Host|X-Forwarded-Host)\s+\$host;/);
    }
  });

  it('an instance with no admin member routes nothing to one', () => {
    const text = conf(planInput());
    expect(text).not.toContain('location /admin/');
    expect(text).toContain('location /api/');
  });

  it('is a single-host file: three machines have no one host to put it on', () => {
    expect(
      deployFilesOf(withAdmin({ topology: 'three-host' })).some((file) =>
        file.path.endsWith('nginx.paths.example.conf'),
      ),
    ).toBe(false);
  });

  it('the admin image is built for a base path from a committed file, not a build argument', () => {
    // The build arguments are the per-instance declaration's and nothing else
    // (`instance-build-inputs.ts`); a base path is a fact of the tree, so it
    // lives in the file Vite reads for a production build.
    const dockerfile = fileAt(withAdmin(), 'deploy/Dockerfile.admin');
    expect(dockerfile).toContain('admin/.env.production');
    expect(dockerfile).toContain('ADMIN_BASE_PATH=/admin/');
    expect(dockerfile).not.toContain('ARG ADMIN_BASE_PATH');
  });

  it('the scaffolded Vite configuration reads the base path, and defaults to the root', () => {
    const config = fileAt(withAdmin(), 'admin/vite.config.ts');
    expect(config).toContain("env['ADMIN_BASE_PATH']");
    expect(config).toMatch(/base,\n/);
    expect(config).toContain("|| '/'");
  });

  it('the README says which file, how the admin is built for it, and what to reserve', () => {
    const readme = fileAt(withAdmin(), 'deploy/README.md');
    const section = readme.slice(at(readme, '## One host, with paths'));
    expect(section).toContain('nginx.paths.example.conf');
    expect(section).toContain('admin/.env.production');
    expect(section).toContain('ADMIN_BASE_PATH=/admin/');
    expect(section).toContain('--public-url');
    expect(section).toMatch(/reserve/i);
    expect(section).toContain('/api/revalidate');
  });
});

describe('what a reviewer checks: no second module list, and no concrete deployment', () => {
  it('no deploy example names a module package', () => {
    for (const topology of TOPOLOGIES) {
      for (const file of deployFilesOf(withAdmin({ topology }))) {
        expect(file.content, file.path).not.toContain(`${SCOPE}mod-`);
      }
    }
  });

  it('D-215 — no example carries a real registry, a real domain or a real secret', () => {
    for (const topology of TOPOLOGIES) {
      for (const file of deployFilesOf(withAdmin({ topology }))) {
        // No host on the project's own domain at all, internal or public.
        expect(file.content, file.path).not.toMatch(/\bendora\.pl\b/i);
        expect(file.content, file.path).not.toContain('registry.gitlab.com');
        expect(file.content, file.path).not.toContain('endora-commerce-backend');
      }
    }
  });
});

describe('the topology reaches the plan, and nothing else changes with it', () => {
  it('a topology changes the `deploy/` tree and no other file', () => {
    const single = planInstance(withAdmin());
    const three = planInstance(withAdmin({ topology: 'three-host' }));
    const outside = (plan: typeof single): readonly string[] =>
      plan.files
        .filter((file) => !file.path.startsWith('deploy/'))
        .map((file) => `${file.path}\0${file.content}`)
        .sort();
    expect(outside(three)).toEqual(outside(single));
    expect(three.members).toEqual(single.members);
  });

  it('every topology renders, so no branch is unreachable', () => {
    for (const topology of TOPOLOGIES satisfies readonly Topology[]) {
      expect(deployFilesOf(withAdmin({ topology })).length).toBeGreaterThan(3);
    }
  });
});

/**
 * G3 — the deployment examples and the root `.env.example` read one declaration.
 *
 * `specs/123-oss-install-experience/`: an operator filling in a `deploy/.env`
 * must not read a different sentence about `LOG_LEVEL` from the one their own
 * `.env.example` gives, and the way that is guaranteed is precedence rather
 * than deletion — `RUNTIME_INPUTS` keeps a fallback sentence so a run whose
 * resolved platform declares nothing still renders a usable file, and the
 * declaration wins wherever there is one. This case is what stops the fallback
 * from quietly becoming the thing operators read again.
 */
describe('G3 — a declared name takes the declaration\'s sentence, not the local fallback', () => {
  const declared = [
    {
      name: 'LOG_LEVEL',
      describes: {
        en: 'How much the backend writes to its log.',
        pl: 'Jak dużo backend zapisuje w dzienniku.',
      },
      requirement: {
        kind: 'optional' as const,
        without: {
          en: 'the log carries the platform default.',
          pl: 'dziennik ma domyślny poziom platformy.',
        },
      },
      secret: false,
      generable: false,
      owner: { kind: 'platform' as const },
      consumers: ['backend' as const],
      addressOf: null,
    },
  ];

  it('the rendered sentence is the declaration\'s, and the fallback is not there', () => {
    const text = fileAt(planInput({ declared }), 'deploy/.env.example');
    // Asserted in fragments that survive `wrapComment`'s 84-column wrap: the
    // sentence reaches the file, the line breaks are the renderer's.
    expect(text).toContain('How much the backend writes to its log.');
    expect(text).toContain('Without it, the log carries the platform');
    // The fallback `RUNTIME_INPUTS` carries for this name.
    expect(text).not.toContain('How much the backend says.');
    // …and the example value is still the compose file's, which a declaration
    // deliberately cannot carry (`environment-inputs.md` R1.3).
    expect(text).toContain('LOG_LEVEL=info');
  });

  it('with no declaration at all the examples still render, on the fallback', () => {
    // A platform whose `./env` entry point will not import yields an empty
    // declaration. That is a degraded run, not a failed one: refusing here
    // would turn a missing sentence into a scaffold that writes nothing.
    const text = fileAt(planInput(), 'deploy/.env.example');
    expect(text).toContain('How much the backend says.');
    expect(text).toContain('LOG_LEVEL=info');
  });
});

/**
 * S6 — every generable secret the platform declares reaches the backend of a
 * deployed stack.
 *
 * CLI 0.15.0's compose examples passed two of the platform's three generable
 * secrets to the backend and left `NEWSLETTER_TOKEN_SECRET` out of both the
 * compose file and its `.env.example`, so a deployment signed every newsletter
 * link with the session key whatever its `.env` said. The population is read
 * off the platform's own declaration, never listed here: a list in this test
 * would be the third statement of a fact the declaration already makes.
 */
describe('S6 — the backend of a deployed stack receives every generable secret the platform declares', () => {
  const REPO_ROOT = fileURLToPath(new URL('../../../..', import.meta.url));

  async function platformDeclaration(): Promise<readonly EnvironmentInput[]> {
    const loaded = (await import(
      pathToFileURL(join(REPO_ROOT, 'packages/platform/src/env/index.ts')).href
    )) as { PLATFORM_ENVIRONMENT_INPUTS: readonly EnvironmentInput[] };
    return loaded.PLATFORM_ENVIRONMENT_INPUTS;
  }

  function generableSecrets(declared: readonly EnvironmentInput[]): readonly string[] {
    return scopeToMembers(declared, ['backend'])
      .filter((input) => input.generable && input.secret)
      .map((input) => input.name);
  }

  /** The backend's environment block and the `.env.example` beside it, per topology. */
  function backendFiles(input: PlanInput): readonly { env: Record<string, unknown>; example: string }[] {
    const pairs =
      input.topology === 'single-host'
        ? [['deploy/compose.prod.yml', 'deploy/.env.example']]
        : [['deploy/three-host/compose.backend.yml', 'deploy/three-host/.env.backend.example']];
    return pairs.map(([compose, example]) => {
      const document = parseComposeYaml(fileAt(input, compose!));
      const env = document['x-backend-env'];
      expect(env, `${compose!} declares no x-backend-env block`).toBeTypeOf('object');
      return { env: env as Record<string, unknown>, example: fileAt(input, example!) };
    });
  }

  function assertCarried(input: PlanInput, names: readonly string[]): void {
    for (const { env, example } of backendFiles(input)) {
      for (const name of names) {
        expect(env[name], `${name} in x-backend-env`).toBe(`\${${name}}`);
        expect(example, `${name} in the .env.example`).toMatch(new RegExp(`^${name}=`, 'm'));
      }
    }
  }

  it('the platform declares generable secrets, so the assertions below are not vacuous', async () => {
    expect(generableSecrets(await platformDeclaration()).length).toBeGreaterThanOrEqual(3);
  });

  for (const topology of ['single-host', 'three-host'] as const) {
    it(`${topology}: passes each one through, from the declaration the run reads`, async () => {
      const declared = await platformDeclaration();
      assertCarried(planInput({ topology, declared }), generableSecrets(declared));
    });

    it(`${topology}: passes each one through on the fallback, when no declaration could be read`, async () => {
      const names = generableSecrets(await platformDeclaration());
      assertCarried(planInput({ topology, declared: [] }), names);
    });
  }

  /**
   * A placeholder is worse than a blank for these two. Empty is a working state
   * for both — newsletter links fall back to the session key, and `mfa` serves
   * its screens and refuses enrolment — while `change-me-generate-one` is a
   * value the backend acts on: it decodes to 16 bytes, so an instance with
   * `mfa` installed refused to boot on the example as copied.
   */
  for (const topology of ['single-host', 'three-host'] as const) {
    it(`${topology}: leaves the secrets whose empty value is a working state empty, with their sentence`, () => {
      for (const { example } of backendFiles(planInput({ topology }))) {
        for (const name of ['NEWSLETTER_TOKEN_SECRET', 'MFA_SECRET_ENCRYPTION_KEY']) {
          expect(example).toMatch(new RegExp(`^${name}=$`, 'm'));
          expect(example).toMatch(new RegExp(`^# [^\\n]*\\n${name}=$`, 'm'));
        }
      }
    });
  }

  /**
   * The assets signing key is the third of that kind, and the one whose
   * placeholder did the most harm: `change-me-generate-one` is not hex, so the
   * signer read it as raw bytes and signed private asset links with a string
   * every copy of this file shares — no refusal, no warning. Empty is refused
   * by name at the first signature.
   */
  for (const topology of ['single-host', 'three-host'] as const) {
    it(`${topology}: writes no placeholder for the assets signing key`, () => {
      for (const { example } of backendFiles(planInput({ topology }))) {
        expect(example).toMatch(/^ASSETS_LIBRARY_HMAC_KEY=$/m);
        expect(example).toMatch(/^# [^\n]*\nASSETS_LIBRARY_HMAC_KEY=$/m);
      }
    });
  }

  it('a generable secret the static environment does not name is still passed through', () => {
    const declared: EnvironmentInput[] = [
      {
        name: 'FUTURE_SIGNING_KEY',
        describes: { en: 'Signs something new.', pl: 'Podpisuje coś nowego.' },
        requirement: { kind: 'required' },
        secret: true,
        generable: true,
        owner: { kind: 'platform' },
        consumers: ['backend'],
        addressOf: null,
      },
    ];
    assertCarried(planInput({ declared }), ['FUTURE_SIGNING_KEY']);
  });
});

/**
 * Issue #1393 — a production backend refuses to boot with no mail transport,
 * unless `MAIL_DRIVER=console` chooses the log on purpose. So the backend of a
 * deployed stack is handed `MAIL_DRIVER` beside `SMTP_URL`, and the fallback
 * sentence for an empty `SMTP_URL` no longer promises a console mailer.
 */
describe('issue #1393 — the backend of a deployed stack can choose its mail transport', () => {
  const paths = {
    'single-host': ['deploy/compose.prod.yml', 'deploy/.env.example'],
    'three-host': ['deploy/three-host/compose.backend.yml', 'deploy/three-host/.env.backend.example'],
  } as const;

  for (const [topology, [compose, example]] of Object.entries(paths) as [Topology, readonly [string, string]][]) {
    it(`${topology}: passes MAIL_DRIVER through, with a line in the .env.example`, () => {
      const input = planInput({ topology, declared: [] });
      const env = parseComposeYaml(fileAt(input, compose))['x-backend-env'] as Record<string, unknown>;
      expect(env['SMTP_URL']).toBe('${SMTP_URL}');
      expect(env['MAIL_DRIVER']).toBe('${MAIL_DRIVER}');
      const text = fileAt(input, example);
      expect(text).toMatch(/^MAIL_DRIVER=$/m);
      expect(text).not.toMatch(/falls back to a console mailer/);
      expect(text).toMatch(/refuses to boot/);
    });
  }
});

/**
 * `SETTINGS_SECRET_ENCRYPTION_KEY` is rendered empty, with a comment saying how
 * to generate it and what empty costs — on the declaration's sentence and on the
 * fallback alike.
 *
 * It was rendered as `change-me-generate-one`, which decodes to 16 bytes. The
 * backend boots on that without a word — its warning fires only for an unset
 * key — and then every attempt to save a secret setting fails. Empty is the
 * honest state: the backend boots, logs a warning naming the key, and secret
 * settings stay unavailable until one is set. The declaration deliberately does
 * not say that boot survives (`environment-inputs.ts`, the requirement schema's
 * note), so the sentence about the empty example has to reach the file whichever
 * sentence the name takes.
 */
describe('the settings encryption key is rendered empty, with how to fill it in', () => {
  async function settingsKeyDeclaration(): Promise<PlanInput['declared']> {
    const loaded = (await import(
      new URL('../../../platform/src/env/index.ts', import.meta.url).href
    )) as { PLATFORM_ENVIRONMENT_INPUTS: PlanInput['declared'] };
    const declared = loaded.PLATFORM_ENVIRONMENT_INPUTS.filter(
      (input) => input.name === 'SETTINGS_SECRET_ENCRYPTION_KEY',
    );
    expect(declared, 'the platform no longer declares the key').toHaveLength(1);
    return declared;
  }

  /** The comment lines immediately above `name=`, `# ` stripped and joined. */
  function commentAbove(source: string, name: string): string {
    const lines = source.split('\n');
    const at = lines.findIndex((line) => line.startsWith(`${name}=`));
    expect(at, `no ${name}= line`).toBeGreaterThan(-1);
    const comment: string[] = [];
    for (let index = at - 1; index >= 0 && lines[index]!.startsWith('#'); index -= 1) {
      comment.unshift(lines[index]!.replace(/^#\s?/, ''));
    }
    return comment.join(' ');
  }

  const examples = {
    'single-host': 'deploy/.env.example',
    'three-host': 'deploy/three-host/.env.backend.example',
  } as const;

  for (const [topology, path] of Object.entries(examples) as [Topology, string][]) {
    for (const source of ['the declaration', 'the fallback'] as const) {
      it(`${topology}, on ${source}: empty, with \`openssl rand -base64 32\` and the boot warning`, async () => {
        const declared = source === 'the declaration' ? await settingsKeyDeclaration() : [];
        const text = fileAt(planInput({ topology, declared }), path);
        expect(text).toMatch(/^SETTINGS_SECRET_ENCRYPTION_KEY=$/m);
        const comment = commentAbove(text, 'SETTINGS_SECRET_ENCRYPTION_KEY');
        expect(comment).toContain('openssl rand -base64 32');
        expect(comment).toMatch(/boots/);
        expect(comment).toMatch(/warning/);
        if (source === 'the declaration') {
          // The declaration's own sentence still leads.
          expect(comment).toContain('The key settings marked secret are encrypted with');
        }
      });
    }
  }
});

/**
 * Issue #152 — a storefront that is alive but no longer answering recovers by
 * itself. Docker's `restart` acts on an exit and never on `unhealthy`; the
 * storefront image's command is a supervising parent that turns "stopped
 * answering" into an exit, and the example has to give that exit a policy to
 * act on and an init in front of the supervisor. Read off the parsed
 * documents, in both topologies, because a key one level too deep is a key
 * `docker compose` reads as something else.
 */
describe('issue #152 — the storefront service restarts a hung server', () => {
  const storefrontService = (topology: Topology): Record<string, unknown> => {
    const path =
      topology === 'single-host' ? 'deploy/compose.prod.yml' : 'deploy/three-host/compose.storefront.yml';
    const services = parseComposeYaml(fileAt(withAdmin({ topology }), path))['services'] as Record<
      string,
      Record<string, unknown>
    >;
    expect(services['storefront'], `${path} has no storefront service`).toBeDefined();
    return services['storefront']!;
  };

  for (const topology of TOPOLOGIES) {
    it(`${topology}: restarts on an exit and runs an init in front of the supervisor`, () => {
      const service = storefrontService(topology);
      expect(service['restart']).toBe('unless-stopped');
      expect(service['init']).toBe('true');
    });
  }
});

/**
 * Issue #596 — a backend that is alive but no longer answering recovers by
 * itself, by the storefront's design (#152). The image example's command is the
 * supervising parent the instance is scaffolded with at
 * `backend/scripts/supervise.mjs` — the platform repository's own copy, carried
 * by this CLI — and the compose examples give its exit a policy, an init and a
 * stop timeout that leaves the 25 s kill grace room for BullMQ's drain. The
 * one-shot jobs keep their own commands.
 */
describe('issue #596 — the backend service restarts a hung API', () => {
  const backendServices = (topology: Topology): Record<string, Record<string, unknown>> => {
    const path =
      topology === 'single-host' ? 'deploy/compose.prod.yml' : 'deploy/three-host/compose.backend.yml';
    return parseComposeYaml(fileAt(withAdmin({ topology }), path))['services'] as Record<
      string,
      Record<string, unknown>
    >;
  };

  for (const topology of TOPOLOGIES) {
    it(`${topology}: restarts on an exit, runs an init and leaves 30 s to drain`, () => {
      const services = backendServices(topology);
      const backend = services['backend'];
      expect(backend, 'no backend service').toBeDefined();
      expect(backend!['restart']).toBe('unless-stopped');
      expect(backend!['init']).toBe('true');
      expect(backend!['stop_grace_period']).toBe('30s');
      for (const job of ['backend-migrate', 'backend-install']) {
        const command = String(services[job]!['command']);
        expect(command, job).not.toMatch(/supervise/);
        expect(services[job]!['init'], job).toBeUndefined();
      }
    });
  }

  it('the backend image example runs the supervisor, with the compiled API as its child', () => {
    const commands = fileAt(withAdmin(), 'deploy/Dockerfile.backend')
      .split('\n')
      .filter((line) => /^CMD\s/.test(line));
    expect(commands).toEqual(['CMD ["node", "scripts/supervise.mjs", "dist/index.js"]']);
  });

  it('scaffolds the platform repository\'s own backend supervisor, byte for byte', () => {
    const plan = planInstance(withAdmin());
    const file = plan.files.find((entry) => entry.path === 'backend/scripts/supervise.mjs');
    expect(file, 'backend/scripts/supervise.mjs is not in the plan').toBeDefined();
    expect(file!.member).toBe('backend');
    expect(file!.kind).toBe('client');
    const reference = readFileSync(
      fileURLToPath(new URL('../../../../backend/scripts/supervise.mjs', import.meta.url)),
      'utf8',
    );
    expect(file!.content).toBe(reference);
  });
});

/**
 * Issue #817 — the storefront proxy buffer margin `deploy/nginx.example.conf`
 * carries since #805 reaches the nginx examples an instance is scaffolded with,
 * with the same comment, in the storefront's `location` and nowhere else.
 */
describe('#817 — the generated storefront location carries the proxy buffer margin', () => {
  const repositoryExample = readFileSync(
    fileURLToPath(new URL('../../../../deploy/nginx.example.conf', import.meta.url)),
    'utf8',
  );
  const margin = (() => {
    const start = repositoryExample.indexOf("        # Headroom for the storefront's response headers.");
    const endNeedle = '        proxy_busy_buffers_size 32k;';
    const end = repositoryExample.indexOf(endNeedle, start);
    expect(start, 'the repository example lost its margin').toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    return repositoryExample.slice(start, end + endNeedle.length);
  })();

  /** The body of the `location <path> {` block that proxies to `target`. */
  const locationsTo = (text: string, target: string): string[] =>
    [...text.matchAll(/^ {4}location [^\n]*\{\n([\s\S]*?)^ {4}\}$/gm)]
      .map((match) => match[1]!)
      .filter((body) => body.includes(`proxy_pass http://${target};`));

  for (const path of ['deploy/nginx.example.conf', 'deploy/nginx.paths.example.conf']) {
    it(`${path}: the storefront's catch-all location has it, verbatim`, () => {
      const text = fileAt(withAdmin(), path);
      const storefront = [...text.matchAll(/^ {4}location \/ \{\n([\s\S]*?)^ {4}\}$/gm)]
        .map((match) => match[1]!)
        .filter((body) => body.includes('proxy_pass http://127.0.0.1:3000;'));
      expect(storefront).toHaveLength(1);
      expect(storefront[0]).toContain(margin);
    });

    it(`${path}: the API and admin locations do not`, () => {
      const text = fileAt(withAdmin(), path);
      for (const target of ['127.0.0.1:3001', '127.0.0.1:8080', '127.0.0.1:8080/']) {
        for (const body of locationsTo(text, target)) {
          expect(body).not.toContain('proxy_buffer_size');
        }
      }
    });
  }
});

describe('the response headers the examples put in front of each layer', () => {
  /** The `server` blocks of an nginx text, brace-matched, comments removed. */
  const serverBlocks = (text: string): readonly string[] => {
    const plain = text
      .split('\n')
      .map((line) => line.replace(/#.*$/, ''))
      .join('\n');
    const found: string[] = [];
    for (const match of plain.matchAll(/^\s*server\s*\{/gm)) {
      let depth = 0;
      const start = match.index! + match[0].length - 1;
      for (let i = start; i < plain.length; i += 1) {
        if (plain[i] === '{') depth += 1;
        if (plain[i] === '}') depth -= 1;
        if (depth === 0) {
          found.push(plain.slice(start + 1, i));
          break;
        }
      }
    }
    return found;
  };
  const policy = (text: string): ReadonlyMap<string, readonly string[]> => {
    const value = /add_header Content-Security-Policy "([^"]*)" always;/.exec(text)?.[1];
    expect(value, 'no Content-Security-Policy').toBeDefined();
    return new Map(
      value!
        .split(';')
        .map((part) => part.trim().split(/\s+/))
        .map(([directive, ...sources]) => [directive!, sources] as const),
    );
  };

  for (const path of ['deploy/nginx.example.conf', 'deploy/nginx.paths.example.conf']) {
    for (const input of [withAdmin(), planInput()]) {
      it(`${path}${input.adminShellVersion ? '' : ' (no admin)'}: Strict-Transport-Security on HTTPS only, from every server block`, () => {
        const text = fileAt(input, path);
        // Exactly this body: subdomains and the preload list are an operator's decision, not an example's.
        expect(text).toMatch(/^map \$https \$strict_transport_security \{\n\s+on\s+"max-age=31536000";\n\s+default\s+"";\n\}$/m);
        const servers = serverBlocks(text);
        expect(servers.length).toBeGreaterThan(0);
        for (const server of servers) {
          expect(server).toContain('add_header Strict-Transport-Security $strict_transport_security always;');
        }
        // A location with an `add_header` of its own would drop the server block's.
        expect(text).not.toMatch(/^ {8}add_header/m);
      });
    }
  }

  it('the admin image serves its bundle under a content policy, filled with the API origin it was built against', () => {
    const dockerfile = fileAt(withAdmin(), 'deploy/Dockerfile.admin');
    const csp = policy(dockerfile);
    expect(csp.get('frame-ancestors')).toEqual(["'none'"]);
    expect(csp.get('default-src')).toEqual(["'self'"]);
    expect(csp.get('script-src')).toEqual(["'self'"]);
    expect(csp.get('base-uri')).toEqual(["'self'"]);
    expect(csp.get('object-src')).toEqual(["'none'"]);
    expect(csp.get('style-src')).toEqual(expect.arrayContaining(["'self'", "'unsafe-inline'"]));
    expect(csp.get('connect-src')).toEqual(["'self'", '${ADMIN_API_ORIGIN}']);
    expect(csp.get('img-src')).toEqual(expect.arrayContaining(["'self'", 'data:', 'blob:', 'https:']));
    expect(csp.get('frame-src')).toEqual(expect.arrayContaining(["'self'", 'blob:', 'https:']));
    expect(dockerfile).toContain('add_header X-Frame-Options "DENY" always;');
    expect(dockerfile).toContain('add_header X-Content-Type-Options "nosniff" always;');
    expect(dockerfile).toContain('add_header Referrer-Policy "strict-origin-when-cross-origin" always;');
    // TLS ends at the host nginx, so the admin's own server does not speak for it.
    expect(dockerfile).not.toContain('Strict-Transport-Security');
    // The placeholder is replaced from the same argument the bundle reads, with the bundle's fallback.
    const render = /^RUN [^\n]*VITE_API_BASE_URL[^\n]*\$\{ADMIN_API_ORIGIN\}[^\n]*$/m.exec(dockerfile)?.[0];
    expect(render, 'no step fills in the API origin').toBeDefined();
    expect(render).toContain('http://localhost:3001');
    expect(dockerfile).toMatch(/^COPY --from=build \S+ \/etc\/nginx\/conf\.d\/default\.conf$/m);
    expect(dockerfile.indexOf('RUN pnpm run build:admin')).toBeLessThan(dockerfile.indexOf(render!));
  });
});

/**
 * The backend host's stack starts only with a database password and a cache
 * password the operator chose, and the cache asks for its password.
 *
 * The production rendering expanded `${POSTGRES_PASSWORD}` with no guard, so a
 * `.env` that left it out started a stack with an empty value and only a
 * warning, and its `.env.example` carried `change-me-generate-one`, a value
 * every copy of the file shares. Redis ran with no password at all. Both are
 * now `${NAME:?…}` expansions, which `docker compose` refuses to interpolate
 * while the variable is unset or empty. The development rendering is untouched:
 * it listens on this machine only and has to run with an unopened `.env`.
 */
describe('the deployed stack refuses to start without its own database and cache passwords', () => {
  const backendCompose = (topology: Topology): string =>
    fileAt(
      withAdmin({ topology }),
      topology === 'single-host' ? 'deploy/compose.prod.yml' : 'deploy/three-host/compose.backend.yml',
    );
  const backendEnvExample = (topology: Topology): string =>
    fileAt(
      withAdmin({ topology }),
      topology === 'single-host' ? 'deploy/.env.example' : 'deploy/three-host/.env.backend.example',
    );
  const services = (text: string): Record<string, Record<string, unknown>> =>
    parseComposeYaml(text)['services'] as Record<string, Record<string, unknown>>;
  const required = (name: string): RegExp => new RegExp(`^\\$\\{${name}:\\?[^}]+\\}$`);

  for (const topology of TOPOLOGIES) {
    for (const name of ['POSTGRES_PASSWORD', 'REDIS_PASSWORD']) {
      it(`${topology}: expands ${name} only as a required variable`, () => {
        const text = backendCompose(topology);
        const found = [...text.matchAll(new RegExp(`\\$\\{${name}(?:[:?-][^}]*)?\\}`, 'g'))].map(
          (match) => match[0],
        );
        expect(found.length, `${name} is never expanded`).toBeGreaterThanOrEqual(2);
        expect(found.filter((expansion) => !required(name).test(expansion))).toEqual([]);
      });

      it(`${topology}: leaves ${name} empty in the .env example, with how to generate it`, () => {
        const text = backendEnvExample(topology);
        expect(text).toMatch(new RegExp(`^${name}=$`, 'm'));
        expect(text).toMatch(
          new RegExp(`openssl rand -hex 32[^\\n]*\\n(#[^\\n]*\\n)*${name}=`),
        );
      });
    }

    it(`${topology}: builds DATABASE_URL and REDIS_URL with the required passwords`, () => {
      const environment = parseComposeYaml(backendCompose(topology))['x-backend-env'] as Record<string, string>;
      expect(environment['DATABASE_URL']).toMatch(
        /^postgresql:\/\/\$\{POSTGRES_USER\}:\$\{POSTGRES_PASSWORD:\?[^}]+\}@postgres:5432\/\$\{POSTGRES_DB\}$/,
      );
      expect(environment['REDIS_URL']).toMatch(/^redis:\/\/:\$\{REDIS_PASSWORD:\?[^}]+\}@redis:6379$/);
      const postgres = services(backendCompose(topology))['postgres']!['environment'] as Record<string, string>;
      expect(postgres['POSTGRES_PASSWORD']).toMatch(required('POSTGRES_PASSWORD'));
    });

    it(`${topology}: runs Redis with the password, and its healthcheck authenticates`, () => {
      const redis = services(backendCompose(topology))['redis']!;
      const command = String(redis['command']);
      expect(command).toMatch(/'--requirepass', '\$\{REDIS_PASSWORD:\?[^}]+\}'\]$/);
      const environment = redis['environment'] as Record<string, string>;
      expect(environment['REDISCLI_AUTH']).toMatch(required('REDIS_PASSWORD'));
      const test = String((redis['healthcheck'] as Record<string, unknown>)['test']);
      expect(test).toContain('redis-cli');
      // A NOAUTH error reply has to fail the probe rather than pass it.
      expect(test).toContain('PONG');
    });
  }

  it('the storefront and admin hosts are handed neither password', () => {
    const input = withAdmin({ topology: 'three-host' });
    for (const path of [
      'deploy/three-host/compose.storefront.yml',
      'deploy/three-host/.env.storefront.example',
      'deploy/three-host/compose.admin.yml',
      'deploy/three-host/.env.admin.example',
    ]) {
      expect(fileAt(input, path), path).not.toMatch(/POSTGRES_PASSWORD|REDIS_PASSWORD/);
    }
  });

  it('the development rendering keeps a passwordless Redis and no required expansion', () => {
    const text = fileAt(withAdmin(), 'compose.dev.yml');
    expect(text).not.toContain('--requirepass');
    expect(text).not.toContain(':?');
  });
});
