/**
 * `endora new storefront` — the derivation, each rewrite, and every refusal.
 *
 * Two properties are asserted rather than the output being eyeballed, and they
 * are the two the command exists for:
 *
 *   * **the scaffold names nothing above its own directory.** Not "the seven
 *     declarations were rewritten" — the whole copy is re-analysed with the same
 *     derivation the command runs, and the answer has to be empty. A test
 *     asserting a count would go stale exactly as the roadmap's sentence did.
 *   * **an outward reference no rule classifies is a refusal**, with nothing
 *     written. That is what stops the first property from being achieved by a
 *     rule that quietly drops what it does not understand.
 *
 * Every fixture enters at the top of the analysis — a directory tree on disk, or
 * source text — never a value the command normally computes (issue #130).
 */
import { describe, expect, it } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { EnvironmentInput } from '@endora-commerce/contracts';

import { main } from '../src/bin/endora.js';
import { buildArgFlags, buildInputsFor } from '../src/lib/instance-build-inputs.js';
import { DECLARATION_FILE } from '../src/inputs/declaration.js';
import { resolveStorefrontSource, runNewStorefront } from '../src/new-storefront/index.js';
import { SUPERVISOR_SCRIPT } from '../src/new-storefront/dockerfile.js';
import {
  addressVariables,
  declaredVariablesOf,
  envExampleDeclarations,
  memberDirectories,
  outwardReferences,
  NoReferenceStorefrontError,
  resolveReference,
  StorefrontHostError,
  StorefrontInputError,
  workspaceRanges,
} from '../src/new-storefront/reference.js';
import {
  buildPackagedReference,
  planFromPackaged,
  readPackagedReference,
  snapshotBaselines,
  writePackagedReference,
  PACKAGED_REFERENCE_FILE,
} from '../src/new-storefront/packaged.js';
import {
  authKeys,
  installedScopes,
  normalizeRegistry,
  npmrcContent,
  TOKEN_VARIABLE,
} from '../src/new-storefront/npmrc.js';
import {
  cutForeignImports,
  cutForeignJsonPaths,
  packageManagerFor,
  planStorefront,
  rewriteManifest,
  publishedRange,
  UnclassifiedReferenceError,
} from '../src/new-storefront/rewrite.js';

const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));

/**
 * Enough to satisfy the fixture storefront's one required input, and this
 * repository's reference storefront's five.
 *
 * A test that supplied none would not be exercising the copy at all — it would
 * be exercising the refusal, which has its own cases below. Both records are
 * written out rather than derived from the declaration, deliberately: deriving
 * them would make every assertion here pass over a declaration that had lost
 * its required inputs, which is the one thing they must not do.
 */
const FIXTURE_INPUTS = { NEXT_PUBLIC_API_BASE_URL: 'https://api.example.com' };

const REFERENCE_INPUTS = {
  NEXT_PUBLIC_API_BASE_URL: 'https://api.example.com',
  BACKEND_BASE_URL: 'https://api.internal.example.com',
  NEXT_PUBLIC_SITE_URL: 'https://shop.example.com',
  NEXT_PUBLIC_SALES_CHANNEL_CODE: 'default',
  REVALIDATE_SECRET: 'a-secret-both-trees-share',
};

function temp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

/**
 * A minimal repository whose shape is the one the analysis reads: a workspace
 * file, a package with a version, and a Next application declaring it.
 *
 * It is a real tree because every refusal below is about a real tree — a
 * hand-built option record would enter the analysis below the thing under test.
 */
