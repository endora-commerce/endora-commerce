/**
 * What `endora new module` emits, asserted over the real emitted text.
 *
 * Every one of these is a rule the platform enforces somewhere else and too
 * late to help a first-time author: a layer the manifest generator refuses by
 * name, a permission literal that has to match a manifest entry exactly, a
 * migration class name persisted in `mikro_orm_migrations`, a `./ports` module
 * that stops being contract surface the moment it exports a value.
 *
 * `research.md` §2 measured eight items in the older scaffolding contract that
 * no longer describe the artefact. The `never emits` block below is that list,
 * turned into assertions, so a later author cannot reintroduce one by reading
 * the stale document.
 */
import { describe, expect, it } from 'vitest';

import { emitModuleFiles, migrationClassOf, migrationFileOf } from '../src/new-module/emit.js';
import { buildScaffoldSpec, type ScaffoldInput } from '../src/new-module/spec.js';

const NOW = new Date(Date.UTC(2026, 8, 1, 12, 0, 0));

/**
 * An emitted file with its comments removed.
 *
 * Several assertions below are about what the emitted **code** does not do, and
 * the emitted comments name those same things in order to say why — an
 * assertion over the raw text would fail on the file's own instruction. This is
 * the existing `defineModuleRoutes` idiom made reusable rather than a new one.
 */
