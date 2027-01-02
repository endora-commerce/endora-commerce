import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  AdminNavDeclarationSchema,
  AdminZoneContributionSchema,
  AdminZoneNameSchema,
  RECORD_TAB_HOSTS,
  RECORD_TAB_ZONE_NAMES,
  RecordTabDeclarationSchema,
  isRecordTabZoneName,
  type AdminComponentFactory,
  type AdminForwardResolverFactory,
  type AdminZoneContribution,
  type AdminZoneProps,
  type EditorSaveSessionHandle,
  type OpportunityDetailZoneProps,
  type ProductEditorTabZoneProps,
  type ProjectDetailZoneProps,
  type QuoteRequestDetailZoneProps,
  type RecordTabDeclaration,
  type RecordTabHostDeclaration,
  type RecordTabZoneName,
  type SettingsSettingAfterZoneProps,
  type SettingsSettingEditorZoneProps,
  type SettingsSettingInputZoneProps,
  type TaskDetailZoneProps,
} from './admin-contributions.js';
import type { ScopeRef } from './product-scope-model.js';
import { SurfaceSettingConditionSchema } from './settings.js';
import { ModuleActionSchema } from './admin-actions.js';

/**
 * `settings.setting.after` — the place beside one setting on the Settings
 * screen (`specs/144-seo-search-engine-robots/contracts/admin-surfaces.md`
 * §2.3).
 *
 * The props are the contract between the `settings` module, which mounts the
 * zone once per row, and whichever module contributes beside a setting it
 * declared. The type-level cases are held by `tsc` when the package is
 * type-checked; the runtime cases are what `check:admin-zones` compares
 * contributions against.
 */
describe('the settings.setting.after zone', () => {
  it('is a declared member of the closed zone enum', () => {
    expect(AdminZoneNameSchema.options).toContain('settings.setting.after');
  });

  it('carries the setting, its owner, the channel being edited and the draft', () => {
    expectTypeOf<AdminZoneProps<'settings.setting.after'>>().toEqualTypeOf<SettingsSettingAfterZoneProps>();
    expectTypeOf<SettingsSettingAfterZoneProps>().toEqualTypeOf<{
      readonly settingCode: string;
      readonly ownerModule: string;
      readonly channelCode: string | null;
      readonly draftText: string | null;
      readonly dirty: boolean;
    }>();
  });

  it('accepts a contribution narrowed to one setting code', () => {
    const parsed = AdminZoneContributionSchema.parse({
      zone: 'settings.setting.after',
      weight: 0,
      requiredPermission: 'settings:read',
      match: { settingCode: 'seo.robots_txt_custom' },
    });
    expect(parsed.match).toEqual({ settingCode: 'seo.robots_txt_custom' });
  });
});

/**
 * `settings.setting.input` — the control that edits one reference setting
 * (`specs/208-quote-line-editing/` Q-11, Q-17). The source module contributes
 * it and narrows itself by `referenceSource`.
 */
describe('the settings.setting.input zone', () => {
  it('is a declared member of the closed zone enum', () => {
    expect(AdminZoneNameSchema.options).toContain('settings.setting.input');
  });

  it('carries the setting, its source, the draft and the edit callback', () => {
    expectTypeOf<AdminZoneProps<'settings.setting.input'>>().toEqualTypeOf<SettingsSettingInputZoneProps>();
    expectTypeOf<SettingsSettingInputZoneProps['value']>().toEqualTypeOf<string | readonly string[]>();
    expectTypeOf<SettingsSettingInputZoneProps['referenceSource']>().toEqualTypeOf<string>();
  });

  it('accepts a contribution narrowed to one reference source', () => {
    const parsed = AdminZoneContributionSchema.parse({
      zone: 'settings.setting.input',
      weight: 0,
      requiredPermission: 'catalog:read',
      match: { referenceSource: 'catalog.attribute' },
    });
    expect(parsed.match).toEqual({ referenceSource: 'catalog.attribute' });
  });
});

/**
 * `settings.setting.editor` — the form that edits one structured (`json`)
 * setting in place of its JSON text (issue #3777). The module that declared the
 * setting contributes it and narrows itself by `settingCode`; the host keeps
 * the draft and the one Save.
 */
