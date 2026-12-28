import { describe, expect, it } from 'vitest';

import {
  analyse,
  analysePromptTools,
  findAdminRoutes,
  findPromptTools,
  isSufficient,
  resolveTarget,
  type ActionRecord,
} from '../../../scripts/check-action-route-permissions.js';
import { statSync, utimesSync } from 'node:fs';
import { join } from 'node:path';

import {
  createMovedModuleTreeFixture,
  createSplitModuleTreeFixture,
  KEPT_MODULE,
} from '../../helpers/moved-module-tree-fixture.js';
import { createEmittingPackageFixture } from '../../helpers/emitted-freshness-fixture.js';
import {
  checkEmittedFreshness,
  emittingPackages,
  freshnessRefusal,
  nodeFreshnessFs,
  rootExportOf,
  sourceOfEmitted,
} from '../../../scripts/lib/emitted-freshness.js';

/**
 * The shapes `check-action-route-permissions` claims to refuse, and the ones it
 * claims not to (issue #232).
 *
 * The check answers a question two existing sweeps cannot: not "is this code
 * real" (`permission-inventory.test.ts`, both directions) but "is this code the
 * one enforced on **this action's** target". Both defects that produced it —
 * `settings:open-settings` declaring nothing, `inventory:open-inventory`
 * declaring `catalog:write` against an `orders:read` route — were green in the
 * set sweeps, because both codes were real, declared and enforced somewhere.
 *
 * Every fixture below is source text: the route half of the comparison is read
 * out of a Fastify registration, and a test handing over a ready-made route
 * record would prove the comparison while leaving the gate reading — where all
 * the spellings live — unproven.
 */

const ROUTES_FILE = 'modules/inventory/routes.admin.ts';

function sources(text: string, file = ROUTES_FILE): Map<string, string> {
  return new Map([[file, text]]);
}

function action(overrides: Partial<ActionRecord> = {}): ActionRecord {
  return {
    moduleId: 'inventory',
    actionId: 'open-inventory',
    targetRoute: '/inventory',
    requiredPermission: 'orders:read',
    ...overrides,
  };
}

describe('check-action-route-permissions — the three findings', () => {
  const gatedList = `
    app.get('/api/v1/admin/inventory', { preHandler: requireAdmin('orders:read') }, handler);
  `;

  it('reports an action that declares no code while its target enforces one', () => {
    const result = analyse({
      sources: sources(gatedList),
      actions: [{ moduleId: 'inventory', actionId: 'open-inventory', targetRoute: '/inventory' }],
    }, {});
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.kind).toBe('missing');
    expect(result.findings[0]?.enforced).toBe('orders:read');
    expect(result.findings[0]?.declared).toBeNull();
  });

  it('reports an action whose code is a real code enforced on another route', () => {
    // The `inventory` defect exactly: `catalog:write` is a real, declared,
    // enforced code — which is why both directions of the set sweep passed it.
    const result = analyse({
      sources: sources(gatedList),
      actions: [action({ requiredPermission: 'catalog:write' })],
    }, {});
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.kind).toBe('mismatched');
    expect(result.findings[0]?.enforced).toBe('orders:read');
    expect(result.findings[0]?.where).toContain('GET /api/v1/admin/inventory');
  });

  it('reports a target route no registration corresponds to', () => {
    const result = analyse({
      sources: sources(gatedList),
      actions: [action({ actionId: 'open-ghost', targetRoute: '/ghost', moduleId: 'ghosts' })],
    }, {});
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.kind).toBe('unresolvable');
    expect(result.findings[0]?.where).toContain('no /api/v1/admin route corresponds');
  });

  it('reports candidates that disagree rather than picking one of them', () => {
    const result = analyse({
      sources: sources(`
        app.get('/api/v1/admin/platform/modules/state', { preHandler: requireAdmin('platform.modules.read') }, handler);
        app.get('/api/v1/admin/platform/modules/presence', { preHandler: requireAdmin() }, handler);
      `),
      actions: [
        action({
          moduleId: '_lifecycle',
          actionId: 'open-platform-modules',
          targetRoute: '/platform/modules',
          requiredPermission: 'platform.modules.read',
        }),
      ],
    }, {});
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.kind).toBe('unresolvable');
    expect(result.findings[0]?.enforced).toBe('(ambiguous)');
  });

  it('reports a gate it cannot read rather than treating the route as ungated', () => {
    // The failure this check would otherwise hide: an unreadable `preHandler`
    // read as "no gate" turns every `missing` finding under it into a pass.
    const result = analyse({
      sources: sources(`
        app.get('/api/v1/admin/inventory', { preHandler: guards[level] }, handler);
      `),
      actions: [{ moduleId: 'inventory', actionId: 'open-inventory', targetRoute: '/inventory' }],
    }, {});
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.kind).toBe('unresolvable');
    expect(result.findings[0]?.enforced).toBe('(unreadable gate)');
  });

  it('says nothing when the declared code is the one the route enforces', () => {
    expect(analyse({ sources: sources(gatedList), actions: [action()] }, {}).findings).toEqual([]);
  });
});

