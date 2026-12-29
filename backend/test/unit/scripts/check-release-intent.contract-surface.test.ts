/**
 * The contract-surface comparison of `check:release-intent --since`
 * (`specs/186-aggregate-ports/` US2: T034 the findings, T035 the refusals, T037 the
 * D-293.7 ledger). One red/green fixture pair per finding kind of
 * `contracts/release-intent-contract-surface.md` §6, entering
 * `compareContractSurface` where a real run enters — two in-memory trees, the
 * base tag, the D-212 shape, the ledger and the upgrade-note page (issue #130).
 *
 * The fixture trees live under virtual roots that exist nowhere on disk; anything
 * outside them (`zod`, the lib files) resolves through this checkout, as a real
 * run's does.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

import type { SanctionedContractBreak } from '../../../scripts/ledgers/contract-surface-breaks.js';
import {
  closedSets,
  compareContractSurface,
  compareVersions,
  deriveZoneSurface,
  materialiseContractBase,
  parseDeprecation,
  readContractTree,
  resolveContractBase,
  type ContractSurfaceInput,
  type ContractSurfaceRefusal,
  type ContractSurfaceResult,
  type ContractTree,
  type UpgradeNotePage,
} from '../../../scripts/lib/contract-surface.js';

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url)).replace(/\/$/, '');
const SCRIPT = fileURLToPath(new URL('../../../scripts/check-release-intent.ts', import.meta.url));
const BACKEND = fileURLToPath(new URL('../../../', import.meta.url));
const BASE_TAG = 'v0.1.0';

/**
 * The five 186-owned kinds and the 197-owned admin zone kinds (WP-15), at their
 * smallest. Every fixture starts here.
 */
const BASELINE: Readonly<Record<string, string>> = {
  'packages/contracts/src/admin-contributions.ts': [
    "import { z } from 'zod';",
    'export const AdminZoneNameSchema = z.enum([',
    '  /** Below the widget detail. */',
    "  'widget.detail.after',",
    '  /** The widget record tab strip. */',
    "  'widget.detail.tabs',",
    ']);',
    'export type AdminZoneName = z.infer<typeof AdminZoneNameSchema>;',
    'export interface WidgetDetailZoneProps {',
    '  readonly widgetId: string;',
    '  readonly canEdit: boolean;',
    '}',
    'export interface WidgetTabsZoneProps {',
    '  readonly widgetId: string;',
    '}',
    'export interface AdminZonePropsMap extends Record<AdminZoneName, object> {',
    "  'widget.detail.after': WidgetDetailZoneProps;",
    "  'widget.detail.tabs': WidgetTabsZoneProps;",
    '}',
    'export const RECORD_TAB_HOSTS = {',
    "  'widget.detail.tabs': {",
    "    hostModule: 'widgets',",
    "    reservedIds: ['overview', 'history'],",
    "    defaultTab: 'overview',",
    '  },',
    '} as const;',
    '',
  ].join('\n'),
  'packages/contracts/src/widgets.ts': [
    '/**',
    ' * The widget write port.',
    ' *',
    ' * Container name: `widgetPort`. Owner: `widgets`.',
    ' */',
    'export interface WidgetPort {',
    '  create(name: string): Promise<{ id: string; status: "draft" | "live" }>;',
    '  rename(id: string, name: string): Promise<string | null>;',
    '  archive(id: string): Promise<void>;',
    '}',
    '',
    '/** Container name: `widgetReadPort`. */',
    'export interface WidgetReadPort {',
    '  get(id: string): Promise<{ id: string } | null>;',
    '}',
    '',
  ].join('\n'),
  'packages/contracts/src/command-hooks.ts': [
    'export interface HookableActionRef<D = unknown, O = unknown> {',
    '  readonly action: string;',
    '  readonly objectType: string;',
    '  readonly phases: readonly string[];',
    '  readonly __types?: { readonly data: D; readonly outbox: O };',
    '}',
    'export declare function hookableAction<D, O = unknown>(',
    '  action: string, objectType: string, phases: readonly string[],',
    '): HookableActionRef<D, O>;',
    '',
  ].join('\n'),
  'packages/contracts/src/widget-hooks.ts': [
    "import { hookableAction } from './command-hooks.js';",
    'export const WIDGET_HOOKABLE_ACTIONS = {',
    "  create: hookableAction<{ id: string; name: string }, { widgetId: string }>('widget.create', 'widget', [",
    "    'beforeCommit',",
    "    'afterCommit',",
    '  ]),',
    '};',
    '',
  ].join('\n'),
  'packages/contracts/src/modules.ts': [
    "import { z } from 'zod';",
    'export const ModuleManifestSchema = z.object({',
    '  id: z.string(),',
    "  hookableActions: z.array(z.object({ action: z.string(), phases: z.array(z.enum(['beforeCommit', 'afterCommit'])) })).optional(),",
    '});',
    '',
  ].join('\n'),
  'packages/contracts/src/custom-fields.ts': [
    'export const CUSTOM_FIELD_HOST_BINDINGS = {',
    "  widget: { table: 'widgets', valueColumn: 'custom_field_values', ownerModuleId: 'widgets' },",
    '} as const;',
    '',
  ].join('\n'),
};

type Edit = Readonly<Record<string, string | ((text: string) => string)>>;

function tree(root: string, edit: Edit = {}): ContractTree {
  const files = new Map(Object.entries(BASELINE));
  for (const [path, change] of Object.entries(edit)) {
    const current = files.get(path) ?? '';
    files.set(path, typeof change === 'function' ? change(current) : change);
  }
  return { root, files };
}

const WIDGETS = 'packages/contracts/src/widgets.ts';
const HOOKS = 'packages/contracts/src/widget-hooks.ts';
const MODULES = 'packages/contracts/src/modules.ts';
const HOSTS = 'packages/contracts/src/custom-fields.ts';
const ZONES = 'packages/contracts/src/admin-contributions.ts';

const replace = (from: string, to: string) => (text: string): string => {
  if (!text.includes(from)) throw new Error(`fixture edit does not apply: ${from}`);
  return text.replace(from, to);
};

function note(anchor: string, body: string): UpgradeNotePage {
  const page = `# Upgrading to 0.2.0\n\n## A break {#${anchor}}\n\n${body}\n\n## Something else\n\nnothing\n`;
  return { version: '0.2.0', en: page, pl: page };
}

function compare(
  options: {
    base?: Edit;
    head?: Edit;
    shape?: ContractSurfaceInput['shape'];
    ledger?: Readonly<Record<string, SanctionedContractBreak>>;
    upgradeNote?: UpgradeNotePage | null;
    baseTag?: string;
  } = {},
): ContractSurfaceResult | ContractSurfaceRefusal {
  return compareContractSurface({
    repoRoot: REPO_ROOT,
    base: tree('/contract-surface-fixture/base', options.base),
    head: tree('/contract-surface-fixture/head', options.head),
    baseTag: options.baseTag ?? BASE_TAG,
    shape: options.shape ?? 'ordinary',
    ledger: options.ledger ?? {},
    upgradeNote: options.upgradeNote ?? null,
  });
}

function verdict(options: Parameters<typeof compare>[0] = {}): ContractSurfaceResult {
  const result = compare(options);
  if ('reason' in result) throw new Error(`refused: ${result.reason}`);
  return result;
}

const kinds = (result: ContractSurfaceResult): string[] =>
  result.findings.map((finding) => `${finding.kind} ${finding.subject}`).sort();

const TIMEOUT = 60_000;