describe('the settings.setting.editor zone', () => {
  it('is a declared member of the closed zone enum', () => {
    expect(AdminZoneNameSchema.options).toContain('settings.setting.editor');
  });

  it('carries the setting, the channel, the parsed value, the edit callback and the refused paths', () => {
    expectTypeOf<AdminZoneProps<'settings.setting.editor'>>().toEqualTypeOf<SettingsSettingEditorZoneProps>();
    expectTypeOf<SettingsSettingEditorZoneProps>().toEqualTypeOf<{
      readonly settingCode: string;
      readonly ownerModule: string;
      readonly channelCode: string | null;
      readonly value: Readonly<Record<string, unknown>> | null;
      readonly onChange: (next: Readonly<Record<string, unknown>>) => void;
      readonly readOnly: boolean;
      readonly describedById: string | undefined;
      readonly errors: Readonly<Record<string, string>>;
      readonly onUnsupportedValue: () => void;
    }>();
  });

  it('accepts a contribution narrowed to one setting code', () => {
    const parsed = AdminZoneContributionSchema.parse({
      zone: 'settings.setting.editor',
      weight: 0,
      match: { settingCode: 'returns.return_address' },
    });
    expect(parsed.match).toEqual({ settingCode: 'returns.return_address' });
  });
});

/**
 * `opportunity.detail.tabs` — the first record-tab zone
 * (`specs/183-record-tab-contributions/contracts/record-tab-zone.md` RT1–RT2,
 * FR-001–FR-003): its contributions are whole tabs of the host's record tab
 * strip, so each carries tab data, and no contribution to any other zone may.
 */
describe('record-tab zones', () => {
  const tab = { id: 'tasks', labelKey: 'recordTab.label', countLabelKey: 'recordTab.countLabel' };

  it('declares opportunity.detail.tabs, and lists it as a record-tab zone', () => {
    expect(AdminZoneNameSchema.options).toContain('opportunity.detail.tabs');
    expect(RECORD_TAB_ZONE_NAMES).toContain('opportunity.detail.tabs');
    for (const name of RECORD_TAB_ZONE_NAMES) expect(AdminZoneNameSchema.options).toContain(name);
    expect(isRecordTabZoneName('opportunity.detail.tabs')).toBe(true);
    expect(isRecordTabZoneName('opportunity.detail.sidebar')).toBe(false);
  });

  it('carries the Opportunity’s id and nothing else', () => {
    expectTypeOf<AdminZoneProps<'opportunity.detail.tabs'>>().toEqualTypeOf<OpportunityDetailZoneProps>();
    expectTypeOf<'opportunity.detail.tabs'>().toExtend<RecordTabZoneName>();
  });

  it('requires tab data on a record-tab zone', () => {
    expect(AdminZoneContributionSchema.safeParse({ zone: 'opportunity.detail.tabs', weight: 0 }).success).toBe(false);
    const parsed = AdminZoneContributionSchema.parse({ zone: 'opportunity.detail.tabs', weight: 100, tab });
    expect(parsed.tab).toEqual(tab);
  });

  it('refuses tab data on a stack zone', () => {
    expect(
      AdminZoneContributionSchema.safeParse({ zone: 'opportunity.detail.sidebar', weight: 0, tab }).success,
    ).toBe(false);
    expect(AdminZoneContributionSchema.safeParse({ zone: 'opportunity.detail.sidebar', weight: 0 }).success).toBe(true);
  });

  it('holds the tab id to a lowercase URL token and the keys to module-relative translation keys', () => {
    for (const id of ['tasks', 'a', 'time-log', 'x1']) {
      expect(RecordTabDeclarationSchema.safeParse({ id, labelKey: 'recordTab.label' }).success, id).toBe(true);
    }
    for (const id of ['', 'Tasks', '1tasks', 'tasks tab', 'tasks_tab', 'a'.repeat(33), '-tasks']) {
      expect(RecordTabDeclarationSchema.safeParse({ id, labelKey: 'recordTab.label' }).success, id).toBe(false);
    }
    expect(RecordTabDeclarationSchema.safeParse({ id: 'tasks', labelKey: 'tasks.recordTab.label' }).success).toBe(true);
    expect(RecordTabDeclarationSchema.safeParse({ id: 'tasks', labelKey: 'Record tab' }).success).toBe(false);
    expect(
      RecordTabDeclarationSchema.safeParse({ id: 'tasks', labelKey: 'recordTab.label', countLabelKey: '{label}' }).success,
    ).toBe(false);
  });
});

