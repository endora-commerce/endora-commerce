import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  PRODUCT_RULE_MAX_CONDITIONS,
  PRODUCT_VISIBILITY_ERROR_CODES,
  PRODUCT_VISIBILITY_FAIL_CLOSED_PERMISSION,
  PRODUCT_VISIBILITY_FAIL_CLOSED_PERMISSIONS,
  PRODUCT_VISIBILITY_PERMISSIONS,
  PRODUCT_VISIBILITY_SELF_LIFTING_PERMISSIONS,
  PRODUCT_VISIBILITY_SETTING_CODES,
  ProductRuleDefinitionSchema,
  productVisibilityCategoryCreateBodySchema,
  productVisibilityCategoryUpdateBodySchema,
  productVisibilityDesignationBodySchema,
  productVisibilityOverviewResponseSchema,
  productVisibilityRoleMappingBodySchema,
  productVisibilityRoleEffectSchema,
  productVisibilityRoleWarningSchema,
  visibilityThresholdSchema,
  websiteRulePreviewCreateBodySchema,
  createDegradingAdminProductVisibility,
  SYSTEM_ADMIN_PRODUCT_SCOPE,
  lineCheckScope,
  isRestrictedAdmin,
  PRODUCT_VISIBILITY_RESTRICTED_REASON,
  type AdminLineCheckOperator,
  type AdminProductVisibilityPort,
  type AdminProductVisibilityScope,
  type VisibilityPredicate,
} from './product-visibility.js';
import { designationStatusSchema } from './price-lists.js';

const UUID = '7b0c4c3e-1d1a-4a43-9f39-4b5e3c1d2a10';
const UUID_2 = '1f9f6b52-5a54-4d55-8a11-6f0b6c9d1e22';

const attr = (key: string, value = true) => ({ kind: 'attribute_boolean' as const, attributeKey: key, value });

describe('visibility threshold (FR-011)', () => {
  it('accepts exactly gt_zero and gte_zero', () => {
    expect(visibilityThresholdSchema.options).toEqual(['gt_zero', 'gte_zero']);
    expect(visibilityThresholdSchema.safeParse('gt').success).toBe(false);
    expect(visibilityThresholdSchema.safeParse(null).success).toBe(false);
  });
});

describe('category bodies (FR-010 – FR-012)', () => {
  it('requires a name and at least one condition', () => {
    expect(productVisibilityCategoryCreateBodySchema.safeParse({ name: 'Wholesale', conditions: [] }).success).toBe(false);
    expect(
      productVisibilityCategoryCreateBodySchema.safeParse({
        name: 'Wholesale',
        conditions: [{ currencyCode: 'PLN', threshold: 'gt_zero' }],
      }).success,
    ).toBe(true);
    expect(
      productVisibilityCategoryCreateBodySchema.safeParse({
        name: '   ',
        conditions: [{ currencyCode: 'PLN', threshold: 'gt_zero' }],
      }).success,
    ).toBe(false);
  });

  it('refuses a malformed currency code and an over-long name', () => {
    expect(
      productVisibilityCategoryCreateBodySchema.safeParse({
        name: 'A',
        conditions: [{ currencyCode: 'pln', threshold: 'gt_zero' }],
      }).success,
    ).toBe(false);
    expect(
      productVisibilityCategoryCreateBodySchema.safeParse({
        name: 'x'.repeat(121),
        conditions: [{ currencyCode: 'PLN', threshold: 'gt_zero' }],
      }).success,
    ).toBe(false);
  });

  it('refuses the same currency and threshold twice', () => {
    expect(
      productVisibilityCategoryCreateBodySchema.safeParse({
        name: 'A',
        conditions: [
          { currencyCode: 'PLN', threshold: 'gt_zero' },
          { currencyCode: 'PLN', threshold: 'gt_zero' },
        ],
      }).success,
    ).toBe(false);
  });

  it('update is partial but never empties the conditions', () => {
    expect(productVisibilityCategoryUpdateBodySchema.safeParse({ name: 'B' }).success).toBe(true);
    expect(productVisibilityCategoryUpdateBodySchema.safeParse({ conditions: [] }).success).toBe(false);
  });
});

