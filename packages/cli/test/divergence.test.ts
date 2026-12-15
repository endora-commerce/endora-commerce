/**
 * The divergence report in an **instance** (`specs/110-instance-repository/` T138a;
 * `specs/107-override-report-and-ladder/contracts/divergence-report.md`).
 *
 * ## Why this file exists and what it is *not* covering
 *
 * The derivation is `lib/divergence.ts`' and is already proven nine findings deep
 * by `backend/test/unit/scripts/check-divergence.test.ts` over a fixture
 * deployment that exercises every seam once. Nothing here re-proves any of that:
 * the two hosts share `deriveDivergence`, and a second set of cases over it would
 * be two answers to one question waiting to disagree.
 *
 * What is new — and had no subject anywhere in this repository before T138a — is
 * the **instance host**: a composition assembled out of installed packages rather
 * than out of module sources, a declaration read as source text rather than
 * imported, and the two things that follow from the first, which are an
 * attribution that is one notch less specific and an artefact that has to *say
 * so*. `divergence-report.md` §4's own standard is that a report which is
 * silently narrower is worse than no report, so the narrowing is asserted here as
 * a property of the rendered bytes and not of a comment.
 *
 * ## The fixture is an install, not a plan
 *
 * Issue #130, and `generate.test.ts`' own discipline one artefact family over.
 * Every case runs over a directory on disk holding a `pnpm-workspace.yaml`, an
 * `apps/<deployment>/` tree, and a `node_modules` carrying a module package and
 * a platform that ship **emitted** code — because "does the analysis read a
 * `dist` as readily as it reads a `src`" is precisely the question the move had
 * to answer, and a fixture of TypeScript sources would have answered a different
 * one.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { main } from '../src/bin/endora.js';

import {
  generateFindingsRefusal,
  generateReport,
  GenerateHostError,
  runGenerate,
} from '../src/generate/index.js';
import {
  renderInstanceDivergence,
  DivergenceHostError,
  instanceDeployments,
} from '../src/generate/divergence.js';
import {
  instanceComposition,
  readDivergenceDeclaration,
  seamsFromKernel,
} from '../src/lib/divergence-artefacts.js';
import { installedModulePackages, type ModulePackage } from '../src/lib/module-packages.js';
import { guardSeamReplacementFor } from '@endora-commerce/contracts';

const SCOPE = '@endora-commerce';
const scratch: string[] = [];

afterEach(() => {
  while (scratch.length > 0) rmSync(scratch.pop()!, { recursive: true, force: true });
});

function write(path: string, content: string): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, content, 'utf8');
}

/**
 * `ModuleContext`, as the platform's published declarations carry it.
 *
 * A `.d.ts`, because that is what an instance has: the emitted declaration is
 * what `seamsFromKernel` reads, and it is measurably the same interface —
 * `moduleContextSeams` over `packages/platform/src/kernel/module-context.ts` and
 * over `packages/platform/dist/kernel/module-context.d.ts` return the same
 * sixteen members in the same order.
 */
const MODULE_CONTEXT_DECLARATIONS = `
export interface ModuleContext {
    readonly module: {
        readonly id: string;
        readonly version: string;
    };
    readonly di: {
        register(registrations: Record<string, unknown>): void;
        providePort(name: string, registration: unknown): void;
        decorate(name: string, wrap: (inner: unknown) => unknown): void;
    };
    asClass(target: unknown): unknown;
    asFunction(target: unknown): unknown;
    asValue(value: unknown): unknown;
    cradle<C>(): C;
    routes(register: (app: unknown) => void): void;
    ungatedRoutes(reason: string, register: (app: unknown) => void): void;
    rootPlugin(reason: string, plugin: unknown): void;
    worker<W>(worker: W): W;
    subscribe(event: string, handler: (payload: unknown) => void): void;
    interceptors(entries: readonly unknown[]): void;
    onBoot(hook: () => Promise<void>): void;
    readonly log: unknown;
}
`;

/** The host an instance installed, as a published tarball leaves it: `dist` only. */
function installPlatform(root: string): void {
  const dir = join(root, 'node_modules', SCOPE, 'platform');
  write(
    join(dir, 'package.json'),
    JSON.stringify({
      name: `${SCOPE}/platform`,
      version: '1.0.0',
      endora: { type: 'platform' },
      exports: {
        './kernel': { types: './dist/kernel/index.d.ts', default: './dist/kernel/index.js' },
        './composition': './dist/composition/index.js',
      },
    }),
  );
  write(join(dir, 'dist', 'kernel', 'index.js'), 'export {};\n');
  write(join(dir, 'dist', 'kernel', 'index.d.ts'), "export type { ModuleContext } from './module-context.js';\n");
  write(join(dir, 'dist', 'kernel', 'module-context.d.ts'), MODULE_CONTEXT_DECLARATIONS);
  // `composeApp`'s own registrations: the names a composition root supplies in an
  // instance, which is what stops a decoration of one reading `unowned-subject`.
  //
  // **In the root's own spelling**, which is the point. A module writes
  // `ctx.di.register({ … })` and a root writes `registerValues(container, { … })`
  // — two different predicates — and a fixture written in the module's spelling
  // would have passed over the defect this file measured on a real scaffolded
  // instance: `commandBus` reported as owned by nobody.
  write(
    join(dir, 'dist', 'composition', 'index.js'),
    `export function composeApp(options) {\n` +
      `    const container = createRootContainer();\n` +
      `    registerValues(container, {\n` +
      `        commandBus: buildCommandBus(),\n` +
      `        eventBus: new EventBus(),\n` +
      `        redis: buildRedis(),\n` +
      `    });\n` +
      `    composedModules.contribute({ salesChannelCodeIdPort: buildChannelPort() });\n` +
      `    return container;\n` +
      `}\n`,
  );
}

/** One installed module package, compiled: a registration and a route. */
function installModule(root: string, id: string, options: { backend?: boolean } = {}): void {
  const dir = join(root, 'node_modules', SCOPE, `mod-${id}`);
  write(
    join(dir, 'package.json'),
    JSON.stringify({
      name: `${SCOPE}/mod-${id}`,
      version: '1.0.0',
      endora: { type: 'module', id },
      exports: {
        '.': './dist/manifest.js',
        ...(options.backend === false ? {} : { './backend': './dist/backend/index.js' }),
      },
    }),
  );
  write(join(dir, 'dist', 'manifest.js'), `export const manifest = { id: '${id}' };\n`);
  if (options.backend === false) return;
  write(
    join(dir, 'dist', 'backend', 'index.js'),
    `export function registerModule(ctx) {\n` +
      `    ctx.di.register({ ${id}Service: ctx.asClass(Service).singleton() });\n` +
      `    ctx.di.providePort('${id}ReadPort', ctx.asClass(Service).singleton());\n` +
      `}\n`,
  );
  write(
    join(dir, 'dist', 'backend', 'routes.js'),
    `export function register${id}Routes(app) {\n` +
      `    app.get('/api/v1/admin/${id}/items', async () => ({}));\n` +
      `}\n`,
  );
}

const DECLARATION = `export const divergence = {
  omittedModules: [],
  decorationOrder: {},
  reasons: {
    'decoration:acme_overlay:blogService':
      'Core resolves a post body straight out of the row; we prefix it with the contract id ' +
      'so support can tell which tenant a cached page came from.',
    'port-consumed:acme_overlay:blogReadPort':
      'We read the published port rather than the table, so a schema change behind it does ' +
      'not reach this deployment.',
  },
} as const;
`;