/**
 * The tab-id pattern widened for the `<moduleId>.<localId>` convention
 * (`specs/197-universal-record-tabs/contracts/record-tab-hosts.md` RT7a,
 * OQ-6 = C): a dotted id is accepted beside 183's plain one, and every
 * character stays RFC 3986 unreserved, so `?tab=` carries it unencoded.
 */
describe('contributed tab ids — the <moduleId>.<localId> convention', () => {
  const parses = (id: string): boolean => RecordTabDeclarationSchema.safeParse({ id, labelKey: 'recordTab.label' }).success;

  it('accepts a plain id and a module-prefixed one', () => {
    for (const id of ['tasks', 'quote_requests.notes', 'crm.time-log', '_overlay.notes', 'a.b', 'x1.y2']) {
      expect(parses(id), id).toBe(true);
    }
  });

  it('refuses another separator, an upper-case id and a malformed prefix or local part', () => {
    for (const id of [
      'tasks:tasks',
      'Tasks',
      'Quote_requests.notes',
      'quote_requests.Notes',
      'quote-requests.notes',
      '.notes',
      'quote_requests.',
      'quote_requests.notes.more',
      '1crm.notes',
      'crm._notes',
      'crm/notes',
      `crm.${'a'.repeat(33)}`,
    ]) {
      expect(parses(id), id).toBe(false);
    }
  });

  it('holds a dotted id to at most 96 characters', () => {
    const at = `${'m'.repeat(63)}.${'l'.repeat(32)}`;
    expect(at).toHaveLength(96);
    expect(parses(at)).toBe(true);
    expect(parses(`m${at}`)).toBe(false);
  });

  it('keeps every accepted id unencoded in ?tab=', () => {
    for (const id of ['tasks', 'quote_requests.notes', '_overlay.time-log']) {
      expect(encodeURIComponent(id)).toBe(id);
    }
    expect(encodeURIComponent('tasks:tasks')).not.toBe('tasks:tasks');
  });
});

/**
 * The record-tab host declarations
 * (`specs/197-universal-record-tabs/contracts/record-tab-hosts.md` RT7,
 * data-model §1, FR-002): one per record-tab zone, saying which module draws
 * the strip, which ids it keeps for itself and where an unknown `?tab=` lands.
 */
describe('record-tab host declarations', () => {
  const hostTabIdRe = /^[a-z][a-z0-9-]{0,31}$/;

  it('pairs every record-tab zone with exactly one declaration', () => {
    expect(Object.keys(RECORD_TAB_HOSTS).sort()).toEqual([...RECORD_TAB_ZONE_NAMES].sort());
    expectTypeOf<keyof typeof RECORD_TAB_HOSTS>().toEqualTypeOf<RecordTabZoneName>();
    expectTypeOf<(typeof RECORD_TAB_HOSTS)[RecordTabZoneName]>().toExtend<RecordTabHostDeclaration>();
  });

  it('keeps each host’s ids plain, unique and its default tab among them', () => {
    for (const zone of RECORD_TAB_ZONE_NAMES) {
      const host: RecordTabHostDeclaration = RECORD_TAB_HOSTS[zone];
      expect(host.hostModule, zone).toMatch(/^_?[a-z][a-z0-9_]*$/);
      expect(host.reservedIds.length, zone).toBeGreaterThan(0);
      for (const id of host.reservedIds) expect(id, `${zone}: ${id}`).toMatch(hostTabIdRe);
      expect(new Set(host.reservedIds).size, zone).toBe(host.reservedIds.length);
      expect(host.reservedIds, zone).toContain(host.defaultTab);
    }
  });

  it('declares the Opportunity’s own tabs, unchanged (FR-021)', () => {
    expect(RECORD_TAB_HOSTS['opportunity.detail.tabs']).toEqual({
      hostModule: 'crm',
      reservedIds: ['overview', 'links', 'events', 'notes', 'messages', 'attachments', 'history'],
      defaultTab: 'overview',
    });
  });
});

