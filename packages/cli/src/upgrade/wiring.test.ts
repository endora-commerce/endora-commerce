import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { applyWiringPlan, currentWiring, planWiring } from './wiring.js';
import { PREVIOUS_WIRING } from './wiring-renderings.js';

/**
 * `specs/190-overlay-full-modules/` T020 (FR-017, contract `overlay-build.md` §5): `endora
 * upgrade` brings an instance's wiring to the installed release's rendering — the compiled
 * entry points, `backend/tsconfig.apps.json`, the `build` / `dev` / `typecheck` / `setup`
 * scripts — and rewrites a file only while it is still what a release wrote. A file the
 * operator edited is reported, never overwritten.
 */

const NAME = 'acme-shop';
const SCOPE = '@endora-commerce/';
const SETUP_0112 = 'pnpm run generate && pnpm run build && pnpm run migrate && pnpm run module:install --all';
const NODE = 'node --env-file-if-exists=../.env';

function fill(text: string): string {
  return text.replaceAll('{{name}}', NAME).replaceAll('{{scope}}', SCOPE);
}

/** The renderings one release recorded; a later release appends its own after it. */
function released(release: string): (typeof PREVIOUS_WIRING)[number] {
  const entry = PREVIOUS_WIRING.find((candidate) => candidate.release === release);
  if (entry === undefined) throw new Error(`no recorded wiring for ${release}`);
  return entry;
}

/** An instance exactly as 0.112.0 rendered it, as far as the upgrade reads it. */
function instance0112(): string {
  const root = mkdtempSync(join(tmpdir(), 'wiring-'));
  const write = (path: string, content: string): void => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content, 'utf8');
  };
  write(
    'package.json',
    `${JSON.stringify(
      {
        name: NAME,
        private: true,
        scripts: { setup: SETUP_0112, build: 'pnpm -C backend run build' },
        devDependencies: { [`${SCOPE}platform`]: '0.112.0' },
      },
      null,
      2,
    )}\n`,
  );
  write(
    'backend/package.json',
    `${JSON.stringify(
      {
        name: `${NAME}-backend`,
        private: true,
        type: 'module',
        scripts: {
          dev: `tsc -p tsconfig.json --watch & ${NODE} --watch dist/index.js`,
          build: 'tsc -p tsconfig.json',
          start: `${NODE} dist/index.js`,
        },
      },
      null,
      2,
    )}\n`,
  );
  for (const [path, content] of Object.entries(released('0.112.0').files)) write(path, fill(content));
  return root;
}

const read = (root: string, path: string): string => readFileSync(join(root, path), 'utf8');
const scripts = (root: string, path: string): Record<string, string> =>
  (JSON.parse(read(root, path)) as { scripts: Record<string, string> }).scripts;

