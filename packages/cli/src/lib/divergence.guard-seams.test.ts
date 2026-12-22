import { describe, expect, it } from 'vitest';

import { deriveDivergence, deriveSeamSites, type DivergenceInput, type OverlaySource } from './divergence.js';

/**
 * Issue #1994 — the seam scanner around guard-seam decorations (189 FR-051, FR-052; D-296).
 *
 * 1. A `di` reached through a destructuring or an alias of the context is the same
 *    `ModuleContext.di`, so a decoration written on it is a site like `ctx.di.decorate(…)` is.
 * 2. The `deprecated-decoration` finding names a file and no line, so two calls on one seam
 *    in one module raise it once — as composition's own refusal does, per module and seam.
 */

const ROOT = 'apps/acme/modules';
const FILE = `${ROOT}/acme_overlay/backend.ts`;

function overlay(body: string, moduleId = 'acme_overlay', file = FILE): OverlaySource {
  return {
    moduleId,
    file,
    text:
      `import type { ModuleContext } from '@endora-commerce/platform/kernel';\n` +
      `export function registerModule(ctx: ModuleContext): void {\n${body}\n}\n`,
  };
}

function derive(sources: readonly OverlaySource[], overlayModules: readonly string[] = ['acme_overlay']) {
  const input: DivergenceInput = {
    deployment: 'acme',
    overlayRoot: ROOT,
    overlayModules,
    sources,
    routes: new Map(),
    owners: new Map([['pricingService', 'price_lists']]),
    rootSupplied: new Set(['commandBus', 'auditLogService', 'eventBus', 'emFactory']),
    declaration: { omittedModules: [], decorationOrder: {}, reasons: {} },
    seams: [],
  };
  return deriveDivergence(input);
}

function guardSeamFindings(sources: readonly OverlaySource[], overlayModules?: readonly string[]) {
  return derive(sources, overlayModules).findings.filter((finding) => finding.kind === 'deprecated-decoration');
}

describe('a `di` reached through a destructuring or an alias is the context’s (issue #1994)', () => {
  it.each([
    ['a destructuring', `  const { di } = ctx;\n  di.decorate<Bus>('commandBus', (inner) => inner);`],
    ['a renamed destructuring', `  const { di: kernel } = ctx;\n  kernel.decorate<Bus>('commandBus', (inner) => inner);`],
    ['an alias', `  const d = ctx.di;\n  d.decorate<Bus>('commandBus', (inner) => inner);`],
    ['an alias of an alias', `  const d = ctx.di;\n  const e = d;\n  e.decorate<Bus>('commandBus', (inner) => inner);`],
  ])('reads a decoration written on %s as a `di.decorate` site', (_label, body) => {
    const sites = deriveSeamSites([overlay(body)]);
    expect(sites).toEqual([
      expect.objectContaining({ moduleId: 'acme_overlay', seam: 'di.decorate', subject: 'commandBus' }),
    ]);
  });

  it('raises the guard-seam error for a destructured decoration, with its entry', () => {
    const body = `  const { di } = ctx;\n  di.decorate<Bus>('commandBus', (inner) => inner);`;
    const result = derive([overlay(body)]);
    expect(result.findings.filter((finding) => finding.kind === 'deprecated-decoration')).toEqual([
      expect.objectContaining({ severity: 'error', where: FILE }),
    ]);
    expect(result.report.entries).toContainEqual(
      expect.objectContaining({ kind: 'decoration', subject: 'commandBus', owner: null }),
    );
  });

  it('reads the other `di` members through the alias too', () => {
    const body =
      `  const { di } = ctx;\n` +
      `  di.register({ acmeService: ctx.asValue(1) });\n` +
      `  di.providePort('acmeReadPort', ctx.asValue(1));\n` +
      `  di.decorate<Pricing>('pricingService', (inner) => inner);`;
    expect(deriveSeamSites([overlay(body)]).map((site) => [site.seam, site.subject])).toEqual([
      ['di.register', 'acmeService'],
      ['di.providePort', 'acmeReadPort'],
      ['di.decorate', 'pricingService'],
    ]);
  });

  it('does not read a `di` destructured from something that is not the context', () => {
    const body =
      `  const { di } = somethingElse;\n  di.decorate('commandBus', (inner) => inner);\n` +
      `  const d = other.di;\n  d.decorate('commandBus', (inner) => inner);`;
    expect(deriveSeamSites([overlay(body)])).toEqual([]);
  });
});

describe('one guard-seam finding per module and seam (issue #1994)', () => {
  it('raises one finding for two decorations of one seam in one module', () => {
    const body =
      `  ctx.di.decorate<Bus>('commandBus', (inner) => inner);\n` +
      `  ctx.di.decorate<Bus>('commandBus', (inner) => inner);`;
    expect(guardSeamFindings([overlay(body)])).toHaveLength(1);
  });

  it('raises one finding when the two decorations sit in two files of one module', () => {
    const decorate = `  ctx.di.decorate<Bus>('commandBus', (inner) => inner);`;
    const findings = guardSeamFindings([
      overlay(decorate),
      overlay(decorate, 'acme_overlay', `${ROOT}/acme_overlay/backend/extra.ts`),
    ]);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.where).toBe(FILE);
  });

  it('still raises one per seam, and one per module', () => {
    const body =
      `  ctx.di.decorate<Bus>('commandBus', (inner) => inner);\n` +
      `  ctx.di.decorate<Bus>('eventBus', (inner) => inner);`;
    expect(guardSeamFindings([overlay(body)])).toHaveLength(2);
    const decorate = `  ctx.di.decorate<Bus>('commandBus', (inner) => inner);`;
    expect(
      guardSeamFindings(
        [overlay(decorate), overlay(decorate, 'beta_overlay', `${ROOT}/beta_overlay/backend.ts`)],
        ['acme_overlay', 'beta_overlay'],
      ),
    ).toHaveLength(2);
  });
});