describe('check-action-route-permissions — what "agrees" means', () => {
  it('accepts either member of an any-of gate, because either passes it', () => {
    const text = `
      app.get('/api/v1/admin/organizations', {
        preHandler: requireAdminAny(['customers:read', 'customers:manage']),
      }, handler);
    `;
    for (const code of ['customers:read', 'customers:manage']) {
      const result = analyse(
        {
          sources: sources(text, 'modules/organizations/routes.admin.ts'),
          actions: [
            action({
              moduleId: 'organizations',
              actionId: 'open-organizations',
              targetRoute: '/organizations',
              requiredPermission: code,
            }),
          ],
        },
        {},
      );
      expect(result.findings, `${code} should pass the any-of gate`).toEqual([]);
    }
  });

  it('refuses a code that is in neither member of an any-of gate', () => {
    const result = analyse({
      sources: sources(
        "app.get('/api/v1/admin/organizations', { preHandler: requireAdminAny(['customers:read', 'customers:manage']) }, handler);",
        'modules/organizations/routes.admin.ts',
      ),
      actions: [
        action({
          moduleId: 'organizations',
          actionId: 'open-organizations',
          targetRoute: '/organizations',
          requiredPermission: 'catalog:read',
        }),
      ],
    }, {});
    expect(result.findings[0]?.kind).toBe('mismatched');
    expect(result.findings[0]?.enforced).toBe('any of [customers:read, customers:manage]');
  });

  // Issue #3451 — an action offered to any one of several codes is offered to
  // an operator holding only one of them, so each code must open the route alone.
  it('accepts a list of codes when every one of them alone passes the gate', () => {
    const result = analyse({
      sources: sources(
        "app.get('/api/v1/admin/quote-requests', { preHandler: requireAdminAny(['rfqs:read', 'rfqs:handle', 'rfqs:manage']) }, handler);",
        'modules/quote_requests/routes.admin.ts',
      ),
      actions: [
        action({
          moduleId: 'quote_requests',
          actionId: 'open-rfq-inbox',
          targetRoute: '/quote-requests',
          requiredPermission: ['rfqs:read', 'rfqs:handle'],
        }),
      ],
    }, {});
    expect(result.findings).toEqual([]);
  });

  it('refuses a list of codes when one of them alone does not pass the gate', () => {
    const result = analyse({
      sources: sources(
        "app.get('/api/v1/admin/quote-requests', { preHandler: requireAdminAny(['rfqs:read', 'rfqs:handle']) }, handler);",
        'modules/quote_requests/routes.admin.ts',
      ),
      actions: [
        action({
          moduleId: 'quote_requests',
          actionId: 'open-rfq-inbox',
          targetRoute: '/quote-requests',
          requiredPermission: ['rfqs:read', 'catalog:read'],
        }),
      ],
    }, {});
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.kind).toBe('mismatched');
    expect(result.findings[0]?.declared).toBe('rfqs:read, catalog:read');
    expect(result.findings[0]?.enforced).toBe('any of [rfqs:read, rfqs:handle]');
  });

  it('treats two guards on one route as a conjunction no single code satisfies', () => {
    expect(isSufficient('product_feeds:read', [['product_feeds:read'], ['catalog:read']])).toBe(false);
    expect(isSufficient('product_feeds:read', [['product_feeds:read']])).toBe(true);
  });

  it('does not read write as implying read — the codes are opaque strings', () => {
    // `hasPermission` compares strings; nothing in the platform makes
    // `catalog:write` satisfy a `catalog:read` gate, which is the whole reason
    // a "wrong direction" mismatch is a defect rather than a style.
    expect(isSufficient('catalog:write', [['catalog:read']])).toBe(false);
  });

  it('accepts any declaration over an entry route that gates on no code', () => {
    // Stated as a limit rather than discovered as one: holding a code the route
    // does not ask for still opens the screen, so this cannot produce a 403.
    // It can under-advertise, and no shipped action does it today.
    const result = analyse({
      sources: sources("app.get('/api/v1/admin/me', { preHandler: requireAdmin() }, handler);", 'modules/admin_users/routes.admin.ts'),
      actions: [
        action({
          moduleId: 'admin_users',
          actionId: 'open-me',
          targetRoute: '/me',
          requiredPermission: 'admin_users:manage',
        }),
      ],
    }, {});
    expect(result.findings).toEqual([]);
  });
});