const OVERLAY = `import type { ModuleContext } from '@endora-commerce/platform/kernel';
import { lazyPort } from '@endora-commerce/platform/kernel';

export function registerModule(ctx: ModuleContext): void {
  ctx.di.decorate<Body>('blogService', (inner) => wrap(inner));
  const posts = lazyPort<BlogReadPort>(ctx, 'blogReadPort');
  void posts;
}
`;

/** A scaffolded instance with a deployment of its own. */
function instance(
  options: {
    overlay?: boolean;
    platform?: boolean;
    declaration?: string;
    apps?: boolean;
    admin?: boolean;
  } = {},
): string {
  const root = mkdtempSync(join(tmpdir(), 'divergence-'));
  scratch.push(root);
  write(
    join(root, 'pnpm-workspace.yaml'),
    `packages:\n  - backend\n${options.admin === true ? '  - admin\n' : ''}`,
  );
  write(join(root, 'package.json'), JSON.stringify({ name: 'acme', private: true }));
  write(join(root, 'backend', 'package.json'), JSON.stringify({ name: 'acme-backend' }));
  if (options.admin === true) {
    write(join(root, 'admin', 'package.json'), JSON.stringify({ name: 'acme-admin' }));
    write(
      join(root, 'admin', 'tsconfig.json'),
      JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@/*': ['./src/*'] } } }),
    );
    write(join(root, 'admin', 'src', 'main.tsx'), '// the entry point\n');
  }
  if (options.apps !== false) {
    write(join(root, 'apps', 'acme', 'divergence.ts'), options.declaration ?? DECLARATION);
    if (options.overlay !== false) {
      write(join(root, 'apps', 'acme', 'modules', 'acme_overlay', 'backend.ts'), OVERLAY);
    } else {
      mkdirSync(join(root, 'apps', 'acme', 'modules'), { recursive: true });
    }
  }
  installModule(root, 'blog');
  if (options.platform !== false) installPlatform(root);
  return root;
}

describe('the instance host derives what this repository derives', () => {
  it('records the deployment’s own seams, attributed to the installed package that owns them', async () => {
    const root = instance();
    const [report] = await renderInstanceDivergence({ root, packages: installedOf(root) });
    expect(report?.deployment).toBe('acme');
    expect(report?.overlayModules).toEqual(['acme_overlay']);
    const json = JSON.parse(
      report!.renderings.find((rendering) => rendering.outputPath.endsWith('.json'))!.content,
    ) as { entries: ReadonlyArray<{ kind: string; subject: string; owner: string | null; reason: string }> };
    const decoration = json.entries.find((entry) => entry.kind === 'decoration');
    // The owner comes out of the package's **compiled** `./backend` artefact,
    // which is the whole question the move had to answer: a `dist` carries
    // `ctx.di.register({ blogService: … })` exactly as its source does.
    expect(decoration).toMatchObject({ subject: 'blogService', owner: 'blog' });
    expect(decoration?.reason).toContain('contract id');
    expect(json.entries.find((entry) => entry.kind === 'port-consumed')).toMatchObject({
      subject: 'blogReadPort',
      owner: 'blog',
    });
    // And no finding: every derived entry has its sentence and every sentence a
    // divergence, which is `check:divergence`'s two-way pair asked of a client.
    expect(report?.findings).toEqual([]);
  });

  it('a name the platform’s composition root registers is a root’s, not nobody’s', async () => {
    // Measured on a real scaffolded instance installed from tarballs, before the
    // root spelling was read: `commandBus` came out `unowned-subject`, which is
    // the exact state `registration-owners.ts`' `rootSuppliedNames` doc block
    // says it exists to prevent.
    const root = instance({
      declaration: `export const divergence = {
  omittedModules: [],
  decorationOrder: {},
  reasons: { 'decoration:acme_overlay:commandBus': 'We audit every write into our own ledger.' },
};
`,
    });
    write(
      join(root, 'apps', 'acme', 'modules', 'acme_overlay', 'backend.ts'),
      `import type { ModuleContext } from '@endora-commerce/platform/kernel';
export function registerModule(ctx: ModuleContext): void {
  ctx.di.decorate<Bus>('commandBus', (inner) => wrap(inner));
}
`,
    );
    const [report] = await renderInstanceDivergence({ root, packages: installedOf(root) });
    const json = JSON.parse(
      report!.renderings.find((rendering) => rendering.outputPath.endsWith('.json'))!.content,
    ) as { entries: ReadonlyArray<{ subject: string; owner: string | null }> };
    expect(json.entries).toContainEqual(expect.objectContaining({ subject: 'commandBus', owner: null }));
    // `unowned-subject` is the finding this discriminates against, and it is the
    // one an instance would raise for every decoration if the platform's own
    // registrations were not read. What it does raise is the guard-seam finding
    // (189 FR-051, an error since 0.114.0, FR-052) — the case below — and
    // nothing else.
    expect(report?.findings.map((finding) => finding.kind)).toEqual(['deprecated-decoration']);
  });

  /**
   * 189 T072, flipped by T080 (FR-051, FR-052, FR-053; `contracts/guard-seam-narrowing.md` §3,
   * §4). D-296 narrows D-156.4 for the four guard seams only: an overlay's decoration of one is a
   * `deprecated-decoration` finding — a warning in 0.113.0, an **error** since 0.114.0, when
   * composition refuses it with `GuardSeamDecorationError` — and a decoration of any other
   * root-supplied name — `redis` here — raises nothing.
   */
  function decoratingInstance(name: string): string {
    const root = instance({
      declaration: `export const divergence = {
  omittedModules: [],
  decorationOrder: {},
  reasons: { 'decoration:acme_overlay:${name}': 'We wrap the root registration on purpose.' },
};
`,
    });
    write(
      join(root, 'apps', 'acme', 'modules', 'acme_overlay', 'backend.ts'),
      `import type { ModuleContext } from '@endora-commerce/platform/kernel';
export function registerModule(ctx: ModuleContext): void {
  ctx.di.decorate<Wrapped>('${name}', (inner) => wrap(inner));
}
`,
    );
    return root;
  }

  it('a guard-seam decoration is a `deprecated-decoration` error naming the replacement (189 FR-052)', async () => {
    const root = decoratingInstance('commandBus');
    const [report] = await renderInstanceDivergence({ root, packages: installedOf(root) });
    expect(report?.findings).toEqual([
      {
        kind: 'deprecated-decoration',
        severity: 'error',
        where: 'apps/acme/modules/acme_overlay/backend.ts',
        detail: expect.stringContaining('acme_overlay') as unknown as string,
      },
    ]);
    const [finding] = report!.findings;
    expect(finding?.detail).toContain('commandBus');
    expect(finding?.detail).toContain(guardSeamReplacementFor('commandBus'));
  });

  it('a decoration of another root-supplied name raises nothing (189 FR-053)', async () => {
    const root = decoratingInstance('redis');
    const [report] = await renderInstanceDivergence({ root, packages: installedOf(root) });
    const json = JSON.parse(
      report!.renderings.find((rendering) => rendering.outputPath.endsWith('.json'))!.content,
    ) as { entries: ReadonlyArray<{ subject: string; owner: string | null }> };
    expect(json.entries).toContainEqual(expect.objectContaining({ subject: 'redis', owner: null }));
    expect(report?.findings).toEqual([]);
  });

  it('`endora generate` refuses over a guard-seam decoration, and not over another root name (189 FR-052)', async () => {
    const refused = await runGenerate({ cwd: decoratingInstance('commandBus') });
    const printed = generateReport(refused).join('\n');
    expect(printed).toMatch(/\n\s+\[deprecated-decoration\] apps\/acme\/modules\/acme_overlay\/backend\.ts/);
    expect(printed).not.toContain('warnings:');
    // The exit decision: `runGenerateCommand` returns 1 exactly when a refusal is not null.
    expect(generateFindingsRefusal(refused)).toContain('[deprecated-decoration]');
    expect(generateFindingsRefusal(await runGenerate({ cwd: decoratingInstance('redis') }))).toBeNull();

    const failed = await runGenerate({
      cwd: instance({
        declaration: `export const divergence = { omittedModules: [], decorationOrder: {}, reasons: {} };\n`,
      }),
    });
    expect(generateFindingsRefusal(failed)).toContain('[undeclared-divergence]');
  });

  it('reads `ModuleContext`’s members out of the platform’s emitted declarations', () => {
    const root = instance();
    const seams = seamsFromKernel(
      join(root, 'node_modules', SCOPE, 'platform', 'dist', 'kernel', 'index.js'),
    );
    expect(seams).toContain('di.decorate');
    expect(seams).toContain('interceptors');
    // The `di` property contributes its three **methods** and never itself, and
    // `module` — an inline object of two properties — contributes itself.
    expect(seams).not.toContain('di');
    expect(seams).toContain('module');
  });
});

describe('a port consumed from a sibling overlay module (190, overlay-ports.md §5, T036)', () => {
  const OWNER_BACKEND = `import type { ModuleContext } from '@endora-commerce/platform/kernel';
export function registerModule(ctx: ModuleContext): void {
  ctx.di.providePort<LoyaltyReadPort>('acmeLoyaltyReadPort', ctx.asFunction(() => port).singleton());
}
`;
  const CONSUMER_BACKEND = `import type { ModuleContext } from '@endora-commerce/platform/kernel';
import { lazyPort } from '@endora-commerce/platform/kernel';
import type { LoyaltyReadPort } from '../acme_loyalty/ports.js';
export function registerModule(ctx: ModuleContext): void {
  const loyalty = lazyPort<LoyaltyReadPort>(ctx, 'acmeLoyaltyReadPort');
  const posts = lazyPort<BlogReadPort>(ctx, 'blogReadPort');
  void loyalty;
  void posts;
}
`;
  const SIBLING_DECLARATION = `export const divergence = {
  omittedModules: [],
  decorationOrder: {},
  reasons: {
    'port-provided:acme_loyalty:acmeLoyaltyReadPort': 'The reports module reads loyalty points.',
    'port-consumed:acme_overlay:blogReadPort': 'We read the published port rather than the table.',
  },
};
`;

  function consumerManifest(dependencies: string, extra = ''): string {
    return (
      `export const manifest = defineModuleManifest({\n` +
      `  id: 'acme_overlay',\n  version: '1.0.0',\n  dependencies: ${dependencies},${extra}\n});\n`
    );
  }

  function siblingInstance(
    declaration = SIBLING_DECLARATION,
    consumer: { manifest?: string | null; backend?: string } = {},
  ): string {
    const root = instance({ declaration });
    write(
      join(root, 'apps', 'acme', 'modules', 'acme_overlay', 'backend.ts'),
      consumer.backend ?? CONSUMER_BACKEND,
    );
    const manifest =
      consumer.manifest === undefined ? consumerManifest("['acme_loyalty']") : consumer.manifest;
    if (manifest !== null) {
      write(join(root, 'apps', 'acme', 'modules', 'acme_overlay', 'manifest.ts'), manifest);
    }
    write(
      join(root, 'apps', 'acme', 'modules', 'acme_loyalty', 'manifest.ts'),
      "export const manifest = { id: 'acme_loyalty', version: '1.0.0', dependencies: [] };\n",
    );
    write(join(root, 'apps', 'acme', 'modules', 'acme_loyalty', 'backend.ts'), OWNER_BACKEND);
    write(
      join(root, 'apps', 'acme', 'modules', 'acme_loyalty', 'ports.ts'),
      'export interface LoyaltyReadPort { points(id: string): number }\n',
    );
    return root;
  }

  async function reportOf(root: string) {
    const [report] = await renderInstanceDivergence({ root, packages: installedOf(root) });
    const json = JSON.parse(
      report!.renderings.find((rendering) => rendering.outputPath.endsWith('.json'))!.content,
    ) as {
      entries: ReadonlyArray<{ key: string; kind: string; subject: string; owner: string | null }>;
      boundary: { notRecorded: ReadonlyArray<{ seam: string; why: string }> };
    };
    return { report: report!, json };
  }

  it('is not a divergence: no `port-consumed` entry, and no reason asked for', async () => {
    const { report, json } = await reportOf(siblingInstance());
    expect(json.entries.map((entry) => entry.key).sort()).toEqual([
      'port-consumed:acme_overlay:blogReadPort',
      'port-provided:acme_loyalty:acmeLoyaltyReadPort',
    ]);
    expect(report.findings).toEqual([]);
  });

  it('a reason written for it describes no divergence', async () => {
    const { report } = await reportOf(
      siblingInstance(
        SIBLING_DECLARATION.replace(
          'reasons: {',
          "reasons: {\n    'port-consumed:acme_overlay:acmeLoyaltyReadPort': 'Reads points.',",
        ),
      ),
    );
    expect(report.findings.map((finding) => finding.detail)).toEqual([
      expect.stringContaining('port-consumed:acme_overlay:acmeLoyaltyReadPort'),
    ]);
  });

  it('is named under `notRecorded`, as the deployment’s own surface', async () => {
    const { json } = await reportOf(siblingInstance());
    const entry = json.boundary.notRecorded.find((note) =>
      note.seam.includes('a sibling overlay module'),
    );
    expect(entry?.why).toContain('diverges from nothing in core');
  });

  // Issue #1952: the port is the deployment's own surface, so it asks for no
  // reason — and its edge is what lets the lifecycle refuse switching the provider
  // off underneath the consumer. A `lazyPort` name a sibling provides with no
  // declared edge behind it is refused, whatever the consumer imports.
  describe('the consumer declares the provider (issue #1952)', () => {
    const LOCAL_COPY_BACKEND = `import type { ModuleContext } from '@endora-commerce/platform/kernel';
import { lazyPort } from '@endora-commerce/platform/kernel';
interface LoyaltyReadPort { points(id: string): number }
export function registerModule(ctx: ModuleContext): void {
  const loyalty = lazyPort<LoyaltyReadPort>(ctx, 'acmeLoyaltyReadPort');
  const posts = lazyPort<BlogReadPort>(ctx, 'blogReadPort');
  void loyalty;
  void posts;
}
`;

    async function undeclared(root: string) {
      return (await reportOf(root)).report.findings.filter(
        (finding) => finding.kind === 'undeclared-port-dependency',
      );
    }

    it('is refused when the manifest does not declare the sibling, naming both modules and the port', async () => {
      const root = siblingInstance(SIBLING_DECLARATION, { manifest: consumerManifest('[]') });
      const findings = await undeclared(root);
      expect(findings).toHaveLength(1);
      expect(findings[0]!.where).toBe('apps/acme/modules/acme_overlay/backend.ts:5');
      expect(findings[0]!.detail).toContain("'acme_overlay'");
      expect(findings[0]!.detail).toContain("'acme_loyalty'");
      expect(findings[0]!.detail).toContain("'acmeLoyaltyReadPort'");
      expect(findings[0]!.severity).toBeUndefined();

      const result = await runGenerate({ cwd: root, dryRun: true });
      expect(generateReport(result).join('\n')).toContain(
        '[undeclared-port-dependency] apps/acme/modules/acme_overlay/backend.ts:5',
      );
      expect(generateFindingsRefusal(result)).toContain('[undeclared-port-dependency]');
    });

    it('is refused when the consumer has no manifest, or one whose list is not literal', async () => {
      expect(await undeclared(siblingInstance(SIBLING_DECLARATION, { manifest: null }))).toHaveLength(1);
      expect(
        await undeclared(
          siblingInstance(SIBLING_DECLARATION, { manifest: consumerManifest('[...BASE_DEPENDENCIES]') }),
        ),
      ).toHaveLength(1);
    });

    it('passes when the manifest declares the sibling, and `endora generate` is clean', async () => {
      const root = siblingInstance();
      expect(await undeclared(root)).toEqual([]);
      const result = await runGenerate({ cwd: root, dryRun: true });
      expect(result.overlayBoundary).toEqual([]);
      expect(generateFindingsRefusal(result)).toBeNull();
    });

    it('passes when the sibling is declared transitively, through another overlay module', async () => {
      const root = siblingInstance(SIBLING_DECLARATION, {
        manifest: consumerManifest("['acme_bridge']"),
        backend: LOCAL_COPY_BACKEND,
      });
      write(
        join(root, 'apps', 'acme', 'modules', 'acme_bridge', 'manifest.ts'),
        "export const manifest = { id: 'acme_bridge', version: '1.0.0', dependencies: ['acme_loyalty'] as const };\n",
      );
      write(
        join(root, 'apps', 'acme', 'modules', 'acme_bridge', 'backend.ts'),
        'export function registerModule(): void {}\n',
      );
      expect(await undeclared(root)).toEqual([]);
    });

    it('is refused with a local copy of the interface, which the overlay boundary cannot see', async () => {
      const root = siblingInstance(SIBLING_DECLARATION, {
        manifest: consumerManifest('[]'),
        backend: LOCAL_COPY_BACKEND,
      });
      const result = await runGenerate({ cwd: root, dryRun: true });
      // Nothing is imported from the sibling, so the import analysis has no edge…
      expect(result.overlayBoundary).toEqual([]);
      // …and the `lazyPort` name is what carries it.
      expect((await undeclared(root)).map((finding) => finding.where)).toEqual([
        'apps/acme/modules/acme_overlay/backend.ts:5',
      ]);
      expect(generateFindingsRefusal(result)).toContain('[undeclared-port-dependency]');
    });

    it('passes with a local copy when the manifest declares the sibling', async () => {
      const root = siblingInstance(SIBLING_DECLARATION, { backend: LOCAL_COPY_BACKEND });
      expect(await undeclared(root)).toEqual([]);
    });

    it('passes when the edge is an acknowledged or a non-binding dependency on that port', async () => {
      const acknowledged = siblingInstance(SIBLING_DECLARATION, {
        manifest: consumerManifest(
          '[]',
          "\n  acknowledgedDependencies: [\n    { moduleId: 'acme_loyalty', port: 'acmeLoyaltyReadPort', reason: 'Reads points.' },\n  ],",
        ),
      });
      expect(await undeclared(acknowledged)).toEqual([]);

      const nonBinding = siblingInstance(SIBLING_DECLARATION, {
        manifest: consumerManifest(
          '[]',
          "\n  nonBindingDependencies: [\n    { moduleId: 'acme_loyalty', name: 'acmeLoyaltyReadPort', kind: 'degrades-without', whenAbsent: 'No points.', reason: 'Points are optional.' },\n  ],",
        ),
      });
      expect(await undeclared(nonBinding)).toEqual([]);

      // An edge on another port, or on another module, declares nothing for this one.
      const elsewhere = siblingInstance(SIBLING_DECLARATION, {
        manifest: consumerManifest(
          '[]',
          "\n  acknowledgedDependencies: [\n    { moduleId: 'acme_loyalty', port: 'acmeLoyaltyWritePort', reason: 'Writes points.' },\n  ],",
        ),
      });
      expect(await undeclared(elsewhere)).toHaveLength(1);
    });

    // `check:port-dependencies` keys an acknowledged or non-binding edge on
    // `<resolver>:<name>` and ignores the module it names; the refusal follows it.
    it('accepts an acknowledged edge on the port whatever module it names, as the repository check does', async () => {
      const root = siblingInstance(SIBLING_DECLARATION, {
        manifest: consumerManifest(
          '[]',
          "\n  acknowledgedDependencies: [\n    { moduleId: 'acme_points', port: 'acmeLoyaltyReadPort', reason: 'Reads points.' },\n  ],",
        ),
      });
      expect(await undeclared(root)).toEqual([]);
    });

    // The review of #2235: every spelling of the call the repository check reads
    // is read here, through the one reader both share (`port-registrations.ts`).
    const backendCalling = (preamble: string, call: string): string =>
      `import type { ModuleContext } from '@endora-commerce/platform/kernel';\n` +
      `${preamble}\n` +
      `interface LoyaltyReadPort { points(id: string): number }\n` +
      `export function registerModule(ctx: ModuleContext): void {\n` +
      `  const loyalty = ${call};\n` +
      `  void loyalty;\n` +
      `}\n`;

    it.each([
      [
        'an aliased import',
        "import { lazyPort as lp } from '@endora-commerce/platform/kernel';",
        "lp<LoyaltyReadPort>(ctx, 'acmeLoyaltyReadPort')",
      ],
      [
        'a namespace import',
        "import * as kernel from '@endora-commerce/platform/kernel';",
        "kernel.lazyPort<LoyaltyReadPort>(ctx, 'acmeLoyaltyReadPort')",
      ],
      [
        'a local binding of the helper',
        "import { lazyPort } from '@endora-commerce/platform/kernel';\nconst port = lazyPort;",
        "port<LoyaltyReadPort>(ctx, 'acmeLoyaltyReadPort')",
      ],
      [
        'a deferred cradle read',
        '',
        "ctx.cradle<{ acmeLoyaltyReadPort: LoyaltyReadPort }>().acmeLoyaltyReadPort",
      ],
    ])('is refused when the port is resolved through %s', async (_shape, preamble, call) => {
      const backend = backendCalling(preamble, call);
      const line = backend.split('\n').findIndex((text) => text.includes('const loyalty')) + 1;
      const refused = siblingInstance(SIBLING_DECLARATION, {
        manifest: consumerManifest('[]'),
        backend,
      });
      expect((await undeclared(refused)).map((finding) => finding.where)).toEqual([
        `apps/acme/modules/acme_overlay/backend.ts:${String(line)}`,
      ]);
      expect(await undeclared(siblingInstance(SIBLING_DECLARATION, { backend }))).toEqual([]);
    });

    it('is refused for a cradle read inside a boot hook', async () => {
      const backend =
        `import type { ModuleContext } from '@endora-commerce/platform/kernel';\n` +
        `export function registerModule(ctx: ModuleContext): void {\n` +
        `  ctx.onBoot(async () => {\n` +
        `    const { acmeLoyaltyReadPort } = ctx.cradle<{ acmeLoyaltyReadPort: unknown }>();\n` +
        `    void acmeLoyaltyReadPort;\n` +
        `  });\n` +
        `}\n`;
      const refused = siblingInstance(SIBLING_DECLARATION, { manifest: consumerManifest('[]'), backend });
      expect((await undeclared(refused)).map((finding) => finding.where)).toEqual([
        'apps/acme/modules/acme_overlay/backend.ts:4',
      ]);
    });
  });
});

describe('what the instance cannot derive, the artefact says', () => {
  it('states the attribution narrowing in the report’s own boundary', async () => {
    const root = instance();
    const [report] = await renderInstanceDivergence({ root, packages: installedOf(root) });
    const markdown = report!.renderings.find((r) => r.outputPath.endsWith('.md'))!.content;
    expect(markdown).toContain('the module behind a container name the platform registers on its behalf');
    expect(markdown).toContain('published `./backend` artefact');
    // FR-018's field, not a comment in a source file the client never opens.
    const json = JSON.parse(
      report!.renderings.find((r) => r.outputPath.endsWith('.json'))!.content,
    ) as { boundary: { notRecorded: ReadonlyArray<{ seam: string }> } };
    expect(json.boundary.notRecorded.map((entry) => entry.seam)).toContain(
      'the module behind a container name the platform registers on its behalf',
    );
  });

  it('renders markdown and JSON, never a typed module naming a type it cannot import', async () => {
    const root = instance();
    const [report] = await renderInstanceDivergence({ root, packages: installedOf(root) });
    expect(report!.renderings.map((rendering) => rendering.outputPath)).toEqual([
      join(root, 'apps', 'acme', 'divergence.generated.md'),
      join(root, 'apps', 'acme', 'divergence.generated.json'),
    ]);
    for (const rendering of report!.renderings) {
      expect(rendering.content).not.toContain('DivergenceReport');
      expect(rendering.content).not.toContain('./types.js');
    }
  });

  it('names `endora generate` and tells the client to commit it', async () => {
    const root = instance();
    const [report] = await renderInstanceDivergence({ root, packages: installedOf(root) });
    const markdown = report!.renderings[0]!.content;
    expect(markdown).toContain('endora generate');
    expect(markdown).not.toContain('overlay:divergence');
    // Unlike the other three families: this one is a fact about the client's
    // tree, so the header must not tell its reader not to commit it.
    expect(markdown).not.toContain('do not commit');
    expect(markdown).toContain('commit it');
  });
});

describe('the declaration is read as source text, and an unreadable one is never "empty"', () => {
  it('reads the three fields the scaffold writes', () => {
    const reading = readDivergenceDeclaration(
      `export const divergence = {\n  omittedModules: [],\n  decorationOrder: {},\n  reasons: {},\n} as const;\n`,
      'apps/acme/divergence.ts',
    );
    expect(reading.declaration).toEqual({ omittedModules: [], decorationOrder: {}, reasons: {} });
    expect(reading.unresolved).toEqual([]);
  });

  it('reads a sentence written as a `+` chain, which is how every real one is written', () => {
    const reading = readDivergenceDeclaration(
      `export const divergence = { reasons: { 'a:b:c': 'one ' + 'sentence' } };\n`,
      'apps/acme/divergence.ts',
    );
    expect(reading.declaration.reasons).toEqual({ 'a:b:c': 'one sentence' });
  });

  it('names a computed field rather than reading it as a declaration of nothing', () => {
    const reading = readDivergenceDeclaration(
      `import { REASONS } from './reasons.js';\n` +
        `export const divergence = { omittedModules: [], decorationOrder: {}, reasons: REASONS };\n`,
      'apps/acme/divergence.ts',
    );
    expect(reading.unresolved).toEqual(['reasons (not an object literal)']);
  });

  it('names the file in the reader’s own tree, never this repository’s layout', async () => {
    const root = instance({
      declaration: `export const divergence = { omittedModules: [], decorationOrder: {}, reasons: {} };\n`,
    });
    const [report] = await renderInstanceDivergence({ root, packages: installedOf(root) });
    const undeclared = report!.findings.filter((f) => f.kind === 'undeclared-divergence');
    expect(undeclared.length).toBeGreaterThan(0);
    // SC-001's second rule. Measured on a real scaffolded instance before the
    // path became a parameter: every one of these named
    // `backend/src/apps/instance/divergence.ts`, a directory no client has.
    for (const finding of undeclared) {
      expect(finding.where).toBe('apps/acme/divergence.ts');
      expect(finding.where).not.toContain('backend/src');
    }
  });

  it('surfaces that through the command, so a client reads it rather than a clean run', async () => {
    const root = instance({
      declaration: `import { REASONS } from './reasons.js';\nexport const divergence = { reasons: REASONS };\n`,
    });
    const result = await runGenerate({ cwd: root });
    const printed = generateReport(result).join('\n');
    expect(printed).toContain('[unreadable-declaration]');
    // And the derivation goes on, so the client sees the divergence that has no
    // sentence too — a report that stopped would tell them less.
    expect(printed).toContain('[undeclared-divergence]');
  });
});

describe('refusals — one per input whose absence makes the report vacuously clean', () => {
  it('refuses an instance whose platform does not resolve', async () => {
    const root = instance({ platform: false });
    await expect(renderInstanceDivergence({ root, packages: installedOf(root) })).rejects.toThrow(
      DivergenceHostError,
    );
  });

  it('refuses a package that publishes a `./backend` subpath with nothing behind it', async () => {
    const root = instance();
    rmSync(join(root, 'node_modules', SCOPE, 'mod-blog', 'dist', 'backend'), {
      recursive: true,
      force: true,
    });
    await expect(renderInstanceDivergence({ root, packages: installedOf(root) })).rejects.toThrow(
      /could not be read/,
    );
  });

  it('a package publishing no `./backend` at all is readable and empty, not a refusal', () => {
    const root = instance();
    installModule(root, 'pwa', { backend: false });
    const scan = instanceComposition({
      packages: installedOf(root),
      platform: { dir: join(root, 'node_modules', SCOPE, 'platform'), exports: new Map([['./kernel', './dist/kernel/index.js']]) },
    });
    expect(scan.unreadable).toEqual([]);
    expect(scan.expected).toBe(1);
    expect(scan.covered).toBe(1);
  });

  it('an instance with no `apps/` tree is an omission the command names, not a refusal', async () => {
    // With an admin member, so the run has something else to render: the point
    // is that an absent deployment is *named* rather than that it is fatal.
    const root = instance({ apps: false, admin: true });
    expect(instanceDeployments(root)).toEqual([]);
    const result = await runGenerate({ cwd: root });
    expect(result.divergence).toEqual([]);
    expect(generateReport(result).join('\n')).toContain('no `apps/<deployment>/` tree');
  });

  it('a deployment with an empty `modules/` tree still gets a report — an empty one is a statement', async () => {
    const root = instance({
      overlay: false,
      declaration: `export const divergence = { omittedModules: [], decorationOrder: {}, reasons: {} };\n`,
    });
    const result = await runGenerate({ cwd: root });
    expect(result.divergence).toHaveLength(1);
    const markdown = readFileSync(
      join(root, 'apps', 'acme', 'divergence.generated.md'),
      'utf8',
    );
    expect(markdown).toContain('No overlay modules.');
    expect(markdown).toContain('That is a statement rather than an absence');
  });
});

describe('the command writes them beside the deployment they describe', () => {
  it('renders on a real run and writes nothing on a dry one', async () => {
    const root = instance();
    const dry = await runGenerate({ cwd: root, dryRun: true });
    expect(dry.divergence).toHaveLength(1);
    expect(generateReport(dry).join('\n')).toContain('would write apps/acme/divergence.generated.md');
    expect(() => readFileSync(join(root, 'apps', 'acme', 'divergence.generated.md'), 'utf8')).toThrow();

    const wet = await runGenerate({ cwd: root });
    expect(readFileSync(join(root, 'apps', 'acme', 'divergence.generated.md'), 'utf8')).toContain(
      '# Divergence from core: `acme`',
    );
    expect(generateReport(wet).join('\n')).toContain('Commit it: it is a fact about your tree');
  });

  it('reports a headless instance with no deployment as an omission — never exit 2', async () => {
    const root = instance({ apps: false });
    // No admin, no docs, no deployment. This used to be *"nothing to render"* —
    // exit 1, and pointedly not the exit 2 an unreadable input gets. Since T065
    // it is not nothing: the entity index belongs to no member, so a host with a
    // module installed always has one artefact. What has to stay true is the
    // class discrimination this case exists for — the absent deployment is
    // something the client said, so it is an **omission** and never a refusal.
    const result = await runGenerate({ cwd: root });
    expect(result.divergence).toEqual([]);
    expect(result.omitted.join('\n')).toMatch(/no `apps\/<deployment>\/` tree/);
    expect(result.artefacts.map((artefact) => artefact.path)).toEqual([
      join(root, 'backend', 'test', 'entities.generated.ts'),
    ]);
  });

  it('an unreadable composition stops the whole command — exit 2, never a partial render', async () => {
    const root = instance({ platform: false });
    await expect(runGenerate({ cwd: root })).rejects.toThrow(GenerateHostError);
  });
});

/** The installed module packages, as the command reads them. */
function installedOf(root: string): readonly ModulePackage[] {
  return installedModulePackages(root);
}

/**
 * `specs/124-instance-customisation-gap/` §5 — the report tells the truth about
 * the client's own tree.
 *
 * Three joined defects, measured by A8 of the instance acceptance criterion on
 * `origin/feat/110-t141-t142-assertions`, whose reason is a literal transcript
 * of the first of them:
 *
 * > 1 entries: `registration:instance_acceptance_overlay:instanceAcceptanceOverlayService`;
 * > findings: … [unowned-subject] …:22: `'instanceAcceptanceOverlayService'` is
 * > registered by no module in the composition
 *
 * One rendering, two statements, and they contradict each other: it lists the
 * overlay module's registration and then reports a decoration of that same name
 * as owned by nobody — with a remedy sentence, *"Composition throws for it at
 * boot"*, that is measurably untrue of a tree that had just booted.
 */
describe('the deployment’s own registrations are in the owner map', () => {
  /** An overlay module that registers a name and then decorates it. */
  const SELF_DECORATION = `import type { ModuleContext } from '@endora-commerce/platform/kernel';

export function registerModule(ctx: ModuleContext): void {
  ctx.di.register({ acmeOverlayService: ctx.asClass(Service).singleton() });
  ctx.di.decorate<Service>('acmeOverlayService', (inner) => wrap(inner));
}
`;

  const SELF_DECORATION_REASONS = `export const divergence = {
  omittedModules: [],
  decorationOrder: {},
  reasons: {
    'registration:acme_overlay:acmeOverlayService':
      'Our own contract-pricing service, which core has no equivalent of.',
    'decoration:acme_overlay:acmeOverlayService':
      'We wrap our own service so the audit trail records the contract it priced against.',
  },
};
`;

  function selfDecoratingInstance(): string {
    const root = instance({ overlay: false, declaration: SELF_DECORATION_REASONS });
    write(join(root, 'apps', 'acme', 'modules', 'acme_overlay', 'backend.ts'), SELF_DECORATION);
    return root;
  }

  it('attributes a decoration of the overlay module’s own registration to it', async () => {
    // A8's exact shape. Before the repair the entry's owner was `null` and an
    // `unowned-subject` finding stood beside it.
    const root = selfDecoratingInstance();
    const [report] = await renderInstanceDivergence({ root, packages: installedOf(root) });
    const json = JSON.parse(
      report!.renderings.find((rendering) => rendering.outputPath.endsWith('.json'))!.content,
    ) as { entries: ReadonlyArray<{ kind: string; subject: string; owner: string | null }> };

    expect(json.entries).toContainEqual(
      expect.objectContaining({
        kind: 'decoration',
        subject: 'acmeOverlayService',
        owner: 'acme_overlay',
      }),
    );
  });

  it('raises neither `unowned-subject` nor the `stale-reason` beside it', async () => {
    // The two findings A8 printed, and the second is why they go together: the
    // declared reason keys to a derived entry only once the entry is derived,
    // so removing the first removes the second.
    const root = selfDecoratingInstance();
    const [report] = await renderInstanceDivergence({ root, packages: installedOf(root) });

    expect(report?.findings).toEqual([]);
  });

  it('still lets an installed package own a name it registers', async () => {
    // The discrimination: the deployment's claims are merged over the packages'
    // and must not take a package's own name away from it.
    const root = instance();
    const [report] = await renderInstanceDivergence({ root, packages: installedOf(root) });
    const json = JSON.parse(
      report!.renderings.find((rendering) => rendering.outputPath.endsWith('.json'))!.content,
    ) as { entries: ReadonlyArray<{ kind: string; subject: string; owner: string | null }> };

    expect(json.entries.find((entry) => entry.kind === 'decoration')).toMatchObject({
      subject: 'blogService',
      owner: 'blog',
    });
  });

  it('keys the claim from the overlay source’s own module id, never from a path', async () => {
    // `moduleOf`'s overlay regexp requires `/src/apps/`, which no instance has,
    // so a claim placed by path would attribute nothing here. Proven by the
    // module id appearing as an owner at all over an `apps/…` path.
    const root = selfDecoratingInstance();
    const [report] = await renderInstanceDivergence({ root, packages: installedOf(root) });
    const markdown = report!.renderings.find((r) => r.outputPath.endsWith('.md'))!.content;

    expect(markdown).toContain('acme_overlay');
    expect(markdown).not.toContain('src/apps');
  });
});

describe('a JavaScript overlay module is analysable, and what is not is refused', () => {
  /** The same decoration, in the dialect a client who writes no TypeScript uses. */
  const JS_OVERLAY = `export function registerModule(ctx) {
  ctx.di.decorate('blogService', (inner) => wrap(inner));
}
`;

  /** A seam call the analysis genuinely cannot place: the receiver is a local. */
  const UNREADABLE_OVERLAY = `export function registerModule(ctx) {
  applyWraps(ctx.di);
}

function applyWraps(di) {
  di.decorate('blogService', (inner) => wrap(inner));
}
`;

  it('reads a decoration written in an unannotated `.js` overlay module', async () => {
    // `walkAnalysableSources` has always admitted `.js`, and `contextBindings`
    // placed a receiver only on a parameter annotated `ModuleContext` — which a
    // `.js` file cannot write. So a client writing JavaScript got a **clean
    // report over a tree full of decorations**, which is the state refusal 3
    // exists to refuse and which nothing in an instance called.
    const root = instance({ overlay: false });
    write(join(root, 'apps', 'acme', 'modules', 'acme_overlay', 'backend.js'), JS_OVERLAY);

    const [report] = await renderInstanceDivergence({ root, packages: installedOf(root) });
    const json = JSON.parse(
      report!.renderings.find((rendering) => rendering.outputPath.endsWith('.json'))!.content,
    ) as { entries: ReadonlyArray<{ kind: string; subject: string; owner: string | null }> };

    expect(json.entries).toContainEqual(
      expect.objectContaining({ kind: 'decoration', subject: 'blogService', owner: 'blog' }),
    );
  });

  it('refuses a tree whose seam calls it cannot read at all, rather than printing a clean report', async () => {
    // FR-008 is the floor under FR-009: a shape the widened heuristic still
    // misses must refuse. `overlayTreeSpellsASeamCall` sees `di.decorate(` in the
    // text and the site derivation reads none, which is exactly refusal 3.
    const root = instance({ overlay: false });
    write(join(root, 'apps', 'acme', 'modules', 'acme_overlay', 'backend.js'), UNREADABLE_OVERLAY);

    await expect(renderInstanceDivergence({ root, packages: installedOf(root) })).rejects.toThrow(
      DivergenceHostError,
    );
    // Through the command, it is the exit-2 class and never a rendered pass.
    await expect(runGenerate({ cwd: root })).rejects.toThrow(GenerateHostError);
  });

  it('a deployment that only registers routes is still a clean report, not a refusal', async () => {
    // The discrimination refusal 3 is written around: `sites=0` over a tree that
    // spells no seam call is a legal overlay module, and refusing it would make
    // the floor unusable.
    const root = instance({
      overlay: false,
      declaration: `export const divergence = { omittedModules: [], decorationOrder: {}, reasons: {} };\n`,
    });
    write(
      join(root, 'apps', 'acme', 'modules', 'acme_overlay', 'backend.js'),
      `export function registerModule(ctx) {\n  ctx.routes(async (app) => { void app; });\n}\n`,
    );

    const result = await runGenerate({ cwd: root });
    expect(result.divergence).toHaveLength(1);
    expect(result.divergence[0]?.entries).toBe(0);
  });
});

/** Runs the program with both streams captured. */
async function runProgram(argv: readonly string[], cwd: string) {
  const out: string[] = [];
  const err: string[] = [];
  const stdout = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    out.push(String(chunk));
    return true;
  });
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    err.push(String(chunk));
    return true;
  });
  try {
    const code = await main(argv, cwd);
    return { code, stdout: out.join(''), stderr: err.join('') };
  } finally {
    stdout.mockRestore();
    stderr.mockRestore();
  }
}

