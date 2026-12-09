/**
 * `check:admin-zones` — one red proof per finding, every refusal, and the two
 * directions of its ledger (feature 091, P4a).
 *
 * Every proof enters at the **top**: a fixture is source text, exactly what a
 * real run reads, and the whole chain — the declaration parser, the four site
 * walks, the six classifiers — runs over it. `test/helpers/admin-zones-fixture.ts`
 * is that driver, shared with the inventory so the two cannot come to disagree
 * about what the check does.
 */
import { readFileSync } from 'node:fs';

import { RECORD_TAB_HOSTS } from '@endora-commerce/contracts';
import { describe, expect, it } from 'vitest';

import {
  adminZonesExitStatus,
  checkAdminZones,
  foreignModuleIdKey,
  readZoneDeclarations,
  recordTabHostCoverage,
  recordTabForwardListing,
  recordTabListing,
  surfaceConditionSites,
  translationScopeSites,
  vacuousReason,
  visibilityGateSites,
  zoneContributionSites,
  zoneRenderSites,
  FOREIGN_ID_POPULATIONS,
} from '../../../scripts/check-admin-zones.js';
import { FOREIGN_MODULE_IDS } from '../../../scripts/ledgers/foreign-module-ids.js';
import {
  adminZoneFindings,
  declarationSource,
  runAdminZones,
  type AdminZoneFixture,
  type AdminZoneFixtureFile,
} from '../../helpers/admin-zones-fixture.js';

const ZONE = 'product.editor.details.before';
const OTHER_ZONE = 'product.editor.pricing.before';

/** A fixture whose only host renders `ZONE` — the shape every proof varies. */
function baseline(overrides: Partial<AdminZoneFixture> = {}): AdminZoneFixture {
  return {
    declarations: declarationSource([ZONE]),
    files: [
      {
        path: 'admin/src/modules/catalog/ProductEditor.tsx',
        source: `export const E = () => <AdminZone name="${ZONE}" props={{ productId: id }} />;`,
        roles: ['host'],
      },
    ],
    registered: ['catalog', 'inpost', 'assets_library', 'payments'],
    ...overrides,
  };
}

describe('check-admin-zones — the declaration reader', () => {
  it('reads the enum members and the props-map keys out of the real source', () => {
    const parsed = readZoneDeclarations(declarationSource([ZONE, OTHER_ZONE], [ZONE]));
    expect(parsed.zoneNames).toEqual([ZONE, OTHER_ZONE]);
    expect(parsed.propsMapKeys).toEqual([ZONE]);
  });

  it('is the independent author: the enum is read, never computed', () => {
    // A file with no enum yields nothing, which is what the first refusal is
    // for — the check does not fall back to a list of its own.
    expect(readZoneDeclarations('export const nothing = 1;').zoneNames).toEqual([]);
  });
});

describe('check-admin-zones — the site walks', () => {
  it('reads a zone name off <AdminZone> and off useAdminZone', () => {
    const source = [
      `const a = <AdminZone name="${ZONE}" props={{ productId }} />;`,
      `const b = useAdminZone('${OTHER_ZONE}', { productId });`,
    ].join('\n');
    expect(zoneRenderSites(source, 'f.tsx').map((site) => site.zone)).toEqual([ZONE, OTHER_ZONE]);
  });

  it('reads a zone name off <RouteTabsZone>, the kit\'s second renderer', () => {
    // `RouteTabsZone` is a *renderer of a place* (feature 091, P4d): it counts
    // what `useAdminZone` filtered and renders the contributions as a tab
    // strip. A host that mounts a zone through it mounts a zone, so the walk
    // has to see it — otherwise the member it renders reads as
    // `unrendered-zone` and the two-way refusal fires on a place that is
    // rendered.
    const source = `const a = <RouteTabsZone name="${ZONE}" props={{}} />;`;
    expect(zoneRenderSites(source, 'f.tsx').map((site) => site.zone)).toEqual([ZONE]);
  });

  it('refuses a computed name on <RouteTabsZone> exactly as on <AdminZone>', () => {
    const source = 'const a = <RouteTabsZone name={ZONE} props={{}} />;';
    expect(zoneRenderSites(source, 'f.tsx').map((site) => site.zone)).toEqual([null]);
  });

  it('reads a contribution in both published spellings', () => {
    const source = [
      `zoneComponent('${ZONE}', () => import('./A.js'));`,
      `const raw = { zone: '${OTHER_ZONE}', weight: 0, component: () => import('./B.js') };`,
    ].join('\n');
    expect(zoneContributionSites(source, 'f.ts', 'blog').map((site) => site.zone)).toEqual([
      ZONE,
      OTHER_ZONE,
    ]);
  });

  it('reads a zone name off useRecordTabZone, the record-tab renderer (spec 183 RT6)', () => {
    // A host that enumerates a record-tab zone renders it: the strip it draws
    // is the contributions' tabs, so without this the member it mounts would
    // read as `unrendered-zone`.
    const source = [
      `const a = useRecordTabZone('${ZONE}', { opportunityId }, { reservedIds });`,
      'const b = useRecordTabZone(ZONE_NAME, { opportunityId });',
    ].join('\n');
    expect(zoneRenderSites(source, 'f.tsx').map((site) => [site.zone, site.via])).toEqual([
      [ZONE, 'useRecordTabZone'],
      [null, 'useRecordTabZone'],
    ]);
  });

  it('reads a contribution spelled with recordTabComponent', () => {
    const source = `recordTabComponent('${ZONE}', () => import('./T.js'), { tab: { id: 't', labelKey: 'a.b' } });`;
    expect(zoneContributionSites(source, 'f.ts', 'blog').map((site) => site.zone)).toEqual([ZONE]);
  });

  it('reads a visibility gate only through a predicate bound in the same file', () => {
    const source = [
      'const isVisible = useSurfaceVisibility();',
      "const a = isVisible({ module: 'inpost' });",
      // A `{ module }` that is not handed to the predicate is the nav array's
      // shape and is not a gate — over-reaching here would report a hundred
      // honest declarations as couplings.
      "const nav = [{ to: '/x', module: 'payments' }];",
    ].join('\n');
    expect(visibilityGateSites(source, 'f.tsx')).toEqual([{ line: 2, named: 'inpost' }]);
  });

  it('reads a translation scope, and reports a computed one as unreadable', () => {
    const source = ["useTranslation('inpost');", 'useTranslation(scope);'].join('\n');
    expect(translationScopeSites(source, 'f.tsx').map((site) => site.named)).toEqual([
      'inpost',
      null,
    ]);
  });
});