describe('role mapping body (FR-020, FR-025 — I-2)', () => {
  it('takes a category, unrestricted or null', () => {
    expect(productVisibilityRoleMappingBodySchema.safeParse({ target: { kind: 'category', categoryId: UUID } }).success).toBe(true);
    expect(productVisibilityRoleMappingBodySchema.safeParse({ target: { kind: 'unrestricted' } }).success).toBe(true);
    expect(productVisibilityRoleMappingBodySchema.safeParse({ target: null }).success).toBe(true);
    expect(productVisibilityRoleMappingBodySchema.safeParse({}).success).toBe(false);
    expect(productVisibilityRoleMappingBodySchema.safeParse({ target: { kind: 'category' } }).success).toBe(false);
    expect(productVisibilityRoleMappingBodySchema.safeParse({ target: { kind: 'system' } }).success).toBe(false);
  });
});

describe('designation body (FR-001)', () => {
  it('names a book and a channel', () => {
    expect(productVisibilityDesignationBodySchema.safeParse({ priceListId: UUID, salesChannelId: UUID_2 }).success).toBe(true);
    expect(productVisibilityDesignationBodySchema.safeParse({ priceListId: UUID }).success).toBe(false);
  });
});

describe('product rule definition (contracts/ports.md §4, TM-11)', () => {
  it('accepts a flat rule and a rule with one level of groups', () => {
    expect(ProductRuleDefinitionSchema.safeParse({ match: 'all', conditions: [attr('wholesale')] }).success).toBe(true);
    expect(
      ProductRuleDefinitionSchema.safeParse({
        match: 'any',
        conditions: [
          { kind: 'catalogue_price', currencyCode: 'EUR', threshold: 'gte_zero' },
          { kind: 'group', match: 'all', conditions: [attr('a'), { kind: 'attribute_choice', attributeKey: 'brand', optionKeys: ['x'] }] },
        ],
      }).success,
    ).toBe(true);
  });

  it('refuses a group nested in a group', () => {
    expect(
      ProductRuleDefinitionSchema.safeParse({
        match: 'all',
        conditions: [
          { kind: 'group', match: 'all', conditions: [{ kind: 'group', match: 'any', conditions: [attr('a')] }] },
        ],
      }).success,
    ).toBe(false);
  });

  it('refuses an empty rule, an empty group and an empty option list', () => {
    expect(ProductRuleDefinitionSchema.safeParse({ match: 'all', conditions: [] }).success).toBe(false);
    expect(
      ProductRuleDefinitionSchema.safeParse({ match: 'all', conditions: [{ kind: 'group', match: 'all', conditions: [] }] }).success,
    ).toBe(false);
    expect(
      ProductRuleDefinitionSchema.safeParse({
        match: 'all',
        conditions: [{ kind: 'attribute_choice', attributeKey: 'brand', optionKeys: [] }],
      }).success,
    ).toBe(false);
  });

  it(`counts at most ${PRODUCT_RULE_MAX_CONDITIONS} conditions in total, groups included`, () => {
    expect(PRODUCT_RULE_MAX_CONDITIONS).toBe(20);
    const twenty = Array.from({ length: 20 }, (_, i) => attr(`a${i}`));
    expect(ProductRuleDefinitionSchema.safeParse({ match: 'all', conditions: twenty }).success).toBe(true);
    expect(
      ProductRuleDefinitionSchema.safeParse({
        match: 'all',
        conditions: [...twenty.slice(0, 10), { kind: 'group', match: 'any', conditions: twenty.slice(0, 11) }],
      }).success,
    ).toBe(false);
  });

  it('bounds attribute keys and option keys', () => {
    expect(ProductRuleDefinitionSchema.safeParse({ match: 'all', conditions: [attr('x'.repeat(101))] }).success).toBe(false);
    expect(
      ProductRuleDefinitionSchema.safeParse({
        match: 'all',
        conditions: [{ kind: 'attribute_choice', attributeKey: 'brand', optionKeys: Array.from({ length: 101 }, (_, i) => `o${i}`) }],
      }).success,
    ).toBe(false);
  });
});