/**
 * `product.editor.tabs` — the product editor's record-tab zone
 * (`specs/197-universal-record-tabs/` WP-3, T021; RT8, RT10, data-model §1 and §3, FR-007). Its
 * props carry the product's id, its type as a matchable string, and the editor scope; its
 * declaration reserves the editor's own tabs and the two retired aliases it still redirects.
 */
describe('the product.editor.tabs record-tab zone', () => {
  it('is a declared member of the closed zone enum and a record-tab zone', () => {
    expect(AdminZoneNameSchema.options).toContain('product.editor.tabs');
    expect(RECORD_TAB_ZONE_NAMES).toContain('product.editor.tabs');
    expect(isRecordTabZoneName('product.editor.tabs')).toBe(true);
    expectTypeOf<'product.editor.tabs'>().toExtend<RecordTabZoneName>();
  });

  it('carries the product id, the product type, the editor scope and the editor’s save session (2a)', () => {
    expectTypeOf<AdminZoneProps<'product.editor.tabs'>>().toEqualTypeOf<ProductEditorTabZoneProps>();
    expectTypeOf<ProductEditorTabZoneProps['productId']>().toEqualTypeOf<string>();
    expectTypeOf<ProductEditorTabZoneProps['productType']>().toEqualTypeOf<string>();
    expectTypeOf<ProductEditorTabZoneProps['scope']>().toEqualTypeOf<ScopeRef>();
    expectTypeOf<ProductEditorTabZoneProps['saveSession']>().toEqualTypeOf<EditorSaveSessionHandle>();
    expectTypeOf<keyof ProductEditorTabZoneProps>().toEqualTypeOf<'productId' | 'productType' | 'scope' | 'saveSession'>();
  });

  it('accepts a contribution narrowed to one product type', () => {
    const parsed = AdminZoneContributionSchema.parse({
      zone: 'product.editor.tabs',
      weight: 100,
      match: { productType: 'configurable' },
      tab: { id: 'logistics.shipping', labelKey: 'recordTab.label' },
    });
    expect(parsed.match).toEqual({ productType: 'configurable' });
  });

  it('declares catalog’s own tabs and the retired aliases it redirects, with Details as the default', () => {
    expect(RECORD_TAB_HOSTS['product.editor.tabs']).toEqual({
      hostModule: 'catalog',
      reservedIds: [
        'details',
        'attributes',
        'pricing',
        'variants',
        'composite',
        'media',
        'inventory',
        'links',
        'channels',
        'seo',
        'attachments',
        'scopes',
      ],
      defaultTab: 'details',
      saveSession: true,
      scopeLevels: ['global', 'channel', 'channel_language'],
      slotForms: ['product.edit'],
    });
  });
});

/**
 * Layer 2b's scopes (`specs/197-universal-record-tabs/contracts/record-tab-participation.md` P1, P3;
 * data-model §1 and §2; FR-040, FR-041): a host may declare the editor scope levels it edits at, and
 * a contribution to such a host may declare the subset its panel supports, always with `global`.
 */