describe('contract-surface grammar', () => {
  it('parses the two forms and refuses everything else', () => {
    expect(parseDeprecation('since 0.113.0; use {@link OrganizationCommandPort.create} instead.')).toBe('0.113.0');
    expect(parseDeprecation('since 1.2.3; no replacement: nothing calls it.')).toBe('1.2.3');
    expect(parseDeprecation('since 1.2.3; use {@link Foo} instead. Longer prose may follow.')).toBe('1.2.3');
    expect(parseDeprecation('Since issue #1341; use renderInvoice.')).toBeNull();
    expect(parseDeprecation('since 0.113; use {@link Foo} instead.')).toBeNull();
    expect(parseDeprecation('since 0.113.0; use Foo instead.')).toBeNull();
    expect(compareVersions('0.114.0', '0.113.9')).toBe(1);
    expect(compareVersions('0.9.0', '0.10.0')).toBe(-1);
  });
});

describe('contract-surface comparison — findings (T034)', () => {
  it('reads identical trees as one surface, with every kind derived', { timeout: TIMEOUT }, () => {
    const result = verdict();
    expect(result.findings).toEqual([]);
    expect(result.headEntries).toBe(result.baseEntries);
    // 2 ports, their 2 interface sets and 4 methods, 4 hookable entries, 1 manifest field, 1 host;
    // 2 zones and their 2 props, 2 reserved tab ids and 1 default tab (WP-15).
    expect(result.baseEntries).toBe(21);
    expect(result.assertions).toBeGreaterThan(0);
  });

  it('refuses a stable method removed without a base deprecation, and accepts it with one', { timeout: TIMEOUT }, () => {
    const red = verdict({ head: { [WIDGETS]: replace('  archive(id: string): Promise<void>;\n', '') } });
    expect(kinds(red)).toEqual(['contract-removed-without-deprecation port:widgetPort#archive']);

    const green = verdict({
      base: {
        [WIDGETS]: replace(
          '  archive(id: string): Promise<void>;',
          '  /** @deprecated since 0.1.0; use {@link WidgetPort.rename} instead. */\n  archive(id: string): Promise<void>;',
        ),
      },
      head: { [WIDGETS]: replace('  archive(id: string): Promise<void>;\n', '') },
    });
    expect(green.findings).toEqual([]);
    expect(green.removed).toEqual(['port:widgetPort#archive']);
    expect(green.deprecatedAtBase).toBe(1);
  });

  it('holds a container name frozen', { timeout: TIMEOUT }, () => {
    const renamed = verdict({ head: { [WIDGETS]: replace('Container name: `widgetPort`', 'Container name: `widgetsPort`') } });
    expect(kinds(renamed)).toEqual([
      'contract-removed-without-deprecation port:widgetPort#archive',
      'contract-removed-without-deprecation port:widgetPort#create',
      'contract-removed-without-deprecation port:widgetPort#rename',
      'frozen-contract-changed port:widgetPort',
    ]);
  });

  it('holds the interfaces a container binds as an additive-only set', { timeout: TIMEOUT }, () => {
    const second =
      '\n/** Container name: `widgetPort`. */\nexport interface WidgetBulkPort {\n  archiveMany(ids: string[]): Promise<void>;\n}\n';
    const grown = verdict({ head: { [WIDGETS]: (text) => text + second } });
    expect(grown.findings).toEqual([]);

    const rebound = verdict({ head: { [WIDGETS]: (text) => text.split('WidgetPort ').join('GadgetPort ') } });
    expect(kinds(rebound)).toEqual(['additive-contract-narrowed port:widgetPort#interfaces']);
  });

  it('compares every declaration of a method two bound interfaces share', { timeout: TIMEOUT }, () => {
    const twin = (signature: string) => (text: string): string =>
      `${text}\n/** Container name: \`widgetPort\`. */\nexport interface WidgetTwinPort {\n  ${signature}\n}\n`;
    const result = verdict({
      base: { [WIDGETS]: twin('archive(id: string): Promise<void>;') },
      head: { [WIDGETS]: twin('archive(id: string, force: boolean): Promise<void>;') },
    });
    expect(kinds(result)).toEqual(['contract-changed-without-deprecation port:widgetPort#archive']);
  });

  it('accepts a port removed whole when every method shipped deprecated, and refuses it otherwise', { timeout: TIMEOUT }, () => {
    const readPort = '/** Container name: `widgetReadPort`. */\nexport interface WidgetReadPort {\n  get(id: string): Promise<{ id: string } | null>;\n}\n';
    const green = verdict({
      base: { [WIDGETS]: replace('  get(id: string)', '  /** @deprecated since 0.1.0; no replacement: nobody reads widgets. */\n  get(id: string)') },
      head: { [WIDGETS]: replace(readPort, '') },
    });
    expect(green.findings).toEqual([]);
    expect(green.removed).toEqual(['port:widgetReadPort', 'port:widgetReadPort#get', 'port:widgetReadPort#interfaces']);

    const red = verdict({ head: { [WIDGETS]: replace(readPort, '') } });
    expect(kinds(red)).toEqual([
      'contract-removed-without-deprecation port:widgetReadPort#get',
      'frozen-contract-changed port:widgetReadPort',
    ]);
  });

  it('accepts an optional parameter and refuses a required one', { timeout: TIMEOUT }, () => {
    const green = verdict({ head: { [WIDGETS]: replace('archive(id: string)', 'archive(id: string, reason?: string)') } });
    expect(green.findings).toEqual([]);

    const red = verdict({ head: { [WIDGETS]: replace('archive(id: string)', 'archive(id: string, reason: string)') } });
    expect(kinds(red)).toEqual(['contract-changed-without-deprecation port:widgetPort#archive']);
    expect(red.findings[0]?.message).toContain('parameters');
  });

  it('accepts a narrowed return and refuses a widened one', { timeout: TIMEOUT }, () => {
    const green = verdict({ head: { [WIDGETS]: replace('Promise<string | null>', 'Promise<string>') } });
    expect(green.findings).toEqual([]);

    const red = verdict({ head: { [WIDGETS]: replace('"draft" | "live"', '"draft" | "live" | "archived"') } });
    expect(kinds(red)).toEqual(['contract-changed-without-deprecation port:widgetPort#create']);
    expect(red.changed).toEqual(['port:widgetPort#create']);
  });

  it('lets a changed method through when the base shipped it deprecated', { timeout: TIMEOUT }, () => {
    const result = verdict({
      base: {
        [WIDGETS]: replace(
          '  archive(id: string)',
          '  /** @deprecated since 0.1.0; no replacement: archiving goes away. */\n  archive(id: string)',
        ),
      },
      head: {
        [WIDGETS]: replace(
          '  archive(id: string)',
          '  /** @deprecated since 0.1.0; no replacement: archiving goes away. */\n  archive(id: string, force: boolean)',
        ),
      },
    });
    expect(result.findings).toEqual([]);
    expect(result.changed).toEqual(['port:widgetPort#archive']);
  });

  it('holds additive-only hook data, outbox data and phases in both directions', { timeout: TIMEOUT }, () => {
    const grown = verdict({
      head: {
        [HOOKS]: (text) =>
          text
            .replace('{ id: string; name: string }', '{ id: string; name: string; colour?: string }')
            .replace("'afterCommit',", "'afterCommit',\n    'beforeValidate',"),
      },
    });
    expect(grown.findings).toEqual([]);

    const narrowed = verdict({
      head: {
        [HOOKS]: (text) =>
          text
            .replace('{ id: string; name: string }', '{ id: string }')
            .replace('{ widgetId: string }', '{ widgetId: number }')
            .replace("    'afterCommit',\n", ''),
      },
    });
    expect(kinds(narrowed)).toEqual([
      'additive-contract-narrowed hookable:widget.create#data',
      'additive-contract-narrowed hookable:widget.create#outbox',
      'additive-contract-narrowed hookable:widget.create#phases',
    ]);
  });

  it('holds a hookable action id and its object type frozen', { timeout: TIMEOUT }, () => {
    const result = verdict({ head: { [HOOKS]: replace("'widget.create', 'widget'", "'widget.create', 'gadget'") } });
    expect(kinds(result)).toEqual(['frozen-contract-changed hookable:widget.create']);
  });

  it('holds an extensible host binding frozen', { timeout: TIMEOUT }, () => {
    const result = verdict({ head: { [HOSTS]: replace("table: 'widgets'", "table: 'widget_rows'") } });
    expect(kinds(result)).toEqual(['frozen-contract-changed host:widget']);
  });

  it('holds a manifest extension field to its write direction', { timeout: TIMEOUT }, () => {
    const widened = verdict({ head: { [MODULES]: replace("z.enum(['beforeCommit', 'afterCommit'])", "z.enum(['beforeCommit', 'afterCommit', 'beforeValidate'])") } });
    expect(widened.findings).toEqual([]);

    const narrowed = verdict({ head: { [MODULES]: replace("z.enum(['beforeCommit', 'afterCommit'])", "z.enum(['beforeCommit'])") } });
    expect(kinds(narrowed)).toEqual(['contract-changed-without-deprecation manifest:hookableActions']);
  });

  // The per-action listings an overlay or a third-party module writes in its own
  // manifest and the platform reads as composition input (issue #2243).
  // `keepNetworkDetailsObjectTypes` (issue #2574) lists object types, not actions, and is held the same way.
  // The four form declarations (issue #2305) are lists of objects, and are held the same way too.
  it.each([
    'erasureActions',
    'ruleCheckActions',
    'buyerSelfServiceActions',
    'buyerSelfServiceCalls',
    'keepNetworkDetailsObjectTypes',
    'fieldSets',
    'adminForms',
    'formOverrides',
    'inputControls',
  ])(
    'holds the manifest field `%s` on the surface: removed or narrowed is reported',
    { timeout: TIMEOUT },
    (field) => {
      const withField = replace('});\n', `  ${field}: z.array(z.string()).readonly().optional(),\n});\n`);
      const base = { [MODULES]: withField };

      const same = verdict({ base, head: base });
      expect(same.findings).toEqual([]);
      // The 21 of the identical-trees fixture, plus the listed field.
      expect(same.baseEntries).toBe(22);

      const removed = verdict({ base });
      expect(kinds(removed)).toEqual([`contract-removed-without-deprecation manifest:${field}`]);

      const narrowed = verdict({
        base,
        head: { [MODULES]: replace('});\n', `  ${field}: z.array(z.literal('widget.create')).readonly().optional(),\n});\n`) },
      });
      expect(kinds(narrowed)).toEqual([`contract-changed-without-deprecation manifest:${field}`]);

      const added = verdict({ head: base });
      expect(added.findings).toEqual([]);
    },
  );

  it('refuses a marker outside the grammar', { timeout: TIMEOUT }, () => {
    const result = verdict({
      head: { [WIDGETS]: replace('  archive(id: string)', '  /** @deprecated Since issue #12; use rename. */\n  archive(id: string)') },
    });
    expect(kinds(result)).toEqual(['deprecation-unparseable port:widgetPort#archive']);
  });

  it('refuses a new marker naming the base release, and accepts one naming the next', { timeout: TIMEOUT }, () => {
    const marker = (version: string) =>
      replace('  archive(id: string)', `  /** @deprecated since ${version}; use {@link WidgetPort.rename} instead. */\n  archive(id: string)`);
    expect(kinds(verdict({ head: { [WIDGETS]: marker('0.1.0') } }))).toEqual(['deprecation-backdated port:widgetPort#archive']);
    expect(kinds(verdict({ head: { [WIDGETS]: marker('0.0.9') } }))).toEqual(['deprecation-backdated port:widgetPort#archive']);
    expect(verdict({ head: { [WIDGETS]: marker('0.2.0') } }).findings).toEqual([]);
  });
});