describe('website rule preview body (TM-11)', () => {
  it('bounds the channel list', () => {
    expect(
      websiteRulePreviewCreateBodySchema.safeParse({ kind: 'attach', productRuleId: UUID, salesChannelIds: [UUID_2] }).success,
    ).toBe(true);
    expect(websiteRulePreviewCreateBodySchema.safeParse({ kind: 'attach', productRuleId: UUID, salesChannelIds: [] }).success).toBe(false);
    expect(
      websiteRulePreviewCreateBodySchema.safeParse({
        kind: 'attach',
        productRuleId: UUID,
        salesChannelIds: Array.from({ length: 51 }, () => UUID_2),
      }).success,
    ).toBe(false);
  });
});

describe('overview (FR-023, FR-024, FR-026, FR-086)', () => {
  it('names every role effect', () => {
    expect(productVisibilityRoleEffectSchema.options).toEqual([
      'unrestricted',
      'mapped_unrestricted',
      'mapped',
      'unmappable_unrestricted',
      'mapping_without_effect',
      'sees_no_products',
    ]);
  });

  it('parses a full overview', () => {
    const parsed = productVisibilityOverviewResponseSchema.parse({
      currencies: [
        {
          code: 'PLN',
          active: true,
          designation: { priceListId: UUID, salesChannelId: UUID_2 },
          designationStatus: { inForce: false, reason: 'outside_schedule', window: { startsAt: null, endsAt: null } },
          servedGeneration: 3,
          building: false,
        },
        { code: 'USD', active: false, designation: null, designationStatus: null, servedGeneration: null, building: false },
      ],
      categories: [
        {
          id: UUID,
          name: 'Wholesale',
          version: 1,
          conditions: [{ currencyCode: 'USD', threshold: 'gt_zero' }],
          mappedRoleIds: [UUID_2],
        },
      ],
      roles: [
        { roleId: UUID_2, code: 'sales', name: 'Sales', effect: 'mapped', categoryId: UUID, handlesQuoteRequests: true, warnings: ['audit_logs_read'] },
        { roleId: UUID, code: 'platform_admin', name: 'Admin', effect: 'unmappable_unrestricted', handlesQuoteRequests: true, warnings: [] },
      ],
      productRules: [],
      websiteRuleAttachments: [],
    });
    expect(parsed.roles[0]?.warnings).toEqual(['audit_logs_read']);
    expect(parsed.roles[0]?.handlesQuoteRequests).toBe(true);
  });

  it('carries the integrations and impersonation warnings beside the audit one (FR-103, FR-086)', () => {
    expect(productVisibilityRoleWarningSchema.options).toEqual([
      'audit_logs_read',
      'integrations_manage',
      'customers_impersonate',
    ]);
    const parsed = productVisibilityOverviewResponseSchema.parse({
      currencies: [],
      categories: [],
      roles: [
        {
          roleId: UUID,
          code: 'sales',
          name: 'Sales',
          effect: 'sees_no_products',
          handlesQuoteRequests: true,
          warnings: ['audit_logs_read', 'integrations_manage', 'customers_impersonate'],
        },
      ],
      productRules: [],
      websiteRuleAttachments: [],
    });
    expect(parsed.roles[0]?.warnings).toEqual(['audit_logs_read', 'integrations_manage', 'customers_impersonate']);
  });

  it('requires each role to say whether it handles quote requests (C2-04)', () => {
    expect(
      productVisibilityOverviewResponseSchema.safeParse({
        currencies: [],
        categories: [],
        roles: [{ roleId: UUID, code: 'x', name: 'x', effect: 'mapped', categoryId: UUID, warnings: [] }],
        productRules: [],
        websiteRuleAttachments: [],
      }).success,
    ).toBe(false);
  });

  it('refuses an unknown warning', () => {
    expect(
      productVisibilityOverviewResponseSchema.safeParse({
        currencies: [],
        categories: [],
        roles: [{ roleId: UUID, code: 'x', name: 'x', effect: 'mapped', handlesQuoteRequests: false, warnings: ['orders_read'] }],
        productRules: [],
        websiteRuleAttachments: [],
      }).success,
    ).toBe(false);
  });
});