/**
 * This repository judges a finding in `check:divergence`, which exits 1, and
 * renders in a generator that exits 0. An instance has no check estate, so the
 * command that renders is the only instrument a client runs — and it used to
 * print the finding and exit 0, which made `pnpm run setup` a green run over a
 * deployment nobody had explained.
 */
describe('a finding fails the command, after the report is written', () => {
  const UNDECLARED = `export const divergence = { omittedModules: [], decorationOrder: {}, reasons: {} };\n`;

  it('exits 1 on an undeclared divergence, and names the file and the remedy', async () => {
    const root = instance({ declaration: UNDECLARED });
    const result = await runProgram(['generate'], root);
    expect(result.code).toBe(1);
    expect(result.stdout).toContain('[undeclared-divergence]');
    expect(result.stderr).toContain('undeclared-divergence');
    // The remedy names the reader's own file, never this repository's layout.
    expect(result.stderr).toContain('apps/<deployment>/divergence.ts');
    expect(result.stderr).not.toContain('backend/src/apps');
  });

  it('still writes the report: the generator writes whatever it found', async () => {
    const root = instance({ declaration: UNDECLARED });
    await runProgram(['generate'], root);
    const report = readFileSync(join(root, 'apps', 'acme', 'divergence.generated.md'), 'utf8');
    expect(report).toContain('blogService');
  });

  it('exits 1 on a declaration it could not read as literals', async () => {
    const root = instance({
      declaration: `import { REASONS } from './reasons.js';\nexport const divergence = { reasons: REASONS };\n`,
    });
    const result = await runProgram(['generate'], root);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('not written as a literal');
  });

  it('exits 0 when every divergence has its sentence', async () => {
    const result = await runProgram(['generate'], instance());
    expect(result.stderr).toBe('');
    expect(result.code).toBe(0);
  });

  it('a dry run reports the same verdict and writes nothing', async () => {
    const root = instance({ declaration: UNDECLARED });
    const result = await runProgram(['generate', '--dry-run'], root);
    expect(result.code).toBe(1);
    expect(() => readFileSync(join(root, 'apps', 'acme', 'divergence.generated.md'))).toThrow();
  });
});