describe('contract-surface comparison — refusals (T035)', () => {
  it('refuses an empty base or HEAD population', { timeout: TIMEOUT }, () => {
    const noPorts = { [WIDGETS]: 'export interface WidgetPort { create(): void }\n' };
    const base = compare({ base: noPorts });
    expect('reason' in base && base.reason).toMatch(/base population of `port` entries is empty/);
    const head = compare({ head: noPorts });
    expect('reason' in head && head.reason).toMatch(/HEAD population of `port` entries is empty/);
    const empty = compareContractSurface({
      repoRoot: REPO_ROOT,
      base: { root: '/contract-surface-fixture/base', files: new Map() },
      head: tree('/contract-surface-fixture/head'),
      baseTag: BASE_TAG,
      shape: 'ordinary',
      ledger: {},
      upgradeNote: null,
    });
    expect('reason' in empty && empty.reason).toMatch(/base tree .* holds no contract source/);
  });

  it('refuses an import that resolves to nothing', { timeout: TIMEOUT }, () => {
    const result = compare({ head: { [HOOKS]: replace("'./command-hooks.js'", "'./no-such-file.js'") } });
    expect('reason' in result && result.reason).toMatch(/resolve to nothing/);
  });

  it('refuses a probe that compiles no assertion', { timeout: TIMEOUT }, () => {
    // Every typed entry renamed: the populations are non-empty and nothing pairs.
    const rename: Edit = {
      [WIDGETS]: (text) => text.split('widget').join('gizmo').split('Widget').join('Gizmo'),
      [HOOKS]: replace("'widget.create'", "'gizmo.create'"),
      [MODULES]: replace('hookableActions', 'schemaExtensions'),
      [ZONES]: (text) => text.split('widget.detail').join('gizmo.detail'),
    };
    const result = compare({ head: rename });
    expect('reason' in result && result.reason).toMatch(/compiled no assertion/);
  });

  it('refuses a base that is not a release tag', { timeout: TIMEOUT }, () => {
    const result = compare({ baseTag: 'main' });
    expect('reason' in result && result.reason).toMatch(/not a `v<major>/);
  });

  describe('over a real git repository', () => {
    const repo = mkdtempSync(join(tmpdir(), 'contract-surface-git-'));
    const git = (...args: string[]): string =>
      execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'fixture@example.invalid');
    git('config', 'user.name', 'Fixture');
    git('config', 'commit.gpgsign', 'false');
    execFileSync('mkdir', ['-p', join(repo, 'packages/contracts/src')]);
    writeFileSync(join(repo, WIDGETS), BASELINE[WIDGETS] as string);
    git('add', '.');
    git('commit', '-q', '-m', 'one');
    afterAll(() => rmSync(repo, { recursive: true, force: true }));

    it('refuses when no `v*` tag is reachable and no base was given', () => {
      const result = resolveContractBase(repo, undefined);
      expect('reason' in result && result.reason).toMatch(/no `v\*` release tag is reachable from HEAD/);
    });

    it('resolves the highest reachable tag, and an override, and refuses an unresolvable one', () => {
      git('tag', 'v0.1.0');
      git('commit', '-q', '--allow-empty', '-m', 'two');
      expect(resolveContractBase(repo, undefined)).toEqual({ ref: 'v0.1.0', tag: 'v0.1.0' });
      expect(resolveContractBase(repo, 'HEAD')).toEqual({ ref: 'HEAD', tag: 'v0.1.0' });
      // A pre-release is passed over, not refused.
      git('tag', 'v0.2.0-rc.1');
      expect(resolveContractBase(repo, undefined)).toEqual({ ref: 'v0.1.0', tag: 'v0.1.0' });
      git('tag', '-d', 'v0.2.0-rc.1');
      const missing = resolveContractBase(repo, 'v9.9.9');
      expect('reason' in missing && missing.reason).toMatch(/does not resolve to a commit/);
    });

    it('materialises the base out of git, and refuses a failed `git archive`', () => {
      const materialised = materialiseContractBase(repo, 'v0.1.0');
      if ('reason' in materialised) throw new Error(materialised.reason);
      expect([...materialised.tree.files.keys()]).toEqual([WIDGETS]);
      materialised.dispose();
      const failed = materialiseContractBase(repo, 'no-such-ref');
      expect('reason' in failed && failed.reason).toMatch(/`git archive no-such-ref` failed/);
    });
  });

  it('refuses `--contract-base` without a value', { timeout: TIMEOUT }, () => {
    const run = spawnSync(process.execPath, ['--import', 'tsx', SCRIPT, '--since', 'HEAD', '--contract-base'], {
      cwd: BACKEND,
      encoding: 'utf8',
    });
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('`--contract-base` needs a ref');
  });

  it('skips the comparison for a branch the baseline already contains', { timeout: TIMEOUT }, () => {
    const run = spawnSync(process.execPath, ['--import', 'tsx', SCRIPT, '--since', 'HEAD', '--contract-base', 'no-such-ref'], {
      cwd: BACKEND,
      encoding: 'utf8',
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('contained=yes');
    expect(run.stdout).not.toContain('contract-base=');
  });
});

describe('contract-surface comparison — sanctioned breaks (T037, D-293.7)', () => {
  const removeArchive: Edit = { [WIDGETS]: replace('  archive(id: string): Promise<void>;\n', '') };
  const entry = (over: Partial<SanctionedContractBreak> = {}): SanctionedContractBreak => ({
    base: BASE_TAG,
    finding: 'contract-removed-without-deprecation',
    ruling: 'D-999',
    upgradeNote: 'widget-archive-removed',
    why: 'Archiving leaked other tenants’ widgets and cannot wait a release.',
    ...over,
  });
  const announced = note('widget-archive-removed', 'D-999 removes `WidgetPort.archive`; call `rename` instead.');

  it('licenses exactly its finding kind on its id', { timeout: TIMEOUT }, () => {
    const result = verdict({ head: removeArchive, ledger: { 'port:widgetPort#archive': entry() }, upgradeNote: announced });
    expect(result.findings).toEqual([]);
    expect(result.ruled).toEqual(['port:widgetPort#archive (D-999)']);

    const otherKind = verdict({
      head: removeArchive,
      ledger: { 'port:widgetPort#archive': entry({ finding: 'contract-changed-without-deprecation' }) },
      upgradeNote: announced,
    });
    expect(kinds(otherKind)).toEqual([
      'contract-removed-without-deprecation port:widgetPort#archive',
      'stale-contract-break port:widgetPort#archive',
    ]);
  });

  it('refuses a live entry the upgrade notes do not announce', { timeout: TIMEOUT }, () => {
    const ledger = { 'port:widgetPort#archive': entry() };
    const missingEverywhere = verdict({ head: removeArchive, ledger, upgradeNote: null });
    expect(kinds(missingEverywhere)).toEqual([
      'contract-break-unannounced port:widgetPort#archive',
      'contract-break-unannounced port:widgetPort#archive',
    ]);

    const missingInPolish = verdict({ head: removeArchive, ledger, upgradeNote: { ...announced, pl: '# Aktualizacja\n' } });
    expect(missingInPolish.findings.map((finding) => finding.message)).toEqual([
      expect.stringContaining('(pl)'),
    ]);

    const noSymbol = verdict({ head: removeArchive, ledger, upgradeNote: note('widget-archive-removed', 'D-999 removes a method.') });
    expect(kinds(noSymbol)).toEqual([
      'contract-break-unannounced port:widgetPort#archive',
      'contract-break-unannounced port:widgetPort#archive',
    ]);

    const noRuling = verdict({ head: removeArchive, ledger, upgradeNote: note('widget-archive-removed', '`WidgetPort.archive` is removed.') });
    expect(kinds(noRuling)).toHaveLength(2);
  });

  it('refuses a live entry that matches no finding', { timeout: TIMEOUT }, () => {
    const result = verdict({ ledger: { 'port:widgetPort#archive': entry() }, upgradeNote: announced });
    expect(kinds(result)).toEqual(['stale-contract-break port:widgetPort#archive']);
  });

  it('prints a spent entry on an ordinary branch and refuses it on a release', { timeout: TIMEOUT }, () => {
    const ledger = { 'port:widgetPort#archive': entry({ base: 'v0.0.9' }) };
    const ordinary = verdict({ ledger });
    expect(ordinary.findings).toEqual([]);
    expect(ordinary.spent).toEqual(['port:widgetPort#archive']);

    const release = verdict({ ledger, shape: 'release' });
    expect(kinds(release)).toEqual(['spent-contract-break port:widgetPort#archive']);
  });

  it('refuses a malformed entry, field by field', { timeout: TIMEOUT }, () => {
    const result = verdict({
      ledger: {
        a: entry({ ruling: 'D-12' }),
        b: entry({ base: 'main' }),
        c: entry({ base: 'v0.2.0' }),
        d: entry({ why: '  ' }),
        e: entry({ upgradeNote: '' }),
      },
    });
    expect(result.findings.map((finding) => `${finding.subject} ${finding.message}`)).toEqual([
      'a `ruling` is not `D-nnn` or `D-nnn.n`',
      'b `base` is not a `v<major>.<minor>.<patch>` tag',
      'c `base` v0.2.0 is newer than the run\'s base v0.1.0',
      'd `why` is empty',
      'e `upgradeNote` is empty',
    ]);
    expect(new Set(result.findings.map((finding) => finding.kind))).toEqual(new Set(['contract-break-malformed']));
  });

  // `specs/189-command-middleware/` D-296.15 — a numbered item of a ruling is
  // that ruling's D-number too; anything past one item is not.
  it('takes a ruling item, `D-nnn.n`, as the D-number, and nothing deeper', { timeout: TIMEOUT }, () => {
    const itemNote = note('widget-archive-removed', 'D-999.4 removes `WidgetPort.archive`; call `rename` instead.');
    const item = verdict({ head: removeArchive, ledger: { 'port:widgetPort#archive': entry({ ruling: 'D-999.4' }) }, upgradeNote: itemNote });
    expect(item.findings).toEqual([]);
    expect(item.ruled).toEqual(['port:widgetPort#archive (D-999.4)']);
    const deeper = verdict({ ledger: { a: entry({ ruling: 'D-999.4.1' }), b: entry({ ruling: 'D-999.' }) } });
    expect(deeper.findings.map((finding) => `${finding.subject} ${finding.message}`)).toEqual([
      'a `ruling` is not `D-nnn` or `D-nnn.n`',
      'b `ruling` is not `D-nnn` or `D-nnn.n`',
    ]);
  });
});

describe('contract-surface comparison — extensible closed sets (ruling D-302)', () => {
  const STATUSES = 'packages/contracts/src/statuses.ts';
  const statuses = (options: { marker?: string; status?: string; kinds?: string } = {}): string =>
    [
      "import { z } from 'zod';",
      options.marker ?? '',
      `export type Status = ${options.status ?? "'a' | 'b'"};`,
      `export const kindSchema = z.enum([${options.kinds ?? "'x', 'y'"}]);`,
      options.marker?.replace('Status', 'Kind') ?? '',
      'export type Kind = z.infer<typeof kindSchema>;',
      'export const kindRecordSchema = z.object({ kinds: z.array(kindSchema) });',
      'export type KindRecord = z.infer<typeof kindRecordSchema>;',
      '/** Container name: `statusPort`. */',
      'export interface StatusPort {',
      '  read(id: string): Promise<{ status: Status }>;',
      '  kinds(id: string): Promise<KindRecord>;',
      '  set(id: string, status: Status): Promise<void>;',
      '}',
      '',
    ].join('\n');
  const MARK = '/** @extensible unknown values: treat it as draft. */';
  const both = (base: string, head: string) => ({ base: { [STATUSES]: base }, head: { [STATUSES]: head } });

  it('lets a closed set the base marked gain a member in a read position, and only then', { timeout: TIMEOUT }, () => {
    const marked = verdict(both(statuses({ marker: MARK }), statuses({ marker: MARK, status: "'a' | 'b' | 'c'" })));
    expect(marked.findings).toEqual([]);
    expect(marked.extended).toEqual(['port:statusPort#read']);

    const unmarked = verdict(both(statuses(), statuses({ status: "'a' | 'b' | 'c'" })));
    expect(kinds(unmarked)).toEqual(['contract-changed-without-deprecation port:statusPort#read']);
    expect(unmarked.extended).toEqual([]);
  });

  it('takes the licence from the base: a marker new at HEAD licenses nothing yet', { timeout: TIMEOUT }, () => {
    const result = verdict(both(statuses(), statuses({ marker: MARK, status: "'a' | 'b' | 'c'" })));
    expect(kinds(result)).toEqual(['contract-changed-without-deprecation port:statusPort#read']);
  });

  it('reaches a `z.infer` of a marked `z.enum` through the records built from it', { timeout: TIMEOUT }, () => {
    const result = verdict(both(statuses({ marker: MARK }), statuses({ marker: MARK, kinds: "'x', 'y', 'z'" })));
    expect(result.findings).toEqual([]);
    expect(result.extended).toEqual(['port:statusPort#kinds']);
  });

  // Widening the base can only make a parameter check stricter, so this case cannot observe
  // whether the parameter assertion is flagged relaxable; it holds the outcome instead.
  it('judges a parameter strictly: a member removed from a set a consumer supplies is still a break', { timeout: TIMEOUT }, () => {
    const result = verdict(both(statuses({ marker: MARK }), statuses({ marker: MARK, status: "'b' | 'c'" })));
    expect(kinds(result)).toEqual(['contract-changed-without-deprecation port:statusPort#set']);
  });

  it('keys a closed set by its file and alias, so two files exporting one alias name stay apart', () => {
    const other = 'packages/contracts/src/other-statuses.ts';
    const { sets } = closedSets(tree('/contract-surface-fixture/base', {
      [STATUSES]: statuses(),
      [other]: `${MARK}\nexport type Status = 'q' | 'r';\n`,
    }));
    expect(sets.get(`${STATUSES}#Status`)?.members).toEqual(['a', 'b']);
    expect(sets.get(`${STATUSES}#Status`)?.handling).toBeNull();
    expect(sets.get(`${other}#Status`)?.members).toEqual(['q', 'r']);
    expect(sets.get(`${other}#Status`)?.handling).toBe('treat it as draft');
  });

  it('refuses a marker on a z.infer of a z.enum that is not exported', { timeout: TIMEOUT }, () => {
    const privateEnum = statuses({ marker: MARK }).replace('export const kindSchema', 'const kindSchema');
    const result = verdict(both(statuses(), privateEnum));
    expect(kinds(result)).toContain(
      kinds(result).find((finding) => finding.startsWith('extensible-marker-unparseable')),
    );
    expect(result.findings.filter((finding) => finding.kind === 'extensible-marker-unparseable')).toHaveLength(1);
  });

  it('refuses a marker outside the grammar, or on something that is not a closed set', { timeout: TIMEOUT }, () => {
    const noPeriod = verdict(both(statuses(), statuses({ marker: '/** @extensible unknown values: treat it as draft */' })));
    // The fixture puts the marker on both aliases, so both are refused.
    expect(kinds(noPeriod)).toEqual([
      expect.stringMatching(/^extensible-marker-unparseable packages\/contracts\/src\/statuses\.ts:/),
      expect.stringMatching(/^extensible-marker-unparseable packages\/contracts\/src\/statuses\.ts:/),
    ]);

    const onInterface = verdict({
      base: { [STATUSES]: statuses() },
      head: { [STATUSES]: statuses().replace('/** Container name: `statusPort`. */', '/**\n * Container name: `statusPort`.\n *\n * @extensible unknown values: ignore it.\n */') },
    });
    expect(kinds(onInterface)).toEqual([expect.stringMatching(/^extensible-marker-unparseable /)]);
  });

  it('holds the handling frozen while the marker stays, and lets the marker go', { timeout: TIMEOUT }, () => {
    const changed = verdict(both(statuses({ marker: MARK }), statuses({ marker: '/** @extensible unknown values: drop it. */' })));
    expect(kinds(changed)).toEqual(['frozen-contract-changed extensible:Kind', 'frozen-contract-changed extensible:Status']);

    const removed = verdict(both(statuses({ marker: MARK }), statuses()));
    expect(removed.findings).toEqual([]);
  });

  it('reports a ledger entry the marker now absorbs as stale', { timeout: TIMEOUT }, () => {
    const result = verdict({
      ...both(statuses({ marker: MARK }), statuses({ marker: MARK, status: "'a' | 'b' | 'c'" })),
      ledger: {
        'port:statusPort#read': {
          base: BASE_TAG,
          finding: 'contract-changed-without-deprecation',
          ruling: 'D-999',
          upgradeNote: 'status-c',
          why: 'A fixture ruling.',
        },
      },
    });
    expect(kinds(result)).toEqual(['stale-contract-break port:statusPort#read']);
  });
});

describe('contract-surface comparison — admin zones and record-tab hosts (197 WP-15, OQ-7 = A)', () => {
  const deprecated = (zone: string): string =>
    `  /** @deprecated since 0.1.0; use {@link AdminZoneNameSchema} instead. */\n  '${zone}',`;

  it('holds a zone name stable: a rename is a removal without deprecation', { timeout: TIMEOUT }, () => {
    const renamed = verdict({
      head: { [ZONES]: (text) => text.split("'widget.detail.after'").join("'widget.detail.below'") },
    });
    expect(kinds(renamed)).toEqual(['contract-removed-without-deprecation zone:widget.detail.after']);
    expect(renamed.removed).toEqual(['zone:widget.detail.after', 'zone:widget.detail.after#props']);
  });

  it('accepts a zone removed after a release that shipped it deprecated, its props following it', { timeout: TIMEOUT }, () => {
    const result = verdict({
      base: { [ZONES]: replace("  'widget.detail.after',", deprecated('widget.detail.after')) },
      head: {
        [ZONES]: (text) =>
          text
            .replace("  /** Below the widget detail. */\n  'widget.detail.after',\n", '')
            .replace("  'widget.detail.after': WidgetDetailZoneProps;\n", ''),
      },
    });
    expect(result.findings).toEqual([]);
    expect(result.removed).toEqual(['zone:widget.detail.after', 'zone:widget.detail.after#props']);
    expect(result.deprecatedAtBase).toBe(1);
  });

  it('accepts a new zone', { timeout: TIMEOUT }, () => {
    const result = verdict({
      head: {
        [ZONES]: (text) =>
          text
            .replace("  'widget.detail.tabs',\n", "  'widget.detail.tabs',\n  'widget.list.actions',\n")
            .replace("  'widget.detail.tabs': WidgetTabsZoneProps;\n", "  'widget.detail.tabs': WidgetTabsZoneProps;\n  'widget.list.actions': {};\n"),
      },
    });
    expect(result.findings).toEqual([]);
    expect(result.headEntries).toBe(result.baseEntries + 2);
  });

  it('refuses a zone marker outside the deprecation grammar', { timeout: TIMEOUT }, () => {
    const result = verdict({
      head: { [ZONES]: replace('  /** Below the widget detail. */', '  /** @deprecated Use the tabs. */') },
    });
    expect(kinds(result)).toEqual(['deprecation-unparseable zone:widget.detail.after']);
  });

  it('holds zone props additive-only in the read direction', { timeout: TIMEOUT }, () => {
    const grown = verdict({
      head: { [ZONES]: replace('  readonly canEdit: boolean;\n', '  readonly canEdit: boolean;\n  readonly locale: string;\n') },
    });
    expect(grown.findings).toEqual([]);

    const removedProp = verdict({ head: { [ZONES]: replace('  readonly canEdit: boolean;\n', '') } });
    expect(kinds(removedProp)).toEqual(['additive-contract-narrowed zone:widget.detail.after#props']);

    const retyped = verdict({ head: { [ZONES]: replace('readonly canEdit: boolean;', 'readonly canEdit: boolean | null;') } });
    expect(kinds(retyped)).toEqual(['additive-contract-narrowed zone:widget.detail.after#props']);
  });

  it('holds a reserved tab id stable: removed only after a deprecation release', { timeout: TIMEOUT }, () => {
    const red = verdict({ head: { [ZONES]: replace("['overview', 'history']", "['overview']") } });
    expect(kinds(red)).toEqual(['contract-removed-without-deprecation zone:widget.detail.tabs#reserved:history']);

    const green = verdict({
      base: {
        [ZONES]: replace(
          "['overview', 'history']",
          "[\n      'overview',\n      /** @deprecated since 0.1.0; no replacement: the history tab moved to the audit screen. */\n      'history',\n    ]",
        ),
      },
      head: { [ZONES]: replace("['overview', 'history']", "['overview']") },
    });
    expect(green.findings).toEqual([]);
    expect(green.removed).toEqual(['zone:widget.detail.tabs#reserved:history']);
    expect(green.deprecatedAtBase).toBe(1);

    const added = verdict({ head: { [ZONES]: replace("['overview', 'history']", "['overview', 'history', 'notes']") } });
    expect(added.findings).toEqual([]);
  });

  it('holds the default tab stable', { timeout: TIMEOUT }, () => {
    const result = verdict({ head: { [ZONES]: replace("defaultTab: 'overview'", "defaultTab: 'history'") } });
    expect(kinds(result)).toEqual(['contract-changed-without-deprecation zone:widget.detail.tabs#defaultTab']);
  });

  it('accepts a host declaration new at HEAD, and a record-tab zone removed whole after its deprecation', { timeout: TIMEOUT }, () => {
    const declaration = /export const RECORD_TAB_HOSTS = \{[\s\S]*?\} as const;\n/;
    const fresh = verdict({ base: { [ZONES]: (text) => text.replace(declaration, '') } });
    expect(fresh.findings).toEqual([]);
    expect(fresh.headEntries).toBe(fresh.baseEntries + 3);

    const gone = verdict({
      base: { [ZONES]: replace("  'widget.detail.tabs',", deprecated('widget.detail.tabs')) },
      head: {
        [ZONES]: (text) =>
          text
            .replace("  /** The widget record tab strip. */\n  'widget.detail.tabs',\n", '')
            .replace("  'widget.detail.tabs': WidgetTabsZoneProps;\n", '')
            .replace(declaration, ''),
      },
    });
    expect(gone.findings).toEqual([]);
    expect(gone.removed).toEqual([
      'zone:widget.detail.tabs',
      'zone:widget.detail.tabs#defaultTab',
      'zone:widget.detail.tabs#props',
      'zone:widget.detail.tabs#reserved:history',
      'zone:widget.detail.tabs#reserved:overview',
    ]);
  });

  it('refuses an empty zone population and a host declaration it cannot read', { timeout: TIMEOUT }, () => {
    const noZones = compare({ head: { [ZONES]: (text) => text.replace('AdminZoneNameSchema = z.enum', 'AdminZoneSchema = z.enum') } });
    expect('reason' in noZones && noZones.reason).toMatch(/HEAD population of `admin-zone` entries is empty/);

    const computed = compare({ head: { [ZONES]: replace("reservedIds: ['overview', 'history']", 'reservedIds: OWN_TABS') } });
    expect('reason' in computed && computed.reason).toMatch(/RECORD_TAB_HOSTS.*widget\.detail\.tabs/);

    const computedZone = compare({ head: { [ZONES]: replace("  'widget.detail.after',", '  `widget.${"detail"}.after`,') } });
    expect('reason' in computedZone && computedZone.reason).toMatch(/AdminZoneNameSchema/);
  });
});

describe('contract-surface comparison — record-tab host `saveSession` and `scopeLevels` (issue #2317)', () => {
  const HOST_ROW = "    defaultTab: 'overview',\n";
  const host = (fields: string) => replace(HOST_ROW, `${HOST_ROW}${fields}`);
  const session = (value: string) => host(`    saveSession: ${value},\n`);
  const levels = (list: string) => host(`    scopeLevels: ${list},\n`);
  const both = host("    saveSession: true,\n    scopeLevels: ['global', 'channel'],\n");

  it('derives one `#saveSession` row and one `#scope:<level>` row per level, children of the zone', { timeout: TIMEOUT }, () => {
    const result = verdict({ base: { [ZONES]: both }, head: { [ZONES]: both } });
    expect(result.findings).toEqual([]);
    // The 21 of the identical-trees fixture, plus `#saveSession` and two scope levels.
    expect(result.baseEntries).toBe(24);

    const { entries, unreadable } = deriveZoneSurface(tree('/contract-surface-fixture/head', { [ZONES]: both }));
    expect(unreadable).toEqual([]);
    const rows = entries
      .filter((entry) => entry.id.includes('#saveSession') || entry.id.includes('#scope:'))
      .map((entry) => `${entry.id} ${entry.kind} ${entry.tier} ${entry.direction} ${entry.parent ?? '-'}`);
    expect(rows).toEqual([
      'zone:widget.detail.tabs#saveSession record-tab-save-session stable identity zone:widget.detail.tabs',
      'zone:widget.detail.tabs#scope:global record-tab-scope-level stable identity zone:widget.detail.tabs',
      'zone:widget.detail.tabs#scope:channel record-tab-scope-level stable identity zone:widget.detail.tabs',
    ]);
  });

  it('derives no `#saveSession` row for a host whose `saveSession` is `false` or absent', () => {
    for (const edit of [{}, { [ZONES]: session('false') }]) {
      const { entries, unreadable } = deriveZoneSurface(tree('/contract-surface-fixture/head', edit));
      expect(unreadable).toEqual([]);
      expect(entries.filter((entry) => entry.id.endsWith('#saveSession'))).toEqual([]);
    }
  });

  it('holds `saveSession: true` stable: `false` or absent is a break, unless the base shipped it deprecated', { timeout: TIMEOUT }, () => {
    const base = { [ZONES]: session('true') };
    expect(kinds(verdict({ base, head: { [ZONES]: session('false') } }))).toEqual([
      'contract-removed-without-deprecation zone:widget.detail.tabs#saveSession',
    ]);
    const absent = verdict({ base });
    expect(kinds(absent)).toEqual(['contract-removed-without-deprecation zone:widget.detail.tabs#saveSession']);
    expect(absent.removed).toEqual(['zone:widget.detail.tabs#saveSession']);

    const deprecated = verdict({
      base: {
        [ZONES]: host(
          '    /** @deprecated since 0.1.0; no replacement: the widget editor drops its one Save. */\n    saveSession: true,\n',
        ),
      },
    });
    expect(deprecated.findings).toEqual([]);
    expect(deprecated.deprecatedAtBase).toBe(1);
  });

  it('accepts `saveSession` going from absent, or `false`, to `true`', { timeout: TIMEOUT }, () => {
    const fromAbsent = verdict({ head: { [ZONES]: session('true') } });
    expect(fromAbsent.findings).toEqual([]);
    expect(fromAbsent.headEntries).toBe(fromAbsent.baseEntries + 1);

    const fromFalse = verdict({ base: { [ZONES]: session('false') }, head: { [ZONES]: session('true') } });
    expect(fromFalse.findings).toEqual([]);
  });

  it('holds each scope level stable: a level removed is a break, a level added is not', { timeout: TIMEOUT }, () => {
    const base = { [ZONES]: levels("['global', 'channel', 'channel_language']") };
    const removed = verdict({ base, head: { [ZONES]: levels("['global', 'channel']") } });
    expect(kinds(removed)).toEqual(['contract-removed-without-deprecation zone:widget.detail.tabs#scope:channel_language']);

    const whole = verdict({ base });
    expect(kinds(whole)).toEqual([
      'contract-removed-without-deprecation zone:widget.detail.tabs#scope:channel',
      'contract-removed-without-deprecation zone:widget.detail.tabs#scope:channel_language',
      'contract-removed-without-deprecation zone:widget.detail.tabs#scope:global',
    ]);

    const deprecated = verdict({
      base: {
        [ZONES]: levels(
          "[\n      'global',\n      'channel',\n      /** @deprecated since 0.1.0; no replacement: widgets are no longer translated. */\n      'channel_language',\n    ]",
        ),
      },
      head: { [ZONES]: levels("['global', 'channel']") },
    });
    expect(deprecated.findings).toEqual([]);
    expect(deprecated.removed).toEqual(['zone:widget.detail.tabs#scope:channel_language']);

    const added = verdict({ base: { [ZONES]: levels("['global']") }, head: base });
    expect(added.findings).toEqual([]);
    expect(added.headEntries).toBe(added.baseEntries + 2);

    const fresh = verdict({ head: base });
    expect(fresh.findings).toEqual([]);
  });

  it('lets `#saveSession` and the scope levels follow a record-tab zone removed after its deprecation', { timeout: TIMEOUT }, () => {
    const declaration = /export const RECORD_TAB_HOSTS = \{[\s\S]*?\} as const;\n/;
    const result = verdict({
      base: {
        [ZONES]: (text) =>
          both(text).replace(
            "  'widget.detail.tabs',",
            "  /** @deprecated since 0.1.0; use {@link AdminZoneNameSchema} instead. */\n  'widget.detail.tabs',",
          ),
      },
      head: {
        [ZONES]: (text) =>
          text
            .replace("  /** The widget record tab strip. */\n  'widget.detail.tabs',\n", '')
            .replace("  'widget.detail.tabs': WidgetTabsZoneProps;\n", '')
            .replace(declaration, ''),
      },
    });
    expect(result.findings).toEqual([]);
    expect(result.removed).toEqual(
      expect.arrayContaining([
        'zone:widget.detail.tabs#saveSession',
        'zone:widget.detail.tabs#scope:channel',
        'zone:widget.detail.tabs#scope:global',
      ]),
    );
  });

  it('refuses a `saveSession` or `scopeLevels` it cannot read as literals', { timeout: TIMEOUT }, () => {
    for (const [edit, pattern] of [
      [session('SAVES'), /widget\.detail\.tabs.*`saveSession` is not `true` or `false`/],
      [session("'true'"), /widget\.detail\.tabs.*`saveSession` is not `true` or `false`/],
      [levels('LEVELS'), /widget\.detail\.tabs.*`scopeLevels` is not an array of string literals/],
      [levels("['global', ...MORE]"), /widget\.detail\.tabs.*`scopeLevels` is not an array of string literals/],
    ] as const) {
      const head = compare({ head: { [ZONES]: edit } });
      expect('reason' in head && head.reason).toMatch(pattern);
      const base = compare({ base: { [ZONES]: edit } });
      expect('reason' in base && base.reason).toMatch(/base tree .* cannot read as literals/);
    }
  });

  it('derives the rows of the current tree', () => {
    const { entries, unreadable } = deriveZoneSurface(readContractTree(REPO_ROOT));
    expect(unreadable).toEqual([]);
    const rows = entries
      .filter((entry) => entry.kind === 'record-tab-save-session' || entry.kind === 'record-tab-scope-level')
      .map((entry) => entry.id)
      .sort();
    expect(rows).toEqual([
      'zone:customer.detail.tabs#saveSession',
      'zone:organization.detail.tabs#saveSession',
      'zone:product.editor.tabs#saveSession',
      'zone:product.editor.tabs#scope:channel',
      'zone:product.editor.tabs#scope:channel_language',
      'zone:product.editor.tabs#scope:global',
    ]);
  });
});

describe('contract-surface comparison — a parameter shipped deprecated (issue #2539)', () => {
  const SIGNATURE = '  archive(id: string)';
  const ARCHIVE = 'port:widgetPort#archive';
  const CHANGED = `contract-changed-without-deprecation ${ARCHIVE}`;
  const marked = (version = '0.1.0'): string => `/** @deprecated since ${version}; no replacement: nothing reads it. */`;
  const archive = (parameters: string): Edit => ({ [WIDGETS]: replace(SIGNATURE, `  archive(${parameters})`) });
  const change = (base: string, head: string): ContractSurfaceResult => verdict({ base: archive(base), head: archive(head) });

  it.each([
    ['the last one is gone', `id: string, ${marked()} audit: object`, 'id: string'],
    ['an optional one is gone', `id: string, ${marked()} audit?: object`, 'id: string'],
    ['one between two others is gone', `id: string, ${marked()} audit: object, force?: boolean`, 'id: string, force?: boolean'],
    ['its type changed', `id: string, ${marked()} audit: object`, 'id: string, audit: string'],
    ['an optional one changed its type', `id: string, ${marked()} audit?: object`, 'id: string, audit?: string'],
  ])('accepts the method when %s', { timeout: TIMEOUT }, (_name, base, head) => {
    const result = change(base, head);
    expect(result.findings).toEqual([]);
    expect(result.changed).toEqual([ARCHIVE]);
  });

  it.each([
    ['the base did not mark it', 'id: string, audit: object', 'id: string'],
    ['the base marker is outside the grammar', `id: string, /** @deprecated Ignored. */ audit: object`, 'id: string'],
    ['another parameter changed too', `id: string, ${marked()} audit: object`, 'id: number'],
    ['a required one replaced it', `id: string, ${marked()} audit: object`, 'id: string, reason: string'],
    ['a caller could leave it out and no longer can', `id: string, ${marked()} audit?: object`, 'id: string, audit: string'],
  ])('refuses the method when %s', { timeout: TIMEOUT }, (_name, base, head) => {
    expect(kinds(change(base, head))).toEqual([CHANGED]);
  });

  it('refuses a parameter taken out in the release that marks it', { timeout: TIMEOUT }, () => {
    expect(kinds(change('id: string, audit: object', `id: string, ${marked('0.2.0')} audit: string`))).toEqual([CHANGED]);
  });

  it('licenses no return type and no removal of the method', { timeout: TIMEOUT }, () => {
    const base = archive(`id: string, ${marked()} audit: object`);
    const widened = verdict({
      base,
      head: { [WIDGETS]: replace(`${SIGNATURE}: Promise<void>`, '  archive(id: string): Promise<string>') },
    });
    expect(kinds(widened)).toEqual([CHANGED]);
    expect(widened.findings[0]?.message).toContain('return type');
    const removed = verdict({ base, head: { [WIDGETS]: replace(`${SIGNATURE}: Promise<void>;`, '') } });
    expect(kinds(removed)).toEqual([`contract-removed-without-deprecation ${ARCHIVE}`]);
  });

  it('reads a member declared as a function property', { timeout: TIMEOUT }, () => {
    const property = (parameters: string): Edit => ({
      [WIDGETS]: replace(`${SIGNATURE}: Promise<void>`, `  archive: (${parameters}) => Promise<void>`),
    });
    expect(verdict({ base: property(`id: string, ${marked()} audit: object`), head: property('id: string') }).findings).toEqual([]);
  });

  it('gives a method with a rest parameter no licence', { timeout: TIMEOUT }, () => {
    expect(kinds(change(`id: string, ${marked()} audit: object, ...tags: string[]`, 'id: string, ...tags: string[]'))).toEqual([CHANGED]);
  });

  it('holds the marker to the grammar and to the release it ships in', { timeout: TIMEOUT }, () => {
    const at = (marker: string): string[] => kinds(change('id: string, audit?: object', `id: string, ${marker} audit?: object`));
    expect(at('/** @deprecated Ignored. */')).toEqual([`deprecation-unparseable ${ARCHIVE}(audit)`]);
    expect(at(marked('0.1.0'))).toEqual([`deprecation-backdated ${ARCHIVE}(audit)`]);
    expect(at(marked('0.9.0'))).toEqual([`deprecation-postdated ${ARCHIVE}(audit)`]);
    expect(at(marked('0.2.0'))).toEqual([]);
    const shipped = `id: string, ${marked('0.1.0')} audit?: object`;
    expect(change(shipped, shipped).findings).toEqual([]);
  });
});

describe('contract-surface comparison — a nominal brand both trees declare', () => {
  // Both trees are one program, so a `unique symbol` brand the base and HEAD each
  // declare is two symbols, and a branded type was assignable to neither copy of
  // itself. That reported `CustomerAccountCommandPort.create` and
  // `createStandalone` changed against `v0.114.0` with an empty source diff: their
  // `options.buyerSelfService` is the branded `BuyerSelfServiceCallGrant`.
  const GRANTS = 'packages/contracts/src/grants.ts';
  const INDEX = 'packages/contracts/src/index.ts';
  const GADGETS = 'packages/modules/gadgets/src/ports/index.ts';
  const grants = [
    '/** Nominal brand: a grant is never written by hand. */',
    'declare const CALL_GRANT: unique symbol;',
    'export interface CallGrant {',
    '  readonly action: string;',
    '  readonly [CALL_GRANT]: true;',
    '}',
    'export declare const TOKEN_BRAND: unique symbol;',
    'export type Token = string & { readonly [TOKEN_BRAND]: true };',
    '',
  ].join('\n');
  const branded: Edit = {
    [GRANTS]: grants,
    [INDEX]: "export * from './grants.js';\n",
    [WIDGETS]: (text) =>
      `import type { CallGrant, Token } from './grants.js';\n${text.replace(
        '  archive(id: string): Promise<void>;',
        '  archive(id: string, options?: { readonly grant?: CallGrant }): Promise<Token>;',
      )}`,
    [GADGETS]: [
      "import type { CallGrant } from '@endora-commerce/contracts';",
      '/** Container name: `gadgetPort`. */',
      'export interface GadgetPort {',
      '  claim(grant: CallGrant): Promise<void>;',
      '}',
      '',
    ].join('\n'),
  };
  const withGrants = (change: (text: string) => string): Edit => ({ ...branded, [GRANTS]: change(grants) });

  it('reads identical branded signatures as unchanged, through a relative import and a package import', { timeout: TIMEOUT }, () => {
    const result = verdict({ base: branded, head: branded });
    expect(result.findings).toEqual([]);
    expect(result.changed).toEqual([]);
    expect(result.baseEntries).toBe(result.headEntries);
    // The module port is in the population, so its assertion was made, not skipped.
    expect(result.baseEntries).toBe(24);
  });

  it('still refuses a real narrowing of the branded type', { timeout: TIMEOUT }, () => {
    const result = verdict({
      base: branded,
      head: withGrants(replace('  readonly action: string;', "  readonly action: 'widget.archive';")),
    });
    expect(kinds(result)).toEqual([
      'contract-changed-without-deprecation port:gadgetPort#claim',
      'contract-changed-without-deprecation port:widgetPort#archive',
    ]);
  });

  it('still refuses a widened branded return', { timeout: TIMEOUT }, () => {
    const result = verdict({
      base: branded,
      head: withGrants(replace('export type Token = string &', 'export type Token = (string | number) &')),
    });
    expect(kinds(result)).toEqual(['contract-changed-without-deprecation port:widgetPort#archive']);
  });

  it('holds a brand to its declaration: one HEAD renamed is another brand', { timeout: TIMEOUT }, () => {
    const result = verdict({
      base: branded,
      head: withGrants((text) => text.split('CALL_GRANT').join('CALLER_GRANT')),
    });
    expect(kinds(result)).toEqual([
      'contract-changed-without-deprecation port:gadgetPort#claim',
      'contract-changed-without-deprecation port:widgetPort#archive',
    ]);
  });

  it('holds a brand to its file: one HEAD moved to another file is another brand', { timeout: TIMEOUT }, () => {
    const result = verdict({
      base: branded,
      head: {
        ...withGrants(
          replace(
            'declare const CALL_GRANT: unique symbol;',
            "import { CALL_GRANT } from './brands.js';",
          ),
        ),
        'packages/contracts/src/brands.ts': 'export declare const CALL_GRANT: unique symbol;\n',
      },
    });
    expect(kinds(result)).toEqual([
      'contract-changed-without-deprecation port:gadgetPort#claim',
      'contract-changed-without-deprecation port:widgetPort#archive',
    ]);
  });

  it('keeps a brand when only the lines around it move', { timeout: TIMEOUT }, () => {
    const result = verdict({
      base: branded,
      head: withGrants((text) => `/** A preamble that moves the declaration down. */\n\n${text}`),
    });
    expect(result.findings).toEqual([]);
  });
});

describe('contract-surface comparison — a marker names the next release, not a later one', () => {
  it('refuses a postdated marker and accepts each release that can follow the base', { timeout: TIMEOUT }, () => {
    const marker = (version: string) =>
      replace('  archive(id: string)', `  /** @deprecated since ${version}; use {@link WidgetPort.rename} instead. */\n  archive(id: string)`);
    expect(kinds(verdict({ head: { [WIDGETS]: marker('0.5.0') } }))).toEqual(['deprecation-postdated port:widgetPort#archive']);
    for (const next of ['0.1.1', '0.2.0', '1.0.0']) {
      expect(verdict({ head: { [WIDGETS]: marker(next) } }).findings).toEqual([]);
    }
  });
});
