import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  AdminZoneContributionSchema,
  AdminZoneNameSchema,
  RECORD_TAB_HOSTS,
  RECORD_TAB_ZONE_NAMES,
  isRecordTabZoneName,
  type AdminZoneProps,
  type EditorSaveSessionHandle,
  type OrganizationDetailZoneProps,
  type RecordTabZoneName,
} from './admin-contributions.js';

/**
 * `organization.detail.tabs` — the organization detail's record-tab zone
 * (`specs/197-universal-record-tabs/` WP-5, T041; RT8, RT10, RT11, data-model §1 and §3). Its props
 * carry the organization's id and the page's save session (WP-12, layer 2a: a contributed panel may
 * join the one Save); its declaration reserves the screen's six own tabs, with Overview as the
 * default, and says the zone carries the session.
 */
describe('the organization.detail.tabs record-tab zone', () => {
  it('is a declared member of the closed zone enum and a record-tab zone', () => {
    expect(AdminZoneNameSchema.options).toContain('organization.detail.tabs');
    expect(RECORD_TAB_ZONE_NAMES).toContain('organization.detail.tabs');
    expect(isRecordTabZoneName('organization.detail.tabs')).toBe(true);
    expectTypeOf<'organization.detail.tabs'>().toExtend<RecordTabZoneName>();
  });

  it('carries the organization id, the page’s save session (layer 2a) and the optional address revision (#1294)', () => {
    expectTypeOf<AdminZoneProps<'organization.detail.tabs'>>().toEqualTypeOf<OrganizationDetailZoneProps>();
    expectTypeOf<AdminZoneProps<'organization.detail.tabs'>['saveSession']>().toEqualTypeOf<EditorSaveSessionHandle>();
    expectTypeOf<AdminZoneProps<'organization.detail.tabs'>['addressesRevision']>().toEqualTypeOf<number | undefined>();
    expectTypeOf<keyof AdminZoneProps<'organization.detail.tabs'>>().toEqualTypeOf<
      'organizationId' | 'saveSession' | 'addressesRevision'
    >();
  });

  it('requires tab data and accepts a namespaced tab id', () => {
    expect(AdminZoneContributionSchema.safeParse({ zone: 'organization.detail.tabs', weight: 0 }).success).toBe(false);
    const tab = { id: 'credit_limits.exposure', labelKey: 'recordTab.label' };
    expect(AdminZoneContributionSchema.parse({ zone: 'organization.detail.tabs', weight: 100, tab }).tab).toEqual(tab);
  });

  it('declares organizations’ own six tabs, with Overview as the default', () => {
    expect(RECORD_TAB_HOSTS['organization.detail.tabs']).toEqual({
      hostModule: 'organizations',
      reservedIds: ['overview', 'members', 'commerce', 'tax', 'sales', 'history'],
      defaultTab: 'overview',
      saveSession: true,
      slotForms: ['organization.edit'],
    });
  });
});