describe('check-action-route-permissions — the gate spellings in the tree', () => {
  const cases: ReadonlyArray<readonly [string, string]> = [
    ['a literal argument', "app.get('/api/v1/admin/inventory', { preHandler: requireAdmin('orders:read') }, h);"],
    [
      'a dependency-bag receiver',
      "app.get('/api/v1/admin/inventory', { preHandler: deps.requireAdmin('orders:read') }, h);",
    ],
    [
      'an optional call with a no-op fallback',
      [
        "const requireRead = deps.requireAdmin?.('orders:read') ?? (async () => {});",
        "app.get('/api/v1/admin/inventory', { preHandler: requireRead }, h);",
      ].join('\n'),
    ],
    [
      'a guard bound to a const',
      [
        "const readGate = requireAdmin('orders:read');",
        "app.get('/api/v1/admin/inventory', { preHandler: readGate }, h);",
      ].join('\n'),
    ],
    [
      'an options object held in a const',
      [
        "const read = { preHandler: deps.requireAdmin('orders:read') };",
        "app.get('/api/v1/admin/inventory', read, h);",
      ].join('\n'),
    ],
    [
      'an options object spread into another',
      [
        "const read = { preHandler: deps.requireAdmin('orders:read') };",
        "app.get('/api/v1/admin/inventory', { ...read, config: { streamingResponse: true } }, h);",
      ].join('\n'),
    ],
    [
      'an array of pre-handlers',
      "app.get('/api/v1/admin/inventory', { preHandler: [verifyEtag, requireAdmin('orders:read')] }, h);",
    ],
    [
      'a template-literal path off a local base',
      [
        "const base = '/api/v1/admin/inventory';",
        "app.get(`${base}`, { preHandler: requireAdmin('orders:read') }, h);",
      ].join('\n'),
    ],
  ];

  for (const [name, text] of cases) {
    it(`reads the code out of ${name}`, () => {
      const { routes } = findAdminRoutes({ sources: sources(text) });
      expect(routes).toHaveLength(1);
      expect(routes[0]?.clauses).toEqual([['orders:read']]);
      // And the comparison runs on it: a shape read but not compared is the
      // same green as a shape not read.
      expect(analyse({ sources: sources(text), actions: [action()] }, {}).findings).toEqual([]);
    });
  }

  it('reads a code written as a constant through the injected resolver', () => {
    const text = [
      "app.get('/api/v1/admin/product-feeds', { preHandler: deps.requireAdmin(PRODUCT_FEEDS_READ_PERMISSION) }, h);",
    ].join('\n');
    const { routes } = findAdminRoutes({
      sources: sources(text, 'modules/product_feeds/routes.admin.ts'),
      lookupConstant: (_file, name) =>
        name === 'PRODUCT_FEEDS_READ_PERMISSION' ? 'product_feeds:read' : null,
    });
    expect(routes[0]?.clauses).toEqual([['product_feeds:read']]);
  });

  it('reports a constant it cannot resolve rather than reading the route as ungated', () => {
    const { routes } = findAdminRoutes({
      sources: sources(
        "app.get('/api/v1/admin/product-feeds', { preHandler: deps.requireAdmin(SOME_CODE) }, h);",
        'modules/product_feeds/routes.admin.ts',
      ),
    });
    expect(routes[0]?.clauses).toBeNull();
  });

  it('counts an admin path it could not compute instead of dropping it silently', () => {
    const { routes, unreadablePaths } = findAdminRoutes({
      sources: sources("app.get(`${prefix}/api/v1/admin/x`, { preHandler: requireAdmin('a') }, h);"),
    });
    expect(routes).toHaveLength(0);
    expect(unreadablePaths).toBe(1);
  });
});