describe('record-tab scopes (2b)', () => {
  const tab = (scopes: unknown): unknown => ({ id: 'logistics.shipping', labelKey: 'recordTab.label', scopes });

  it('types the host’s levels and a tab’s scopes as editor scope levels', () => {
    expectTypeOf<RecordTabHostDeclaration['scopeLevels']>().toEqualTypeOf<readonly ScopeRef['level'][] | undefined>();
    expectTypeOf<NonNullable<RecordTabDeclaration['scopes']>[number]>().toEqualTypeOf<ScopeRef['level']>();
  });

  it('includes global in every declared host’s levels, without duplicates', () => {
    for (const zone of RECORD_TAB_ZONE_NAMES) {
      const levels = (RECORD_TAB_HOSTS[zone] as RecordTabHostDeclaration).scopeLevels;
      if (levels === undefined) continue;
      expect(levels, zone).toContain('global');
      expect(new Set(levels).size, zone).toBe(levels.length);
    }
  });

  it('declares scope levels on the product editor only (data-model §1)', () => {
    const scoped = RECORD_TAB_ZONE_NAMES.filter(
      (zone) => (RECORD_TAB_HOSTS[zone] as RecordTabHostDeclaration).scopeLevels !== undefined,
    );
    expect(scoped).toEqual(['product.editor.tabs']);
  });

  it('accepts a tab without scopes, and scopes that include global', () => {
    expect(RecordTabDeclarationSchema.safeParse({ id: 'logistics.shipping', labelKey: 'recordTab.label' }).success).toBe(true);
    expect(RecordTabDeclarationSchema.safeParse(tab(['global'])).success).toBe(true);
    expect(RecordTabDeclarationSchema.safeParse(tab(['global', 'channel'])).success).toBe(true);
    expect(RecordTabDeclarationSchema.safeParse(tab(['channel_language', 'global'])).success).toBe(true);
  });

  it('refuses scopes without global, empty, unknown or repeated (FR-041)', () => {
    for (const scopes of [['channel'], [], ['language'], ['global', 'global']]) {
      expect(RecordTabDeclarationSchema.safeParse(tab(scopes)).success, JSON.stringify(scopes)).toBe(false);
    }
  });

  it('refuses scopes on a zone whose host declares no scope levels (FR-041)', () => {
    const parsed = AdminZoneContributionSchema.safeParse({
      zone: 'opportunity.detail.tabs',
      weight: 0,
      tab: tab(['global']),
    });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((issue) => issue.path.join('.'))).toEqual(['tab.scopes']);
  });

  it('accepts scopes on the product editor, a subset of its levels', () => {
    const parsed = AdminZoneContributionSchema.parse({
      zone: 'product.editor.tabs',
      weight: 0,
      tab: tab(['global', 'channel']),
    });
    expect(parsed.tab?.scopes).toEqual(['global', 'channel']);
  });
});

/**
 * Layer 2a's host field (`specs/197-universal-record-tabs/contracts/record-tab-participation.md`
 * P1, data-model §1, FR-030): a declaration says `saveSession: true` exactly
 * when its zone's props carry `saveSession: EditorSaveSessionHandle`, so a
 * contributed panel can join the one Save only where the host offers one, and
 * a host that offers one says so where the checks and the docs can read it.
 */
type DeclaresSession<D> = D extends { readonly saveSession: true } ? true : false;
type CarriesSession<P> = P extends { readonly saveSession: EditorSaveSessionHandle } ? true : false;
/** `true` when the declaration and the props agree; tuples keep `boolean` from distributing. */
type SessionAgrees<D, P> = [DeclaresSession<D>] extends [CarriesSession<P>]
  ? [CarriesSession<P>] extends [DeclaresSession<D>]
    ? true
    : false
  : false;

describe('record-tab host declarations — the save session (P1)', () => {
  it('lets a declaration say whether its zone props carry a save session', () => {
    expectTypeOf<RecordTabHostDeclaration['saveSession']>().toEqualTypeOf<boolean | undefined>();
    const declared: RecordTabHostDeclaration = {
      hostModule: 'catalog',
      reservedIds: ['details'],
      defaultTab: 'details',
      saveSession: true,
    };
    expect(declared.saveSession).toBe(true);
  });

  it('holds every declaration’s saveSession equal to its zone props carrying the handle', () => {
    expectTypeOf<{
      [Z in RecordTabZoneName]: SessionAgrees<(typeof RECORD_TAB_HOSTS)[Z], AdminZoneProps<Z>>;
    }>().toEqualTypeOf<{ [Z in RecordTabZoneName]: true }>();
  });

  it('tells a disagreement apart in both directions (the agreement’s red proof)', () => {
    type WithHandle = { readonly id: string; readonly saveSession: EditorSaveSessionHandle };
    type WithoutHandle = { readonly id: string };
    expectTypeOf<SessionAgrees<{ readonly saveSession: true }, WithHandle>>().toEqualTypeOf<true>();
    expectTypeOf<SessionAgrees<{ readonly hostModule: 'x' }, WithoutHandle>>().toEqualTypeOf<true>();
    expectTypeOf<SessionAgrees<{ readonly saveSession: false }, WithoutHandle>>().toEqualTypeOf<true>();
    expectTypeOf<SessionAgrees<{ readonly saveSession: true }, WithoutHandle>>().toEqualTypeOf<false>();
    expectTypeOf<SessionAgrees<{ readonly hostModule: 'x' }, WithHandle>>().toEqualTypeOf<false>();
    expectTypeOf<SessionAgrees<{ readonly saveSession: false }, WithHandle>>().toEqualTypeOf<false>();
  });

  it('keeps the Opportunity without a session: it edits inline (research R11)', () => {
    const opportunity: RecordTabHostDeclaration = RECORD_TAB_HOSTS['opportunity.detail.tabs'];
    expect(opportunity.saveSession ?? false).toBe(false);
  });
});

