/**
 * Issue #2081 — `ctx.commandHooks(fieldSlotHook({ … }))`, the form
 * `fieldSlotHook`'s JSDoc and `specs/193-admin-form-extensions/contracts/field-slots.md`
 * §4 document, reads to the same `command-hook` entries as the literal entries
 * the helper builds: one per `on` ref, phase `beforeCommit`, id the spec's own
 * with one ref and `<id>-<action slug>` with several. Any other non-literal
 * argument stays a `computed-subject` that names the call.
 *
 * Pure over `deriveDivergence`, so the overlay source enters at the top of the
 * analysis.
 */
import { describe, expect, it } from 'vitest';

import { renderDivergenceMarkdown } from '../src/lib/divergence-artefacts.js';
import { deriveDivergence, type DivergenceInput } from '../src/lib/divergence.js';

const HEADER = `
import { ORGANIZATION_HOOKABLE_ACTIONS as ORG } from '@endora-commerce/contracts';
import { fieldSlotHook } from '@endora-commerce/platform/kernel';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import { z } from 'zod';
`;

const HELPER = `${HEADER}
const ID = 'erp-code';

export function registerModule(ctx: ModuleContext): void {
  ctx.commandHooks(fieldSlotHook({
    id: ID,
    on: [ORG.create, ORG.adminPatch],
    schema: z.strictObject({ code: z.string().optional() }),
    write: async () => ['code'],
  }));
  ctx.commandHooks(fieldSlotHook({
    id: 'erp-region',
    on: [ORG.register],
    schema: z.strictObject({ region: z.string().optional() }),
    write: async () => ['region'],
  }));
}
`;

const LITERAL = `${HEADER}
const handler = async (): Promise<void> => undefined;

export function registerModule(ctx: ModuleContext): void {
  ctx.commandHooks([
    { id: 'erp-code-organization-create', on: ORG.create, phase: 'beforeCommit', handler },
    { id: 'erp-code-organization-admin-patch', on: ORG.adminPatch, phase: 'beforeCommit', handler },
  ]);
  ctx.commandHooks([
    { id: 'erp-region', on: ORG.register, phase: 'beforeCommit', handler },
  ]);
}
`;

function input(text: string): DivergenceInput {
  return {
    deployment: 'acme',
    overlayRoot: 'backend/src/apps/acme/modules',
    overlayModules: ['acme_erp'],
    sources: [{ moduleId: 'acme_erp', file: 'backend/src/apps/acme/modules/acme_erp/backend.ts', text }],
    routes: new Map(),
    owners: new Map(),
    rootSupplied: new Set(),
    actionOwners: new Map([
      ['organization.register', 'organizations'],
      ['organization.create', 'organizations'],
      ['organization.admin_patch', 'organizations'],
    ]),
    declaration: { omittedModules: [], decorationOrder: {}, reasons: {} },
    seams: ['commandHooks'],
  };
}

function computed(text: string): string[] {
  return deriveDivergence(input(text))
    .findings.filter((finding) => finding.kind === 'computed-subject')
    .map((finding) => finding.detail);
}

describe('`ctx.commandHooks(fieldSlotHook({ … }))` (issue #2081)', () => {
  it('reads to the same command-hook entries as the literal entries fieldSlotHook builds', () => {
    const helper = deriveDivergence(input(HELPER));
    const literal = deriveDivergence(input(LITERAL));
    const hooks = (report: typeof helper.report) => report.entries.filter((entry) => entry.kind === 'command-hook');

    expect(hooks(helper.report).map((entry) => entry.key)).toEqual([
      'command-hook:acme_erp:organization.admin_patch#erp-code-organization-admin-patch',
      'command-hook:acme_erp:organization.create#erp-code-organization-create',
      'command-hook:acme_erp:organization.register#erp-region',
    ]);
    expect(hooks(helper.report)).toEqual(hooks(literal.report));
    expect(helper.findings.filter((finding) => finding.kind === 'computed-subject')).toEqual([]);
    expect(helper.findings).toEqual(literal.findings);
  });

  it('reads the helper under an import alias, and spread into a literal array beside literal entries', () => {
    const text = `
import { ORGANIZATION_HOOKABLE_ACTIONS as ORG } from '@endora-commerce/contracts';
import { fieldSlotHook as slot, type ModuleContext } from '@endora-commerce/platform/kernel';

export function registerModule(ctx: ModuleContext): void {
  ctx.commandHooks([
    ...slot({ id: 'erp-region', on: [ORG.register], schema, write }),
    { id: 'audit', on: ORG.create, phase: 'afterCommit', handler },
  ]);
}
`;
    const { report, findings } = deriveDivergence(input(text));
    expect(report.entries.filter((entry) => entry.kind === 'command-hook').map((entry) => entry.key)).toEqual([
      'command-hook:acme_erp:organization.create#audit',
      'command-hook:acme_erp:organization.register#erp-region',
    ]);
    expect(findings.filter((finding) => finding.kind === 'computed-subject')).toEqual([]);
  });

  it('refuses a variable argument, naming the call and the forms it reads', () => {
    const text = `${HEADER}
const HOOKS = fieldSlotHook({ id: 'erp-code', on: [ORG.create], schema, write });

export function registerModule(ctx: ModuleContext): void {
  ctx.commandHooks(HOOKS);
}
`;
    expect(computed(text)).toEqual([
      expect.stringMatching(/ctx\.commandHooks\(HOOKS\).*literal array of entries.*fieldSlotHook\(\{ … \}\)/s),
    ]);
  });

  it('refuses a spread of an imported array, naming the spread', () => {
    const text = `${HEADER}
import { ERP_HOOKS } from './hooks.js';

export function registerModule(ctx: ModuleContext): void {
  ctx.commandHooks([...ERP_HOOKS]);
}
`;
    expect(computed(text)).toEqual([expect.stringMatching(/\.\.\.ERP_HOOKS.*fieldSlotHook\(\{ … \}\)/s)]);
  });

  it('refuses a fieldSlotHook whose `on` is not a literal array, and one not imported from the platform', () => {
    const variableOn = `${HEADER}
const ON = [ORG.create];

export function registerModule(ctx: ModuleContext): void {
  ctx.commandHooks(fieldSlotHook({ id: 'erp-code', on: ON, schema, write }));
}
`;
    expect(computed(variableOn)).toEqual([expect.stringContaining("fieldSlotHook({ id: 'erp-code', on: ON")]);

    const local = `
import { ORGANIZATION_HOOKABLE_ACTIONS as ORG } from '@endora-commerce/contracts';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import { fieldSlotHook } from './my-hooks.js';

export function registerModule(ctx: ModuleContext): void {
  ctx.commandHooks(fieldSlotHook({ id: 'erp-code', on: [ORG.create], schema, write }));
}
`;
    expect(computed(local)).toEqual([expect.stringContaining('fieldSlotHook(')]);
  });

  it('keeps a ref it cannot resolve a computed-subject, while the helper’s other refs still read', () => {
    const text = `${HEADER}
export function registerModule(ctx: ModuleContext): void {
  ctx.commandHooks(fieldSlotHook({ id: 'erp-code', on: [ORG.create, LOCAL_REF], schema, write }));
}
`;
    const { report, findings } = deriveDivergence(input(text));
    expect(report.entries.map((entry) => entry.key)).toEqual([
      'command-hook:acme_erp:organization.create#erp-code-organization-create',
    ]);
    expect(findings.filter((finding) => finding.kind === 'computed-subject').map((finding) => finding.detail)).toEqual([
      expect.stringContaining('LOCAL_REF'),
    ]);
  });
});