describe('check-action-route-permissions — registrations whose path is not a literal (issue #141)', () => {
  // Each of these used to be read as no registration at all: four live admin
  // routes were in no route record while `unreadablePaths` said 0.
  const keys = (text: string, extra: Partial<Parameters<typeof findAdminRoutes>[0]> = {}) => {
    const scan = findAdminRoutes({ sources: sources(`import type { FastifyInstance } from 'fastify';\n${text}`), ...extra });
    return {
      routes: scan.routes.map((route) => `${route.method.toUpperCase()} ${route.path} ${JSON.stringify(route.clauses)}`),
      unreadable: scan.unreadable.map((registration) => registration.pathText),
    };
  };

  it('reads a path held in a const, bare and inside a template', () => {
    expect(
      keys(
        [
          "const base = '/api/v1/admin/transactional-emails';",
          "app.get(base, { preHandler: requireAdmin('t:read') }, async () => ({}));",
          "app.put(`${base}/branding`, { preHandler: requireAdmin('t:write') }, async () => ({}));",
        ].join('\n'),
      ),
    ).toEqual({
      routes: [
        'GET /api/v1/admin/transactional-emails [["t:read"]]',
        'PUT /api/v1/admin/transactional-emails/branding [["t:write"]]',
      ],
      unreadable: [],
    });
  });

  it("reads a local helper's path parameter through its call sites, one route per call", () => {
    const read = keys(
      [
        'const patchRoute = (url: string, kind: string): void => {',
        "  app.patch(url, { preHandler: requireAdmin('customers:manage') }, async () => ({ kind }));",
        '};',
        "patchRoute('/api/v1/admin/organizations/:id/restrictions/warehouses', 'warehouse');",
        "patchRoute('/api/v1/admin/organizations/:id/restrictions/payment-methods', 'payment_method');",
      ].join('\n'),
    );
    expect(read.routes).toEqual([
      'PATCH /api/v1/admin/organizations/:id/restrictions/payment-methods [["customers:manage"]]',
      'PATCH /api/v1/admin/organizations/:id/restrictions/warehouses [["customers:manage"]]',
    ]);
    expect(read.unreadable).toEqual([]);
  });

  it('reads `app.route({ … })`, `.all` and `.head`', () => {
    expect(
      keys(
        [
          "app.route({ method: ['GET', 'PUT'], url: '/api/v1/admin/a', preHandler: requireAdmin('a:x'), handler: h });",
          "app.all('/api/v1/admin/b', async () => ({}));",
          "app.head('/api/v1/admin/c', { preHandler: requireAdmin() }, async () => ({}));",
        ].join('\n'),
      ).routes,
    ).toEqual([
      'GET /api/v1/admin/a [["a:x"]]',
      'PUT /api/v1/admin/a [["a:x"]]',
      'ALL /api/v1/admin/b []',
      'HEAD /api/v1/admin/c []',
    ]);
  });

  it('reports a registration whose path it cannot resolve, unless the path has already left the admin prefix', () => {
    const read = keys(
      [
        "app.get(pathFor('x'), { preHandler: requireAdmin('a:x') }, async () => ({}));",
        'app.get(`${prefix}/status`, { preHandler: guard }, async () => ({}));',
        'app.get(`/api/v1/auth/${surface}/providers`, async () => ({}));',
        'const row = rows.get(key); await client.post(url, body);',
      ].join('\n'),
    );
    expect(read.routes).toEqual([]);
    expect(read.unreadable).toEqual(["pathFor('x')", '`${prefix}/status`']);
  });

  it('takes a value for a path identifier the file does not declare, one route per value', () => {
    const read = keys('app.get(`${prefix}/status`, { preHandler: requireAdmin() }, async () => ({}));', {
      pathBindings: new Map([[ROUTES_FILE, new Map([['prefix', ['/api/v1/account/mfa', '/api/v1/admin/account/mfa']]])]]),
    });
    expect(read).toEqual({ routes: ['GET /api/v1/admin/account/mfa/status []'], unreadable: [] });
  });

  it("reads `requireAdmin('')` as the bare guard it is at runtime", () => {
    expect(keys("app.post('/api/v1/admin/x', { preHandler: requireAdmin('') }, h);").routes).toEqual([
      'POST /api/v1/admin/x []',
    ]);
  });
});

