import { describe, expect, it } from 'vitest';
import { ModuleManifestSchema } from '../src/modules.js';
import {
  AdminActionViewSchema,
  GetAdminActionsQuerySchema,
  GetAdminActionsResponseSchema,
  KnownIconNameSchema,
  MODULE_ACTION_AUDIENCES,
  ModuleActionAudienceSchema,
  ModuleActionSchema,
  ModuleActionsManifestSchema,
  parseBundleKeywords,
} from '../src/admin-actions.js';

const validAction = {
  id: 'new-product',
  labelKey: 'catalog.actions.newProduct.label',
  icon: 'Plus',
  targetRoute: '/catalog/products/new',
  requiredPermission: 'catalog:write',
  keywords: ['product', 'new', 'create'],
  weight: 100,
} as const;

describe('ModuleActionSchema', () => {
  it('accepts a fully populated action', () => {
    expect(() => ModuleActionSchema.parse(validAction)).not.toThrow();
  });

  it('accepts an action with only required fields', () => {
    const minimal = {
      id: 'open-x',
      labelKey: 'm.actions.openX.label',
      icon: 'Settings',
      targetRoute: '/x',
    };
    const parsed = ModuleActionSchema.parse(minimal);
    // Defaults populate optional fields.
    expect(parsed.keywords).toEqual([]);
    expect(parsed.weight).toBe(100);
    expect(parsed.descriptionKey).toBeUndefined();
    expect(parsed.requiredPermission).toBeUndefined();
  });

  it('rejects ids that do not match the slug pattern', () => {
    const cases = ['NewProduct', 'new_product', '1abc', 'a', '-leading', 'has space'];
    for (const id of cases) {
      expect(() => ModuleActionSchema.parse({ ...validAction, id })).toThrow();
    }
  });

  it('accepts boundary-length ids (2 and 64 chars)', () => {
    const short = 'ab';
    const long = 'a' + 'b'.repeat(63);
    expect(() => ModuleActionSchema.parse({ ...validAction, id: short })).not.toThrow();
    expect(() => ModuleActionSchema.parse({ ...validAction, id: long })).not.toThrow();
  });

  it('rejects invalid translation keys', () => {
    const cases = ['.leading', 'trailing.', 'CamelTop.foo', 'a..b', ''];
    for (const labelKey of cases) {
      expect(() => ModuleActionSchema.parse({ ...validAction, labelKey })).toThrow();
    }
  });

  it('rejects icon names not in the allowlist', () => {
    expect(() =>
      ModuleActionSchema.parse({ ...validAction, icon: 'Sparklez' as unknown as string }),
    ).toThrow();
  });

  it('rejects routes without a leading slash', () => {
    expect(() =>
      ModuleActionSchema.parse({ ...validAction, targetRoute: 'catalog/x' }),
    ).toThrow();
  });

  it('rejects negative weight and weight above the cap', () => {
    expect(() => ModuleActionSchema.parse({ ...validAction, weight: -1 })).toThrow();
    expect(() => ModuleActionSchema.parse({ ...validAction, weight: 10000 })).toThrow();
  });

  it('rejects 11 keywords and accepts 10', () => {
    const ten = Array.from({ length: 10 }, (_, i) => `kw${i}`);
    const eleven = [...ten, 'overflow'];
    expect(() => ModuleActionSchema.parse({ ...validAction, keywords: ten })).not.toThrow();
    expect(() => ModuleActionSchema.parse({ ...validAction, keywords: eleven })).toThrow();
  });

  it('rejects empty-after-trim keyword strings', () => {
    expect(() =>
      ModuleActionSchema.parse({ ...validAction, keywords: ['', 'product'] }),
    ).toThrow();
    expect(() =>
      ModuleActionSchema.parse({ ...validAction, keywords: ['   ', 'product'] }),
    ).toThrow();
  });

  // Issue #560 — the per-language keywords live in the module's bundle, named
  // the way `labelKey` and `descriptionKey` name theirs.
  it('accepts a keywordsKey and leaves it undefined when absent', () => {
    const parsed = ModuleActionSchema.parse({
      ...validAction,
      keywordsKey: 'actions.newProduct.keywords',
    });
    expect(parsed.keywordsKey).toBe('actions.newProduct.keywords');
    expect(ModuleActionSchema.parse(validAction).keywordsKey).toBeUndefined();
  });

  it('rejects a keywordsKey that is not a translation key', () => {
    for (const keywordsKey of ['.leading', 'trailing.', 'CamelTop.foo', 'a..b', '']) {
      expect(() => ModuleActionSchema.parse({ ...validAction, keywordsKey })).toThrow();
    }
  });

  // Issue #1088 — the admin API route the target screen opens on, for a screen
  // whose SPA placement does not name it. Optional; absent on most actions.
  it('accepts an entryApiRoute under the admin API and leaves it undefined when absent', () => {
    const parsed = ModuleActionSchema.parse({
      ...validAction,
      entryApiRoute: '/api/v1/admin/command-outbox',
    });
    expect(parsed.entryApiRoute).toBe('/api/v1/admin/command-outbox');
    expect(ModuleActionSchema.parse(validAction).entryApiRoute).toBeUndefined();
  });

  it('rejects an entryApiRoute that is not an admin API path', () => {
    for (const entryApiRoute of [
      '/command-outbox',
      'api/v1/admin/x',
      '/api/v1/admin',
      '/api/v1/admin/',
      '/api/v1/store/x',
      '/api/v1/admin/x?y=1',
      '',
    ]) {
      expect(() => ModuleActionSchema.parse({ ...validAction, entryApiRoute })).toThrow();
    }
  });

  // Issue #3451 — an action two codes open, either one alone.
  it('accepts a non-empty list of codes, any one of which opens the action', () => {
    const parsed = ModuleActionSchema.parse({
      ...validAction,
      requiredPermission: ['rfqs:read', 'rfqs:handle'],
    });
    expect(parsed.requiredPermission).toEqual(['rfqs:read', 'rfqs:handle']);
  });

  it('refuses an empty list of codes, which would read as no gate', () => {
    expect(() => ModuleActionSchema.parse({ ...validAction, requiredPermission: [] })).toThrow();
  });

  it('holds every code in the list to the single-code bounds', () => {
    for (const code of ['', 'x'.repeat(65)]) {
      expect(() =>
        ModuleActionSchema.parse({ ...validAction, requiredPermission: ['rfqs:read', code] }),
      ).toThrow();
    }
  });
});