describe('designation status (contracts/ports.md §3)', () => {
  it('in force carries a window; not in force carries a reason', () => {
    expect(designationStatusSchema.safeParse({ inForce: true, window: { startsAt: null, endsAt: null } }).success).toBe(true);
    expect(designationStatusSchema.safeParse({ inForce: false, reason: 'not_regular', window: null }).success).toBe(true);
    expect(designationStatusSchema.safeParse({ inForce: false, reason: 'gone', window: null }).success).toBe(false);
  });
});

describe('scope and predicate types (TM-3)', () => {
  it('the scope has an explicit system member and the predicate never reads null', () => {
    expectTypeOf<Extract<AdminProductVisibilityScope, { kind: 'system' }>>().not.toBeNever();
    expectTypeOf<null>().not.toMatchTypeOf<VisibilityPredicate>();
    expectTypeOf<VisibilityPredicate['kind']>().toEqualTypeOf<'none' | 'sql' | 'deny'>();
  });
});

describe('the degrading shell — line checks (spec 202 T080a, R-23 decision 1)', () => {
  const RESTRICTED: AdminProductVisibilityScope = {
    kind: 'restricted',
    roleId: UUID,
    category: { id: UUID_2, name: 'Wholesale' },
    conditions: [{ currencyCode: 'PLN', threshold: 'gt_zero', generation: 1 }],
  };
  const UNRESTRICTED: AdminProductVisibilityScope = { kind: 'unrestricted', roleId: UUID, reason: 'unmapped' };
  const LINES = [
    { productId: UUID, path: 'items.0' },
    { productId: UUID_2, variantId: UUID, path: 'items.1' },
  ];

  /** A port every method of which fails the test: the shell must answer without it. */
  const untouchable = (): AdminProductVisibilityPort => {
    throw new Error('the port was resolved');
  };

  it('module absent: the scope is the system one, and no line method resolves the port', async () => {
    const shell = createDegradingAdminProductVisibility({ isPresent: () => false, port: untouchable });
    const scope = await shell.scopeFor(UUID);
    expect(scope).toEqual({ kind: 'system' });
    expect(await shell.checkLines(scope, LINES)).toEqual([
      { visible: true, noFixedPrice: false },
      { visible: true, noFixedPrice: false },
    ]);
    await expect(shell.assertLinesInCategory(scope, LINES)).resolves.toBeUndefined();
    expect([...(await shell.noFixedPrice(scope, [UUID]))]).toEqual([]);
  });

  it('a system or unrestricted scope never asks the port, even with the module present', async () => {
    const shell = createDegradingAdminProductVisibility({ isPresent: () => true, port: untouchable });
    for (const scope of [SYSTEM_ADMIN_PRODUCT_SCOPE, UNRESTRICTED]) {
      expect(await shell.checkLines(scope, LINES), scope.kind).toEqual([
        { visible: true, noFixedPrice: false },
        { visible: true, noFixedPrice: false },
      ]);
      await expect(shell.assertLinesInCategory(scope, LINES), scope.kind).resolves.toBeUndefined();
      expect([...(await shell.noFixedPrice(scope, [UUID]))], scope.kind).toEqual([]);
    }
  });

  it('a narrowing scope asks the port, and its refusal is not caught (TM-3 (4))', async () => {
    const refusal = new Error('PRODUCT_NOT_IN_VISIBILITY_CATEGORY');
    const asked: string[] = [];
    const port = {
      async checkLines(_scope: AdminProductVisibilityScope, lines: readonly unknown[]) {
        asked.push('checkLines');
        return lines.map(() => ({ visible: false, noFixedPrice: false }));
      },
      async assertLinesInCategory() {
        asked.push('assertLinesInCategory');
        throw refusal;
      },
      async noFixedPrice() {
        asked.push('noFixedPrice');
        return new Set([UUID]);
      },
    } as unknown as AdminProductVisibilityPort;
    const shell = createDegradingAdminProductVisibility({ isPresent: () => true, port: () => port });
    for (const scope of [RESTRICTED, { kind: 'no_category', roleId: UUID } as AdminProductVisibilityScope]) {
      expect(await shell.checkLines(scope, LINES)).toEqual([
        { visible: false, noFixedPrice: false },
        { visible: false, noFixedPrice: false },
      ]);
      await expect(shell.assertLinesInCategory(scope, LINES)).rejects.toBe(refusal);
      expect([...(await shell.noFixedPrice(scope, [UUID]))]).toEqual([UUID]);
    }
    expect(asked).toEqual(['checkLines', 'assertLinesInCategory', 'noFixedPrice', 'checkLines', 'assertLinesInCategory', 'noFixedPrice']);
  });

  it('the port declares the line refusal and the marker read', () => {
    expectTypeOf<AdminProductVisibilityPort['assertLinesInCategory']>().parameters.toEqualTypeOf<
      [AdminProductVisibilityScope, ReadonlyArray<{ productId: string; variantId?: string | null; path: string }>]
    >();
    expectTypeOf<AdminProductVisibilityPort['assertLinesInCategory']>().returns.toEqualTypeOf<Promise<void>>();
    expectTypeOf<AdminProductVisibilityPort['noFixedPrice']>().returns.toEqualTypeOf<Promise<ReadonlySet<string>>>();
  });
});