describe('check-action-route-permissions — which route a target resolves to', () => {
  const tree = [
    "app.get('/api/v1/admin/inventory', { preHandler: requireAdmin('orders:read') }, h);",
    "app.get('/api/v1/admin/custom-fields/definitions', { preHandler: requireAdmin('custom_fields:read') }, h);",
    "app.post('/api/v1/admin/credentials', { preHandler: requireAdmin('credentials:write') }, h);",
    "app.get('/api/v1/admin/credentials', { preHandler: requireAdmin('credentials:read') }, h);",
    "app.get('/api/v1/admin/stripe/config', { preHandler: requireAdmin('stripe:read') }, h);",
  ].join('\n');
  const routes = findAdminRoutes({ sources: sources(tree, 'modules/mixed/routes.admin.ts') }).routes;
  const withModule = routes.map((route) => ({ ...route, moduleId: 'stripe' }));

  it('prefers an exact registration', () => {
    const resolved = resolveTarget(action({ targetRoute: '/inventory' }), routes);
    expect(resolved?.level).toBe('exact');
    expect(resolved?.routes[0]?.path).toBe('/api/v1/admin/inventory');
  });

  it('falls to the shallowest registration in the target subtree', () => {
    const resolved = resolveTarget(action({ targetRoute: '/custom-fields' }), routes);
    expect(resolved?.level).toBe('subtree');
    expect(resolved?.routes[0]?.path).toBe('/api/v1/admin/custom-fields/definitions');
  });

  it('falls to the owning module when the SPA placement is not the API path', () => {
    // `/settings/stripe` is placed under Settings; its API is its own namespace.
    const resolved = resolveTarget(
      action({ moduleId: 'stripe', targetRoute: '/settings/stripe' }),
      withModule,
    );
    expect(resolved?.level).toBe('module');
    expect(resolved?.routes[0]?.path).toBe('/api/v1/admin/stripe/config');
  });

  it('asks the create route, not the list, for a `/new` target', () => {
    const resolved = resolveTarget(
      action({ moduleId: 'credentials', actionId: 'new-credential', targetRoute: '/credentials/new' }),
      routes,
    );
    expect(resolved?.routes[0]?.method).toBe('post');
    expect(resolved?.routes[0]?.clauses).toEqual([['credentials:write']]);
  });
});

/**
 * Issue #1088 — an action may name the admin API route its screen opens on.
 *
 * The SPA places the outbox as a tab of `/platform/command-hooks`, so no API path
 * sits under the target, and the module level picks the execution plan's route —
 * the other tab, behind another code. Reconstruction from the URL cannot know
 * that; the manifest can say it, and the walk then compares against what it
 * says, without falling back.
 */
describe('check-action-route-permissions — an entry route the action declares (issue #1088)', () => {
  const file = 'modules/_lifecycle/routes.admin.ts';
  const tree = [
    "app.get('/api/v1/admin/command-hooks', { preHandler: requireAdmin('platform.modules.read') }, h);",
    "app.get('/api/v1/admin/command-outbox', { preHandler: requireAdmin('platform.command_outbox.read') }, h);",
    "app.post('/api/v1/admin/command-outbox/:id/retry', { preHandler: requireAdmin('platform.command_outbox.retry') }, h);",
  ].join('\n');
  const outbox = (overrides: Partial<ActionRecord> = {}): ActionRecord =>
    action({
      moduleId: '_lifecycle',
      actionId: 'open-command-outbox',
      targetRoute: '/platform/command-hooks/outbox',
      requiredPermission: 'platform.command_outbox.read',
      ...overrides,
    });

  it('falls back to the wrong tab without a declaration — the disagreement the ledger held', () => {
    const result = analyse({ sources: sources(tree, file), actions: [outbox()] }, {});
    expect(result.findings.map((finding) => finding.kind)).toEqual(['mismatched']);
    expect(result.findings[0]?.where).toContain('GET /api/v1/admin/command-hooks ');
  });

  it('compares against the declared entry route instead of reconstructing one', () => {
    const declared = outbox({ entryApiRoute: '/api/v1/admin/command-outbox' });
    const routes = findAdminRoutes({ sources: sources(tree, file) }).routes;
    const resolved = resolveTarget(declared, routes);
    expect(resolved?.level).toBe('declared');
    expect(resolved?.routes.map((route) => `${route.method} ${route.path}`)).toEqual([
      'get /api/v1/admin/command-outbox',
    ]);
    expect(analyse({ sources: sources(tree, file), actions: [declared] }, {}).findings).toEqual([]);
  });

  it('still holds the declared code to the declared route', () => {
    const result = analyse(
      {
        sources: sources(tree, file),
        actions: [
          outbox({
            requiredPermission: 'platform.modules.read',
            entryApiRoute: '/api/v1/admin/command-outbox',
          }),
        ],
      },
      {},
    );
    expect(result.findings.map((finding) => finding.kind)).toEqual(['mismatched']);
    expect(result.findings[0]?.enforced).toBe('platform.command_outbox.read');
    expect(result.findings[0]?.where).toContain('declared');
  });

  it('reports a declared route no registration answers, rather than falling back', () => {
    // A typo, or a route that moved: falling back would compare against a guess
    // the declaration exists to replace, and could agree by accident.
    const result = analyse(
      {
        sources: sources(tree, file),
        actions: [outbox({ entryApiRoute: '/api/v1/admin/command-outbox/deliveries' })],
      },
      {},
    );
    expect(result.findings.map((finding) => finding.kind)).toEqual(['unresolvable']);
    expect(result.findings[0]?.where).toContain('/api/v1/admin/command-outbox/deliveries');
  });

  it('asks the write verbs of the declared route for a `/new` target', () => {
    const resolved = resolveTarget(
      outbox({
        targetRoute: '/platform/command-hooks/outbox/new',
        entryApiRoute: '/api/v1/admin/command-outbox/:id/retry',
      }),
      findAdminRoutes({ sources: sources(tree, file) }).routes,
    );
    expect(resolved?.level).toBe('declared');
    expect(resolved?.routes.map((route) => route.method)).toEqual(['post']);
  });
});