/**
 * `quote_request.detail.tabs` — the quote request detail's record-tab zone
 * (`specs/197-universal-record-tabs/` WP-7; RT8, RT10, RT11, data-model §1 and §3, US5). Its props
 * reuse {@link QuoteRequestDetailZoneProps}; its declaration reserves the screen's three tabs.
 */
describe('the quote_request.detail.tabs record-tab zone', () => {
  it('is a declared member of the closed zone enum and a record-tab zone', () => {
    expect(AdminZoneNameSchema.options).toContain('quote_request.detail.tabs');
    expect(RECORD_TAB_ZONE_NAMES).toContain('quote_request.detail.tabs');
    expect(isRecordTabZoneName('quote_request.detail.tabs')).toBe(true);
    expectTypeOf<'quote_request.detail.tabs'>().toExtend<RecordTabZoneName>();
    // The two older quote request zones stay plain zones.
    expect(isRecordTabZoneName('quote_request.detail.sidebar')).toBe(false);
    expect(isRecordTabZoneName('quote_request.detail.after')).toBe(false);
  });

  it('carries the quote request’s id and nothing else', () => {
    expectTypeOf<AdminZoneProps<'quote_request.detail.tabs'>>().toEqualTypeOf<QuoteRequestDetailZoneProps>();
    expectTypeOf<keyof QuoteRequestDetailZoneProps>().toEqualTypeOf<'quoteRequestId'>();
  });

  it('requires tab data on a contribution, and takes a namespaced id', () => {
    const parsed = AdminZoneContributionSchema.parse({
      zone: 'quote_request.detail.tabs',
      weight: 100,
      tab: { id: 'quote_notes.notes', labelKey: 'recordTab.label' },
    });
    expect(parsed.tab?.id).toBe('quote_notes.notes');
    expect(AdminZoneContributionSchema.safeParse({ zone: 'quote_request.detail.tabs', weight: 100 }).success).toBe(false);
  });

  it('declares quote_requests’ own tabs, with Overview as the default and no save session', () => {
    expect(RECORD_TAB_HOSTS['quote_request.detail.tabs']).toEqual({
      hostModule: 'quote_requests',
      reservedIds: ['overview', 'modify', 'history'],
      defaultTab: 'overview',
    });
    const host: RecordTabHostDeclaration = RECORD_TAB_HOSTS['quote_request.detail.tabs'];
    expect(host.saveSession ?? false).toBe(false);
  });
});

/**
 * `project.detail.tabs` — the Project detail's record-tab zone
 * (`specs/197-universal-record-tabs/` WP-8; RT8, RT10, RT11, data-model §1 and §3, US5). Its props
 * reuse {@link ProjectDetailZoneProps}; its declaration reserves the ids of `projects`'
 * `PROJECT_TABS`, with Overview as the default, and no save session: the screen edits inline.
 */