describe('vocabularies', () => {
  it('permission, setting and self-lifting codes', () => {
    expect(PRODUCT_VISIBILITY_PERMISSIONS).toEqual({ READ: 'product_visibility:read', MANAGE: 'product_visibility:manage' });
    expect(PRODUCT_VISIBILITY_SETTING_CODES.MODULE_ENABLED).toBe('product_visibility_rules.module_enabled');
    expect([...PRODUCT_VISIBILITY_SELF_LIFTING_PERMISSIONS].sort()).toEqual(
      ['*', 'admin_users:manage', 'platform.modules.activate', 'product_visibility:manage'].sort(),
    );
  });

  it('the fail-closed codes: rfqs:handle, the published single code, and rfqs:read beside it (issue #3238)', () => {
    expect(PRODUCT_VISIBILITY_FAIL_CLOSED_PERMISSION).toBe('rfqs:handle');
    expect([...PRODUCT_VISIBILITY_FAIL_CLOSED_PERMISSIONS]).toEqual(['rfqs:handle', 'rfqs:read']);
  });

  it('module error codes are spelled as their own keys', () => {
    for (const [key, value] of Object.entries(PRODUCT_VISIBILITY_ERROR_CODES)) expect(value).toBe(key);
    expect(Object.keys(PRODUCT_VISIBILITY_ERROR_CODES)).toHaveLength(9);
  });
});