function codeOf(content: string): string {
  return content.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

/**
 * An emitted tsconfig with its whole-line comments removed. Not {@link codeOf}:
 * a glob such as `"src/admin/**\/*"` holds a `/**` that its block-comment
 * pattern would take for the start of a comment.
 */
function optionsOf(content: string): string {
  return content.replace(/^\s*\/\/.*$/gm, '');
}

function emit(extra: Partial<ScaffoldInput> = {}): Map<string, string> {
  const spec = buildScaffoldSpec({
    id: 'demo_widgets',
    name: 'Demo widgets',
    description: 'A worked example of a module package.',
    now: NOW,
    ...extra,
  });
  return new Map(emitModuleFiles(spec, 3).map((file) => [file.path, file.content]));
}

const FULL: Partial<ScaffoldInput> = {
  permissions: ['demo_widgets:read=View demo widgets'],
  actions: ['open-demo-widgets=/demo-widgets'],
  entities: true,
  ports: true,
  worker: true,
  subscriber: true,
  dependencies: ['settings'],
  admin: 'catalog',
};

/** Every layer but the admin one — a module with no admin surface is real. */
const HEADLESS: Partial<ScaffoldInput> = { ...FULL, admin: undefined };

describe('the file set', () => {
  it('is the layout the platform composes, for a module with every layer', () => {
    expect([...emit(FULL).keys()].sort()).toEqual([
      'i18n/en.json',
      'i18n/pl.json',
      'src/admin/index.test.ts',
      'src/admin/index.ts',
      'src/admin/pages/DemoWidgetsPage.tsx',
      'src/backend/entities/demo-widgets-item.entity.ts',
      'src/backend/index.ts',
      'src/backend/manifest.test.ts',
      'src/backend/routes.admin.ts',
      'src/backend/services/demo-widgets.service.ts',
      'src/backend/workers/demo-widgets.worker.ts',
      'src/manifest.ts',
      'src/migrations/20260901T120000_demo_widgets_init.ts',
      'src/migrations/index.ts',
      'src/ports/index.ts',
      'tsconfig.build.json',
      'tsconfig.json',
      'tsconfig.ui.build.json',
      'tsconfig.ui.json',
      'tsconfig.ui.test.json',
      'vitest.config.ts',
    ]);
  });

  it('drops the layer a flag did not ask for', () => {
    const minimal = [...emit().keys()];

    expect(minimal).not.toContain('src/migrations/index.ts');
    expect(minimal).not.toContain('src/ports/index.ts');
    expect(minimal).not.toContain('src/backend/routes.admin.ts');
    expect(minimal.some((path) => path.startsWith('src/backend/workers/'))).toBe(false);
    expect(minimal.some((path) => path.startsWith('src/backend/entities/'))).toBe(false);
    expect(minimal.some((path) => path.startsWith('src/admin/'))).toBe(false);
    expect(minimal).not.toContain('tsconfig.ui.json');
    expect(minimal).not.toContain('tsconfig.ui.build.json');
    expect(minimal).not.toContain('tsconfig.ui.test.json');
  });
});

describe('never emits', () => {
  const files = emit(FULL);
  const paths = [...files.keys()];

  it('a package.json — that file has an author already', () => {
    // The scaffold writes the sources and then runs the platform's manifest
    // generator; composing the file here would be a second author for a
    // derived artefact, which is D-100's subject.
    expect(paths).not.toContain('package.json');
  });

  it('a src/contracts/ layer, which the manifest generator refuses by name', () => {
    expect(paths.some((path) => path.startsWith('src/contracts/'))).toBe(false);
  });

  it('a storefront layer or a docs fragment', () => {
    // `src/admin/` used to be on this list and is now `--admin`'s: the layer
    // is emitted when a section names where it belongs, and never otherwise.
    // A module with no admin surface is a real case — `mfa` is one.
    expect(paths.some((path) => path.startsWith('src/storefront/'))).toBe(false);
    expect(paths.some((path) => path.startsWith('docs/'))).toBe(false);
    expect([...emit(HEADLESS).keys()].some((path) => path.startsWith('src/admin/'))).toBe(false);
  });

  it('an off-state test — it needs a booted platform and an unpublished harness', () => {
    expect(paths.some((path) => path.startsWith('test/contract/'))).toBe(false);
    expect(paths.some((path) => path.startsWith('test/integration/'))).toBe(false);
  });

  it('a licence tier, which is an owner decision and not a tool\'s', () => {
    expect(files.get('src/manifest.ts')).not.toMatch(/license/);
  });

  it('a manifest version wired to the package version', () => {
    // Two different facts: the package version is 0.0.0 for this whole family,
    // and the manifest version is what the lifecycle registry stores and the
    // admin's pending-upgrade flag compares.
    const manifest = files.get('src/manifest.ts')!;
    expect(manifest).not.toMatch(/from '\.\.\/package\.json'/);
    expect(manifest).toMatch(/version: '1\.0\.0'/);
  });

  it('a TODO in any emitted file', () => {
    // A scaffold whose output needs editing to pass has not met its acceptance
    // criterion. Where a decision is genuinely the author's, the command asks
    // for it as a flag and refuses without it.
    for (const [path, content] of files) {
      expect(content, path).not.toMatch(/\bTODO\b|\bFIXME\b/);
    }
  });
});

describe('the checklists each flag makes applicable', () => {
  it('registers routes, workers and subscribers through the module seams', () => {
    const index = emit(FULL).get('src/backend/index.ts')!;

    expect(index).toMatch(/ctx\.routes\(/);
    expect(index).toMatch(/ctx\.worker\(/);
    expect(index).toMatch(/ctx\.subscribe\(/);
    // The call, not the word: the emitted comments name these seams to say the
    // module must not reach past them, and an assertion over the prose would
    // fail on its own instruction.
    expect(index).not.toMatch(/defineModuleRoutes\(|defineModuleWorker\(|subscribeForModule\(/);
    expect(index).not.toMatch(/eventBus\.on\(/);
    expect(index).not.toMatch(/from 'awilix'/);
  });

  it('gates its admin route on the literal code its manifest declares', () => {
    const files = emit(FULL);

    expect(files.get('src/backend/routes.admin.ts')).toContain(
      "requireAdmin('demo_widgets:read')",
    );
    expect(files.get('src/manifest.ts')).toContain("code: 'demo_widgets:read'");
  });

  it('points the palette action at the route the emitted gate is on', () => {
    // `check:action-route-permissions` reconstructs the entry route as
    // `/api/v1/admin` + the target and compares its gate to the declared code.
    const files = emit(FULL);

    expect(files.get('src/manifest.ts')).toContain("targetRoute: '/demo-widgets'");
    expect(files.get('src/manifest.ts')).toContain("requiredPermission: 'demo_widgets:read'");
    expect(files.get('src/backend/routes.admin.ts')).toContain("'/api/v1/admin/demo-widgets'");
  });

  it('carries exactly one tenant-scope decorator on the persisted entity', () => {
    const entity = emit(FULL).get('src/backend/entities/demo-widgets-item.entity.ts')!;
    const decorators = ['OrgScoped', 'CustomerScoped', 'GlobalEntity', 'TransitivelyScoped', 'RuleScoped'];
    const present = decorators.filter((name) => entity.includes(`@${name}()`));

    expect(present).toEqual(['OrgScoped']);
  });

  it('takes the tenant column from the scope the author chose', () => {
    const global = emit({ ...FULL, tenantScope: 'global' });
    const entity = global.get('src/backend/entities/demo-widgets-item.entity.ts')!;

    expect(entity).toContain('@GlobalEntity()');
    expect(entity).not.toContain('organizationId');
    expect(global.get('src/migrations/20260901T120000_demo_widgets_init.ts')).not.toContain(
      'organization_id',
    );
  });

  it('names the migration class mechanically from its file, scoped by the module segment', () => {
    const spec = buildScaffoldSpec({
      id: 'demo_widgets',
      name: 'Demo widgets',
      description: 'x',
      entities: true,
      now: NOW,
    });

    expect(migrationFileOf(spec)).toBe('20260901T120000_demo_widgets_init.ts');
    expect(migrationClassOf(spec)).toBe('Migration20260901T120000DemoWidgetsInit');
    const barrel = emit(FULL).get('src/migrations/index.ts')!;
    expect(barrel).toContain('export const migrations = [');
    expect(barrel).toContain('Migration20260901T120000DemoWidgetsInit');
  });

  it('publishes a ./ports module that exports no runtime binding', () => {
    // D-171: a subpath is contract surface exactly while its emitted module
    // exports nothing at runtime. A `const` here takes the exemption back.
    const ports = emit(FULL).get('src/ports/index.ts')!;

    expect(ports).toMatch(/export interface /);
    expect(ports).not.toMatch(/export (const|class|function|let|var) /);
  });

  it('registers that port under the container name its doc block names', () => {
    const files = emit(FULL);

    expect(files.get('src/ports/index.ts')).toContain('`demoWidgetsReadPort`');
    expect(files.get('src/backend/index.ts')).toContain("'demoWidgetsReadPort'");
    expect(files.get('src/backend/index.ts')).toContain('ctx.di.providePort<DemoWidgetsReadPort>');
  });

  it('declares every module it depends on in the manifest', () => {
    expect(emit(FULL).get('src/manifest.ts')).toContain("'settings',");
  });

  it('bounds the queue’s finished jobs by age as well as by count', () => {
    // Issue #1248: a count bound alone keeps a quiet queue's last jobs, and the
    // data they carry, in Redis indefinitely. An emitted `removeOnComplete` or
    // `removeOnFail` without an `age` is the shape that issue was about.
    const code = codeOf(emit(FULL).get('src/backend/workers/demo-widgets.worker.ts')!);
    const bounds = [...code.matchAll(/removeOn(Complete|Fail):\s*\{([^}]*)\}/g)];

    expect(bounds.map((match) => match[1])).toEqual(['Complete', 'Fail']);
    for (const [, , body] of bounds) {
      expect(body).toMatch(/\bage:\s*[\w(]/);
      expect(body).toMatch(/\bcount:\s*[\d_]/);
    }
  });

  it('says why the age bound alone does not empty a quiet queue', () => {
    const worker = emit(FULL).get('src/backend/workers/demo-widgets.worker.ts')!;
    expect(worker).toMatch(/queue\.clean/);
  });
});

describe('the admin layer', () => {
  const files = emit(FULL);
  const index = files.get('src/admin/index.ts')!;
  const page = files.get('src/admin/pages/DemoWidgetsPage.tsx')!;

  it('exports the contributions object and nothing else', () => {
    // R2. A subpath is contract surface exactly while its module emits no
    // runtime binding, and `./admin` deliberately is not — it exports an
    // object. A component exported beside it would turn another module's reach
    // into this layer into a supported pattern instead of a counted one.
    const exported = [
      ...codeOf(index).matchAll(/^export (?:const|function|class|interface|type) (\w+)/gm),
    ];

    expect(exported.map((match) => match[1])).toEqual(['contributions']);
    expect(codeOf(index)).not.toMatch(/^export \*/m);
  });

  it('declares the screen as a dynamic-import factory', () => {
    // R6. A static import defeats per-module chunking and makes the registry
    // evaluate React in order to be enumerated.
    expect(index).toContain("component: () => import('./pages/DemoWidgetsPage.js')");
    expect(codeOf(index)).not.toMatch(/^import \{?\s*DemoWidgetsPage/m);
  });

  it('gates route and nav on the code its own server route enforces', () => {
    // R7, and the same value `check:action-route-permissions` reconstructs.
    expect(codeOf(index).match(/requiredPermission: 'demo_widgets:read'/g)).toHaveLength(2);
    expect(index).toContain("const ROUTE_PATH = '/demo-widgets'");
    expect(files.get('src/backend/routes.admin.ts')).toContain(
      "'/api/v1/admin/demo-widgets'",
    );
  });

  it('draws its card on the kit padding, without the `pt-6` workaround (#1502)', () => {
    // `CardContent` drops its top padding only after a `CardHeader`, so a
    // header-less card is already padded on all four sides. `pt-6` on top of
    // that drew 24 px above 16 px sides, and every scaffolded module inherited
    // it.
    expect(page).toContain('<CardContent>{body}</CardContent>');
    expect(page).not.toMatch(/\bpt-6\b/);
  });

  it('joins the section the author named, and invents none', () => {
    expect(index).toContain("section: 'catalog'");
    expect(emit({ ...FULL, admin: 'system' }).get('src/admin/index.ts')).toContain(
      "section: 'system'",
    );
  });

  it('names its label key module-relative', () => {
    // R8. `nav.demoWidgets.label`, resolved in this module's own namespace —
    // a key prefixed with the module id resolves to nothing and renders raw.
    expect(index).toContain("labelKey: 'nav.demoWidgets.label'");
    expect(codeOf(index)).not.toContain('demo_widgets.nav.');
  });

  it('imports the design system by bare specifier and never by the admin alias', () => {
    // R4 / `aliased-reach`. `@/…` is the admin application's tsconfig and Vite
    // alias; it resolves for nothing an installed package runs under.
    expect(page).toContain("from '@endora-commerce/admin-kit/ui'");
    expect(page).toContain("from '@endora-commerce/admin-kit/i18n'");
    expect(page).toContain("from '@endora-commerce/admin-kit/lib'");
    expect(codeOf(page)).not.toMatch(/from '@\//);
  });

  it('reaches no backend layer from the browser bundle', () => {
    // R4's third refusal: a service class reached from here drags MikroORM,
    // Fastify and ioredis into Vite's graph. The two layers share types
    // through `@endora-commerce/contracts`.
    for (const [path, content] of files) {
      if (!path.startsWith('src/admin/')) continue;
      expect(codeOf(content), path).not.toMatch(/from '\.\.\/backend|from '\.\.\/\.\.\/backend/);
      expect(codeOf(content), path).not.toMatch(/@mikro-orm|'fastify'|'ioredis'|'bullmq'/);
    }
  });

  it('takes the API origin from the kit rather than reading the environment', () => {
    // `import.meta.env` is a fourth thing a screen reaches for, and a package
    // that read it would acquire `vite/client` types and a second copy of the
    // kit's fallback. The screen talks to its server through `apiClient`, which
    // already carries the origin; a screen that has to build a URL itself takes
    // the published `apiBaseUrl`.
    expect(codeOf(page)).not.toMatch(/import\.meta\.env|vite\/client|process\.env/);
    expect(page).toContain('apiClient.get<');
  });
});

describe('the admin layer\u2019s own compilation', () => {
  const files = emit(FULL);

  it('emits under a second configuration that replaces the inherited exclude', () => {
    // R12. The inherited `exclude` names `src/admin/**/*` — that is what keeps
    // the backend program off this layer — so inheriting it here is TS18003
    // over the one directory this program exists to compile.
    const ui = files.get('tsconfig.ui.json')!;

    expect(ui).toContain('"include": ["src/admin/**/*"]');
    expect(ui).toMatch(/"exclude": \[[^\]]*\]/);
    expect(ui).not.toMatch(/"exclude": \[[^\]]*"src\/admin/);
    expect(ui).toContain('"jsx": "react-jsx"');
    expect(ui).toContain('"lib": ["ES2022", "DOM", "DOM.Iterable"]');
    expect(ui).toContain('"types": []');
  });

  it('shares one dist with the backend build, so the exports target is derived once', () => {
    const ui = files.get('tsconfig.ui.json')!;
    const build = files.get('tsconfig.build.json')!;

    expect(ui).toContain('"rootDir": "./src"');
    expect(build).toContain('"rootDir": "./src"');
    expect(ui).toContain('"paths": {}');
    expect(ui).toContain('"noEmitOnError": true');
  });

  it('keeps the backend program off the admin layer', () => {
    // The reason for two configs rather than one widened: a service file that
    // referenced `document` would otherwise compile clean, in the layer that
    // runs in Node.
    const typecheck = files.get('tsconfig.json')!;

    expect(typecheck).toContain('"src/admin/**/*"');
    expect(typecheck).not.toContain('"jsx"');
    expect(emit(HEADLESS).get('tsconfig.json')).not.toContain('"src/admin/**/*"');
  });
});

describe('i18n', () => {
  it('ships flat maps in both languages, carrying the same keys', () => {
    const files = emit(FULL);
    const en = JSON.parse(files.get('i18n/en.json')!) as Record<string, unknown>;
    const pl = JSON.parse(files.get('i18n/pl.json')!) as Record<string, unknown>;

    expect(Object.keys(en).sort()).toEqual(Object.keys(pl).sort());
    for (const value of Object.values(en)) expect(typeof value).toBe('string');
  });

  it('writes the action keys module-relative and the permission keys platform-global', () => {
    const en = JSON.parse(emit(FULL).get('i18n/en.json')!) as Record<string, unknown>;

    expect(en).toHaveProperty('actions.openDemoWidgets.label');
    expect(en).toHaveProperty('actions.openDemoWidgets.description');
    expect(en).toHaveProperty('adminRoles.permission.demo_widgets:read');
    expect(en).not.toHaveProperty('demo_widgets.actions.openDemoWidgets.label');
  });

  it('carries the nav label and every screen string the admin layer resolves', () => {
    const en = JSON.parse(emit(FULL).get('i18n/en.json')!) as Record<string, unknown>;
    const pl = JSON.parse(emit(FULL).get('i18n/pl.json')!) as Record<string, unknown>;

    expect(en).toHaveProperty('nav.demoWidgets.label');
    expect(en).toHaveProperty('admin.title');
    expect(en).toHaveProperty('admin.description');
    expect(Object.keys(pl)).toEqual(Object.keys(en));
    // Every `t('…')` the emitted screen calls has a key in the bundle. A
    // missing one renders the raw key and nothing reports it.
    const page = emit(FULL).get('src/admin/pages/DemoWidgetsPage.tsx')!;
    for (const [, key] of page.matchAll(/\bt\('([^']+)'\)/g)) {
      // The group participates in every match this pattern can produce, so the
      // assertion narrows the compiler's view of `matchAll` rather than a fact
      // about the page.
      expect(en, key).toHaveProperty(key!);
    }
  });

  it('adds none of those keys to a module with no admin layer', () => {
    const en = JSON.parse(emit(HEADLESS).get('i18n/en.json')!) as Record<string, unknown>;

    expect(Object.keys(en).some((key) => key.startsWith('nav.'))).toBe(false);
    expect(Object.keys(en).some((key) => key.startsWith('admin.'))).toBe(false);
  });
});

describe('the package-owned test run', () => {
  it('ships a configuration beside the test, and merges the repository base', () => {
    // The generator refuses a package that holds a test file and declares no
    // configuration, so emitting one without the other is refused immediately.
    const files = emit(FULL);

    expect(files.has('vitest.config.ts')).toBe(true);
    expect(files.get('vitest.config.ts')).toContain('vitest.config.base.js');
    // Again the setting rather than the word: the file's own comment explains
    // why the flag is absent.
    expect(files.get('vitest.config.ts')).not.toMatch(/passWithNoTests\s*:/);
    expect(files.has('src/backend/manifest.test.ts')).toBe(true);
    // R16: a package that ships a UI layer must not ship test files no runner
    // collects. The admin test is a `.ts` under the configured include, and it
    // never evaluates the screen — the route component is a lazy factory.
    expect(files.has('src/admin/index.test.ts')).toBe(true);
    expect(emit(HEADLESS).has('src/admin/index.test.ts')).toBe(false);
  });

  it('puts every test under src/ and emits no test/ directory', () => {
    // A module package has no `test/` directory: its tests sit beside their
    // subjects as `*.test.ts` (`specs/106-module-owned-tests/`
    // `contracts/module-test-ownership.md` §2), and only there are they in the
    // type-check program `tsconfig.json` declares (issue #81).
    for (const spec of [FULL, HEADLESS, {}]) {
      const paths = [...emit(spec).keys()];
      const tests = paths.filter((path) => /\.test\.tsx?$/.test(path));

      expect(paths.some((path) => path.startsWith('test/'))).toBe(false);
      expect(tests.length).toBeGreaterThan(0);
      for (const test of tests) {
        expect(test.startsWith('src/'), test).toBe(true);
        // Never `src/<file>`: the manifest generator refuses a sibling of
        // `src/manifest.ts`, which is reachable through no subpath.
        expect(test.split('/').length, test).toBeGreaterThan(2);
        // Relative to the file's own directory, never back out of `src/`.
        expect(emit(spec).get(test), test).not.toContain('../../src/');
      }
    }
  });

  it('puts the admin test beside the admin entry it covers', () => {
    const files = emit(FULL);

    expect(files.has('src/admin/index.ts')).toBe(true);
    expect(files.get('src/admin/index.test.ts')).toContain("from './index.js'");
    expect(files.get('src/backend/manifest.test.ts')).toContain("from '../manifest.js'");
  });

  it('collects the co-located tests and no test/ tree', () => {
    // The raw text, not `codeOf`: a glob's `/**/` reads as a block comment.
    const vitest = emit(FULL).get('vitest.config.ts')!;

    expect(vitest).toContain("include: ['src/**/*.test.ts'],");
    expect(vitest).not.toMatch(/include: \[[^\]]*'test\//);
  });

  it('gives the admin test the Node types in a program of its own (issue #566)', () => {
    // `tsconfig.ui.json` declares `"types": []` — a screen must not reach for
    // `process.env` — and the admin test reads the bundles with `node:fs`. A
    // `/// <reference types="node" />` in the test would widen the whole UI
    // program; the guard in `ui-layer-ambient-types.test.ts` refuses it.
    const files = emit(FULL);
    const uiTest = files.get('tsconfig.ui.test.json')!;

    expect(files.get('src/admin/index.test.ts')).not.toMatch(/^\/\/\/ <reference/m);
    expect(files.get('tsconfig.ui.json')).toContain('"types": []');
    expect(uiTest).toContain('"extends": "./tsconfig.ui.json"');
    expect(uiTest).toContain('"types": ["node"]');
    expect(uiTest).toContain('"src/admin/**/*.test.ts"');
  });

  it('reaches the repository root from the depth it was told about', () => {
    const shallow = new Map(
      emitModuleFiles(
        buildScaffoldSpec({ id: 'demo_widgets', name: 'D', description: 'x', now: NOW }),
        1,
      ).map((file) => [file.path, file.content]),
    );

    expect(shallow.get('tsconfig.json')).toContain('"extends": "../tsconfig.base.json"');
    expect(emit().get('tsconfig.json')).toContain('"extends": "../../../tsconfig.base.json"');
  });
});

describe('the two build configurations', () => {
  const files = emit(FULL);

  it('type-checks with paths active and cannot emit', () => {
    expect(files.get('tsconfig.json')).toContain('"noEmit": true');
  });

  it('emits with paths cleared, a rootDir, and noEmitOnError', () => {
    const build = files.get('tsconfig.build.json')!;

    expect(build).toContain('"paths": {}');
    expect(build).toContain('"rootDir": "./src"');
    expect(build).toContain('"noEmit": false');
    expect(build).toContain('"noEmitOnError": true');
  });

  it('names no outDir in the type-check program, which cannot emit (#2409)', () => {
    // TypeScript 6 defaults an unset `rootDir` to the configuration's directory
    // once `outDir` is set, and the active `paths` block reaches the sibling
    // packages' sources: TS6059 on a program that writes nothing.
    for (const spec of [FULL, HEADLESS]) {
      expect(optionsOf(emit(spec).get('tsconfig.json')!)).not.toContain('"outDir"');
    }
  });

  it('declares outDir beside rootDir in every configuration that emits (#2409)', () => {
    for (const name of ['tsconfig.build.json', 'tsconfig.ui.json']) {
      const config = optionsOf(files.get(name)!);
      expect(config, name).toContain('"rootDir": "./src"');
      expect(config, name).toContain('"outDir": "./dist"');
    }
    expect(optionsOf(emit(HEADLESS).get('tsconfig.build.json')!)).toContain('"outDir": "./dist"');
  });

  it('keeps test files out of the emit and in the type-check (issue #81)', () => {
    // A test excluded from `tsconfig.json` is read by no `tsc` invocation, and
    // `vitest` strips types; a test compiled into `dist` imports `vitest`.
    for (const spec of [FULL, HEADLESS]) {
      const tree = emit(spec);
      expect(tree.get('tsconfig.json')).not.toMatch(/"exclude": \[[^\]]*\.test\.ts/);
      expect(tree.get('tsconfig.build.json')).toMatch(/"exclude": \[[^\]]*"src\/\*\*\/\*\.test\.ts"/);
    }
    // `exclude` is replaced, not merged, so the emit restates the admin layer.
    expect(files.get('tsconfig.build.json')).toMatch(/"exclude": \[[^\]]*"src\/admin\/\*\*\/\*"/);
    expect(emit(HEADLESS).get('tsconfig.build.json')).not.toContain('src/admin');
  });

  it('type-checks the UI tests and emits the UI layer without them', () => {
    const ui = files.get('tsconfig.ui.json')!;
    const uiBuild = files.get('tsconfig.ui.build.json')!;

    expect(ui).toMatch(/"exclude": \[[^\]]*"src\/\*\*\/\*\.test\.tsx"/);
    expect(uiBuild).toContain('"extends": "./tsconfig.ui.json"');
    expect(uiBuild).toMatch(/"exclude": \[[^\]]*"src\/\*\*\/\*\.test\.tsx"/);
    // Nothing but the exclusion: the `jsx`/`lib` pair is declared once.
    expect(uiBuild).not.toContain('"compilerOptions"');
  });
});
