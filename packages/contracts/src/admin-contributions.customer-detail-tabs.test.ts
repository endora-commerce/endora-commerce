import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  AdminZoneContributionSchema,
  AdminZoneNameSchema,
  RECORD_TAB_HOSTS,
  RECORD_TAB_ZONE_NAMES,
  isRecordTabZoneName,
  type AdminZoneProps,
  type CustomerDetailZoneProps,
  type EditorSaveSessionHandle,
  type RecordTabZoneName,
} from './admin-contributions.js';

/**
 * `customer.detail.tabs` — the customer detail's record-tab zone
 * (`specs/197-universal-record-tabs/` WP-6, T051; RT8, RT10, data-model §1 and §3). Its props carry
 * the customer's id and the page's save session (WP-12, layer 2a: a contributed panel may join the
 * one Save); its declaration reserves the screen's own three tabs, Profile being the default, and says
 * the zone carries the session.
 */
describe('the customer.detail.tabs record-tab zone', () => {
  it('is a declared member of the closed zone enum and a record-tab zone', () => {
    expect(AdminZoneNameSchema.options).toContain('customer.detail.tabs');
    expect(RECORD_TAB_ZONE_NAMES).toContain('customer.detail.tabs');
    expect(isRecordTabZoneName('customer.detail.tabs')).toBe(true);
    expect(isRecordTabZoneName('customer.detail.after')).toBe(false);
    expectTypeOf<'customer.detail.tabs'>().toExtend<RecordTabZoneName>();
  });

  it('carries the customer’s id and the page’s save session (layer 2a)', () => {
    expectTypeOf<AdminZoneProps<'customer.detail.tabs'>>().toEqualTypeOf<CustomerDetailZoneProps>();
    expectTypeOf<AdminZoneProps<'customer.detail.tabs'>['customerId']>().toEqualTypeOf<string>();
    expectTypeOf<AdminZoneProps<'customer.detail.tabs'>['saveSession']>().toEqualTypeOf<EditorSaveSessionHandle>();
    expectTypeOf<keyof AdminZoneProps<'customer.detail.tabs'>>().toEqualTypeOf<'customerId' | 'saveSession'>();
  });

  it('requires tab data, and accepts a namespaced tab id', () => {
    expect(AdminZoneContributionSchema.safeParse({ zone: 'customer.detail.tabs', weight: 0 }).success).toBe(false);
    const tab = { id: 'loyalty.points', labelKey: 'recordTab.label' };
    expect(AdminZoneContributionSchema.parse({ zone: 'customer.detail.tabs', weight: 100, tab }).tab).toEqual(tab);
  });

  it('declares customers’ own tabs, with Profile as the default', () => {
    expect(RECORD_TAB_HOSTS['customer.detail.tabs']).toEqual({
      hostModule: 'customers',
      reservedIds: ['profile', 'activity', 'history'],
      defaultTab: 'profile',
      saveSession: true,
      slotForms: ['customer_account.edit'],
    });
  });
});