describe('lineCheckScope — the operator of an order or quote line check (spec 202, security review 3a)', () => {
  const never = {
    scopeFor: async (): Promise<AdminProductVisibilityScope> => {
      throw new Error('scopeFor was asked');
    },
  };

  it('the named system is the system scope, asking nobody', async () => {
    await expect(lineCheckScope(never, { kind: 'system' })).resolves.toBe(SYSTEM_ADMIN_PRODUCT_SCOPE);
  });

  it('an administrator is resolved by id', async () => {
    const asked: string[] = [];
    const shell = { scopeFor: async (id: string) => (asked.push(id), { kind: 'unrestricted' } as AdminProductVisibilityScope) };
    await expect(lineCheckScope(shell, { kind: 'admin', adminUserId: 'a-1' })).resolves.toEqual({ kind: 'unrestricted' });
    expect(asked).toEqual(['a-1']);
  });

  it('an administrator without an id throws, never reads as the system', async () => {
    for (const adminUserId of [null, undefined, '']) {
      const operator = { kind: 'admin', adminUserId } as unknown as AdminLineCheckOperator;
      await expect(lineCheckScope(never, operator)).rejects.toThrow(/no administrator id/);
    }
  });
});

/**
 * Spec 202 T121 (FR-098 – FR-100, research R-25 decision 2) — the one restriction predicate the
 * API-key and impersonation refusals and `/admin/me` read, through the degrading shell: absent ⇒ the
 * system ⇒ not restricted, without resolving the port; `restricted` and `no_category` (fail-closed)
 * are restricted; a failing port while present is not caught.
 */
describe('isRestrictedAdmin (spec 202 T121)', () => {
  const ADMIN_ID = UUID_2;
  const shellAnswering = (scope: AdminProductVisibilityScope | Error) =>
    createDegradingAdminProductVisibility({
      isPresent: () => true,
      port: () =>
        ({
          async resolveScope(adminUserId: string) {
            expect(adminUserId).toBe(ADMIN_ID);
            if (scope instanceof Error) throw scope;
            return scope;
          },
        }) as unknown as AdminProductVisibilityPort,
    });

  it('module absent: not restricted, and the port is never resolved', async () => {
    const shell = createDegradingAdminProductVisibility({
      isPresent: () => false,
      port: () => {
        throw new Error('the port was resolved');
      },
    });
    await expect(isRestrictedAdmin(shell, ADMIN_ID)).resolves.toBe(false);
  });

  it.each<[string, AdminProductVisibilityScope]>([
    ['system', { kind: 'system' }],
    ['unrestricted (platform_admin)', { kind: 'unrestricted', roleId: UUID, reason: 'platform_admin' }],
    ['unrestricted (self_lifting)', { kind: 'unrestricted', roleId: UUID, reason: 'self_lifting' }],
    ['unrestricted (mapped_unrestricted)', { kind: 'unrestricted', roleId: UUID, reason: 'mapped_unrestricted' }],
    ['unrestricted (unmapped)', { kind: 'unrestricted', roleId: UUID, reason: 'unmapped' }],
  ])('%s is not restricted', async (_name, scope) => {
    await expect(isRestrictedAdmin(shellAnswering(scope), ADMIN_ID)).resolves.toBe(false);
  });

  it.each<[string, AdminProductVisibilityScope]>([
    [
      'restricted',
      {
        kind: 'restricted',
        roleId: UUID,
        category: { id: UUID, name: 'Domestic' },
        conditions: [{ currencyCode: 'PLN', threshold: 'gt_zero', generation: 1 }],
      },
    ],
    ['no_category (fail-closed)', { kind: 'no_category', roleId: UUID }],
  ])('%s is restricted', async (_name, scope) => {
    await expect(isRestrictedAdmin(shellAnswering(scope), ADMIN_ID)).resolves.toBe(true);
  });

  it('a port failing while present rejects: never read as unrestricted (TM-3 (4))', async () => {
    const failure = new Error('scope unreadable');
    await expect(isRestrictedAdmin(shellAnswering(failure), ADMIN_ID)).rejects.toBe(failure);
  });

  it('the stable reason is product_visibility_restricted', () => {
    expect(PRODUCT_VISIBILITY_RESTRICTED_REASON).toBe('product_visibility_restricted');
  });
});