describe('check-action-route-permissions — the ledger', () => {
  const text = "app.get('/api/v1/admin/megamenu/menus', { preHandler: requireAdmin('megamenu.read') }, h);";
  const edit = action({
    moduleId: 'megamenu',
    actionId: 'edit-megamenu',
    targetRoute: '/megamenu',
    requiredPermission: 'megamenu.write',
  });

  it('holds a disagreement out of the violations when it is ledgered', () => {
    const result = analyse(
      { sources: sources(text, 'modules/megamenu/routes.admin.ts'), actions: [edit] },
      { 'megamenu:edit-megamenu': 'undecided — see issue #232' },
    );
    expect(result.violations).toEqual([]);
    expect(result.ledgered).toHaveLength(1);
    expect(result.stale).toEqual([]);
  });

  it('fails on an entry that no longer describes a disagreement', () => {
    const result = analyse(
      { sources: sources(text, 'modules/megamenu/routes.admin.ts'), actions: [] },
      { 'megamenu:edit-megamenu': 'undecided — see issue #232' },
    );
    expect(result.stale).toEqual(['megamenu:edit-megamenu']);
  });
});

describe('check-action-route-permissions — it refuses a vacuous pass', () => {
  it('exits 2 when one half of the comparison read nothing', () => {
    // Behaviour, not source text: the fixture is a backend whose registry agrees
    // with the tree it has, so the module-population floor is satisfied and the
    // run reaches the check's own floor with no admin route to compare against.
    const fixture = createMovedModuleTreeFixture({ registeredIds: [KEPT_MODULE] });
    try {
      const result = fixture.run('check-action-route-permissions.ts');
      expect(result.status, result.output).toBe(2);
      expect(result.output).toContain('nothing to check');
    } finally {
      fixture.cleanup();
    }
  });
});