describe('check-admin-zones — one red proof per finding', () => {
  it('unrendered-zone: a member no host renders', () => {
    const findings = adminZoneFindings(
      baseline({ declarations: declarationSource([ZONE, OTHER_ZONE]) }),
      'unrendered-zone',
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]?.key).toBe(OTHER_ZONE);
  });

  it('contribution-to-unrendered-zone: named per contribution, not per zone', () => {
    const findings = adminZoneFindings(
      baseline({
        declarations: declarationSource([ZONE, OTHER_ZONE]),
        files: [
          ...baseline().files,
          {
            path: 'packages/modules/price_lists/src/admin/index.ts',
            source: `export const contributions = { zones: [zoneComponent('${OTHER_ZONE}', () => import('./P.js'))] };`,
            roles: ['host'],
            owner: 'price_lists',
          },
        ],
      }),
      'contribution-to-unrendered-zone',
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]?.message).toContain('price_lists');
  });

  it('contribution-to-unrendered-zone: a record tab no host enumerates', () => {
    const findings = adminZoneFindings(
      baseline({
        declarations: declarationSource([ZONE, OTHER_ZONE]),
        files: [
          ...baseline().files,
          {
            path: 'packages/modules/tasks/src/admin/index.ts',
            source: `export const contributions = { zones: [recordTabComponent('${OTHER_ZONE}', () => import('./T.js'), { tab: { id: 't', labelKey: 'a.b' } })] };`,
            roles: ['host'],
            owner: 'tasks',
          },
        ],
      }),
      'contribution-to-unrendered-zone',
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]?.message).toContain('tasks');
  });

  it('a record-tab zone enumerated by its host is rendered', () => {
    const fixture = baseline({
      declarations: declarationSource([ZONE, OTHER_ZONE]),
      files: [
        ...baseline().files,
        {
          path: 'packages/modules/crm/src/admin/pages/OpportunityDetail.tsx',
          source: `const zone = useRecordTabZone('${OTHER_ZONE}', { opportunityId }, { reservedIds });`,
          roles: ['host'],
          owner: 'crm',
        },
      ],
    });
    expect(adminZoneFindings(fixture, 'unrendered-zone')).toEqual([]);
  });

  it('computed-zone-name: a record-tab zone enumerated through a constant', () => {
    const findings = adminZoneFindings(
      baseline({
        files: [
          ...baseline().files,
          {
            path: 'packages/modules/crm/src/admin/pages/OpportunityDetail.tsx',
            source: 'const zone = useRecordTabZone(ZONE_NAME, props);',
            roles: ['host'],
          },
        ],
      }),
      'computed-zone-name',
    );
    expect(findings).toHaveLength(1);
  });

  it('unpublished-zone: a host naming a string the enum does not carry', () => {
    const findings = adminZoneFindings(
      baseline({
        files: [
          {
            path: 'packages/modules/blog/src/admin/Screen.tsx',
            source: '<AdminZone name="blog.made.up" props={{}} />;',
            roles: ['host'],
          },
          ...baseline().files,
        ],
      }),
      'unpublished-zone',
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]?.message).toContain('blog.made.up');
  });

  it('computed-zone-name: refused rather than skipped', () => {
    const findings = adminZoneFindings(
      baseline({
        files: [
          ...baseline().files,
          {
            path: 'admin/src/modules/orders/OrderDetail.tsx',
            source: 'const c = useAdminZone(ZONE_NAME, props);',
            roles: ['host'],
          },
        ],
      }),
      'computed-zone-name',
    );
    expect(findings).toHaveLength(1);
    // Skipping it would report the zone as rendered by nobody, which is the
    // finding this one exists to keep honest.
    expect(findings[0]?.message).toContain('string literal');
  });

  it('missing-props-type: a member the map does not carry', () => {
    const findings = adminZoneFindings(
      baseline({ declarations: declarationSource([ZONE], []) }),
      'missing-props-type',
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]?.key).toBe(ZONE);
  });

  describe('foreign-module-id — one proof per population', () => {
    it('a visibility gate naming another module', () => {
      const findings = adminZoneFindings(
        baseline({
          files: [
            ...baseline().files,
            {
              path: 'admin/src/modules/orders/OrderShipmentsTab.tsx',
              source: [
                'const isVisible = useSurfaceVisibility();',
                "const show = isVisible({ module: 'inpost' });",
              ].join('\n'),
              roles: ['admin'],
              owner: 'orders',
            },
          ],
        }),
        'foreign-module-id',
      );
      expect(findings).toHaveLength(1);
      expect(findings[0]?.key).toBe(
        'admin/src/modules/orders/OrderShipmentsTab.tsx:visibility-gate:inpost',
      );
    });

    it("a kit source rendering out of a module's namespace", () => {
      const findings = adminZoneFindings(
        baseline({
          files: [
            ...baseline().files,
            {
              path: 'packages/admin-kit/src/components/asset-picker/AssetPicker.tsx',
              source: "const t = useTranslation('assets_library');",
              roles: ['kit'],
            },
          ],
        }),
        'foreign-module-id',
      );
      expect(findings).toHaveLength(1);
      expect(findings[0]?.message).toContain('R6');
    });

    it("a module screen rendering out of another module's namespace", () => {
      const findings = adminZoneFindings(
        baseline({
          files: [
            ...baseline().files,
            {
              path: 'admin/src/modules/settings/components/ConfigurationReferenceInput.tsx',
              source: "const t = useTranslation('credentials');",
              roles: ['admin'],
              owner: 'settings',
            },
          ],
          registered: ['catalog', 'credentials', 'settings'],
        }),
        'foreign-module-id',
      );
      expect(findings).toHaveLength(1);
      expect(findings[0]?.key).toContain('module-namespace:credentials');
    });

    it('a computed namespace in the kit is a finding, not a skip', () => {
      const findings = adminZoneFindings(
        baseline({
          files: [
            ...baseline().files,
            {
              path: 'packages/admin-kit/src/components/Whatever.tsx',
              source: 'const t = useTranslation(namespace);',
              roles: ['kit'],
            },
          ],
        }),
        'foreign-module-id',
      );
      expect(findings).toHaveLength(1);
      expect(findings[0]?.message).toContain('cannot read');
    });

    it("an admin-ui package rendering out of a module's namespace", () => {
      // Feature 091, P5c. The population is widened **before** P5b moves the
      // shared page-builder chrome and the e-mail builder into
      // `@endora-commerce/page-builder-admin`: on this tree the family set is
      // empty, so the only thing that can show the widening works is a fixture
      // that declares one.
      const findings = adminZoneFindings(
        baseline({
          files: [
            ...baseline().files,
            {
              path: 'packages/page-builder-admin/src/email/EmailEditorPane.tsx',
              source: "const t = useTranslation('cms');",
              roles: ['admin-ui'],
            },
          ],
          registered: ['catalog', 'cms'],
        }),
        'foreign-module-id',
      );
      expect(findings).toHaveLength(1);
      expect(findings[0]?.key).toBe(
        'packages/page-builder-admin/src/email/EmailEditorPane.tsx:module-namespace:cms',
      );
      // The message's owner half is what makes the file's own words honest: an
      // admin-ui package owns no module id, so there is no id it could name
      // legitimately.
      expect(findings[0]?.message).toContain('belongs to no module');
    });

    it('a computed namespace in an admin-ui package is a finding, not a skip', () => {
      // The kit's issue-#113 reasoning over a package that is not the kit: no
      // namespace here can be the file's own, so one this walk cannot read is
      // one it cannot clear.
      const findings = adminZoneFindings(
        baseline({
          files: [
            ...baseline().files,
            {
              path: 'packages/page-builder-admin/src/Chrome.tsx',
              source: 'const t = useTranslation(namespace);',
              roles: ['admin-ui'],
            },
          ],
        }),
        'foreign-module-id',
      );
      expect(findings).toHaveLength(1);
      expect(findings[0]?.message).toContain('cannot read');
    });

    it("a packaged module's admin layer, in both spellings of the coupling", () => {
      // The half the tree moved out from under. Renders and contributions came
      // off `layout.moduleWalkRoots` from the day P4a landed and this walk read
      // `admin/src` alone, so a module that had *become a package* could gate on
      // another module's id and render out of another module's namespace with
      // nothing in the estate reading either. 37 of the module packages ship an
      // admin layer and every batch of Story 3 adds one.
      const findings = adminZoneFindings(
        baseline({
          files: [
            ...baseline().files,
            {
              path: 'packages/modules/returns/src/admin/pages/ReturnDetail.tsx',
              source: [
                'const isVisible = useSurfaceVisibility();',
                "const show = isVisible({ module: 'inpost' });",
                "const t = useTranslation('orders');",
              ].join('\n'),
              roles: ['module'],
              owner: 'returns',
            },
          ],
          registered: ['catalog', 'returns', 'orders', 'inpost'],
        }),
        'foreign-module-id',
      );
      expect(findings.map((finding) => finding.key).sort()).toEqual([
        'packages/modules/returns/src/admin/pages/ReturnDetail.tsx:module-namespace:orders',
        'packages/modules/returns/src/admin/pages/ReturnDetail.tsx:visibility-gate:inpost',
      ]);
    });

    it("a packaged module naming its own id is not foreign, in either spelling", () => {
      // The attribution half of the widening: a package's owner is the
      // `endora.id` it declares about itself, so its own namespace and its own
      // gate are the file doing its job. Without this the widening would report
      // every packaged screen for rendering out of its own bundle.
      expect(
        adminZoneFindings(
          baseline({
            files: [
              ...baseline().files,
              {
                path: 'packages/modules/returns/src/admin/pages/ReturnDetail.tsx',
                source: [
                  'const isVisible = useSurfaceVisibility();',
                  "const show = isVisible({ module: 'returns' });",
                  "const t = useTranslation('returns');",
                ].join('\n'),
                roles: ['module'],
                owner: 'returns',
              },
            ],
            registered: ['catalog', 'returns'],
          }),
          'foreign-module-id',
        ),
      ).toHaveLength(0);
    });

    it('a computed namespace in an owned file is not a finding', () => {
      // Deliberately the opposite answer to the kit's and the family's, and the
      // reason is the owner: a file with an id of its own may perfectly well be
      // naming that id through the expression this walk cannot read, so
      // refusing it would report a module for rendering out of its own bundle.
      expect(
        adminZoneFindings(
          baseline({
            files: [
              ...baseline().files,
              {
                path: 'packages/modules/returns/src/admin/pages/ReturnDetail.tsx',
                source: 'const t = useTranslation(namespace);',
                roles: ['module'],
                owner: 'returns',
              },
            ],
            registered: ['catalog', 'returns'],
          }),
          'foreign-module-id',
        ),
      ).toHaveLength(0);
    });

    it("a module gating on its own id is not foreign", () => {
      expect(
        adminZoneFindings(
          baseline({
            files: [
              ...baseline().files,
              {
                path: 'admin/src/modules/orders/OrdersList.tsx',
                source: [
                  'const isVisible = useSurfaceVisibility();',
                  "const show = isVisible({ module: 'orders' });",
                  "const t = useTranslation('orders');",
                ].join('\n'),
                roles: ['admin'],
                owner: 'orders',
              },
            ],
            registered: ['catalog', 'orders'],
          }),
          'foreign-module-id',
        ),
      ).toHaveLength(0);
    });
  });
});