describe('the project.detail.tabs record-tab zone', () => {
  it('is a declared member of the closed zone enum and a record-tab zone', () => {
    expect(AdminZoneNameSchema.options).toContain('project.detail.tabs');
    expect(RECORD_TAB_ZONE_NAMES).toContain('project.detail.tabs');
    expect(isRecordTabZoneName('project.detail.tabs')).toBe(true);
    expectTypeOf<'project.detail.tabs'>().toExtend<RecordTabZoneName>();
  });

  it('carries the Project’s id and nothing else', () => {
    expectTypeOf<AdminZoneProps<'project.detail.tabs'>>().toEqualTypeOf<ProjectDetailZoneProps>();
    expectTypeOf<keyof ProjectDetailZoneProps>().toEqualTypeOf<'projectId'>();
  });

  it('requires tab data on a contribution, and takes a namespaced id', () => {
    const parsed = AdminZoneContributionSchema.parse({
      zone: 'project.detail.tabs',
      weight: 100,
      tab: { id: 'timesheets.hours', labelKey: 'recordTab.label' },
    });
    expect(parsed.tab?.id).toBe('timesheets.hours');
    expect(AdminZoneContributionSchema.safeParse({ zone: 'project.detail.tabs', weight: 100 }).success).toBe(false);
  });

  it('declares projects’ own tabs, with Overview as the default and no save session', () => {
    expect(RECORD_TAB_HOSTS['project.detail.tabs']).toEqual({
      hostModule: 'projects',
      reservedIds: [
        'overview',
        'stages',
        'tasks',
        'links',
        'stage-history',
        'notes',
        'messages',
        'attachments',
        'history',
      ],
      defaultTab: 'overview',
    });
    const host: RecordTabHostDeclaration = RECORD_TAB_HOSTS['project.detail.tabs'];
    expect(host.saveSession ?? false).toBe(false);
  });
});

/**
 * `task.detail.tabs` — the Task detail's record-tab zone (`specs/197-universal-record-tabs/` WP-9;
 * RT8, RT10, RT11, data-model §1 and §3, US5). Its props reuse {@link TaskDetailZoneProps}; its
 * declaration reserves the ids of `tasks`' `TASK_TABS`, with Comments as the default, and no save
 * session: the screen edits inline.
 */
describe('the task.detail.tabs record-tab zone', () => {
  it('is a declared member of the closed zone enum and a record-tab zone', () => {
    expect(AdminZoneNameSchema.options).toContain('task.detail.tabs');
    expect(RECORD_TAB_ZONE_NAMES).toContain('task.detail.tabs');
    expect(isRecordTabZoneName('task.detail.tabs')).toBe(true);
    expectTypeOf<'task.detail.tabs'>().toExtend<RecordTabZoneName>();
  });

  it('keeps task.detail.after a plain zone', () => {
    expect(isRecordTabZoneName('task.detail.after')).toBe(false);
  });

  it('carries the Task’s id and nothing else', () => {
    expectTypeOf<AdminZoneProps<'task.detail.tabs'>>().toEqualTypeOf<TaskDetailZoneProps>();
    expectTypeOf<keyof TaskDetailZoneProps>().toEqualTypeOf<'taskId'>();
  });

  it('requires tab data on a contribution, and takes a namespaced id', () => {
    const parsed = AdminZoneContributionSchema.parse({
      zone: 'task.detail.tabs',
      weight: 100,
      tab: { id: 'timesheets.hours', labelKey: 'recordTab.label' },
    });
    expect(parsed.tab?.id).toBe('timesheets.hours');
    expect(AdminZoneContributionSchema.safeParse({ zone: 'task.detail.tabs', weight: 100 }).success).toBe(false);
  });

  it('declares tasks’ own tabs, with Comments as the default and no save session', () => {
    expect(RECORD_TAB_HOSTS['task.detail.tabs']).toEqual({
      hostModule: 'tasks',
      reservedIds: ['comments', 'attachments', 'history'],
      defaultTab: 'comments',
    });
    const host: RecordTabHostDeclaration = RECORD_TAB_HOSTS['task.detail.tabs'];
    expect(host.saveSession ?? false).toBe(false);
  });
});

/**
 * `specs/209-quote-led-crm/` R-11, contracts/admin-surfaces.md §1 and §3 — `whenSetting` on nav
 * entries and zone contributions, and the record-tab `forward`.
 */