/**
 * An overlay module may own a table (`specs/190-overlay-full-modules/` FR-037,
 * D-297). `endora generate` used to refuse a `migrations/` or `entities/`
 * directory under one, because nothing in an instance read them; the platform
 * now reads them at runtime from the deployment root (`overlay-schema.ts`), so
 * the refusal is gone and the artefacts this command renders name none of it —
 * which deployment a process runs as is a fact about the process (D-104).
 */
describe('overlay schema is accepted, and rendered into nothing', () => {
  const overlayDir = (root: string): string =>
    join(root, 'apps', 'acme', 'modules', 'acme_overlay');

  it('an overlay module shipping an entity and a migration generates as one without', async () => {
    const root = instance();
    write(
      join(overlayDir(root), 'migrations', '20260101T000000_acme_overlay_init.ts'),
      'export class Migration20260101T000000AcmeOverlayInit {}\n',
    );
    write(
      join(overlayDir(root), 'entities', 'note.entity.ts'),
      `import { Entity } from '@mikro-orm/decorators/legacy';\n@Entity()\nexport class Note {}\n`,
    );
    const result = await runGenerate({ cwd: root });
    expect(result.divergence).toHaveLength(1);
    expect(readFileSync(join(root, 'apps', 'acme', 'divergence.generated.md'), 'utf8')).not.toContain(
      'Migration20260101T000000AcmeOverlayInit',
    );
  });

  it('is exit 0 through the program', async () => {
    const root = instance();
    write(join(overlayDir(root), 'migrations', '20260101T000000_acme_overlay_init.ts'), 'export {};\n');
    const result = await runProgram(['generate'], root);
    expect(result.code, result.stderr).toBe(0);
  });

  it('an overlay module with neither is not refused', async () => {
    const result = await runGenerate({ cwd: instance() });
    expect(result.divergence).toHaveLength(1);
  });
});