describe('check-admin-zones — the ledger, both directions', () => {
  const fixture = (): AdminZoneFixture =>
    baseline({
      files: [
        ...baseline().files,
        {
          path: 'admin/src/modules/orders/OrderShipmentsTab.tsx',
          source: [
            'const isVisible = useSurfaceVisibility();',
            "const a = isVisible({ module: 'inpost' });",
            "const b = isVisible({ module: 'inpost' });",
          ].join('\n'),
          roles: ['admin'],
          owner: 'orders',
        },
      ],
    });

  const key = 'admin/src/modules/orders/OrderShipmentsTab.tsx:visibility-gate:inpost';

  it('a recorded count that matches the walk is clean', () => {
    expect(
      runAdminZones({ ...fixture(), ledger: { [key]: { sites: 2, reason: 'batch 10' } } }).findings,
    ).toHaveLength(0);
  });

  it('a count below the walk fails — a coupling nobody was asked about', () => {
    const findings = runAdminZones({
      ...fixture(),
      ledger: { [key]: 'batch 10' },
    }).findings;
    expect(findings).toHaveLength(1);
    expect(findings[0]?.message).toContain('records 1 site(s) and the walk found 2');
  });

  it('a count above the walk fails — a number left standing', () => {
    const findings = runAdminZones({
      ...fixture(),
      ledger: { [key]: { sites: 5, reason: 'batch 10' } },
    }).findings;
    expect(findings).toHaveLength(1);
    expect(findings[0]?.message).toContain('records 5 site(s) and the walk found 2');
  });

  it('an entry describing no site at all is stale', () => {
    const result = runAdminZones({
      ...baseline(),
      ledger: { 'admin/src/modules/gone/Gone.tsx:visibility-gate:inpost': 'gone' },
    });
    expect(result.stale).toEqual(['admin/src/modules/gone/Gone.tsx:visibility-gate:inpost']);
    expect(result.findings[0]?.message).toContain('stale direction');
  });

  it('the key survives an edit above the site', () => {
    const site = {
      file: 'admin/src/modules/orders/OrderDetail.tsx',
      line: 197,
      named: 'payments',
      owner: 'orders',
      population: 'visibility-gate',
    } as const;
    expect(foreignModuleIdKey(site)).toBe(foreignModuleIdKey({ ...site, line: 812 }));
  });
});