describe('whenSetting — a surface conditioned on a surface flag', () => {
  const nav = { to: '/crm/board', labelKey: 'nav.board', icon: 'PanelLeft', section: 'sales', weight: 100 } as const;
  const tab = { id: 'crm.events', labelKey: 'tab.events' } as const;

  it('is optional on a nav entry and parses when given', () => {
    expect(AdminNavDeclarationSchema.safeParse(nav).success).toBe(true);
    const parsed = AdminNavDeclarationSchema.safeParse({
      ...nav,
      whenSetting: { code: 'crm.quote_led_mode', equals: true },
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data?.whenSetting).toEqual({ code: 'crm.quote_led_mode', equals: true });
  });

  it('is optional on a zone and a record-tab contribution', () => {
    const whenSetting = { code: 'crm.quote_led_mode', equals: false };
    expect(AdminZoneContributionSchema.safeParse({ zone: 'opportunity.detail.sidebar', weight: 0, whenSetting }).success).toBe(true);
    expect(AdminZoneContributionSchema.safeParse({ zone: 'quote_request.detail.tabs', weight: 10, tab, whenSetting }).success).toBe(true);
  });

  it('refuses a non-boolean equals, an unknown key and a code that is not a setting code', () => {
    for (const whenSetting of [
      { code: 'crm.quote_led_mode', equals: 'true' },
      { code: 'crm.quote_led_mode', equals: true, extra: 1 },
      { code: 'Quote Mode', equals: true },
    ]) {
      expect(SurfaceSettingConditionSchema.safeParse(whenSetting).success).toBe(false);
      expect(AdminNavDeclarationSchema.safeParse({ ...nav, whenSetting }).success).toBe(false);
    }
  });
});

describe('forward — a record-tab zone drawing another zone’s tabs (RT17)', () => {
  const forward = { from: 'opportunity.detail.tabs' } as const;

  it('parses on a record-tab zone, with no tab of its own', () => {
    expect(
      AdminZoneContributionSchema.safeParse({ zone: 'quote_request.detail.tabs', weight: 60, forward }).success,
    ).toBe(true);
  });

  it('refuses a forward that also declares a tab', () => {
    const parsed = AdminZoneContributionSchema.safeParse({
      zone: 'quote_request.detail.tabs',
      weight: 60,
      forward,
      tab: { id: 'crm.x', labelKey: 'tab.x' },
    });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((issue) => issue.path.join('.'))).toContain('tab');
  });

  it('refuses a forward on a stack zone, from a stack zone, and from the zone itself', () => {
    expect(AdminZoneContributionSchema.safeParse({ zone: 'opportunity.detail.sidebar', weight: 0, forward }).success).toBe(false);
    expect(
      AdminZoneContributionSchema.safeParse({
        zone: 'quote_request.detail.tabs',
        weight: 0,
        forward: { from: 'opportunity.detail.sidebar' },
      }).success,
    ).toBe(false);
    expect(
      AdminZoneContributionSchema.safeParse({
        zone: 'quote_request.detail.tabs',
        weight: 0,
        forward: { from: 'quote_request.detail.tabs' },
      }).success,
    ).toBe(false);
  });

  it('keeps one contribution shape, so a reader of component written before forwards still compiles', () => {
    expectTypeOf<AdminZoneContribution['component']>().toEqualTypeOf<AdminComponentFactory>();
    expectTypeOf<AdminZoneContribution['resolve']>().toEqualTypeOf<AdminForwardResolverFactory | undefined>();
  });
});

describe('whenSetting on a palette action', () => {
  const action = { id: 'open-quotes-board', labelKey: 'actions.board', icon: 'PanelLeft', targetRoute: '/crm/board' } as const;

  it('is optional and parses when given', () => {
    expect(ModuleActionSchema.safeParse(action).success).toBe(true);
    const parsed = ModuleActionSchema.safeParse({ ...action, whenSetting: { code: 'crm.quote_led_mode', equals: true } });
    expect(parsed.success).toBe(true);
    expect(parsed.data?.whenSetting).toEqual({ code: 'crm.quote_led_mode', equals: true });
  });

  it('refuses a malformed condition', () => {
    expect(ModuleActionSchema.safeParse({ ...action, whenSetting: { code: 'crm.quote_led_mode' } }).success).toBe(false);
  });
});