describe('parseBundleKeywords', () => {
  it('splits a bundle value on commas, trimming and dropping empty entries', () => {
    expect(parseBundleKeywords(' nowe poświadczenie,konfiguracja , ,')).toEqual([
      'nowe poświadczenie',
      'konfiguracja',
    ]);
  });

  it('answers an empty list for an empty value', () => {
    expect(parseBundleKeywords('')).toEqual([]);
  });
});

describe('ModuleActionsManifestSchema', () => {
  it('accepts an empty array', () => {
    expect(() => ModuleActionsManifestSchema.parse([])).not.toThrow();
  });

  it('accepts multiple actions with different ids', () => {
    const actions = [
      { ...validAction, id: 'one' },
      { ...validAction, id: 'two' },
    ];
    expect(() => ModuleActionsManifestSchema.parse(actions)).not.toThrow();
  });

  it('rejects two actions sharing the same id', () => {
    const actions = [
      { ...validAction, id: 'dup' },
      { ...validAction, id: 'dup' },
    ];
    // Zod v4 serializes the issue list into the error message; match
    // on a literal substring rather than the surrounding quoting.
    expect(() => ModuleActionsManifestSchema.parse(actions)).toThrow(/Duplicate action id/);
    expect(() => ModuleActionsManifestSchema.parse(actions)).toThrow(/dup/);
  });
});