describe('check-admin-zones — the refusals', () => {
  const complete = {
    zoneNames: 3,
    propsMapKeys: 3,
    hostFiles: 40,
    renders: 7,
    contributions: 0,
    kitFiles: 60,
    translationSites: 200,
    moduleIdCount: 69,
    moduleAdminLayers: 37,
  };

  it('reports nothing to refuse on a complete run', () => {
    expect(vacuousReason(complete)).toBeNull();
  });

  it.each([
    ['no zone name', { zoneNames: 0 }, 'independent author'],
    ['no props-map key', { propsMapKeys: 0 }, 'AdminZonePropsMap'],
    ['no host file', { hostFiles: 0 }, 'no host file'],
    ['no render and no contribution', { renders: 0, contributions: 0 }, 'moved tree'],
    ['no kit source', { kitFiles: 0 }, 'kit-namespace population'],
    ['no useTranslation site', { translationSites: 0 }, 'unwatched tree'],
    ['no module id', { moduleIdCount: 0 }, 'could ever be foreign'],
    ['no module admin layer', { moduleAdminLayers: 0 }, 'no independent author'],
  ])('refuses a run with %s', (_label, override, fragment) => {
    const reason = vacuousReason({ ...complete, ...override });
    expect(reason).not.toBeNull();
    expect(reason).toContain(fragment);
  });

  it('refuses a workspace with a frontend whose admin layout resolved to nothing', () => {
    // Feature 110's T122. `App.tsx` and the nav are inside
    // `@endora-commerce/admin-shell` now, so a shell that is unbuilt or
    // renamed takes the host walk to zero — and no other floor here sees it:
    // `hostFiles` stays comfortably non-empty on the module and kit walks
    // alone, which is exactly why this needs a refusal of its own.
    const reason = vacuousReason({
      ...complete,
      adminApplicationLost:
        'no workspace member holds both App.tsx and components/AppShell.tsx under its source root',
    });
    expect(reason).not.toBeNull();
    expect(reason).toContain('declares the admin source alias');
    // The layout's sentence, carried rather than re-worded.
    expect(reason).toContain('App.tsx');
  });

  it('is silent when the layout resolved, whatever else is true', () => {
    // `null` is *"the caller asked and the layout is there"*, `undefined` is a
    // caller that did not ask — a fixture, and the behaviour that shipped.
    expect(vacuousReason({ ...complete, adminApplicationLost: null })).toBeNull();
    expect(vacuousReason(complete)).toBeNull();
  });

  it('does not refuse a workspace that has no admin application at all', () => {
    // `null` and `0` are different answers on purpose: a workspace with no admin
    // application has no generated registry, so there is nothing to be short of
    // and the `module-admin` token is omitted rather than printed `0/0` — which
    // `read-size.ts` would refuse as `no-expectation` on every run. A workspace
    // that *has* one whose registry names nothing has lost the floor's
    // independent author, and that is the case above.
    expect(vacuousReason({ ...complete, moduleAdminLayers: null })).toBeNull();
  });
});