describe('check-action-route-permissions — the artefact it read (issue #113)', () => {
  it('refuses a run whose manifest artefact its source has outrun', () => {
    // Top entry: a real checkout on disk, whose workspace file, `exports` map
    // and two-file `tsconfig.build.json` chain the derivation reads for itself.
    // Nothing here hands it a verdict, a package record or an mtime.
    const fixture = createEmittingPackageFixture({ sourceIsNewer: true });
    try {
      const result = checkEmittedFreshness({
        read: [fixture.recordedLocation],
        packages: fixture.packages,
      });
      expect(result.findings.map((finding) => finding.kind)).toEqual(['stale-artefact']);
      expect(result.emitted).toHaveLength(1);
      // The registry recorded the package's `package.json`; the file whose bytes
      // the run read is the root `exports` target, and that is what is judged.
      expect(result.findings[0]?.artefact).toBe(join(fixture.packageDir, 'dist', 'manifest.js'));
      expect(result.findings[0]?.source).toBe(join(fixture.packageDir, 'src', 'manifest.ts'));
      expect(freshnessRefusal('[x]', result)).toContain('build:packages');
    } finally {
      fixture.cleanup();
    }
  });

  it('refuses an artefact no source under the package rootDir emits', () => {
    // The other direction a silence must not go: an artefact whose currency
    // cannot be decided is named, never reported current.
    const fixture = createEmittingPackageFixture({ sourceIsNewer: false, sourceExists: false });
    try {
      const result = checkEmittedFreshness({
        read: [fixture.recordedLocation],
        packages: fixture.packages,
      });
      expect(result.findings.map((finding) => finding.kind)).toEqual(['unpairable-artefact']);
      expect(result.compared).toEqual([]);
    } finally {
      fixture.cleanup();
    }
  });

  it('says nothing about a built package, and counts it as read', () => {
    const fixture = createEmittingPackageFixture({ sourceIsNewer: false });
    try {
      const result = checkEmittedFreshness({
        read: [fixture.recordedLocation],
        packages: fixture.packages,
      });
      expect(result.findings).toEqual([]);
      expect(result.compared).toHaveLength(1);
      expect(freshnessRefusal('[x]', result)).toBeNull();
    } finally {
      fixture.cleanup();
    }
  });

  it('says nothing about a manifest read from a package source', () => {
    // A fixture registry that names `src/manifest.ts` — the shape
    // `moved-module-tree-fixture.ts` stages — has no emitted artefact to judge,
    // and the derivation must not refuse a tree it was not reading.
    const fixture = createEmittingPackageFixture({ sourceIsNewer: true });
    try {
      const result = checkEmittedFreshness({
        read: [join(fixture.packageDir, 'src', 'manifest.ts')],
        packages: fixture.packages,
      });
      expect(result.findings).toEqual([]);
      expect(result.emitted).toEqual([]);
    } finally {
      fixture.cleanup();
    }
  });

  it('exits 2 when a real module package is built behind its own source', () => {
    // The end-to-end half, and the measurement !1203 made three times over: the
    // check reads the *emitted* manifest, so an edit to `src/manifest.ts` was
    // invisible to it. Here it is the artefact that moves rather than the
    // source, which is the same relative order.
    //
    // **The stale artefact is a fixture checkout's, never this one's**, and that
    // is the one thing about this proof that is not incidental. It used to
    // backdate a module package's emitted manifest in the working tree and
    // restore it in a `finally`, and for the seconds in between every other
    // process reading this repository was reading a tree the estate refuses:
    // `check-read-size.test.ts` spawns the whole check estate concurrently over
    // the working tree, so `test:unit:fast` went red with `[stale-artefact]
    // package name in whichever check happened to be in flight.
    // Measured on `master` by four sessions in one day — `check-divergence` and
    // `check-action-route-permissions` both observed as the victim, reproducing
    // on demand when the two files run together and never when either runs
    // alone, which is precisely the shape that teaches a reader to re-run rather
    // than to read. A shared mutable subject is not made safe by restoring it
    // afterwards; it has to stop being shared.
    //
    // Nothing about the proof is weakened to get there. `createSplitModuleTreeFixture`
    // stages this repository's own packages — `dist` and all, with their real
    // timestamps (FR-011) — so the check runs from the top over a real checkout
    // and reads the same population it reads in the working tree, module
    // manifests included. Same package, same refusal, same exit code, in a
    // directory no other test can see.
    //
    // Its control is not written twice. `moved-module-tree-whole.test.ts` spawns
    // this same check over this same tree, with the made-up modules added in both
    // roots and no artefact touched, and requires exit 0, so the
    // pair "clean split tree passes / one artefact backdated refuses" is
    // complete across the two files. No mtime is restored, because the tree it
    // belongs to is deleted.
    const fixture = createSplitModuleTreeFixture();
    try {
      const subject = emittingPackages(fixture.root).find(
        (pkg) => pkg.name === '@endora-commerce/mod-payment-methods',
      );
      expect(subject, 'the subject package is no longer a workspace member').toBeDefined();
      const artefact = rootExportOf(subject!);
      expect(artefact, 'the package declares no root export').not.toBeNull();
      const source = sourceOfEmitted(subject!, artefact!, nodeFreshnessFs());
      expect(source, 'no source under the package rootDir emits its root export').not.toBeNull();

      const backdated = Math.floor(statSync(source!).mtimeMs / 1000) - 60;
      utimesSync(artefact!, backdated, backdated);

      const result = fixture.run('check-action-route-permissions.ts');
      expect(result.status, result.output).toBe(2);
      expect(result.output).toContain('[stale-artefact] @endora-commerce/mod-payment-methods');
      expect(result.output).toContain('build:packages');
      // Not exit 1, and not a warning beside a finding count: the run reports no
      // findings at all, because it could not see the tree.
      expect(result.output).not.toContain('violations=');
    } finally {
      fixture.cleanup();
    }
  }, 120_000);
});

