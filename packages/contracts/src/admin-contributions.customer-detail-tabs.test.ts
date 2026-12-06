import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  AdminZoneContributionSchema,
  AdminZoneNameSchema,
  RECORD_TAB_HOSTS,
  RECORD_TAB_ZONE_NAMES,
  isRecordTabZoneName,
  type AdminZoneProps,
  type CustomerDetailTabZoneProps,
  type RecordTabZoneName,
} from './admin-contributions.js';

/**
 * `customer.detail.tabs` — the customer detail's record-tab zone
 * (`specs/197-universal-record-tabs/` WP-6, T051; RT8, RT10, data-model §1 and §3). Its props carry
 * the customer's id and nothing else; its declaration reserves the screen's own two tabs, Profile
 * being the default.
 */
describe('the customer.detail.tabs record-tab zone', () => {
  it('is a declared member of the closed zone enum and a record-tab zone', () => {
    expect(AdminZoneNameSchema.options).toContain('customer.detail.tabs');
    expect(RECORD_TAB_ZONE_NAMES).toContain('customer.detail.tabs');
    expect(isRecordTabZoneName('customer.detail.tabs')).toBe(true);
    expect(isRecordTabZoneName('customer.detail.after')).toBe(false);
    expectTypeOf<'customer.detail.tabs'>().toExtend<RecordTabZoneName>();
  });

  it('carries the customer’s id and nothing else — no save session (layer 1, RT13)', () => {
    expectTypeOf<AdminZoneProps<'customer.detail.tabs'>>().toEqualTypeOf<CustomerDetailTabZoneProps>();
    expectTypeOf<CustomerDetailTabZoneProps['customerId']>().toEqualTypeOf<string>();
    expectTypeOf<keyof CustomerDetailTabZoneProps>().toEqualTypeOf<'customerId'>();
  });

  it('requires tab data, and accepts a namespaced tab id', () => {
    expect(AdminZoneContributionSchema.safeParse({ zone: 'customer.detail.tabs', weight: 0 }).success).toBe(false);
    const tab = { id: 'loyalty.points', labelKey: 'recordTab.label' };
    expect(AdminZoneContributionSchema.parse({ zone: 'customer.detail.tabs', weight: 100, tab }).tab).toEqual(tab);
  });

  it('declares customers’ own tabs, with Profile as the default', () => {
    expect(RECORD_TAB_HOSTS['customer.detail.tabs']).toEqual({
      hostModule: 'customers',
      reservedIds: ['profile', 'activity'],
      defaultTab: 'profile',
    });
  });
});