describe('check-admin-zones — the shipped ledger', () => {
  it('records every entry with a retiring condition, and no exemption', () => {
    for (const [key, entry] of Object.entries(FOREIGN_MODULE_IDS)) {
      const reason = typeof entry === 'string' ? entry : entry.reason;
      expect(reason.length, key).toBeGreaterThan(40);
      // An entry that says "this is fine" means the predicate has outgrown its
      // population; every entry here names what removes it.
      expect(/[Rr]etires|repair|move|!\d+/.test(reason), `${key}: ${reason}`).toBe(true);
    }
  });

  it('keys nothing by line number', () => {
    for (const key of Object.keys(FOREIGN_MODULE_IDS)) {
      expect(/:\d+$/.test(key), key).toBe(false);
    }
  });

  // The subject here is the **walk**, not the ledger. A population that drains to
  // zero is this feature's whole purpose — `kit-namespace` emptied on 2026-09-01
  // when !1231 moved `CategoryTreePicker`'s keys to `core` — so asserting that the
  // ledger holds an entry of every kind turns success into a failure, and pressures
  // the next author to keep a stale entry alive to stay green. What must never drain
  // is the check's willingness to *look*: every population keeps a classifier, and a
  // ledger entry may only name one this check can still produce.
  it('classifies every population, so none can stop being looked for', () => {
    expect([...FOREIGN_ID_POPULATIONS].sort()).toEqual([
      'kit-namespace',
      'module-namespace',
      'visibility-gate',
    ]);
  });

  it('files every ledger entry under a population the check still classifies', () => {
    const filed = new Set(
      Object.keys(FOREIGN_MODULE_IDS).map((key) => key.split(':')[1] ?? ''),
    );
    for (const population of filed) {
      expect(FOREIGN_ID_POPULATIONS as readonly string[], population).toContain(population);
    }
  });
});

/**
 * Spec 197 RT15 (FR-006a, FR-006b, FR-025): the record-tab findings, judged
 * against the **real** host declaration of `opportunity.detail.tabs` — the
 * fixture driver defaults to the built contracts' `RECORD_TAB_HOSTS`, which is
 * what `main()` reads, so `notes` below is reserved because `crm` says so.
 */