/**
 * Issue #2549 — the instance host reads what the installed packages' manifests
 * declare, as this repository's `backend/scripts/generate-divergence.ts` reads
 * them out of the generated manifest index.
 *
 * Before the fix, `renderInstanceDivergence` passed none of the four
 * manifest-derived inputs to the analysis: every overlay `policyContributions`
 * entry was `unowned-policy-point` — an error, so `endora generate` (and the
 * admin build that runs it) exited 1 over a participant the composed instance
 * evaluates — a grant naming a first-party module was never
 * `policy-grant-not-a-package`, and every `command-hook` and `form-override`
 * entry carried no owner. The run already imports each installed package's
 * published manifest for palette coverage and the admin forms, so the
 * boundary notes' *"an instance reads no module manifest"* was no longer true.
 */
describe('the installed packages’ manifests reach the analysis (issue #2549)', () => {
  const ORGANIZATIONS = `${SCOPE}/mod-organizations`;

  interface RenderedJson {
    readonly entries: ReadonlyArray<{ key: string; kind: string; module: string; owner: string | null; detail: Record<string, unknown> }>;
    readonly boundary: { readonly notRecorded: ReadonlyArray<{ seam: string }> };
  }

  /** The JSON rendering of one deployment's report. */
  function jsonOf(report: { renderings: ReadonlyArray<{ outputPath: string; content: string }> } | undefined): RenderedJson {
    return JSON.parse(report!.renderings.find((rendering) => rendering.outputPath.endsWith('.json'))!.content) as RenderedJson;
  }

  /** A first-party module package that declares a policy point, a hookable action and a field set. */
  function installOwner(root: string): void {
    const dir = join(root, 'node_modules', SCOPE, 'mod-organizations');
    write(
      join(dir, 'package.json'),
      JSON.stringify({
        name: ORGANIZATIONS,
        version: '1.0.0',
        endora: { type: 'module', id: 'organizations' },
        exports: { '.': './dist/manifest.js', './backend': './dist/backend/index.js' },
      }),
    );
    write(join(dir, 'dist', 'backend', 'index.js'), 'export function registerModule(ctx) {}\n');
    write(
      join(dir, 'dist', 'manifest.js'),
      // A call, never a literal — the shape `organizations` really publishes
      // (`toPolicyPointDeclaration(REGISTRATION_CONFLICT_POLICY_POINT)`), and
      // the reason no source-text reading can answer this.
      `const point = (ref) => ({ id: ref.id, combiner: ref.combiner });\n` +
        `export const manifest = {\n` +
        `  id: 'organizations',\n` +
        `  policyPoints: [point({ id: 'organizations.registrationConflict', combiner: 'chain' })],\n` +
        `  hookableActions: [{ action: 'organization.register', objectType: 'organization', phases: ['beforeCommit'] }],\n` +
        `  fieldSets: [{ id: 'organization' }],\n` +
        `};\n`,
    );
  }

  const KEY_PARTICIPANT = 'policy-participant:acme_rules:organizations.registrationConflict#my-rule';
  const KEY_HOOK = 'command-hook:acme_rules:organization.register#stamp';
  const KEY_OVERRIDE = 'form-override:acme_rules:organization.taxId';

  /** An instance whose overlay module takes part in, hooks and overrides what `organizations` declares. */
  function contributingInstance(grants = ''): string {
    const root = instance({
      overlay: false,
      declaration: `export const divergence = {
  omittedModules: [],
  decorationOrder: {},
  reasons: {
    '${KEY_PARTICIPANT}': 'A company record without an account takes a join request.',
    '${KEY_HOOK}': 'Stamps the ERP code on a new organization.',
    '${KEY_OVERRIDE}': 'Polish buyers know the tax id as NIP.',
  },${grants}
};
`,
    });
    installOwner(root);
    // The platform's \`ModuleContext\` with the two seams this overlay calls.
    write(
      join(root, 'node_modules', SCOPE, 'platform', 'dist', 'kernel', 'module-context.d.ts'),
      MODULE_CONTEXT_DECLARATIONS.replace(
        '    readonly log: unknown;',
        '    commandHooks(entries: readonly unknown[]): void;\n' +
          '    policyParticipants(entries: readonly unknown[]): void;\n' +
          '    readonly log: unknown;',
      ),
    );
    const overlay = join(root, 'apps', 'acme', 'modules', 'acme_rules');
    write(
      join(overlay, 'manifest.ts'),
      `import { defineModuleManifest } from '@endora-commerce/contracts';
export const manifest = defineModuleManifest({
  id: 'acme_rules',
  name: 'Acme rules',
  version: '1.0.0',
  dependencies: ['organizations'],
  policyContributions: [
    { point: 'organizations.registrationConflict', id: 'my-rule', reasonCodes: [], reason: 'A record without an account takes a join request.' },
  ],
  formOverrides: [
    { target: 'organization.taxId', labelKey: 'fields.nip', reason: 'Polish buyers know it as NIP.' },
  ],
});
`,
    );
    write(
      join(overlay, 'backend.ts'),
      `import type { ModuleContext } from '@endora-commerce/platform/kernel';
export function registerModule(ctx: ModuleContext): void {
  ctx.commandHooks([
    { id: 'stamp', on: { action: 'organization.register', objectType: 'organization', phases: ['beforeCommit'] }, phase: 'beforeCommit', handler: () => undefined },
  ]);
  ctx.policyParticipants([{ id: 'my-rule', point: REGISTRATION_CONFLICT_POLICY_POINT, decide: (_input, previous) => previous }]);
}
`,
    );
    return root;
  }

  it('records an overlay participation in an installed package’s point, owned by it, with its combiner', async () => {
    const root = contributingInstance();
    const [report] = await renderInstanceDivergence({ root, packages: installedOf(root) });
    expect(report?.findings.filter((finding) => finding.kind === 'unowned-policy-point')).toEqual([]);
    const entry = jsonOf(report).entries.find((candidate) => candidate.key === KEY_PARTICIPANT);
    expect(entry?.owner).toBe('organizations');
    expect(entry?.detail).toMatchObject({ kind: 'policy-participant', combiner: 'chain' });
  });

  it('attributes a command hook and a form override to the module whose manifest declares the subject', async () => {
    const root = contributingInstance();
    const [report] = await renderInstanceDivergence({ root, packages: installedOf(root) });
    const { entries, boundary } = jsonOf(report);
    expect(entries.find((entry) => entry.key === KEY_HOOK)?.owner).toBe('organizations');
    expect(entries.find((entry) => entry.key === KEY_OVERRIDE)?.owner).toBe('organizations');
    const notRecorded = boundary.notRecorded.map((entry) => entry.seam);
    expect(notRecorded).not.toContain('the module that declares a hooked action hookable');
    expect(notRecorded).not.toContain('the module that owns an overridden field set');
  });

  it('`endora generate` is clean, where it exited 1 before', async () => {
    const result = await runGenerate({ cwd: contributingInstance(), dryRun: true });
    expect(generateReport(result).join('\n')).not.toContain('[unowned-policy-point]');
    expect(generateFindingsRefusal(result)).toBeNull();
  });

  it('a grant naming a first-party module is `policy-grant-not-a-package`; one naming a third-party package is recorded', async () => {
    const root = contributingInstance(`
  policyParticipantGrants: {
    'organizations.registrationConflict': [
      { moduleId: 'blog', packageName: '${SCOPE}/mod-blog', reason: 'The blog module takes part.' },
      { moduleId: 'acme_credit', packageName: '@acme/credit', reason: 'The credit bureau package takes part.' },
    ],
  },`);
    const [report] = await renderInstanceDivergence({
      root,
      packages: installedOf(root),
      firstParty: new Set([`${SCOPE}/mod-blog\0blog`, `${ORGANIZATIONS}\0organizations`]),
    });
    const refused = report?.findings.filter((finding) => finding.kind === 'policy-grant-not-a-package') ?? [];
    expect(refused).toHaveLength(1);
    expect(refused[0]!.detail).toContain("'blog'");
    expect(jsonOf(report).entries.find((entry) => entry.kind === 'policy-participant-grant')?.module).toBe('acme_credit');
  });

  it('reads `policyParticipantGrants` out of `divergence.ts`, which this reader dropped before', () => {
    const reading = readDivergenceDeclaration(
      `export const divergence = {
        omittedModules: [],
        decorationOrder: {},
        reasons: {},
        policyParticipantGrants: {
          'organizations.moderation': [{ moduleId: 'acme_credit', packageName: '@acme/credit', reason: 'The bureau score decides.' }],
        },
      };`,
      'apps/acme/divergence.ts',
    );
    expect(reading.unresolved).toEqual([]);
    expect(reading.declaration.policyParticipantGrants).toEqual({
      'organizations.moderation': [{ moduleId: 'acme_credit', packageName: '@acme/credit', reason: 'The bureau score decides.' }],
    });
    expect(
      readDivergenceDeclaration(`export const divergence = { policyParticipantGrants: { 'organizations.moderation': GRANTS } };`, 'apps/acme/divergence.ts')
        .unresolved,
    ).toEqual(['policyParticipantGrants.organizations.moderation (not a literal array of grants)']);
  });

  it('a package whose manifest cannot be imported stops the run, named, rather than reading as declaring nothing', async () => {
    const root = contributingInstance();
    write(join(root, 'node_modules', SCOPE, 'mod-organizations', 'dist', 'manifest.js'), 'export const manifest = ;\n');
    await expect(renderInstanceDivergence({ root, packages: installedOf(root) })).rejects.toThrow(DivergenceHostError);
    await expect(renderInstanceDivergence({ root, packages: installedOf(root) })).rejects.toThrow(ORGANIZATIONS);
  });
});