/**
 * A prompt-assistant tool runs a module's own service on the operator's
 * behalf, so its `requiredPermission` has to be a code that would let the same
 * operator do the same thing by hand: one enforced on a route of the tool's own
 * module, read on a GET for a resolver and on a write verb for a mutation.
 * `inventory.set_stock_level` declared `catalog:write`, a real code enforced on
 * `catalog`'s routes and on none of `inventory`'s.
 */
describe('check-action-route-permissions — prompt-assistant tools', () => {
  const INVENTORY_ROUTES = 'modules/inventory/routes.admin.ts';
  const INVENTORY_TOOLS = 'modules/inventory/prompt-tools.ts';
  const routes = `
    app.get('/api/v1/admin/inventory/warehouses', { preHandler: requireAdmin('inventory:read') }, h);
    app.put('/api/v1/admin/inventory/stock', { preHandler: requireAdmin('inventory:write') }, h);
  `;

  function tool(kind: 'resolver' | 'mutation', permission: string, id = 'inventory.some_tool'): string {
    return `
      const t = {
        id: '${id}',
        moduleId: 'inventory',
        kind: '${kind}',
        description: 'x',
        requiredPermission: ${permission},
        paramsSchema: Schema,
        execute: async () => ({}),
      };
    `;
  }

  function run(toolsText: string, lookupConstant?: (file: string, name: string) => string | null) {
    const sourceMap = new Map([
      [INVENTORY_ROUTES, routes],
      [INVENTORY_TOOLS, toolsText],
    ]);
    return analysePromptTools({
      sources: sourceMap,
      ...(lookupConstant ? { lookupConstant: (file: string, name: string) => lookupConstant(file, name) } : {}),
    }).findings;
  }

  it('reads every tool declaration with its module, kind and code', () => {
    const tools = findPromptTools({
      sources: new Map([[INVENTORY_TOOLS, tool('mutation', "'inventory:write'", 'inventory.set_stock_level')]]),
    });
    expect(tools).toEqual([
      expect.objectContaining({
        toolId: 'inventory.set_stock_level',
        moduleId: 'inventory',
        kind: 'mutation',
        requiredPermission: 'inventory:write',
      }),
    ]);
  });

  it('does not read a manifest palette action as a tool', () => {
    const manifestAction = "const a = { id: 'open-inventory', targetRoute: '/inventory', requiredPermission: 'inventory:read' };";
    expect(findPromptTools({ sources: new Map([['modules/inventory/manifest.ts', manifestAction]]) })).toEqual([]);
  });

  it('reports a mutation whose code no write route of its module enforces', () => {
    const findings = run(tool('mutation', "'catalog:write'", 'inventory.set_stock_level'));
    expect(findings).toEqual([
      expect.objectContaining({ kind: 'prompt-tool-mismatched', toolId: 'inventory.set_stock_level', declared: 'catalog:write' }),
    ]);
  });

  it('reports a resolver whose code no GET route of its module enforces', () => {
    const findings = run(tool('resolver', "'catalog:read'", 'inventory.search_warehouses'));
    expect(findings).toEqual([
      expect.objectContaining({ kind: 'prompt-tool-mismatched', toolId: 'inventory.search_warehouses' }),
    ]);
  });

  it('holds a mutation to the write routes, not to the read ones', () => {
    expect(run(tool('mutation', "'inventory:read'"))).toEqual([
      expect.objectContaining({ kind: 'prompt-tool-mismatched' }),
    ]);
  });

  it('says nothing when the code is the one the equivalent routes enforce', () => {
    expect(run(tool('mutation', "'inventory:write'") + tool('resolver', "'inventory:read'", 'inventory.other'))).toEqual([]);
  });

  it('reads a code written as a constant, and reports one it cannot resolve', () => {
    expect(run(tool('mutation', 'STOCK_WRITE'), (_f, name) => (name === 'STOCK_WRITE' ? 'inventory:write' : null))).toEqual([]);
    expect(run(tool('mutation', 'STOCK_WRITE'))).toEqual([
      expect.objectContaining({ kind: 'prompt-tool-unreadable' }),
    ]);
  });

  it('reports a tool whose module registers no route of its kind', () => {
    const text = tool('mutation', "'reports:write'", 'reports.rebuild').replace("moduleId: 'inventory'", "moduleId: 'reports'");
    expect(run(text)).toEqual([expect.objectContaining({ kind: 'prompt-tool-unresolvable', toolId: 'reports.rebuild' })]);
  });
});