describe('check-admin-zones — record-tab zones (spec 197 RT15)', () => {
  const TABS = 'opportunity.detail.tabs';
  const HOST: AdminZoneFixtureFile = {
    path: 'packages/modules/crm/src/admin/pages/OpportunityDetail.tsx',
    source: `const contributed = useRecordTabZone('${TABS}', zoneProps);`,
    roles: ['host'],
    owner: 'crm',
  };

  /** One module's admin layer contributing one tab, `tab` spelled by the caller. */
  const contributor = (owner: string, tab: string, path = `packages/modules/${owner}/src/admin/index.ts`): AdminZoneFixtureFile => ({
    path,
    source: [
      'export const contributions = { zones: [',
      `  recordTabComponent('${TABS}', () => import('./zones/Tab.js'), { tab: ${tab}, weight: 100 }),`,
      '] };',
    ].join('\n'),
    roles: ['host'],
    owner,
  });

  const tabFixture = (...files: AdminZoneFixtureFile[]): AdminZoneFixture =>
    baseline({
      declarations: declarationSource([ZONE, TABS]),
      files: [...baseline().files, HOST, ...files],
      registered: ['catalog', 'crm', 'tasks', 'projects'],
    });

  const kinds = (fixture: AdminZoneFixture): string[] =>
    runAdminZones(fixture).findings.map((finding) => finding.kind);

  it('a namespaced, unreserved, unique, literal tab id is clean', () => {
    const result = runAdminZones(
      tabFixture(contributor('tasks', "{ id: 'tasks.board', labelKey: 'recordTab.label' }")),
    );
    expect(result.findings).toEqual([]);
    expect(adminZonesExitStatus(result.findings)).toBe(0);
  });

  it('record-tab-zone-wrong-renderer: a record-tab zone named in <AdminZone> or useAdminZone', () => {
    const findings = adminZoneFindings(
      tabFixture({
        path: 'packages/modules/crm/src/admin/pages/OpportunitySidebar.tsx',
        source: [
          `const a = <AdminZone name="${TABS}" props={zoneProps} />;`,
          `const b = useAdminZone('${TABS}', zoneProps);`,
        ].join('\n'),
        roles: ['host'],
        owner: 'crm',
      }),
      'record-tab-zone-wrong-renderer',
    );
    expect(findings.map((finding) => finding.key)).toEqual([
      'packages/modules/crm/src/admin/pages/OpportunitySidebar.tsx:1',
      'packages/modules/crm/src/admin/pages/OpportunitySidebar.tsx:2',
    ]);
    expect(findings[0]?.severity).toBe('refusal');
    expect(findings[0]?.message).toContain('useRecordTabZone');
  });

  it('record-tab-zone-wrong-renderer: a stack zone rendered with <AdminZone> is not one', () => {
    // The discrimination: only a member of the record-tab set is held to the
    // record-tab renderer; the baseline's stack zone is rendered with
    // `<AdminZone>` and must stay clean.
    expect(adminZoneFindings(tabFixture(), 'record-tab-zone-wrong-renderer')).toEqual([]);
  });

  it("record-tab-id-reserved: a contributed id that is one of the host's own tabs", () => {
    const findings = adminZoneFindings(
      tabFixture(contributor('tasks', "{ id: 'notes', labelKey: 'recordTab.label' }")),
      'record-tab-id-reserved',
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]?.message).toContain("'notes'");
    expect(findings[0]?.message).toContain('crm');
  });

  it('record-tab-id-reserved: a namespaced id whose local part matches a host tab is not reserved', () => {
    expect(
      adminZoneFindings(
        tabFixture(contributor('tasks', "{ id: 'tasks.notes', labelKey: 'recordTab.label' }")),
        'record-tab-id-reserved',
      ),
    ).toEqual([]);
  });

  it('record-tab-id-duplicate: two contributions to one zone with one id, reported once', () => {
    const findings = adminZoneFindings(
      tabFixture(
        contributor('tasks', "{ id: 'tasks.board', labelKey: 'a.b' }"),
        contributor('tasks', "{ id: 'tasks.board', labelKey: 'a.c' }", 'packages/modules/tasks/src/admin/more.ts'),
      ),
      'record-tab-id-duplicate',
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]?.key).toBe(`${TABS}:tasks.board`);
    expect(findings[0]?.message).toContain('packages/modules/tasks/src/admin/index.ts');
    expect(findings[0]?.message).toContain('packages/modules/tasks/src/admin/more.ts');
  });

  it('computed-tab-id: an id, a tab or an options object that is not a literal', () => {
    const findings = adminZoneFindings(
      tabFixture(
        contributor('tasks', "{ id: TAB_ID, labelKey: 'a.b' }"),
        contributor('projects', 'TAB', 'packages/modules/projects/src/admin/index.ts'),
        {
          path: 'packages/modules/tasks/src/admin/options.ts',
          source: `recordTabComponent('${TABS}', () => import('./T.js'), OPTIONS);`,
          roles: ['host'],
          owner: 'tasks',
        },
      ),
      'computed-tab-id',
    );
    expect(findings).toHaveLength(3);
    expect(findings.every((finding) => finding.severity === 'refusal')).toBe(true);
  });

  it('computed-tab-id: the hand-written spelling is read as well', () => {
    const source = `const c = { zone: '${TABS}', tab: { id: tabId, labelKey: 'a.b' }, component: () => import('./T.js') };`;
    expect(
      adminZoneFindings(
        tabFixture({ path: 'packages/modules/tasks/src/admin/raw.ts', source, roles: ['host'], owner: 'tasks' }),
        'computed-tab-id',
      ),
    ).toHaveLength(1);
  });

  it("record-tab-id-foreign-prefix: a dotted id carrying another module's prefix", () => {
    const findings = adminZoneFindings(
      tabFixture(contributor('projects', "{ id: 'tasks.board', labelKey: 'a.b' }")),
      'record-tab-id-foreign-prefix',
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]?.severity).toBe('refusal');
    expect(findings[0]?.message).toContain('projects');
    expect(findings[0]?.message).toContain("'tasks.'");
  });

  it('record-tab-id-not-namespaced: a warning, which leaves the exit status at 0', () => {
    // The one known case in the tree: `tasks`' pre-convention `tasks` on the
    // Opportunity (OQ-6 = C). Reported, never allow-listed, never failing.
    const result = runAdminZones(
      tabFixture(contributor('tasks', "{ id: 'tasks', labelKey: 'recordTab.label' }")),
    );
    expect(result.findings.map((finding) => [finding.kind, finding.severity])).toEqual([
      ['record-tab-id-not-namespaced', 'warning'],
    ]);
    expect(result.findings[0]?.message).toContain("'tasks.'");
    expect(adminZonesExitStatus(result.findings)).toBe(0);
  });

  it('a warning beside a refusal still fails the run', () => {
    const result = runAdminZones(
      tabFixture(contributor('tasks', "{ id: 'notes', labelKey: 'recordTab.label' }")),
    );
    expect(result.findings.map((finding) => finding.kind).sort()).toEqual([
      'record-tab-id-not-namespaced',
      'record-tab-id-reserved',
    ]);
    expect(adminZonesExitStatus(result.findings)).toBe(1);
  });

  it('a stack-zone contribution carries no tab and draws no record-tab finding', () => {
    expect(
      kinds(
        tabFixture({
          path: 'packages/modules/tasks/src/admin/stack.ts',
          source: `zoneComponent('${ZONE}', () => import('./P.js'), { weight: 1 });`,
          roles: ['host'],
          owner: 'tasks',
        }),
      ),
    ).toEqual([]);
  });

  it('lists every record-tab contribution as zone, tab id and module (FR-006b)', () => {
    const result = runAdminZones(
      tabFixture(
        contributor('tasks', "{ id: 'tasks', labelKey: 'recordTab.label' }"),
        contributor('projects', "{ id: PROJECT_TAB, labelKey: 'a.b' }"),
      ),
    );
    expect(result.recordTabs.map((tab) => [tab.zone, tab.tabId, tab.module])).toEqual([
      [TABS, 'tasks', 'tasks'],
      [TABS, null, 'projects'],
    ]);
    expect(recordTabListing(result.recordTabs)).toEqual([
      `record-tab ${TABS} tasks (module=tasks) packages/modules/tasks/src/admin/index.ts:2`,
      `record-tab ${TABS} <computed> (module=projects) packages/modules/projects/src/admin/index.ts:2`,
    ]);
  });

  it('reads the tab declaration off recordTabComponent, label keys included', () => {
    const source = `recordTabComponent('${TABS}', () => import('./T.js'), { tab: { id: 'tasks', labelKey: 'recordTab.label', countLabelKey: 'recordTab.countLabel' } });`;
    expect(zoneContributionSites(source, 'f.ts', 'tasks').map((site) => site.tab)).toEqual([
      { id: 'tasks', labelKey: 'recordTab.label', countLabelKey: 'recordTab.countLabel' },
    ]);
  });

  /**
   * Layer 2b (`specs/197-universal-record-tabs/contracts/record-tab-participation.md` P3, FR-041):
   * `scopes` only on a zone whose host declares `scopeLevels`, always with `global`, and only levels
   * the host declares. The product editor's real declaration carries the three editor levels; the
   * Opportunity's carries none.
   */
  describe('record-tab-scopes-unscoped', () => {
    const PRODUCT_TABS = 'product.editor.tabs';
    const PRODUCT_HOST: AdminZoneFixtureFile = {
      path: 'packages/modules/catalog/src/admin/pages/ProductEditor.tsx',
      source: `const contributed = useRecordTabZone('${PRODUCT_TABS}', zoneProps);`,
      roles: ['host'],
      owner: 'catalog',
    };
    const productContributor = (tab: string): AdminZoneFixtureFile => ({
      path: 'packages/modules/tasks/src/admin/product.ts',
      source: `recordTabComponent('${PRODUCT_TABS}', () => import('./T.js'), { tab: ${tab}, weight: 1 });`,
      roles: ['host'],
      owner: 'tasks',
    });
    const productFixture = (...files: AdminZoneFixtureFile[]): AdminZoneFixture =>
      baseline({
        declarations: declarationSource([ZONE, TABS, PRODUCT_TABS]),
        files: [...baseline().files, HOST, PRODUCT_HOST, ...files],
        registered: ['catalog', 'crm', 'tasks', 'projects'],
      });

    it('is clean for scopes with global, within the host’s levels, and for a tab with none', () => {
      const result = runAdminZones(
        productFixture(
          productContributor("{ id: 'tasks.board', labelKey: 'a.b', scopes: ['global', 'channel'] }"),
          {
            ...productContributor("{ id: 'tasks.plain', labelKey: 'a.b' }"),
            path: 'packages/modules/tasks/src/admin/plain.ts',
          },
        ),
      );
      expect(result.findings).toEqual([]);
    });

    it('refuses scopes on a zone whose host declares no scope levels', () => {
      const findings = adminZoneFindings(
        tabFixture(contributor('tasks', "{ id: 'tasks.board', labelKey: 'a.b', scopes: ['global'] }")),
        'record-tab-scopes-unscoped',
      );
      expect(findings).toHaveLength(1);
      expect(findings[0]?.severity).toBe('refusal');
      expect(findings[0]?.message).toContain(TABS);
      expect(findings[0]?.message).toContain('scopeLevels');
    });

    it('refuses scopes without global', () => {
      const findings = adminZoneFindings(
        productFixture(productContributor("{ id: 'tasks.board', labelKey: 'a.b', scopes: ['channel'] }")),
        'record-tab-scopes-unscoped',
      );
      expect(findings).toHaveLength(1);
      expect(findings[0]?.message).toContain("'global'");
    });

    it('refuses a level the host does not declare', () => {
      const findings = adminZoneFindings(
        {
          ...productFixture(productContributor("{ id: 'tasks.board', labelKey: 'a.b', scopes: ['global', 'channel_language'] }")),
          recordTabHosts: {
            ...RECORD_TAB_HOSTS,
            [PRODUCT_TABS]: { ...RECORD_TAB_HOSTS[PRODUCT_TABS], scopeLevels: ['global', 'channel'] },
          },
        },
        'record-tab-scopes-unscoped',
      );
      expect(findings).toHaveLength(1);
      expect(findings[0]?.message).toContain("'channel_language'");
    });

    it('refuses scopes it cannot read rather than skipping them', () => {
      const findings = adminZoneFindings(
        productFixture(productContributor("{ id: 'tasks.board', labelKey: 'a.b', scopes: SCOPES }")),
        'record-tab-scopes-unscoped',
      );
      expect(findings).toHaveLength(1);
    });

    it('reads the scopes off the hand-written spelling as well', () => {
      const source = `const c = { zone: '${TABS}', tab: { id: 'tasks.board', labelKey: 'a.b', scopes: ['global'] }, component: () => import('./T.js') };`;
      expect(
        adminZoneFindings(
          tabFixture({ path: 'packages/modules/tasks/src/admin/raw.ts', source, roles: ['host'], owner: 'tasks' }),
          'record-tab-scopes-unscoped',
        ),
      ).toHaveLength(1);
    });
  });

  it('the host-declaration coverage reconciles the built declarations against the enum read', () => {
    // The enum as the check reads it, so a host added in the same merge request
    // as its zone is counted without this test naming it.
    const { zoneNames } = readZoneDeclarations(
      readFileSync(new URL('../../../../packages/contracts/src/admin-contributions.ts', import.meta.url), 'utf8'),
    );
    expect(zoneNames).toContain(TABS);
    expect(recordTabHostCoverage(RECORD_TAB_HOSTS, zoneNames)).toEqual({
      source: 'record-tab-hosts',
      expected: Object.keys(RECORD_TAB_HOSTS).length,
      covered: Object.keys(RECORD_TAB_HOSTS).length,
    });
    // A declaration whose member the enum source no longer carries — a stale
    // build of `@endora-commerce/contracts` — is short, which `read-size.ts`
    // refuses as exit 2 rather than judging against a declaration nobody wrote.
    expect(recordTabHostCoverage(RECORD_TAB_HOSTS, [ZONE]).covered).toBe(0);
  });
});