function fixtureRepo(options: {
  storefrontFiles: Record<string, string>;
  /** Files at the repository root, beside `tsconfig.base.json` — a configuration the storefront extends. */
  rootFiles?: Record<string, string>;
}): string {
  const root = temp('endora-sf-fixture-');
  writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - shop\n  - packages/*\n');
  // The checkout's own `packageManager`, which the scaffold copies rather than
  // invents (FR-023). A fixture without it is the refusal, asserted below.
  writeFileSync(
    join(root, 'package.json'),
    `${JSON.stringify({ name: 'fixture-root', private: true, packageManager: 'pnpm@9.15.0' }, null, 2)}\n`,
  );
  mkdirSync(join(root, 'packages', 'contracts'), { recursive: true });
  writeFileSync(
    join(root, 'packages', 'contracts', 'package.json'),
    JSON.stringify({ name: '@acme/contracts', version: '1.4.2', private: true }, null, 2),
  );
  mkdirSync(join(root, 'shop'), { recursive: true });
  // Every reference storefront declares what it needs from its environment
  // (feature 117, FR-001), so every fixture reference storefront does too: the
  // command loads it before it writes anything, and a fixture without one would
  // be testing the copy against a tree no client will ever hold. A caller that
  // supplies its own overrides this.
  const storefrontFiles = {
    [DECLARATION_FILE]: FIXTURE_DECLARATION,
    ...options.storefrontFiles,
  };
  for (const [path, content] of Object.entries(storefrontFiles)) {
    const absolute = join(root, 'shop', path);
    mkdirSync(join(absolute, '..'), { recursive: true });
    writeFileSync(absolute, content);
  }
  writeFileSync(join(root, 'tsconfig.base.json'), `${JSON.stringify({
    compilerOptions: {
      strict: true,
      paths: { '@acme/contracts': ['./packages/contracts/src/index.ts'] },
    },
  }, null, 2)}\n`);
  for (const [path, content] of Object.entries(options.rootFiles ?? {})) {
    writeFileSync(join(root, path), content);
  }
  // git is the copy population's author, so the fixture has to be a checkout.
  for (const args of [['init', '-q'], ['add', '-A'], ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'f']]) {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    // `spawnSync` reports a *missing binary* in `error`, not in `stderr` — which stays
    // `undefined` while `status` is `null`. Reading only `stderr` produced
    // `git init -q: undefined` in a container with no git, a message naming neither git nor
    // its absence and sending its reader to look at the fixture. Say which of the two it is.
    if (result.error) {
      throw new Error(`git ${args.join(' ')} could not run — is git installed? ${result.error.message}`);
    }
    if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  }
  return root;
}

/**
 * The fixture storefront's declaration: a required input, an optional one, and
 * an address that is the shop's own.
 *
 * The first two are the resolution's — the required one is what a refusal, a
 * prompt and a flag are asserted over, and the optional one is what proves R1.4
 * (an optional input is never prompted for).
 *
 * The third is the **discrimination**. `NEXT_PUBLIC_SITE_URL` is a URL and is
 * not the backend's address, so it is what separates the predicate that reads
 * `addressOf` from the one this replaced, which read *an absolute `http(s)` URL
 * in `.env.example`* and would sweep it in. Its own `.env.example` value below
 * is deliberately an absolute URL, so a regression to the value-shape rule is
 * red rather than invisible.
 */
const FIXTURE_DECLARATION = `export const STOREFRONT_ENVIRONMENT_INPUTS = [
  {
    name: 'NEXT_PUBLIC_API_BASE_URL',
    describes: { en: 'the backend address.', pl: 'adres backendu.' },
    requirement: { kind: 'required' },
    secret: false,
    generable: false,
    owner: { kind: 'application', application: 'storefront' },
    consumers: ['storefront'],
    addressOf: 'backend',
  },
  {
    name: 'NEXT_PUBLIC_APP_NAME',
    describes: { en: 'the shop name.', pl: 'nazwa sklepu.' },
    requirement: {
      kind: 'optional',
      without: { en: 'the shortcut carries a default name.', pl: 'skrot ma domyslna nazwe.' },
    },
    secret: false,
    generable: false,
    owner: { kind: 'application', application: 'storefront' },
    consumers: ['storefront'],
    addressOf: null,
  },
  {
    name: 'NEXT_PUBLIC_SITE_URL',
    describes: { en: 'the public address of this shop.', pl: 'publiczny adres sklepu.' },
    requirement: {
      kind: 'optional',
      without: { en: 'canonicals name the compiled-in origin.', pl: 'kanoniczne adresy sa domyslne.' },
    },
    secret: false,
    generable: false,
    owner: { kind: 'application', application: 'storefront' },
    consumers: ['storefront'],
    addressOf: 'storefront',
  },
];
`;

const MANIFEST = JSON.stringify(
  {
    name: 'shop',
    version: '0.0.0',
    private: true,
    scripts: { build: 'next build' },
    dependencies: { '@acme/contracts': 'workspace:*', next: '^15.0.0' },
    devDependencies: { '@acme/contracts': 'workspace:^' },
  },
  null,
  2,
);

describe('the reference storefront is derived, never named', () => {
  it('finds the one workspace member that is a Next application', () => {
    const root = fixtureRepo({
      storefrontFiles: { 'package.json': MANIFEST, 'app/page.tsx': 'export default () => null;\n' },
    });
    try {
      const reference = resolveReference(root);
      expect(reference.dir).toBe(join(root, 'shop'));
      // The declaration travels in the copy (feature 117, §R2.3), so it is part
      // of the reference's own population like every other file in it.
      expect([...reference.files].sort()).toEqual([
        'app/page.tsx',
        'environment-inputs.mjs',
        'package.json',
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses a checkout holding two Next applications rather than picking one', () => {
    const root = fixtureRepo({ storefrontFiles: { 'package.json': MANIFEST } });
    try {
      writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - shop\n  - shop2\n  - packages/*\n');
      mkdirSync(join(root, 'shop2'), { recursive: true });
      writeFileSync(join(root, 'shop2', 'package.json'), MANIFEST);
      expect(() => resolveReference(root)).toThrow(/more than one Next application/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses a directory that is not a checkout of this repository', () => {
    const outside = temp('endora-sf-outside-');
    try {
      expect(() => resolveReference(outside)).toThrow(StorefrontHostError);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('reads a `workspace:` range in every dependency field, not only `dependencies`', () => {
    const ranges = workspaceRanges(JSON.parse(MANIFEST) as Record<string, unknown>);
    expect(ranges.map((range) => `${range.field}:${range.declared}`)).toEqual([
      'dependencies:workspace:*',
      'devDependencies:workspace:^',
    ]);
  });
});

describe('rule 1 — a `workspace:` range becomes published semver', () => {
  it('applies pnpm\'s own publish semantics to the version the package declares', () => {
    expect(publishedRange('workspace:*', '1.4.2')).toBe('1.4.2');
    expect(publishedRange('workspace:^', '1.4.2')).toBe('^1.4.2');
    expect(publishedRange('workspace:~', '1.4.2')).toBe('~1.4.2');
    expect(publishedRange('workspace:>=1.0.0', '1.4.2')).toBe('>=1.0.0');
  });

  it('refuses a range naming a package no workspace member provides', async () => {
    const root = fixtureRepo({
      storefrontFiles: {
        'package.json': JSON.stringify({
          name: 'shop',
          version: '0.0.0',
          scripts: { build: 'next build' },
          dependencies: { '@acme/gone': 'workspace:*', next: '^15' },
        }),
      },
    });
    const target = join(temp('endora-sf-out-'), 'shop');
    try {
      await expect(runNewStorefront({ dir: target, cwd: root })).rejects.toThrow(
        /no workspace member of this checkout is called "@acme\/gone"/,
      );
      expect(existsSync(target)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('rule 2 — a configuration the storefront extends is vendored and made standalone', () => {
  it('drops a `paths` entry whose target leaves the scaffold, and keeps one that does not', () => {
    const cut = cutForeignJsonPaths(
      `${JSON.stringify({
        compilerOptions: {
          strict: true,
          paths: { '@pkg/*': ['./packages/pkg/src/*'], '@self/*': ['./shop/lib/*'] },
        },
      })}\n`,
      '/repo',
      '/repo/shop',
    );
    const parsed = JSON.parse(cut.text) as { compilerOptions: { paths: Record<string, string[]> } };
    expect(Object.keys(parsed.compilerOptions.paths)).toEqual(['@self/*']);
    expect(cut.dropped).toEqual(['paths."@pkg/*"']);
  });

  it('drops a foreign import and the bare call of what it bound', () => {
    const cut = cutForeignImports(
      [
        "import { defineConfig } from 'vitest/config';",
        "import { assertLocal } from './scripts/guard.js';",
        '',
        'assertLocal();',
        '',
        'export default defineConfig({});',
      ].join('\n'),
      '/repo',
      '/repo/shop',
    );
    expect(cut.dropped).toEqual(['./scripts/guard.js']);
    expect(cut.text).not.toContain('assertLocal');
    expect(cut.text).toContain('defineConfig({})');
  });

  it('refuses to vendor a configuration that uses the foreign binding in an expression', () => {
    expect(() =>
      cutForeignImports(
        [
          "import { rules } from './scripts/guard.js';",
          'export default { ...rules, name: "x" };',
        ].join('\n'),
        '/repo',
        '/repo/shop',
      ),
    ).toThrow(UnclassifiedReferenceError);
  });
});

/**
 * A vendored configuration resolves its bare imports against the SCAFFOLD's
 * manifest, not the one it was vendored from.
 *
 * In this repository the root `eslint.config.js` finds its parser and plugins in
 * the root manifest; vendored into a storefront, the same text finds them only
 * if the storefront's own manifest declares them. CLI 0.15.0 shipped a scaffold
 * whose vendored ESLint configuration imported four packages its manifest never
 * named, so `pnpm run lint` failed on a stranger's first install (S3).
 */
describe('rule 2 — a vendored configuration imports only what the scaffold declares', () => {
  const ROOT_ESLINT = [
    "import { join } from 'node:path';",
    '// A commented-out import is not an import: nothing resolves it.',
    "// import legacy from 'eslint-plugin-legacy';",
    "import tsParser from '@acme/eslint-parser';",
    "import plugin from 'eslint-plugin-acme/flat';",
    '',
    'export default [{ languageOptions: { parser: tsParser }, plugins: { acme: plugin }, x: join }];',
    '',
  ].join('\n');
  const STOREFRONT_ESLINT =
    "import rootConfig from '../eslint.config.base.js';\nexport default [...rootConfig];\n";

  function manifestDeclaring(devDependencies: Record<string, string>): string {
    return JSON.stringify(
      {
        name: 'shop',
        version: '0.0.0',
        scripts: { build: 'next build' },
        dependencies: { next: '^15.0.0' },
        devDependencies,
      },
      null,
      2,
    );
  }

  it('refuses a bare import the scaffold\'s manifest does not declare, and writes nothing', async () => {
    const root = fixtureRepo({
      rootFiles: { 'eslint.config.base.js': ROOT_ESLINT },
      storefrontFiles: {
        'package.json': manifestDeclaring({ '@acme/eslint-parser': '^1.0.0' }),
        'eslint.config.js': STOREFRONT_ESLINT,
      },
    });
    const target = join(temp('endora-sf-out-'), 'shop');
    try {
      const run = runNewStorefront({ dir: target, cwd: root, inputs: FIXTURE_INPUTS });
      await expect(run).rejects.toThrow(StorefrontInputError);
      // Names the package — the subpath is reduced to it — and not the one that is declared.
      await expect(run).rejects.toThrow(/"eslint-plugin-acme"/);
      await expect(run).rejects.not.toThrow(/"@acme\/eslint-parser"/);
      expect(existsSync(target)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('vendors the configuration once every bare import it makes is declared, in any field', async () => {
    const root = fixtureRepo({
      rootFiles: { 'eslint.config.base.js': ROOT_ESLINT },
      storefrontFiles: {
        'package.json': manifestDeclaring({
          '@acme/eslint-parser': '^1.0.0',
          'eslint-plugin-acme': '^2.0.0',
        }),
        'eslint.config.js': STOREFRONT_ESLINT,
      },
    });
    const target = join(temp('endora-sf-out-'), 'shop');
    try {
      await runNewStorefront({ dir: target, cwd: root, inputs: FIXTURE_INPUTS });
      expect(readFileSync(join(target, 'eslint.config.js'), 'utf8')).toContain(
        "from './eslint.config.base.js'",
      );
      expect(readFileSync(join(target, 'eslint.config.base.js'), 'utf8')).toContain(
        "from 'eslint-plugin-acme/flat'",
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('the plan writes each path once', () => {
  it('vendors a configuration under a distinct name when the storefront has a file with its name', async () => {
    const root = fixtureRepo({
      rootFiles: { 'eslint.config.js': 'export default [];\n' },
      storefrontFiles: {
        'package.json': MANIFEST,
        'eslint.config.js':
          "import rootConfig from '../eslint.config.js';\nexport default [...rootConfig, { rules: {} }];\n",
      },
    });
    const target = join(temp('endora-sf-out-'), 'shop');
    try {
      await runNewStorefront({ dir: target, cwd: root, inputs: FIXTURE_INPUTS });
      expect(readFileSync(join(target, 'eslint.config.js'), 'utf8')).toBe(
        "import rootConfig from './eslint.config.base.js';\nexport default [...rootConfig, { rules: {} }];\n",
      );
      expect(readFileSync(join(target, 'eslint.config.base.js'), 'utf8')).toBe('export default [];\n');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses a plan that would write one path twice, and writes nothing', async () => {
    // A storefront carrying its own `.npmrc`, asked for a registry: the copy and
    // the rendered file land on one path, and whichever is written last wins.
    const root = fixtureRepo({
      storefrontFiles: { 'package.json': MANIFEST, '.npmrc': 'engine-strict=true\n' },
    });
    const target = join(temp('endora-sf-out-'), 'shop');
    try {
      await expect(
        runNewStorefront({
          dir: target,
          cwd: root,
          inputs: FIXTURE_INPUTS,
          registry: 'https://registry.example.com/npm/',
        }),
      ).rejects.toThrow(/\.npmrc/);
      expect(existsSync(target)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('rule 4 — an outward reference no rule classifies is a refusal', () => {
  it('refuses an application file reaching above the storefront, and writes nothing', async () => {
    const root = fixtureRepo({
      storefrontFiles: {
        'package.json': MANIFEST,
        'app/page.tsx': "import { thing } from '../../shared/thing.js';\nexport default thing;\n",
      },
    });
    const target = join(temp('endora-sf-out-'), 'shop');
    try {
      await expect(runNewStorefront({ dir: target, cwd: root })).rejects.toThrow(
        UnclassifiedReferenceError,
      );
      expect(existsSync(target)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses a test file when the application declares no test configuration to place it', async () => {
    // Fail closed: "I could not tell whether this is a test" must not read as
    // "it is one", or a file that genuinely reaches into the platform
    // repository is dropped out of the client's storefront in silence.
    const root = fixtureRepo({
      storefrontFiles: {
        'package.json': MANIFEST,
        'test/repo-shape.test.ts': "import { scan } from '../../scripts/scan.js';\nscan();\n",
      },
    });
    const target = join(temp('endora-sf-out-'), 'shop');
    try {
      await expect(runNewStorefront({ dir: target, cwd: root })).rejects.toThrow(
        UnclassifiedReferenceError,
      );
      expect(existsSync(target)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('omits a test file whose reach cannot be made standalone, and says so', async () => {
    const root = fixtureRepo({
      storefrontFiles: {
        'package.json': MANIFEST,
        'app/page.tsx': 'export default () => null;\n',
        'vitest.config.mts': "export default { test: { include: ['test/**/*.test.ts'] } };\n",
        'test/repo-shape.test.ts': "import { scan } from '../../scripts/scan.js';\nscan();\n",
      },
    });
    const target = join(temp('endora-sf-out-'), 'shop');
    try {
      const result = await runNewStorefront({ dir: target, cwd: root, inputs: FIXTURE_INPUTS });
      expect(result.plan.omitted.map((entry) => entry.path)).toEqual(['test/repo-shape.test.ts']);
      expect(existsSync(join(target, 'test/repo-shape.test.ts'))).toBe(false);
      expect(existsSync(join(target, 'app/page.tsx'))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('the registry — an `.npmrc` the scaffold writes only when it is asked', () => {
  it('appends the trailing slash GitLab\'s own troubleshooting requires', () => {
    // R3.2: `//host/api/v4/packages/npm` without it is the documented
    // incorrect form, and it fails at the client's install rather than here.
    expect(normalizeRegistry('https://gitlab.example.com/api/v4/packages/npm')).toBe(
      'https://gitlab.example.com/api/v4/packages/npm/',
    );
    expect(normalizeRegistry(' https://gitlab.example.com/api/v4/packages/npm/ ')).toBe(
      'https://gitlab.example.com/api/v4/packages/npm/',
    );
  });

  it('refuses a registry carrying its own credentials — the one shape that would commit a secret', () => {
    expect(() => normalizeRegistry('https://ci:glpat-secret@gitlab.example.com/npm/')).toThrow(
      /holds no secret by construction/,
    );
  });

  it('refuses a blank value, a non-URL, a scheme npm cannot fetch, and a query', () => {
    expect(() => normalizeRegistry('   ')).toThrow(/omit the flag entirely/);
    expect(() => normalizeRegistry('gitlab.example.com/npm/')).toThrow(/not an absolute URL/);
    expect(() => normalizeRegistry('ftp://gitlab.example.com/npm/')).toThrow(/"ftp:" scheme/);
    expect(() => normalizeRegistry('https://gitlab.example.com/npm/?token=x')).toThrow(
      /query or a fragment/,
    );
  });

  it('names one registry line per scope, and the auth lines the endpoint and its host need', () => {
    const text = npmrcContent('https://gitlab.example.com/api/v4/packages/npm', [
      '@acme',
      '@other',
    ]);
    expect(text).toContain('@acme:registry=https://gitlab.example.com/api/v4/packages/npm/');
    expect(text).toContain('@other:registry=https://gitlab.example.com/api/v4/packages/npm/');
    expect(text).toContain(
      `//gitlab.example.com/api/v4/packages/npm/:_authToken=\${${TOKEN_VARIABLE}}`,
    );
    // The tarball a packument names is on the owning project's path, which the
    // endpoint key does not cover — `npmrc-auth-effect.test.ts` measures the
    // install this is the shape of.
    expect(text).toContain(`//gitlab.example.com/:_authToken=\${${TOKEN_VARIABLE}}`);
    // Two keys, not two per scope: a credential is a property of the endpoint.
    expect(text.match(/_authToken/g)).toHaveLength(2);
  });

  it('derives both keys from the endpoint, and writes one line when they are the same', () => {
    expect(authKeys('https://gitlab.example.com/api/v4/packages/npm')).toEqual([
      '//gitlab.example.com/api/v4/packages/npm/',
      '//gitlab.example.com/',
    ]);
    // A group endpoint is a different path and the same host.
    expect(authKeys('https://gitlab.example.com/api/v4/groups/7/-/packages/npm/')).toEqual([
      '//gitlab.example.com/api/v4/groups/7/-/packages/npm/',
      '//gitlab.example.com/',
    ]);
    // The port is part of the key, so a registry on one is not authenticated by
    // a line naming the bare host.
    expect(authKeys('https://npm.example.com:8443/api/v4/packages/npm/')).toEqual([
      '//npm.example.com:8443/api/v4/packages/npm/',
      '//npm.example.com:8443/',
    ]);
    // A registry at the root of its host: the two keys coincide, and a
    // duplicated line would read as though it said something.
    expect(authKeys('https://npm.example.com/')).toEqual(['//npm.example.com/']);
    expect(
      npmrcContent('https://npm.example.com/', ['@acme']).match(/_authToken/g),
    ).toHaveLength(1);
  });

  it('refuses a registry for a storefront that declares no scoped workspace dependency', () => {
    // An `.npmrc` naming no scope sends every fetch to the default registry
    // while reading as though it configured something.
    expect(() => npmrcContent('https://gitlab.example.com/npm/', [])).toThrow(
      /configures nothing/,
    );
  });

  it('derives the scopes from the ranges the storefront installs, in every field', () => {
    expect(
      installedScopes({
        dependencies: { '@other/ui': 'workspace:^', next: '^15.0.0' },
        devDependencies: { '@acme/contracts': 'workspace:*', typescript: '^5' },
      }),
    ).toEqual(['@acme', '@other']);
    expect(installedScopes({ dependencies: { next: '^15.0.0' } })).toEqual([]);
  });

  it('writes the file for --registry and no file without it, and never a token value', async () => {
    const root = fixtureRepo({
      storefrontFiles: { 'package.json': MANIFEST, 'app/page.tsx': 'export default () => null;\n' },
    });
    const plain = join(temp('endora-sf-plain-'), 'shop');
    const scoped = join(temp('endora-sf-scoped-'), 'shop');
    try {
      const bare = await runNewStorefront({ dir: plain, cwd: root, inputs: FIXTURE_INPUTS });
      expect(existsSync(join(plain, '.npmrc'))).toBe(false);
      expect(bare.plan.registry).toBeNull();

      const withRegistry = await runNewStorefront({
        dir: scoped,
        cwd: root,
        inputs: FIXTURE_INPUTS,
        registry: 'https://gitlab.example.com/api/v4/packages/npm',
      });
      const text = readFileSync(join(scoped, '.npmrc'), 'utf8');
      expect(text).toContain('@acme:registry=https://gitlab.example.com/api/v4/packages/npm/');
      expect(text).toContain(`\${${TOKEN_VARIABLE}}`);
      expect(withRegistry.plan.registry).toBe('https://gitlab.example.com/api/v4/packages/npm/');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('tells its reader about the registry it wrote, and never about tarballs', async () => {
    const root = fixtureRepo({
      storefrontFiles: { 'package.json': MANIFEST, 'app/page.tsx': 'export default () => null;\n' },
    });
    const target = join(temp('endora-sf-steps-'), 'shop');
    try {
      const result = await runNewStorefront({
        dir: target,
        cwd: root,
        dryRun: true,
        registry: 'https://gitlab.example.com/api/v4/packages/npm/',
      });
      const steps = result.nextSteps.join('\n');
      expect(steps).toContain('https://gitlab.example.com/api/v4/packages/npm/');
      expect(steps).toContain(TOKEN_VARIABLE);
      // The instruction publication made wrong. It named `pnpm pack` and a
      // `pnpm.overrides` entry, in a copy the client owns outright and nobody
      // comes back to correct.
      expect(steps).not.toContain('pnpm.overrides');
      expect(steps).not.toContain('tarball');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('the scaffolded manifest declares `packageManager`', () => {
  it('prefers the storefront\'s own declaration to the repository root\'s', () => {
    const reference = {
      repoRoot: '/repo',
      dir: '/repo/shop',
      files: [],
      manifest: { packageManager: 'npm@11.16.0' },
    };
    expect(packageManagerFor(reference)).toBe('npm@11.16.0');
  });

  it('falls back to the checkout\'s root, and lands in the written manifest', async () => {
    const root = fixtureRepo({
      storefrontFiles: { 'package.json': MANIFEST, 'app/page.tsx': 'export default () => null;\n' },
    });
    const target = join(temp('endora-sf-pm-'), 'shop');
    try {
      await runNewStorefront({ dir: target, cwd: root, inputs: FIXTURE_INPUTS });
      const written = JSON.parse(readFileSync(join(target, 'package.json'), 'utf8')) as {
        packageManager?: string;
      };
      expect(written.packageManager).toBe('pnpm@9.15.0');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses a checkout that declares none rather than inventing one', async () => {
    const root = fixtureRepo({
      storefrontFiles: { 'package.json': MANIFEST, 'app/page.tsx': 'export default () => null;\n' },
    });
    const target = join(temp('endora-sf-nopm-'), 'shop');
    try {
      rmSync(join(root, 'package.json'));
      await expect(runNewStorefront({ dir: target, cwd: root })).rejects.toThrow(
        /declares `packageManager`/,
      );
      expect(existsSync(target)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses a value corepack would not resolve', () => {
    expect(() =>
      packageManagerFor({
        repoRoot: '/repo',
        dir: '/repo/shop',
        files: [],
        manifest: { packageManager: 'pnpm' },
      }),
    ).toThrow(/corepack resolves/);
  });
});

describe('the scaffold names nothing above its own directory', () => {
  it('leaves no outward reference in a copy of this repository\'s own storefront', async () => {
    const parent = temp('endora-sf-real-');
    const target = join(parent, 'shop');
    try {
      const result = await runNewStorefront({ dir: target, cwd: REPO_ROOT, inputs: REFERENCE_INPUTS });
      // The same derivation the command runs, re-applied to what it wrote.
      const copied = {
        repoRoot: parent,
        dir: target,
        files: result.plan.files.map((file) => file.path),
        manifest: JSON.parse(readFileSync(join(target, 'package.json'), 'utf8')) as Record<
          string,
          unknown
        >,
      };
      expect(outwardReferences(copied)).toEqual([]);
      expect(workspaceRanges(copied.manifest)).toEqual([]);
      // And the rewrites really happened, rather than the population being empty.
      expect(result.plan.ranges.length).toBeGreaterThan(0);
      expect(result.plan.rewrites.length).toBeGreaterThan(0);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  }, 120_000);

  /**
   * `specs/141-module-block-renderers/` T14 — the scaffold carries the
   * storefront's block registry: the discovery and the generator, the composer,
   * the two generated artefacts, and `local-blocks.tsx`, which is the client's
   * own from the first commit and which nothing regenerates.
   */
  it('carries the Page Builder block registry, and blocks:generate runs clean in the copy', async () => {
    const parent = temp('endora-sf-blocks-');
    const target = join(parent, 'shop');
    try {
      await runNewStorefront({ dir: target, cwd: REPO_ROOT, inputs: REFERENCE_INPUTS });
      for (const file of [
        'scripts/block-discovery.mjs',
        'scripts/generate-blocks.mjs',
        'lib/page-builder/config.ts',
        'lib/page-builder/presence.ts',
        'lib/page-builder/local-blocks.tsx',
        'lib/page-builder/blocks.generated.ts',
        'app/blocks.generated.css',
      ]) {
        expect(existsSync(join(target, file)), file).toBe(true);
      }
      const manifest = JSON.parse(readFileSync(join(target, 'package.json'), 'utf8')) as {
        scripts: Record<string, string>;
      };
      expect(manifest.scripts['blocks:generate']).toBe('node scripts/generate-blocks.mjs');
      expect(manifest.scripts['dev']).toContain('pnpm run blocks:generate');
      expect(manifest.scripts['build']).toContain('pnpm run blocks:generate');
      // Written empty, and the client's: no banner telling them not to edit it.
      const local = readFileSync(join(target, 'lib/page-builder/local-blocks.tsx'), 'utf8');
      expect(local).toContain('export const localBlocks');
      expect(local).not.toContain('GENERATED');

      // The generator, as the copy's owner runs it. An install with no module
      // package is the state a fresh scaffold is in.
      const committed = readFileSync(join(target, 'lib/page-builder/blocks.generated.ts'), 'utf8');
      mkdirSync(join(target, 'node_modules'), { recursive: true });
      const run = spawnSync(process.execPath, [join(target, 'scripts', 'generate-blocks.mjs')], {
        encoding: 'utf8',
        cwd: target,
      });
      expect(run.status, `${run.stdout}${run.stderr}`).toBe(0);
      expect(run.stdout).toContain('[blocks:generate] wrote: modules=0');
      expect(readFileSync(join(target, 'lib/page-builder/blocks.generated.ts'), 'utf8')).toBe(
        committed,
      );
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  }, 120_000);

  /**
   * S3, against this repository's own storefront rather than a fixture: every
   * package a vendored configuration imports by name is one the scaffold's
   * manifest declares, and so is the tool its `lint` script runs. The fixture
   * cases above prove the refusal; this one proves the reference is repaired.
   */
  it('declares every package a vendored configuration imports, and the linter it runs', () => {
    const reference = resolveReference(REPO_ROOT);
    const plan = planStorefront(reference, memberDirectories(reference.repoRoot), '/tmp/a');
    const manifestFile = plan.files.find((file) => file.path === 'package.json');
    const manifest = JSON.parse(manifestFile!.content!) as Record<string, unknown>;
    const declared = new Set(
      ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'].flatMap(
        (field) => Object.keys((manifest[field] as Record<string, string> | undefined) ?? {}),
      ),
    );
    const vendored = plan.files.filter((file) => file.note?.startsWith('vendored from') === true);
    expect(vendored.map((file) => file.path)).toContain('eslint.config.base.js');
    const imported = new Set<string>();
    for (const file of vendored) {
      for (const line of file.content!.split('\n')) {
        const match = /^\s*import\s[^'"]*?from\s*['"]([^'"]+)['"]/.exec(line);
        if (match === null || match[1]!.startsWith('.') || match[1]!.startsWith('node:')) continue;
        const parts = match[1]!.split('/');
        imported.add(match[1]!.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!);
      }
    }
    expect(imported.size).toBeGreaterThan(0);
    expect([...imported].filter((name) => !declared.has(name)).sort()).toEqual([]);
    expect((manifest['scripts'] as Record<string, string>)['lint']).toMatch(/^eslint\s/);
    expect(declared.has('eslint')).toBe(true);
  }, 120_000);

  /**
   * The storefront's own `eslint.config.js` extends `../eslint.config.js`, a file
   * with the same name. CLI 0.15.0 vendored the root one as `eslint.config.js`
   * too, so the plan held two files at one path: the vendored root config was
   * written last and replaced the storefront's own (its Next plugin and naming
   * overrides), and the rewritten import named the file it was in.
   */
  it('keeps the storefront\'s own eslint.config.js and vendors the base beside it', () => {
    const reference = resolveReference(REPO_ROOT);
    const plan = planStorefront(reference, memberDirectories(reference.repoRoot), '/tmp/a');
    const paths = plan.files.map((file) => file.path);
    expect(paths.filter((path, index) => paths.indexOf(path) !== index)).toEqual([]);

    const own = plan.files.find((file) => file.path === 'eslint.config.js');
    expect(own?.source).toBe(join(reference.dir, 'eslint.config.js'));
    expect(own!.content).toContain("from '@next/eslint-plugin-next'");
    expect(own!.content).toContain("'@typescript-eslint/naming-convention'");
    const base = /import rootConfig from '\.\/([^']+)'/.exec(own!.content!);
    expect(base?.[1]).toBeDefined();
    expect(base![1]).not.toBe('eslint.config.js');

    const vendored = plan.files.find((file) => file.path === base![1]);
    expect(vendored?.note).toMatch(/^vendored from eslint\.config\.js/);
    expect(vendored!.content).toContain("from '@typescript-eslint/parser'");
  }, 120_000);

  it('plans the same thing twice from the same tree', () => {
    const reference = resolveReference(REPO_ROOT);
    const members = memberDirectories(reference.repoRoot);
    const first = planStorefront(reference, members, '/tmp/a');
    const second = planStorefront(reference, members, '/tmp/a');
    expect(first.files.map((file) => file.path)).toEqual(second.files.map((file) => file.path));
    expect(first.ranges).toEqual(second.ranges);
  }, 120_000);
});

/**
 * The scaffolded storefront's `Dockerfile` builds in the scaffolded tree (136 plan
 * W7.4, D-274 clause 6; `layer-independence.md` R3.8).
 *
 * It used to be `storefront/Dockerfile` copied byte for byte, and that file builds
 * from **this repository's root**: its first stage runs
 * `scripts/collect-workspace-manifests.sh` and a later one copies `packages/`, and
 * neither exists in a scaffolded tree — measured on 2026-09-28, `docker build` of
 * a fresh scaffold stopped at `cannot open scripts/collect-workspace-manifests.sh`.
 * So it is rendered now, and what is asserted is the property rather than a
 * text: every path a `COPY` reads from the build context is a file the scaffold
 * writes, and the build arguments are the declaration's own.
 */
describe('the scaffolded Dockerfile builds in the scaffolded tree', () => {
  /** Every `COPY` source read from the build context — `--from=<stage>` reads an image. */
  function contextCopySources(dockerfile: string): readonly string[] {
    return dockerfile
      .split('\n')
      .filter((line) => /^COPY\s/.test(line) && !/\s--from=/.test(line))
      .flatMap((line) => {
        const words = line.replace(/^COPY\s+/, '').split(/\s+/).filter((word) => !word.startsWith('--'));
        return words.slice(0, -1);
      });
  }

  function planned(registry?: string): ReturnType<typeof planStorefront> {
    const reference = resolveReference(REPO_ROOT);
    return planStorefront(
      reference,
      memberDirectories(reference.repoRoot),
      '/tmp/a',
      registry === undefined ? {} : { registry },
    );
  }

  function fileOf(plan: ReturnType<typeof planStorefront>, path: string): string {
    const file = plan.files.find((entry) => entry.path === path);
    expect(file, `${path} is not in the plan`).toBeDefined();
    expect(file!.content, `${path} is copied, not rendered`).not.toBeNull();
    return file!.content!;
  }

  for (const registry of [undefined, 'https://registry.example.com/api/v4/packages/npm/']) {
    it(`every COPY source is in the scaffolded tree (${registry === undefined ? 'public' : 'private'} registry)`, () => {
      const plan = planned(registry);
      const written = new Set(plan.files.map((file) => file.path));
      const sources = contextCopySources(fileOf(plan, 'Dockerfile'));
      expect(sources.length).toBeGreaterThan(0);
      // `pnpm-lock.yaml` is the one source no scaffold can write: the client's first
      // step, `pnpm install`, resolves it, and `--frozen-lockfile` is what makes the
      // image build from the versions they committed. So it is admitted only while
      // the copy does not ignore it.
      const missing = sources.filter(
        (source) => source !== '.' && source !== './' && source !== 'pnpm-lock.yaml' && !written.has(source),
      );
      expect(missing).toEqual([]);
      const gitignore = plan.files.find((file) => file.path === '.gitignore');
      const ignored = gitignore?.content ?? readFileSync(gitignore!.source!, 'utf8');
      expect(ignored).not.toMatch(/^\/?pnpm-lock\.yaml$/m);
      if (registry !== undefined) expect(sources).toContain('.npmrc');
    });
  }

  it('declares exactly the build arguments the declaration emits for the storefront', () => {
    const dockerfile = fileOf(planned(), 'Dockerfile');
    const declared = [...dockerfile.matchAll(/^ARG (\w+)/gm)].map((match) => match[1]!);
    expect(declared).toEqual(buildInputsFor('storefront').map(({ consumer }) => consumer.buildArg));
    const passed = [...dockerfile.matchAll(/--build-arg [^\s\\]+(?:="[^"]*")?/g)].map(
      (match) => match[0]!,
    );
    expect(passed).toEqual([...buildArgFlags('storefront')]);
  });

  /**
   * Issue #152: the image's command is the supervising parent, which the run
   * stage copies out of the build stage — so it has to be a file the scaffold
   * writes, or the image builds and the container cannot start.
   */
  it('runs the supervising parent the scaffold writes, with the standalone server as its child', () => {
    const plan = planned();
    const dockerfile = fileOf(plan, 'Dockerfile');
    expect(plan.files.map((file) => file.path)).toContain(SUPERVISOR_SCRIPT);
    expect(dockerfile).toContain(
      `COPY --from=build /app/storefront/${SUPERVISOR_SCRIPT} ./storefront/${SUPERVISOR_SCRIPT}\n`,
    );
    const commands = dockerfile.split('\n').filter((line) => /^CMD\s/.test(line));
    expect(commands).toEqual([`CMD ["node", "storefront/${SUPERVISOR_SCRIPT}", "storefront/server.js"]`]);
    // The reference image runs the same command, so the two cannot drift apart.
    const reference = readFileSync(join(REPO_ROOT, 'storefront', 'Dockerfile'), 'utf8');
    expect(reference.split('\n').filter((line) => /^CMD\s/.test(line))).toEqual(commands);
  });

  it('runs the server as the image\'s `node` user, which owns what Next.js writes at run time', () => {
    const dockerfile = fileOf(planned(), 'Dockerfile');
    const run = dockerfile
      .slice(dockerfile.indexOf('FROM base AS run'))
      .split('\n')
      .filter((line) => line !== '' && !line.startsWith('#'));
    expect(run.filter((line) => line.startsWith('USER '))).toEqual(['USER node']);
    expect(run.indexOf('USER node')).toBeLessThan(run.findIndex((line) => line.startsWith('CMD ')));
    // The standalone server writes its cache under `.next`, so that tree is the user's.
    for (const tree of ['/app/storefront/.next/standalone', '/app/storefront/.next/static']) {
      const copy = run.find((line) => line.includes(`--from=build ${tree}`) || line.includes(tree));
      expect(copy, `the run stage copies ${tree}`).toBeDefined();
      expect(copy).toContain('--chown=node:node');
    }
    // The reference image does the same, so the two cannot drift apart.
    const reference = readFileSync(join(REPO_ROOT, 'storefront', 'Dockerfile'), 'utf8');
    expect(reference.split('\n').filter((line) => /^USER\s/.test(line))).toEqual(['USER node']);
  });

  it('keeps the environment file and installed trees out of the build context', () => {
    const ignore = fileOf(planned(), '.dockerignore').split('\n');
    // `.env` holds this storefront's REVALIDATE_SECRET: in the context, it would be in the image.
    expect(ignore).toEqual(expect.arrayContaining(['.env', '**/node_modules', '**/.next']));
  });
});

/**
 * A scaffolded storefront is its own repository, so its `.gitignore` has to keep
 * `.env` out of it.
 *
 * The reference storefront's `.gitignore` was written for a directory inside this
 * repository, whose root file covers `.env` and the installed trees; copied
 * unchanged it covered none of them, while the same run wrote `REVALIDATE_SECRET`
 * — the bearer token of the public `app/api/revalidate` route — into `.env`, and
 * the client's first `git add .` committed it. Asserted through git itself rather
 * than by reading the file's lines: what matters is what git would stage.
 */
describe('the scaffolded storefront keeps its secrets out of git', () => {
  function git(cwd: string, ...args: string[]): ReturnType<typeof spawnSync> {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
    if (result.error) throw new Error(`git ${args.join(' ')} could not run: ${result.error.message}`);
    return result;
  }

  it('ignores `.env`, local env files, installed and built trees, and never stages `.env`', async () => {
    const parent = temp('endora-sf-gitignore-');
    const target = join(parent, 'shop');
    try {
      await runNewStorefront({ dir: target, cwd: REPO_ROOT, inputs: REFERENCE_INPUTS });
      // The secret really is on disk, so the assertions below are about a real hazard.
      expect(readFileSync(join(target, '.env'), 'utf8')).toContain('REVALIDATE_SECRET=');
      // The cookie key is the storefront's own and two correct values are
      // interchangeable, so the run generates one rather than asking for it.
      const cookieKey = /^STOREFRONT_COOKIE_SECRET=(.*)$/m.exec(readFileSync(join(target, '.env'), 'utf8'))?.[1] ?? '';
      expect(Buffer.byteLength(cookieKey, 'utf8')).toBeGreaterThanOrEqual(32);
      expect(cookieKey.startsWith('change-me')).toBe(false);
      expect(git(target, 'init', '-q').status).toBe(0);

      const probes = ['.env', '.env.local', 'node_modules/x', '.next/x', 'tsconfig.tsbuildinfo'];
      const checked = git(target, 'check-ignore', '--no-index', ...probes);
      expect(String(checked.stdout).split('\n').filter(Boolean)).toEqual(probes);
      // And what the client must commit stays visible.
      expect(git(target, 'check-ignore', '-q', '--no-index', '.env.example').status).toBe(1);

      const status = git(target, 'status', '--porcelain', '--untracked-files=all');
      expect(status.status).toBe(0);
      const listed = String(status.stdout).split('\n').filter(Boolean).map((line) => line.slice(3));
      expect(listed.length).toBeGreaterThan(0);
      expect(listed).not.toContain('.env');
      expect(listed).toContain('.gitignore');
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  }, 120_000);

  it('carries the workspace root\'s `pnpm.peerDependencyRules`, which pnpm reads from a root alone', () => {
    // The checkout lints with eslint 10 and `eslint-plugin-jsx-a11y`, whose
    // newest release still declares a peer that stops at 9, and says so at its
    // root. A scaffolded storefront is its own root: without the rule its first
    // install printed "Issues with peer dependencies found".
    const reference = resolveReference(REPO_ROOT);
    const root = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as {
      pnpm: { peerDependencyRules: unknown };
    };
    expect(root.pnpm.peerDependencyRules).toEqual({
      allowedVersions: { 'eslint-plugin-jsx-a11y>eslint': '10' },
    });
    const manifest = JSON.parse(rewriteManifest(reference, memberDirectories(reference.repoRoot)).text) as {
      pnpm?: { peerDependencyRules?: unknown };
    };
    expect(manifest.pnpm?.peerDependencyRules).toEqual(root.pnpm.peerDependencyRules);
  });

  it('carries a README: what it is, its values, and how it is run', () => {
    // A scaffolded storefront had `THEMING.md` and nothing that said how to
    // start it or which of its values are baked in at build time.
    const reference = resolveReference(REPO_ROOT);
    const plan = planStorefront(reference, memberDirectories(reference.repoRoot), '/tmp/a');
    const readme = plan.files.find((file) => file.path === 'README.md');
    expect(readme, 'README.md is not in the plan').toBeDefined();
    const text = readFileSync(join(reference.dir, 'README.md'), 'utf8');
    for (const named of ['NEXT_PUBLIC_API_BASE_URL', 'BACKEND_BASE_URL', 'REVALIDATE_SECRET', 'PORT', 'pnpm run dev', 'pnpm run build && pnpm run start', 'THEMING.md']) {
      expect(text, named).toContain(named);
    }
    // Every script it names is one the manifest declares.
    const scripts = (reference.manifest['scripts'] ?? {}) as Record<string, string>;
    for (const [, script] of text.matchAll(/pnpm run ([a-z:]+)/g)) expect(scripts[script!], script).toBeTypeOf('string');
  });

  it('reports no rewrite in a file it omits', () => {
    // A file left out is not written, so the report naming a rewrite inside it
    // contradicted itself: a test had a glob retargeted and was then omitted for
    // the script it imports.
    const root = fixtureRepo({
      storefrontFiles: {
        'package.json': MANIFEST,
        'app/page.tsx': 'export default () => null;\n',
        'vitest.config.mts': "export default { test: { include: ['test/**/*.test.ts'] } };\n",
        'test/repo-shape.test.ts':
          "import { scan } from '../../scripts/scan.js';\n// @source '../../packages/**'\nscan();\n",
        'test/kept.test.ts': "// @source '../../packages/**'\nexport {};\n",
      },
    });
    try {
      for (const repoRoot of [root, REPO_ROOT]) {
        const reference = resolveReference(repoRoot);
        const plan = planStorefront(reference, memberDirectories(reference.repoRoot), '/tmp/a');
        const omitted = new Set(plan.omitted.map((entry) => entry.path));
        if (repoRoot === root) expect([...omitted]).toEqual(['test/repo-shape.test.ts']);
        expect(plan.rewrites.length).toBeGreaterThan(0);
        expect(plan.rewrites.filter((rewrite) => omitted.has(rewrite.file)).map((rewrite) => rewrite.file)).toEqual([]);
        // And every rewrite it does report is in a file it writes.
        const written = new Set(plan.files.map((file) => file.path));
        expect(plan.rewrites.filter((rewrite) => !written.has(rewrite.file)).map((rewrite) => rewrite.file)).toEqual([]);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('leaves out no file of the reference storefront (issue #3234)', () => {
    // A test there that imports a file from outside `storefront/` would be left out of every shop.
    const reference = resolveReference(REPO_ROOT);
    const plan = planStorefront(reference, memberDirectories(reference.repoRoot), '/tmp/a');
    expect(plan.omitted).toEqual([]);
  });

  it('keeps every entry of the reference storefront\'s own `.gitignore`', () => {
    const reference = resolveReference(REPO_ROOT);
    const plan = planStorefront(reference, memberDirectories(reference.repoRoot), '/tmp/a');
    const file = plan.files.find((entry) => entry.path === '.gitignore');
    expect(file?.content, '.gitignore is copied, not rendered').toBeTypeOf('string');
    const entries = (text: string): string[] =>
      text.split('\n').map((line) => line.trim()).filter((line) => line !== '' && !line.startsWith('#'));
    const own = entries(readFileSync(join(reference.dir, '.gitignore'), 'utf8'));
    expect(own.length).toBeGreaterThan(0);
    expect(entries(file!.content!)).toEqual(expect.arrayContaining(own));
  });
});

describe('the argv layer', () => {
  it('refuses a target directory that exists and is not empty, exit 1, writing nothing', async () => {
    const target = temp('endora-sf-occupied-');
    writeFileSync(join(target, 'keep.txt'), 'mine\n');
    try {
      await expect(runNewStorefront({ dir: target, cwd: REPO_ROOT })).rejects.toThrow(
        StorefrontInputError,
      );
      expect(readFileSync(join(target, 'keep.txt'), 'utf8')).toBe('mine\n');
    } finally {
      rmSync(target, { recursive: true, force: true });
    }
  });

  it('refuses a target inside the reference storefront', async () => {
    const reference = resolveReference(REPO_ROOT);
    await expect(
      runNewStorefront({ dir: join(reference.dir, 'copy'), cwd: REPO_ROOT }),
    ).rejects.toThrow(/inside the reference storefront/);
  });

  it('exits 1 with no directory, and 2 where there is neither a checkout nor a packaged reference', async () => {
    const errors: string[] = [];
    const spy = (chunk: string): boolean => {
      errors.push(chunk);
      return true;
    };
    const original = process.stderr.write.bind(process.stderr);
    const originalOut = process.stdout.write.bind(process.stdout);
    process.stderr.write = spy as typeof process.stderr.write;
    process.stdout.write = (() => true) as typeof process.stdout.write;
    try {
      expect(await main(['new', 'storefront'], REPO_ROOT)).toBe(1);
      const outside = temp('endora-sf-nohost-');
      try {
        // No checkout above, and a CLI that carries no reference: exit 2.
        expect(
          await main(['new', 'storefront', join(outside, 'shop')], outside, {
            packagedReferenceDir: join(outside, 'no-packaged-reference'),
          }),
        ).toBe(2);
      } finally {
        rmSync(outside, { recursive: true, force: true });
      }
    } finally {
      process.stderr.write = original;
      process.stdout.write = originalOut;
    }
    expect(errors.join('')).toMatch(/has no default/);
  });

  it('writes nothing on --dry-run and reports every rewrite', async () => {
    const parent = temp('endora-sf-dry-');
    const target = join(parent, 'shop');
    const out: string[] = [];
    const originalOut = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string) => {
      out.push(chunk);
      return true;
    }) as typeof process.stdout.write;
    try {
      expect(await main(['new', 'storefront', target, '--dry-run'], REPO_ROOT)).toBe(0);
    } finally {
      process.stdout.write = originalOut;
      rmSync(parent, { recursive: true, force: true });
    }
    expect(existsSync(target)).toBe(false);
    expect(out.join('')).toContain('dry run, nothing written');
    expect(out.join('')).toMatch(/workspace:\S* -> /);
  }, 120_000);
});

/**
 * The backend address, which the scaffold's own guidance named wrongly.
 *
 * The reference storefront reads two variables — one server-side, one baked
 * into the browser bundle — and both are declared in its `.env.example`. The
 * next step told its reader to set `PUBLIC_API_BASE_URL`, which no file in the
 * copy reads: an operator who followed it got a storefront quietly talking to
 * the compiled-in fallback rather than one that refused. So the names are
 * derived from the copy's own declaration rather than written into a sentence,
 * which is what keeps them true when the storefront renames one.
 */
describe('the address variables are derived from the copy\'s own declaration', () => {
  const declared = (over: Record<string, unknown>): EnvironmentInput =>
    ({
      name: 'X',
      describes: { en: 'a value.', pl: 'wartosc.' },
      requirement: { kind: 'required' },
      secret: false,
      generable: false,
      owner: { kind: 'application', application: 'storefront' },
      consumers: ['storefront'],
      addressOf: null,
      ...over,
    }) as EnvironmentInput;

  it('takes every input whose `addressOf` names the member, in declaration order', () => {
    const inputs = [
      declared({ name: 'PORT' }),
      declared({ name: 'BACKEND_BASE_URL', addressOf: 'backend' }),
      declared({ name: 'NEXT_PUBLIC_SITE_URL', addressOf: 'storefront' }),
      declared({ name: 'NEXT_PUBLIC_API_BASE_URL', addressOf: 'backend' }),
      declared({ name: 'REVALIDATE_SECRET', secret: true }),
    ];
    expect(addressVariables(inputs, 'backend')).toEqual([
      'BACKEND_BASE_URL',
      'NEXT_PUBLIC_API_BASE_URL',
    ]);
    expect(addressVariables(inputs, 'storefront')).toEqual(['NEXT_PUBLIC_SITE_URL']);
  });

  /**
   * The predicate this replaced, as a red proof.
   *
   * It read `.env.example` for *a declaration whose value is an absolute
   * `http(s)` URL*, which is right only while the file declares no address but
   * the backend's. All four values below are absolute URLs and only two of them
   * name a backend, so a regression to the value-shape rule fails here rather
   * than in a client's `.env` a year later.
   */
  it('does not answer from the shape of a value: a URL is not thereby a backend', () => {
    const inputs = [
      declared({ name: 'BACKEND_BASE_URL', addressOf: 'backend' }),
      declared({ name: 'NEXT_PUBLIC_API_BASE_URL', addressOf: 'backend' }),
      declared({ name: 'NEXT_PUBLIC_SITE_URL', addressOf: 'storefront' }),
      declared({ name: 'ASSET_CDN_URL' }),
    ];
    expect(addressVariables(inputs, 'backend')).not.toContain('NEXT_PUBLIC_SITE_URL');
    expect(addressVariables(inputs, 'backend')).not.toContain('ASSET_CDN_URL');
    expect(addressVariables(inputs, 'storefront')).toEqual(['NEXT_PUBLIC_SITE_URL']);
  });

  it('answers with nothing when no input names that member, rather than inventing a name', () => {
    expect(addressVariables([declared({ name: 'PORT' })], 'backend')).toEqual([]);
    expect(addressVariables([], 'storefront')).toEqual([]);
  });

  /**
   * The same file answers a second question — *what value does it give for a
   * name* — which is how the `endora new storefront` acceptance criterion
   * configures the instance it boots without carrying a list of variables of its
   * own. One parser answers both, so the two cannot come to disagree about what
   * the file says.
   */
  it('reads every declaration it makes, not only the ones naming a URL', () => {
    expect([
      ...envExampleDeclarations(
        [
          '# a comment',
          'PORT=3000',
          'export API_URL="http://host:3001"',
          'REVALIDATE_SECRET=change-me',
          'not an assignment',
        ].join('\n'),
      ),
    ]).toEqual([
      ['PORT', '3000'],
      ['API_URL', 'http://host:3001'],
      ['REVALIDATE_SECRET', 'change-me'],
    ]);
  });

  it('reads a blank value as no declaration', () => {
    // `NEXT_PUBLIC_SITE_URL=` and no line at all are the same state for whoever
    // has to supply it, so a consumer must not be handed an empty string by a
    // command whose whole subject is that nothing is invented.
    const text = 'BACKEND_BASE_URL=http://localhost:3001\nBACKEND_BASE_URL=\nCHANNEL=\n';
    expect(envExampleDeclarations(text).has('BACKEND_BASE_URL')).toBe(false);
    expect(envExampleDeclarations(text).has('CHANNEL')).toBe(false);
  });

  it('names those variables in the next steps, and never one nothing reads', async () => {
    const root = fixtureRepo({
      storefrontFiles: {
        'package.json': MANIFEST,
        'app/page.tsx': 'export default () => null;\n',
        '.env.example':
          'PORT=3000\nNEXT_PUBLIC_API_BASE_URL=http://localhost:3001\n' +
          'NEXT_PUBLIC_SITE_URL=https://shop.example.com\n',
      },
    });
    const target = join(temp('endora-sf-backend-step-'), 'shop');
    try {
      const result = await runNewStorefront({ dir: target, cwd: root, dryRun: true });
      const steps = result.nextSteps.join('\n');
      expect(steps).toContain('NEXT_PUBLIC_API_BASE_URL');
      // The name the guidance used to carry. Nothing in the copy reads it, so
      // an operator who set it got the fallback and no error anywhere.
      expect(steps).not.toMatch(/(?<![A-Z_])PUBLIC_API_BASE_URL/);
      expect(steps).not.toContain('Nothing in the copy points at a backend');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  /**
   * The sentence that would have gone confidently wrong.
   *
   * `nextSteps` says the variables it names "name the backend this storefront
   * talks to", in a file the client owns outright and nobody revisits. Under the
   * value-shape predicate, supplying `NEXT_PUBLIC_SITE_URL` in `.env.example` —
   * which is what the deployment-path repair does — would have put the shop's
   * **own** public address in that sentence.
   */
  it('does not call the shop\'s own public address a backend', async () => {
    const root = fixtureRepo({
      storefrontFiles: {
        'package.json': MANIFEST,
        'app/page.tsx': 'export default () => null;\n',
        '.env.example':
          'NEXT_PUBLIC_API_BASE_URL=http://localhost:3001\n' +
          'NEXT_PUBLIC_SITE_URL=https://shop.example.com\n',
      },
    });
    const target = join(temp('endora-sf-site-url-step-'), 'shop');
    try {
      const result = await runNewStorefront({ dir: target, cwd: root, dryRun: true });
      // Either branch of the backend step — the one that tells an author to set
      // the names, and the one that says the run already answered them — names
      // exactly `backendVariables`, so the assertion is over whichever fired.
      const backendSentence = result.nextSteps.find((step) =>
        step.includes('the backend this storefront talks to'),
      );
      expect(backendSentence).toBeDefined();
      expect(backendSentence).toContain('NEXT_PUBLIC_API_BASE_URL');
      expect(backendSentence).not.toContain('NEXT_PUBLIC_SITE_URL');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

/**
 * Every variable a storefront's own process reads.
 *
 * The two derivations above answer *which of these names a member*; this one is
 * the whole population, and it exists for a caller that **spawns** a
 * storefront's toolchain — `endora new storefront`'s acceptance criterion, which
 * runs an install, a `next build` and two boots inside a copy.
 *
 * The failure it closes is not hypothetical: that criterion inherited its own
 * environment into all four, Next does not let a `.env` override a variable the
 * process already carries, and one `NODE_ENV=development` a CI job set for the
 * **backend** it booted made `next build` fail in every run the criterion has
 * ever had in CI. What a client's storefront reads is the client's storefront's
 * to say, which is what this asks.
 */
describe('a storefront declares which variables its own process reads', () => {
  it('answers with every input scoped to this member, off the directory', async () => {
    const root = fixtureRepo({ storefrontFiles: { 'package.json': MANIFEST } });
    try {
      expect(await declaredVariablesOf(join(root, 'shop'))).toEqual([
        'NEXT_PUBLIC_API_BASE_URL',
        'NEXT_PUBLIC_APP_NAME',
        'NEXT_PUBLIC_SITE_URL',
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('leaves out an input this member does not read, rather than every name in the file', async () => {
    // A declaration may carry an input another member reads — `ADMIN_BASE_URL`
    // is the tree's own example, whose *value* names the admin and whose
    // consumer is the backend. Withholding it from a storefront's own process
    // would be withholding a variable that was never the storefront's.
    const declaration = `export const STOREFRONT_ENVIRONMENT_INPUTS = [
  {
    name: 'NEXT_PUBLIC_APP_NAME',
    describes: { en: 'the shop name.', pl: 'nazwa sklepu.' },
    requirement: {
      kind: 'optional',
      without: { en: 'the shortcut carries a default name.', pl: 'skrot ma domyslna nazwe.' },
    },
    secret: false,
    generable: false,
    owner: { kind: 'application', application: 'storefront' },
    consumers: ['storefront'],
    addressOf: null,
  },
  {
    name: 'SOMEONE_ELSES_SECRET',
    describes: { en: 'read by the backend alone.', pl: 'czytane tylko przez backend.' },
    requirement: {
      kind: 'optional',
      without: { en: 'the backend uses its own default.', pl: 'backend uzywa domyslnej wartosci.' },
    },
    secret: true,
    generable: false,
    owner: { kind: 'platform' },
    consumers: ['backend'],
    addressOf: null,
  },
];
`;
    const root = fixtureRepo({
      storefrontFiles: { 'package.json': MANIFEST, [DECLARATION_FILE]: declaration },
    });
    try {
      expect(await declaredVariablesOf(join(root, 'shop'))).toEqual(['NEXT_PUBLIC_APP_NAME']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

/**
 * The reference a published CLI carries (`src/new-storefront/packaged.ts`).
 *
 * The property asserted is **equivalence**, not a shape: outside a checkout the
 * command writes what it writes inside one, file for file and byte for byte,
 * minus the screenshot baselines it names as omitted. A test of the packaged
 * plan's own structure would pass over a plan that had drifted from the
 * transformation it is a recording of.
 */
describe('the packaged reference — a storefront written outside a checkout', () => {
  /** Every file under a directory, relative, with its bytes. */
  function tree(root: string): Map<string, Buffer> {
    const found = new Map<string, Buffer>();
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir)) {
        const path = join(dir, entry);
        if (statSync(path).isDirectory()) walk(path);
        else found.set(path.slice(root.length + 1), readFileSync(path));
      }
    };
    walk(root);
    return found;
  }

  /** A fixture checkout with text, a binary, a rewrite, and a spec with baselines. */
  function fixture(): string {
    return fixtureRepo({
      storefrontFiles: {
        'package.json': MANIFEST,
        'tsconfig.json': '{ "extends": "../tsconfig.base.json" }\n',
        'app/page.tsx': 'export default () => null;\n',
        // Not valid UTF-8: it has to survive as bytes, not as a string.
        'public/icon.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe, 0x00, 0x80]) as unknown as string,
        'test/visual/shop.spec.ts': 'export {};\n',
        'test/visual/shop.spec.ts-snapshots/home-linux.png': Buffer.from([0xff, 0xd8, 0xff]) as unknown as string,
        // Ends in `-snapshots` and sits beside no file of that name: content.
        'public/old-snapshots/keep.txt': 'kept\n',
      },
    });
  }

  /** The CLI package a build runs in, inside `root`; and where it writes. */
  async function packageFrom(root: string, version = '1.4.2'): Promise<string> {
    const cli = join(root, 'tools', 'cli');
    mkdirSync(cli, { recursive: true });
    writeFileSync(join(cli, 'package.json'), JSON.stringify({ name: '@acme/cli', version }));
    const out = join(temp('endora-sf-packaged-'), 'storefront-reference');
    const result = await writePackagedReference(cli, out);
    expect(result.written).toBe(true);
    return out;
  }

  it('a baseline is a file under `<spec>-snapshots` beside that spec, and nothing else is', () => {
    expect(
      snapshotBaselines([
        'test/visual/shop.spec.ts',
        'test/visual/shop.spec.ts-snapshots/home-linux.png',
        'public/old-snapshots/keep.txt',
        'app/page.tsx',
      ]),
    ).toEqual(['test/visual/shop.spec.ts-snapshots/home-linux.png']);
  });

  it('writes, outside any checkout, the tree a checkout writes — minus the baselines it names', async () => {
    const root = fixture();
    const packaged = await packageFrom(root);
    const fromCheckout = join(temp('endora-sf-a-'), 'shop');
    const fromPackage = join(temp('endora-sf-b-'), 'shop');
    const outside = temp('endora-sf-nowhere-');

    const checkout = await runNewStorefront({ dir: fromCheckout, cwd: root, inputs: FIXTURE_INPUTS });
    const stranger = await runNewStorefront({
      dir: fromPackage,
      cwd: outside,
      inputs: FIXTURE_INPUTS,
      packagedReferenceDir: packaged,
    });
    expect(checkout.source.kind).toBe('checkout');
    expect(stranger.source.kind).toBe('packaged');
    expect(stranger.reference).toBeNull();

    const expected = tree(fromCheckout);
    const baseline = 'test/visual/shop.spec.ts-snapshots/home-linux.png';
    expect(expected.has(baseline)).toBe(true);
    expected.delete(baseline);
    const written = tree(fromPackage);
    expect([...written.keys()].sort()).toEqual([...expected.keys()].sort());
    for (const [path, bytes] of expected) {
      expect(written.get(path)!.equals(bytes), path).toBe(true);
    }
    // The omission is reported, with the command that records the client's own.
    // One line per directory of them, however many pictures it held.
    const directory = 'test/visual/shop.spec.ts-snapshots/';
    expect(stranger.plan.omitted.map((entry) => entry.path)).toContain(directory);
    expect(stranger.plan.omitted.find((entry) => entry.path === directory)!.reason).toContain(
      '--update-snapshots',
    );
    // Everything else the two runs report is the same report.
    expect(stranger.plan.ranges).toEqual(checkout.plan.ranges);
    expect(stranger.plan.rewrites.map(({ file, specifier, to }) => ({ file, specifier, to }))).toEqual(
      checkout.plan.rewrites.map(({ file, specifier, to }) => ({ file, specifier, to })),
    );
    expect(stranger.nextSteps).toEqual(
      checkout.nextSteps.map((step) => step.replaceAll(fromCheckout, fromPackage)),
    );
  });

  it('`--registry` is applied at run time, and writes what a checkout writes for it', async () => {
    const root = fixture();
    const packaged = await packageFrom(root);
    const registry = 'https://registry.example.com/api/v4/packages/npm';
    const fromCheckout = join(temp('endora-sf-ra-'), 'shop');
    const fromPackage = join(temp('endora-sf-rb-'), 'shop');
    await runNewStorefront({ dir: fromCheckout, cwd: root, inputs: FIXTURE_INPUTS, registry });
    const stranger = await runNewStorefront({
      dir: fromPackage,
      cwd: temp('endora-sf-nowhere-'),
      inputs: FIXTURE_INPUTS,
      registry,
      packagedReferenceDir: packaged,
    });
    expect(stranger.plan.registry).toBe(`${registry}/`);
    for (const file of ['.npmrc', 'Dockerfile', 'package.json']) {
      expect(readFileSync(join(fromPackage, file), 'utf8'), file).toBe(
        readFileSync(join(fromCheckout, file), 'utf8'),
      );
    }
    expect(readFileSync(join(fromPackage, '.npmrc'), 'utf8')).toContain('@acme:registry=');
  });

  it('a checkout above the working directory wins over the packaged reference', async () => {
    const root = fixture();
    const packaged = await packageFrom(root);
    expect(resolveStorefrontSource(root, packaged).kind).toBe('checkout');
    expect(resolveStorefrontSource(temp('endora-sf-nowhere-'), packaged).kind).toBe('packaged');
  });

  it('a workspace that holds no storefront — an instance — is answered by the packaged reference', async () => {
    const packaged = await packageFrom(fixture());
    const instance = temp('endora-sf-instance-');
    writeFileSync(join(instance, 'pnpm-workspace.yaml'), 'packages:\n  - backend\n');
    expect(resolveStorefrontSource(instance, packaged).kind).toBe('packaged');
  });

  it('neither a checkout nor a packaged reference is a refusal that says which build has one', () => {
    const outside = temp('endora-sf-nowhere-');
    expect(() => resolveStorefrontSource(outside, join(outside, 'none'))).toThrow(
      NoReferenceStorefrontError,
    );
    expect(() => resolveStorefrontSource(outside, join(outside, 'none'))).toThrow(
      /carries no packaged reference storefront/,
    );
  });

  it('a checkout whose storefront cannot be read is never papered over with the packaged one', async () => {
    const packaged = await packageFrom(fixture());
    // Two Next applications: a refusal in a checkout, and it stays one.
    const root = fixtureRepo({ storefrontFiles: { 'package.json': MANIFEST } });
    mkdirSync(join(root, 'packages', 'second'), { recursive: true });
    writeFileSync(
      join(root, 'packages', 'second', 'package.json'),
      JSON.stringify({ name: 'second', scripts: { build: 'next build' }, dependencies: { next: '^15.0.0' } }),
    );
    expect(() => resolveStorefrontSource(root, packaged)).toThrow(/more than one Next application/);
  });

  it('a plan built for another CLI version is refused rather than installed', async () => {
    const packaged = await packageFrom(fixture(), '1.4.2');
    expect(readPackagedReference(packaged, '1.4.2')).not.toBeNull();
    expect(() => readPackagedReference(packaged, '1.5.0')).toThrow(/built for CLI 1\.4\.2/);
    writeFileSync(join(packaged, PACKAGED_REFERENCE_FILE), '{ "format": 99 }');
    expect(() => readPackagedReference(packaged)).toThrow(StorefrontHostError);
  });

  it('a build with nothing to derive it from writes none, removes a stale one, and says why', async () => {
    const nowhere = temp('endora-sf-nogit-');
    const cli = join(nowhere, 'cli');
    mkdirSync(cli);
    writeFileSync(join(cli, 'package.json'), JSON.stringify({ name: '@acme/cli', version: '1.0.0' }));
    const out = join(nowhere, 'out');
    mkdirSync(out);
    writeFileSync(join(out, PACKAGED_REFERENCE_FILE), 'stale');
    const result = await writePackagedReference(cli, out);
    expect(result).toMatchObject({ written: false });
    expect(existsSync(join(out, PACKAGED_REFERENCE_FILE))).toBe(false);

    // A workspace with a storefront and no git: the same answer, never a walk.
    writeFileSync(join(nowhere, 'pnpm-workspace.yaml'), 'packages:\n  - shop\n');
    mkdirSync(join(nowhere, 'shop'));
    writeFileSync(join(nowhere, 'shop', 'package.json'), MANIFEST);
    const second = await writePackagedReference(cli, out);
    expect(second.written).toBe(false);
    expect(existsSync(out)).toBe(false);
  });

  it('a reference that cannot be made standalone fails the build rather than shipping none', async () => {
    const root = fixtureRepo({
      storefrontFiles: {
        'package.json': MANIFEST,
        'app/page.tsx': "import x from '../../packages/contracts/src/index';\nexport default x;\n",
      },
    });
    const cli = join(root, 'tools', 'cli');
    mkdirSync(cli, { recursive: true });
    writeFileSync(join(cli, 'package.json'), JSON.stringify({ name: '@acme/cli', version: '1.0.0' }));
    await expect(writePackagedReference(cli, join(root, 'out'))).rejects.toThrow(
      UnclassifiedReferenceError,
    );
  });

  it('this repository: the packaged plan is the checkout plan, minus its baselines, and names no machine path', () => {
    const reference = resolveReference(REPO_ROOT);
    const scaffold = join(temp('endora-sf-real-'), 'shop');
    const checkout = planStorefront(reference, memberDirectories(reference.repoRoot), scaffold);
    const packaged = buildPackagedReference(REPO_ROOT, '0.0.0-test');
    const plan = planFromPackaged(packaged, '/packaged');
    const baselines = new Set(snapshotBaselines(checkout.files.map((file) => file.path)));
    // The measurement the omission rests on: they are most of the tree.
    expect(baselines.size).toBeGreaterThan(0);
    const kept = checkout.files.filter((file) => !baselines.has(file.path));
    expect(plan.files.map((file) => file.path)).toEqual(kept.map((file) => file.path));
    for (const file of kept) {
      const twin = plan.files.find((entry) => entry.path === file.path)!;
      const expected = file.content !== null ? Buffer.from(file.content, 'utf8') : readFileSync(file.source!);
      const actual = twin.content !== null ? Buffer.from(twin.content, 'utf8') : Buffer.from(twin.bytes!);
      expect(actual.equals(expected), file.path).toBe(true);
      expect(twin.source === null, file.path).toBe(file.source === null);
    }
    expect(JSON.stringify(packaged)).not.toContain(REPO_ROOT.replace(/\/$/, ''));
  });
});