/**
 * Owner ruling D-300.80 (`specs/193-admin-form-extensions/`, issue #2080): the
 * writers of a projected core key outside the hook's `on` are listed in
 * `projects.unprojected`, each with a reason, and the divergence report shows
 * each under the hook's `command-hook` entries.
 */
describe('`fieldSlotHook` `projects.unprojected` (D-300.80)', () => {
  const PROJECTED = `${HEADER}
import { ORGANIZATION_FIELD_SET } from '@endora-commerce/contracts';

export function registerModule(ctx: ModuleContext): void {
  ctx.commandHooks(fieldSlotHook({
    id: 'erp-policy',
    on: [ORG.create, ORG.adminPatch],
    schema,
    write,
    projects: {
      fieldSet: ORGANIZATION_FIELD_SET,
      mismatchCode: 'ACME_POLICY_MISMATCH',
      entries: [{ key: 'fulfilmentStrategy', from: 'policy', project, current }],
      unprojected: [
        { action: 'organization.merge.start', reason: 'A merge keeps the survivor’s policy.' },
        { action: 'organization.merge.finalize', reason: 'The finalisation ' + 'writes what the start fixed.' },
      ],
    },
  }));
}
`;
  const unprojected = [
    { action: 'organization.merge.finalize', reason: 'The finalisation writes what the start fixed.' },
    { action: 'organization.merge.start', reason: 'A merge keeps the survivor’s policy.' },
  ];

  it('carries each unprojected writer and its reason, sorted by action, on every entry of the hook', () => {
    const { report, findings } = deriveDivergence(input(PROJECTED));
    const hooks = report.entries.filter((entry) => entry.kind === 'command-hook');
    expect(hooks.map((entry) => entry.key)).toEqual([
      'command-hook:acme_erp:organization.admin_patch#erp-policy-organization-admin-patch',
      'command-hook:acme_erp:organization.create#erp-policy-organization-create',
    ]);
    for (const entry of hooks) expect(entry.detail).toEqual({ kind: 'command-hook', phase: 'beforeCommit', id: entry.detail.kind === 'command-hook' ? entry.detail.id : '', unprojected });
    expect(findings.filter((finding) => finding.kind === 'computed-subject')).toEqual([]);
  });

  it('carries no unprojected member for a hook without projects, or whose projects lists none', () => {
    const { report } = deriveDivergence(input(HELPER));
    for (const entry of report.entries) expect(entry.detail).not.toHaveProperty('unprojected');
    const none = PROJECTED.replace(/unprojected: \[[\s\S]*?\],\n    \},/u, '},');
    const bare = deriveDivergence(input(none));
    expect(bare.report.entries).toHaveLength(2);
    for (const entry of bare.report.entries) expect(entry.detail).not.toHaveProperty('unprojected');
  });

  it('shows each unprojected writer with its reason in the report', () => {
    const markdown = renderDivergenceMarkdown(deriveDivergence(input(PROJECTED)).report);
    const row = markdown.split('\n').find((line) => line.includes('erp-policy-organization-admin-patch'));
    expect(row).toContain('`organization.merge.start`');
    expect(row).toContain('A merge keeps the survivor’s policy.');
    expect(row).toContain('`organization.merge.finalize`');
  });

  it('refuses an unprojected list it cannot read, naming the call', () => {
    const variable = PROJECTED.replace(/unprojected: \[[\s\S]*?\],\n    \},/u, 'unprojected: GAPS,\n    },');
    const { report, findings } = deriveDivergence(input(variable));
    expect(findings.filter((finding) => finding.kind === 'computed-subject').map((finding) => finding.detail)).toEqual([
      expect.stringMatching(/unprojected.*GAPS/s),
    ]);
    expect(report.entries.filter((entry) => entry.kind === 'command-hook')).toEqual([]);
  });
});