describe('planWiring / applyWiringPlan', () => {
  it('brings a 0.112.0 instance to the current rendering', () => {
    const root = instance0112();
    const plan = planWiring(root);
    expect(plan.edited).toEqual([]);
    applyWiringPlan(plan);

    const current = currentWiring({ name: NAME, scope: SCOPE });
    for (const [path, content] of Object.entries(current.files)) expect(read(root, path), path).toBe(content);
    expect(scripts(root, 'backend/package.json')).toMatchObject({
      build: 'tsc -p tsconfig.json && endora build overlays',
      typecheck: 'tsc -p tsconfig.json --noEmit && tsc -p tsconfig.apps.json --noEmit',
      start: `${NODE} dist/index.js`,
    });
    expect(scripts(root, 'backend/package.json')['dev']).toContain('endora build overlays --watch');
    expect(scripts(root, 'package.json')['typecheck']).toBe('pnpm -C backend run typecheck');
    expect(scripts(root, 'package.json')['setup']).toBe(
      'pnpm run generate && pnpm run build && pnpm run typecheck && pnpm run migrate && pnpm run module:install --all',
    );
  });

  it('is idempotent: a second plan over the result changes nothing', () => {
    const root = instance0112();
    applyWiringPlan(planWiring(root));
    const again = planWiring(root);
    expect(again.changes).toEqual([]);
    expect(again.edited).toEqual([]);
  });

  it('reports a wiring file the operator edited and leaves it as it is', () => {
    const root = instance0112();
    const edited = `${read(root, 'backend/src/index.ts')}// mine\n`;
    writeFileSync(join(root, 'backend/src/index.ts'), edited, 'utf8');
    writeFileSync(
      join(root, 'backend/package.json'),
      read(root, 'backend/package.json').replace('"tsc -p tsconfig.json"', '"tsc -p tsconfig.json && echo mine"'),
      'utf8',
    );

    const plan = planWiring(root);
    expect(plan.edited.map((entry) => entry.what)).toEqual([
      'backend/src/index.ts',
      'backend/package.json scripts.build',
    ]);
    applyWiringPlan(plan);
    expect(read(root, 'backend/src/index.ts')).toBe(edited);
    expect(scripts(root, 'backend/package.json')['build']).toBe('tsc -p tsconfig.json && echo mine');
    // Everything else still moves.
    expect(read(root, 'backend/src/worker.ts')).toContain('deploymentSourceRoot');
  });

  it("rewrites the admin member's wiring to select the deployment registry (#1855)", () => {
    const root = instance0112();
    applyWiringPlan(planWiring(root));

    expect(read(root, 'admin/src/main.tsx')).toContain(
      "import { DEPLOYMENT_ADMIN_CONTRIBUTIONS } from '@endora-commerce-deployment/admin';",
    );
    expect(read(root, 'admin/vite.config.ts')).toContain('selectDeploymentAdminRegistry');
    expect(read(root, 'admin/tsconfig.json')).toContain('../apps/*/modules/*/admin/**/*');
  });

  // #1958: `main.tsx` imports an alias only the new `vite.config.ts` provides, so the
  // admin wiring files move together or not at all.
  it.each(['admin/vite.config.ts', 'admin/src/main.tsx', 'admin/tsconfig.json'])(
    'leaves every admin wiring file as it is while %s is edited, and reports each one',
    (editedPath) => {
      const root = instance0112();
      const admin = ['admin/src/main.tsx', 'admin/vite.config.ts', 'admin/tsconfig.json'];
      const edited = `${read(root, editedPath)}${editedPath.endsWith('.json') ? '\n' : '// mine\n'}`;
      writeFileSync(join(root, editedPath), edited, 'utf8');
      const before = Object.fromEntries(admin.map((path) => [path, read(root, path)]));

      const plan = planWiring(root);
      expect(plan.changes.map((change) => change.what)).not.toEqual(expect.arrayContaining([expect.stringMatching(/^admin\//)]));
      expect(plan.edited.filter((entry) => entry.what.startsWith('admin/')).map((entry) => entry.what).sort()).toEqual(
        [...admin].sort(),
      );
      const heldBack = plan.edited.filter((entry) => entry.what.startsWith('admin/') && entry.what !== editedPath);
      for (const entry of heldBack) expect(entry.remedy).toContain(editedPath);

      applyWiringPlan(plan);
      for (const path of admin) expect(read(root, path), path).toBe(before[path]);
      // The backend wiring still moves.
      expect(read(root, 'backend/src/index.ts')).toBe(currentWiring({ name: NAME, scope: SCOPE }).files['backend/src/index.ts']);
    },
  );

  it('holds back only the admin wiring files it would have rewritten, not one already current', () => {
    const root = instance0112();
    const current = currentWiring({ name: NAME, scope: SCOPE });
    writeFileSync(join(root, 'admin/tsconfig.json'), current.files['admin/tsconfig.json']!, 'utf8');
    writeFileSync(join(root, 'admin/vite.config.ts'), `${read(root, 'admin/vite.config.ts')}// mine\n`, 'utf8');

    const plan = planWiring(root);
    expect(plan.edited.map((entry) => entry.what).filter((what) => what.startsWith('admin/')).sort()).toEqual([
      'admin/src/main.tsx',
      'admin/vite.config.ts',
    ]);
  });

  it('writes no admin file into an instance scaffolded without an admin member', () => {
    const root = instance0112();
    rmSync(join(root, 'admin'), { recursive: true, force: true });
    applyWiringPlan(planWiring(root));
    expect(existsSync(join(root, 'admin'))).toBe(false);
  });

  it('git-ignores the deployment registries once, appending and deleting nothing', () => {
    const root = instance0112();
    writeFileSync(join(root, '.gitignore'), 'admin/src/modules.generated.ts\nnode_modules\n', 'utf8');

    applyWiringPlan(planWiring(root));
    const ignore = read(root, '.gitignore');
    expect(ignore.startsWith('admin/src/modules.generated.ts\nnode_modules\n')).toBe(true);
    expect(ignore).toContain('admin/src/deployments/*.generated.ts');

    applyWiringPlan(planWiring(root));
    expect(read(root, '.gitignore')).toBe(ignore);
  });

  it('moves a 0.115.0 admin/tsconfig.json off `baseUrl`, which TypeScript 6 deprecates (#2409)', () => {
    const root = instance0112();
    writeFileSync(join(root, 'admin/tsconfig.json'), fill(released('0.115.0').files['admin/tsconfig.json']!), 'utf8');

    const plan = planWiring(root);
    expect(plan.edited).toEqual([]);
    applyWiringPlan(plan);
    const current = currentWiring({ name: NAME, scope: SCOPE });
    expect(read(root, 'admin/tsconfig.json')).toBe(current.files['admin/tsconfig.json']);
    expect(read(root, 'admin/tsconfig.json')).not.toContain('baseUrl');
  });

  // #1943: the client's own file, so the one line is inserted and nothing else moves.
  describe('the root tsconfig.json', () => {
    const withRoot = (text: string): string => {
      const root = instance0112();
      writeFileSync(join(root, 'tsconfig.json'), text, 'utf8');
      return root;
    };
    const WHAT = 'tsconfig.json compilerOptions.experimentalDecorators';

    it('gains experimentalDecorators, its comments, order and formatting kept, and only once', () => {
      const rest = [
        '  // the strictest we can live with',
        '      "target": "ES2023", /* and no lower */',
        '      "strict": true,',
        '  },',
        '  "exclude": ["dist"],',
        '}',
        '',
      ].join('\r\n');
      const root = withRoot(`{\r\n  "compilerOptions": {\r\n${rest}`);

      const plan = planWiring(root);
      expect(plan.edited).toEqual([]);
      expect(plan.changes.map((change) => change.what)).toContain(WHAT);
      applyWiringPlan(plan);
      expect(read(root, 'tsconfig.json')).toBe(
        `{\r\n  "compilerOptions": {\r\n  "experimentalDecorators": true,\r\n${rest}`,
      );
      expect(planWiring(root).changes).toEqual([]);
    });

    it('gains it inside a single-line file as well', () => {
      const root = withRoot('{ "compilerOptions": { "strict": true } }');
      applyWiringPlan(planWiring(root));
      expect(read(root, 'tsconfig.json')).toBe(
        '{ "compilerOptions": { "experimentalDecorators": true, "strict": true } }',
      );
    });

    it('is told, not changed, when the operator set it to false', () => {
      const text = '{\n  "compilerOptions": { "experimentalDecorators": false }\n}\n';
      const root = withRoot(text);
      const plan = planWiring(root);
      expect(plan.edited).toEqual([{ what: WHAT, remedy: expect.stringContaining('it is `false`') as string }]);
      applyWiringPlan(plan);
      expect(read(root, 'tsconfig.json')).toBe(text);
    });

    it.each(['{}', '{ "compilerOptions": {} }', ''])('is told, not changed, when there is nothing to insert beside: %j', (text) => {
      const plan = planWiring(withRoot(text));
      expect(plan.edited.map((entry) => entry.what)).toEqual([WHAT]);
      expect(plan.changes.map((change) => change.what)).not.toContain(WHAT);
    });

    it('is left alone when a configuration it extends already sets it', () => {
      const root = withRoot('{ "extends": "./base.json", "compilerOptions": { "strict": true } }');
      writeFileSync(join(root, 'base.json'), '{ "compilerOptions": { "experimentalDecorators": true } }', 'utf8');
      const plan = planWiring(root);
      expect([...plan.changes, ...plan.edited].map((entry) => entry.what)).not.toContain(WHAT);
    });
  });

  it('records a previous rendering that is not the current one', () => {
    const current = currentWiring({ name: '{{name}}', scope: '{{scope}}' });
    const newest = PREVIOUS_WIRING.at(-1)!;
    for (const path of Object.keys(newest.files)) {
      expect(newest.files[path], path).not.toBe(current.files[path]);
    }
  });
});