describe('check-admin-zones — multiplicity is not a finding', () => {
  it('two renders of one zone are legal and expected', () => {
    const result = checkAdminZones(
      {
        zoneNames: [ZONE],
        propsMapKeys: [ZONE],
        renders: [
          { file: 'a.tsx', line: 1, zone: ZONE, via: '<AdminZone>' },
          { file: 'b.tsx', line: 2, zone: ZONE, via: '<AdminZone>' },
        ],
        contributions: [],
        moduleIds: [],
      },
      {},
    );
    expect(result.findings).toHaveLength(0);
  });
});

describe('check-admin-zones — record-tab forwards and surface flags (specs/203-quote-led-crm/ R-11)', () => {
  const TO = 'quote_request.detail.tabs';
  const FROM = 'opportunity.detail.tabs';
  const hosts: AdminZoneFixtureFile[] = [
    {
      path: 'packages/modules/quote_requests/src/admin/pages/RfqDetail.tsx',
      source: `const contributed = useRecordTabZone('${TO}', zoneProps);`,
      roles: ['host'],
      owner: 'quote_requests',
    },
    {
      path: 'packages/modules/crm/src/admin/pages/OpportunityDetail.tsx',
      source: `const contributed = useRecordTabZone('${FROM}', zoneProps);`,
      roles: ['host'],
      owner: 'crm',
    },
  ];
  const crmAdmin = (body: string): AdminZoneFixtureFile => ({
    path: 'packages/modules/crm/src/admin/index.ts',
    source: `export const contributions = {\n${body}\n};`,
    roles: ['host'],
    owner: 'crm',
  });
  const fixture = (file: AdminZoneFixtureFile, overrides: Partial<AdminZoneFixture> = {}): AdminZoneFixture =>
    baseline({
      declarations: declarationSource([ZONE, TO, FROM]),
      files: [...baseline().files, ...hosts, file],
      registered: ['catalog', 'crm', 'quote_requests'],
      ...overrides,
    });

  it('lists a forward as zone <- from and module, and refuses nothing for a well-formed one', () => {
    const result = runAdminZones(
      fixture(
        crmAdmin(
          `zones: [recordTabForward('${TO}', { from: '${FROM}', resolve: () => import('./zones/q.js'), weight: 60 })],`,
        ),
      ),
    );
    expect(result.findings).toEqual([]);
    expect(recordTabForwardListing(result.forwards)).toEqual([
      `record-tab-forward ${TO} <- ${FROM} (module=crm) packages/modules/crm/src/admin/index.ts:2`,
    ]);
    // A forward declares no tab, so it is not listed or judged as one.
    expect(result.recordTabs).toEqual([]);
  });

  it('record-tab-forward-unreadable: a source zone that is not a string literal', () => {
    const findings = adminZoneFindings(
      fixture(crmAdmin(`zones: [recordTabForward('${TO}', { from: SOURCE_ZONE, resolve: r })],`)),
      'record-tab-forward-unreadable',
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]?.severity).toBe('refusal');
  });

  it('record-tab-forward-wrong-zone: from a stack zone, or from the zone itself', () => {
    const findings = adminZoneFindings(
      fixture(
        crmAdmin(
          [
            `zones: [recordTabForward('${TO}', { from: '${ZONE}', resolve: r }),`,
            `  recordTabForward('${TO}', { from: '${TO}', resolve: r })],`,
          ].join('\n'),
        ),
      ),
      'record-tab-forward-wrong-zone',
    );
    expect(findings).toHaveLength(2);
  });

  it('accepts a whenSetting naming a declared surface flag, on a nav entry and a contribution', () => {
    const result = runAdminZones(
      fixture(
        crmAdmin(
          [
            "nav: [{ to: '/crm/board', labelKey: 'nav.board', icon: 'PanelLeft', section: 'crm', weight: 100,",
            "  whenSetting: { code: 'crm.quote_led_mode', equals: true } }],",
            `zones: [recordTabForward('${TO}', { from: '${FROM}', resolve: r,`,
            "  whenSetting: { code: 'crm.quote_led_mode', equals: true } })],",
          ].join('\n'),
        ),
        { surfaceFlags: ['crm.quote_led_mode'] },
      ),
    );
    expect(result.findings).toEqual([]);
  });

  it('whenSetting-undeclared: a code no manifest declares, an unreadable code, a manifest action', () => {
    const findings = adminZoneFindings(
      fixture(
        crmAdmin(
          [
            "nav: [{ to: '/crm/board', labelKey: 'nav.board', icon: 'PanelLeft', section: 'crm', weight: 100,",
            "  whenSetting: { code: 'crm.not_a_flag', equals: true } },",
            "  { to: '/crm/x', labelKey: 'nav.x', icon: 'PanelLeft', section: 'crm', weight: 101,",
            '  whenSetting: { code: MODE, equals: false } }],',
          ].join('\n'),
        ),
        {
          surfaceFlags: ['crm.quote_led_mode'],
          manifestConditions: [
            { where: 'crm action open-quotes-board', code: 'crm.quote_led_mode' },
            { where: 'crm action open-legacy', code: 'crm.legacy_mode' },
          ],
        },
      ),
      'whenSetting-undeclared',
    );
    expect(findings.map((finding) => finding.key).sort()).toEqual([
      'crm action open-legacy',
      'packages/modules/crm/src/admin/index.ts:3',
      'packages/modules/crm/src/admin/index.ts:5',
    ]);
    expect(findings.every((finding) => finding.severity === 'refusal')).toBe(true);
  });

  it('does not read a whenSetting passed through from a variable (the kit’s own helpers)', () => {
    expect(surfaceConditionSites('const c = { whenSetting: options.whenSetting };', 'kit.ts')).toEqual([]);
  });
});