describe('an action’s audience (issue #3964)', () => {
  it('is one closed value, all-customers, and optional', () => {
    expect(MODULE_ACTION_AUDIENCES).toEqual(['all-customers']);
    expect(ModuleActionSchema.parse({ ...validAction, audience: 'all-customers' }).audience).toBe('all-customers');
    expect(ModuleActionSchema.parse(validAction).audience).toBeUndefined();
  });

  it('refuses a value it does not know, for an author validating an action', () => {
    expect(ModuleActionAudienceSchema.safeParse('some-customers').success).toBe(false);
    expect(ModuleActionSchema.safeParse({ ...validAction, audience: 'some-customers' }).success).toBe(false);
    expect(ModuleActionSchema.safeParse({ ...validAction, audience: '' }).success).toBe(false);
  });

  it('leaves out, and does not refuse, an action of a newer module whose audience it does not know', () => {
    const actions = ModuleActionsManifestSchema.parse([
      { ...validAction, id: 'future', audience: 'some-customers' },
      { ...validAction, id: 'known', audience: 'all-customers' },
      { ...validAction, id: 'plain' },
    ]);
    expect(actions.map((action) => action.id)).toEqual(['known', 'plain']);
    const manifest = ModuleManifestSchema.parse({
      id: 'future_module',
      name: 'Future',
      description: 'A module newer than the host.',
      version: '1.0.0',
      actions: [{ ...validAction, id: 'future', audience: 'some-customers' }],
    });
    expect(manifest.actions).toEqual([]);
    // Parsing the parsed manifest again, as the loader does, changes nothing.
    expect(ModuleManifestSchema.parse(manifest).actions).toEqual([]);
  });

  it('still refuses two actions with one id, whatever their audience', () => {
    expect(
      ModuleActionsManifestSchema.safeParse([
        { ...validAction, audience: 'all-customers' },
        { ...validAction },
      ]).success,
    ).toBe(false);
  });
});

describe('KnownIconNameSchema', () => {
  it('accepts every name in the allowlist', () => {
    const names = KnownIconNameSchema.options;
    for (const name of names) {
      expect(() => KnownIconNameSchema.parse(name)).not.toThrow();
    }
  });

  it('rejects an icon name outside the allowlist', () => {
    expect(() => KnownIconNameSchema.parse('NotARealIcon')).toThrow();
  });

  // Feature 067 — the Product Feed module's sidebar entry and landing palette
  // action both use `Rss`, so the two agree visually.
  it('accepts the feed icon', () => {
    expect(() => KnownIconNameSchema.parse('Rss')).not.toThrow();
  });

  // `specs/143-crm-sales-opportunities/` (US22) — the CRM Calendar's sidebar
  // entry and palette action. The list held no calendar glyph.
  it('accepts the calendar icon', () => {
    expect(() => KnownIconNameSchema.parse('CalendarDays')).not.toThrow();
  });

  // `specs/180-off-platform-complaints/` (US7) — `returns`' *Return and complaint
  // terms* palette action. The list held no glyph for accepted terms.
  it('accepts the terms icon', () => {
    expect(() => KnownIconNameSchema.parse('FileCheck')).not.toThrow();
  });
});

describe('GetAdminActionsQuerySchema', () => {
  it('accepts a valid language', () => {
    expect(() => GetAdminActionsQuerySchema.parse({ language: 'en' })).not.toThrow();
  });

  it('rejects a missing language', () => {
    expect(() => GetAdminActionsQuerySchema.parse({})).toThrow();
  });

  // Spec 206 — any translation language by form; whether it is enabled is the route's check.
  it('rejects a value that is not a language code', () => {
    expect(() => GetAdminActionsQuerySchema.parse({ language: 'xx-YY' })).toThrow();
    expect(() => GetAdminActionsQuerySchema.parse({ language: 'EN' })).toThrow();
  });
});

describe('GetAdminActionsResponseSchema', () => {
  const view = {
    moduleId: 'catalog',
    actionId: 'new-product',
    label: 'New product',
    description: null,
    icon: 'Plus',
    targetRoute: '/catalog/products/new',
    keywords: ['product'],
    weight: 100,
  };

  it('accepts a valid response with actions', () => {
    const response = {
      data: [view],
      meta: { language: 'en', total: 1, registryVersion: 7 },
    };
    expect(() => GetAdminActionsResponseSchema.parse(response)).not.toThrow();
  });

  it('accepts an empty response', () => {
    const response = {
      data: [],
      meta: { language: 'en', total: 0, registryVersion: 0 },
    };
    expect(() => GetAdminActionsResponseSchema.parse(response)).not.toThrow();
  });

  it('rejects a response with negative registryVersion', () => {
    const response = {
      data: [],
      meta: { language: 'en', total: 0, registryVersion: -1 },
    };
    expect(() => GetAdminActionsResponseSchema.parse(response)).toThrow();
  });

  it('AdminActionView accepts null description', () => {
    expect(() => AdminActionViewSchema.parse(view)).not.toThrow();
  });
});
